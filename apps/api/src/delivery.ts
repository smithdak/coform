import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { assertInternalTeamAccess } from './client-visibility.js';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { ArtifactVersionSchema, BusinessBindingSchema, EngineeringJobSchema, EvidenceSchema, RepositoryCandidateReceiptSchema, WorkItemSchema, type Actor, type ActorRef, type ArtifactVersion, type BusinessBinding, type RepositoryCandidateReceipt, type Scope, type WorkItem } from '@coform/contracts';
import { assertDependenciesReady, assertRevision, assertScope, DomainError, transitionWorkItem } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import {
  assertReleaseEligible, integrationQueueBlocker, integrationConflictPayload, DeliveryCheckpointSchema, DeliveryConfigurationSchema, DeliveryDispatchSchema, DeliveryFenceSchema, DeliveryJobSchema, DeploymentReceiptSchema,
  browserProfileDigest, browserRequirementVersions, manifest, manifestDigest, protectedStaticProfileDigest, ReleaseAuthorizationSchema, scopeDigest,
  type DeliveryConfiguration, type DeliveryJob,
} from '@coform/delivery';

import { SourceIngestionError } from './github-source.js';
import type { ExecutionBudgets } from './budgets.js';
import { registerDevelopmentIntegrationRoutes } from './delivery-integration.js';
import { RequirementApiError } from './requirements.js';
import { DependencyPlanApiError, type Prerequisites } from './dependency-plans.js';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
type Grant = { id: string; scope: Scope; jobId: string; operation: DeliveryJob['kind']; fencingGeneration: number; expiresAt: string; revokedAt?: string };
type ActiveRelease = { id: string; scope: Scope; environmentId: string; releaseId: string; jobId: string; artifactDigest: string };
type PreviewTicket = { id: string; scope: Scope; requestedBy: ActorRef; jobId: string; environmentId: string; operationId: string; expiresAt: string };
type EngineeringSource = { id: string; scope: Scope; workItemId: string; jobId: string; record: RepositoryCandidateReceipt };
type Services = {
  database: Database;
  budgets: ExecutionBudgets;
  prerequisites: Prerequisites;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean): Promise<T>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  authorizedInputs(sql: SqlConnection, work: WorkItem): Promise<ArtifactVersion[]>;
  artifactAudience(sql: SqlConnection, scope: Scope, work?: WorkItem): Promise<string[]>;
  persistArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  currentBusinessBinding(sql: SqlConnection, work: WorkItem): Promise<BusinessBinding>;
  assertBusinessBinding(sql: SqlConnection, scope: Scope, binding: BusinessBinding, actor: ActorRef): Promise<void>;
};
export class DeliveryApiError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 503, readonly code: string, message: string) { super(message); }
}
const fail = (code: string, message: string, status: 400 | 401 | 403 | 404 | 409 | 503 = 409): never => { throw new DeliveryApiError(status, code, message); };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const actorRef = (actor: ActorRef): ActorRef => ({ id: actor.id, kind: actor.kind });
const id = z.string().min(1).max(128);
const revision = z.number().int().positive();
const active = new Set<DeliveryJob['status']>(['queued', 'running', 'dispatched']);

export function registerDeliveryRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services, rawConfiguration: DeliveryConfiguration | undefined, webOrigins: Set<string>) {
  const { database, entity, command, parse, authorizedInputs, persistArtifact, artifactAudience, budgets, currentBusinessBinding, assertBusinessBinding, prerequisites } = services;
  const sameBusiness = (left: BusinessBinding | undefined, right: BusinessBinding) => Boolean(left && JSON.stringify(BusinessBindingSchema.parse(left)) === JSON.stringify(BusinessBindingSchema.parse(right)));
  const configuration = DeliveryConfigurationSchema.parse(rawConfiguration ?? { repositories: [], environments: [] });
  if (new Set(configuration.repositories.map((entry) => entry.id)).size !== configuration.repositories.length || new Set(configuration.environments.map((entry) => entry.id)).size !== configuration.environments.length) throw new Error('Delivery binding identifiers must be unique.');
  for (const environment of configuration.environments) {
    const expected = environment.browserProfile ? browserProfileDigest(environment.browserProfile) : protectedStaticProfileDigest({ version: 'static-campaign-verifier@1', verifierActorId: environment.verifierActorId, requiredText: environment.requiredText, navigationPath: environment.navigationPath });
    if (expected !== environment.verificationProfileDigest) throw new Error(`Delivery environment ${environment.id} has an inconsistent protected verifier digest.`);
    if (environment.browserProfile && (environment.verifierActorId !== environment.browserProfile.verifierActorId || JSON.stringify([...environment.requirementVersions].sort()) !== JSON.stringify(browserRequirementVersions(environment.browserProfile).sort()))) throw new Error(`Delivery environment ${environment.id} must retain the protected browser identity and every scenario.`);
  }
  if (configuration.previewOrigin) {
    const preview = new URL(configuration.previewOrigin);
    if (!['http:', 'https:'].includes(preview.protocol) || preview.username || preview.password || preview.pathname !== '/' || preview.search || preview.hash || [...webOrigins].some((origin) => new URL(origin).hostname === preview.hostname)) throw new Error('Delivery previews require a separate hostname with no application cookies.');
  }

  function bindings(job: Pick<DeliveryJob, 'scope' | 'repositoryId' | 'environmentId'>) {
    const repository = configuration.repositories.find((entry) => entry.id === job.repositoryId);
    const environment = configuration.environments.find((entry) => entry.id === job.environmentId);
    if (!repository || !environment) return fail('DELIVERY_NOT_CONFIGURED', 'The scoped repository and staging environment must be configured by the operator.', 503);
    if (scopeDigest(job.scope) !== scopeDigest(repository.scope) || scopeDigest(job.scope) !== scopeDigest(environment.scope)) return fail('SCOPE_MISMATCH', 'The delivery binding belongs to another engagement or client.', 403);
    return { repository, environment };
  }
  const activeId = (scope: Scope, environmentId: string) => digest(`${scopeDigest(scope)}:${environmentId}`);
  async function getJob(sql: SqlConnection, jobId: string, actor?: ActorRef, write = false): Promise<DeliveryJob> {
    const value = actor ? await entity<DeliveryJob>(sql, 'delivery-job', jobId, actor, write, true) : await getEntity<DeliveryJob>(sql, 'delivery-job', jobId, true);
    if (!value) return fail('NOT_FOUND', 'The delivery job was not found.', 404);
    return DeliveryJobSchema.parse(value);
  }
  async function publish(sql: SqlConnection, job: DeliveryJob) {
    await putEntity(sql, 'delivery-job', DeliveryJobSchema.parse(job));
    await appendEvent(sql, { type: 'delivery.updated', scope: job.scope, aggregateId: job.id, payload: { jobId: job.id, workItemId: job.workItemId, status: job.status, kind: job.kind } });
  }
  async function engineeringSource(sql: SqlConnection, receiptId: string, actor: ActorRef, work: WorkItem) {
    const source = await entity<EngineeringSource>(sql, 'engineering-candidate', receiptId, actor);
    const receipt = RepositoryCandidateReceiptSchema.parse(source.record);
    assertScope(work.scope, source.scope); assertScope(work.scope, receipt.scope);
    const sourceJob = EngineeringJobSchema.parse(await entity(sql, 'engineering-job', source.jobId, actor));
    if (source.id !== receipt.id || source.workItemId !== work.id || receipt.workItemId !== work.id || sourceJob.workItemId !== work.id ||
      sourceJob.status !== 'verifying' || sourceJob.candidateReceiptId !== receipt.id || sourceJob.candidateCommit !== receipt.candidateCommit ||
      sourceJob.checkpointId !== receipt.checkpointId || sourceJob.checkpointDigest !== receipt.checkpointDigest || !sourceJob.artifactVersionId) {
      return fail('STALE_ENGINEERING_CANDIDATE', 'The engineering candidate is not the confirmed source for this work.');
    }
    const patch = await entity<ArtifactVersion>(sql, 'artifact', sourceJob.artifactVersionId, actor);
    assertScope(work.scope, patch.scope);
    if (!prerequisites.same(patch.prerequisiteBinding, sourceJob.prerequisiteBinding)) return fail('STALE_PREREQUISITES', 'The source patch differs from its engineering prerequisite proof.');
    return { source, receipt, sourceJob, patch };
  }
  async function currentInputs(sql: SqlConnection, job: DeliveryJob): Promise<WorkItem> {
    const work = job.kind === 'reconcile' && job.prerequisiteBinding
      ? await prerequisites.container(sql, job.scope, job.workItemId, job.requestedBy)
      : await entity<WorkItem>(sql, 'work', job.workItemId, job.requestedBy, true, true);
    assertScope(job.scope, work.scope);
    if (job.kind === 'reconcile') {
      if (job.prerequisiteBinding) await prerequisites.retained(sql, job.scope, job.prerequisiteBinding, job.requestedBy);
    } else await prerequisites.current(sql, work, job.prerequisiteBinding, job.requestedBy);
    const requirements = await entity<ArtifactVersion>(sql, 'artifact', job.requirementsArtifactId, job.requestedBy);
    if (job.artifactVersionId) {
      const artifact = await entity<ArtifactVersion>(sql, 'artifact', job.artifactVersionId, job.requestedBy);
      if (!prerequisites.same(artifact.prerequisiteBinding, job.prerequisiteBinding)) return fail('STALE_PREREQUISITES', 'The delivery artifact differs from its original prerequisite proof.');
    }
    if (job.engineeringCandidate) {
      const source = await engineeringSource(sql, job.engineeringCandidate.id, job.requestedBy, work);
      if (!prerequisites.same(source.sourceJob.prerequisiteBinding, job.prerequisiteBinding)) return fail('STALE_PREREQUISITES', 'The build must retain its original engineering prerequisite proof.');
      if (JSON.stringify(source.receipt) !== JSON.stringify(job.engineeringCandidate) || source.sourceJob.id !== job.engineeringSourceJobId || source.patch.id !== job.engineeringPatchArtifactId) {
        return fail('STALE_ENGINEERING_CANDIDATE', 'The original engineering source or patch binding changed.');
      }
    }
    if ((job.kind !== 'reconcile' && !work.inputArtifactIds?.includes(requirements.id)) || requirements.digest !== job.requirementsDigest) return fail('STALE_REQUIREMENTS', 'The selected accepted requirements no longer match this delivery job.');
    // Reconciliation observes the historical operation without using its inputs
    // to execute again. Original and current resources still require read access.
    if (job.kind !== 'reconcile') {
      if (!job.businessBinding) return fail('BUSINESS_BINDING_REQUIRED', 'This historical build has no accepted business condition binding. Select accepted conditions and request a new build.');
      const current = await currentBusinessBinding(sql, work);
      if (!sameBusiness(job.businessBinding, current)) return fail('STALE_BUSINESS_BINDING', 'The accepted business conditions, plan, or policy changed after this job was requested.');
      await assertBusinessBinding(sql, work.scope, job.businessBinding, job.requestedBy);
      await authorizedInputs(sql, work);
    } else if (job.businessBinding) await assertBusinessBinding(sql, work.scope, job.businessBinding, job.requestedBy);
    const { repository, environment } = bindings(job);
    if (repository.revision !== job.repositoryRevision || environment.revision !== job.environmentRevision || environment.verificationProfileDigest !== job.verificationProfileDigest || environment.policyVersion !== job.policyVersion || environment.planRevision !== job.planRevision || JSON.stringify(environment.requirementVersions) !== JSON.stringify(job.requirementVersions)) return fail('STALE_CONFIGURATION', 'The repository, verification profile, or staging policy changed. Request a new build and decision.');
    return work;
  }
  async function authority(sql: SqlConnection, job: DeliveryJob, fence?: { workerId: string; fencingGeneration: number }, terminalReceipt = false): Promise<WorkItem> {
    const work = await currentInputs(sql, job);
    assertRevision(work.revision, terminalReceipt ? job.resultWorkRevision ?? job.workRevision : job.workRevision);
    const grant = await getEntity<Grant>(sql, 'delivery-grant', job.grantId);
    if (!grant || grant.revokedAt || grant.jobId !== job.id || grant.operation !== job.kind || grant.fencingGeneration !== job.fencingGeneration || Date.parse(grant.expiresAt) <= Date.now()) return fail('STALE_FENCE', 'The delivery grant expired or was revoked.');
    assertScope(job.scope, grant.scope);
    if (fence && (job.workerId !== fence.workerId || job.fencingGeneration !== fence.fencingGeneration)) return fail('STALE_FENCE', 'Another worker or generation owns this delivery job.');
    if (fence && !terminalReceipt && (!['running', 'dispatched'].includes(job.status) || !job.leaseExpiresAt || Date.parse(job.leaseExpiresAt) <= Date.now())) return fail('STALE_FENCE', 'The delivery worker lease has stopped or expired.');
    if (job.kind === 'release' && (!job.authorization || Date.parse(job.authorization.expiresAt) <= Date.now())) return fail('AUTHORITY_EXPIRED', 'The human release authorization expired.');
    if (job.kind === 'integrate' && (!job.integrationAuthorization || Date.parse(job.integrationAuthorization.expiresAt) <= Date.now())) return fail('AUTHORITY_EXPIRED', 'The human development integration authorization expired.');
    const decision = job.kind === 'release' || job.sourceReleaseJobId ? job.authorization : job.kind === 'integrate' || job.sourceIntegrationJobId ? job.integrationAuthorization : undefined;
    if (decision && !prerequisites.same(decision.prerequisiteBinding, job.prerequisiteBinding)) return fail('STALE_PREREQUISITES', 'The human decision must retain the original build prerequisite proof.');
    if (decision && job.kind !== 'reconcile' && (!job.businessBinding || !sameBusiness(decision.businessBinding, job.businessBinding) || decision.workItemId !== job.workItemId || decision.reviewedWorkRevision !== job.workRevision)) return fail('STALE_BUSINESS_BINDING', 'The human decision must retain this job’s exact accepted business conditions and reviewed work revision.');
    if (terminalReceipt) await budgets.receipt(sql, job, fence?.workerId ?? job.workerId);
    else await budgets.authorize(sql, job, fence?.workerId ?? job.workerId, job.status === 'queued');
    return work;
  }
  async function grantFor(sql: SqlConnection, job: DeliveryJob) {
    const grant: Grant = { id: job.grantId, scope: job.scope, jobId: job.id, operation: job.kind, fencingGeneration: job.fencingGeneration,
      expiresAt: job.kind === 'integrate' && job.integrationAuthorization ? job.integrationAuthorization.expiresAt : job.authorization && job.kind === 'release' ? job.authorization.expiresAt : new Date(Date.now() + 10 * 60_000).toISOString() };
    await putEntity(sql, 'delivery-grant', grant);
  }
  async function stopJob(sql: SqlConnection, job: DeliveryJob, summary: string, failureCode: string) {
    await budgets.fence(sql, job);
    const changed: DeliveryJob = { ...job, revision: job.revision + 1, fencingGeneration: job.fencingGeneration + 1, status: job.status === 'dispatched' || job.kind === 'reconcile' ? 'uncertain' : 'blocked', summary, failureCode, updatedAt: now() };
    const grant = await getEntity<Grant>(sql, 'delivery-grant', job.grantId);
    if (grant) await putEntity(sql, 'delivery-grant', { ...grant, revokedAt: now(), fencingGeneration: changed.fencingGeneration });
    const work = await getEntity<WorkItem>(sql, 'work', job.workItemId, true);
    if (job.kind === 'build' && work && work.revision === job.workRevision && work.status === 'running') {
      const blocked = transitionWorkItem(work, 'blocked', work.revision, now());
      await putEntity(sql, 'work', blocked); changed.resultWorkRevision = blocked.revision;
    }
    await publish(sql, changed);
  }
  async function reconcileExpired() {
    await budgets.reapAll();
    const jobs = (await listEntities<DeliveryJob>(database, 'delivery-job')).filter((job) => active.has(job.status));
    for (const candidate of jobs) await database.transaction(async (sql) => {
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [candidate.scope.engagementId]);
      const job = await getJob(sql, candidate.id);
      if (!active.has(job.status)) return;
      try {
        await authority(sql, job);
        if (job.status !== 'queued' && (!job.leaseExpiresAt || Date.parse(job.leaseExpiresAt) <= Date.now())) return await stopJob(sql, job, 'The delivery lease expired. Reconcile any dispatched release before retrying.', 'LEASE_EXPIRED');
      } catch (error) {
        if (error instanceof SourceIngestionError && [429, 503].includes(error.status)) return; // Keep the reservation and deny use until this source dependency recovers.
        if (!(error instanceof DeliveryApiError || error instanceof DomainError || (error instanceof DependencyPlanApiError && error.status === 409) || (error instanceof RequirementApiError && error.status === 409) || (error instanceof Error && 'status' in error && [401, 403, 404].includes(Number(error.status))))) throw error;
        await stopJob(sql, job, 'Delivery authority changed. Reconcile any dispatched release before retrying.', 'code' in error ? String(error.code) : 'ACCESS_DENIED');
      }
    });
  }
  async function visibleJobs(sql: SqlConnection, engagementId: string, actor: ActorRef) {
    const jobs: DeliveryJob[] = [];
    for (const job of await listEntities<DeliveryJob>(sql, 'delivery-job', engagementId)) {
      try { await getJob(sql, job.id, actor); jobs.push(job); }
      catch (error) { if (error instanceof SourceIngestionError) continue; if (!((error instanceof DeliveryApiError && [403, 404].includes(error.status)) || error instanceof DomainError || (error instanceof Error && 'status' in error && [403, 404].includes(Number(error.status))))) throw error; }
    }
    return jobs;
  }
  const integrations = registerDevelopmentIntegrationRoutes(app, { database, budgets, command, parse, getJob, currentInputs, publish, grantFor, authority, prerequisites, fail });
  app.get('/api/engagements/:id/delivery', async (context) => {
    const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), context.get('actor'));
    await assertInternalTeamAccess(database, context.get('actor'), engagement.scope);
    const jobs = await visibleJobs(database, engagement.scope.engagementId, context.get('actor'));
    const ids = new Set(jobs.map((job) => job.id));
    const scoped = (item: { scope: Scope }) => scopeDigest(item.scope) === scopeDigest(engagement.scope);
    return context.json({ repositories: configuration.repositories.filter(scoped), environments: configuration.environments.filter(scoped), jobs, activeReleases: (await listEntities<ActiveRelease>(database, 'delivery-active', engagement.scope.engagementId)).filter((entry) => ids.has(entry.jobId)) });
  });
  app.get('/api/delivery/jobs/:id', async (context) => context.json({ job: await getJob(database, context.req.param('id'), context.get('actor')) }));

  app.post('/api/work-items/:id/delivery/build', async (context) => {
    const original = await entity<WorkItem>(database, 'work', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revision, expectedPrerequisiteBindingDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(), repositoryId: id, environmentId: id, requirementsArtifactId: id, baseCommit: DeliveryJobSchema.shape.baseCommit, candidateCommit: DeliveryJobSchema.shape.candidateCommit, candidateReceiptId: id.optional() }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must select the accepted requirements and protected build profile.', 403);
      const current = await entity<WorkItem>(sql, 'work', original.id, actor, true, true);
      assertRevision(current.revision, input.expectedRevision);
      if ((current.dependencyPlanBinding || current.dependencyIds.length) && !current.inputArtifactIds?.includes(input.requirementsArtifactId)) return fail('PLANNED_INPUT_REQUIRED', 'Select the accepted requirements input when creating work, before reviewing its dependency plan.');
      const prerequisiteBinding = await prerequisites.capture(sql, current, actor, input.expectedPrerequisiteBindingDigest);
      if (['running', 'completed', 'cancelled', 'failed'].includes(current.status)) return fail('NOT_BUILDABLE', 'Stop running work or explicitly reopen its current result before requesting a build.');
      assertDependenciesReady(current, await listEntities<WorkItem>(sql, 'work', current.scope.engagementId));
      const businessBinding = await currentBusinessBinding(sql, current);
      await assertBusinessBinding(sql, current.scope, businessBinding, actor);
      const { repository, environment } = bindings({ ...input, scope: current.scope });
      const engineering = input.candidateReceiptId ? await engineeringSource(sql, input.candidateReceiptId, actor, current) : undefined;
      if (engineering && !prerequisites.same(engineering.sourceJob.prerequisiteBinding, prerequisiteBinding)) return fail('STALE_PREREQUISITES', 'The build must use the prerequisite proof captured by its engineering source.');
      if (current.executionKind === 'engineering' && !engineering) return fail('ENGINEERING_CANDIDATE_REQUIRED', 'Select this work’s confirmed engineering candidate before requesting its build.');
      const failedPredecessor = engineering && current.status === 'blocked' && (await listEntities<DeliveryJob>(sql, 'delivery-job', current.scope.engagementId)).map((job) => DeliveryJobSchema.parse(job)).find((job) =>
        job.kind === 'build' && job.status === 'blocked' && job.workItemId === current.id && job.resultWorkRevision === current.revision &&
        job.engineeringSourceJobId === engineering.sourceJob.id && job.engineeringPatchArtifactId === engineering.patch.id &&
        JSON.stringify(job.engineeringCandidate) === JSON.stringify(engineering.receipt) && job.requirementsArtifactId === input.requirementsArtifactId &&
        job.repositoryId === input.repositoryId && job.repositoryRevision === repository.revision && job.baseCommit === input.baseCommit && job.candidateCommit === input.candidateCommit &&
        job.environmentId === input.environmentId && job.environmentRevision === environment.revision &&
        job.planRevision === environment.planRevision && job.policyVersion === environment.policyVersion && job.verificationProfileDigest === environment.verificationProfileDigest &&
        JSON.stringify(job.requirementVersions) === JSON.stringify(environment.requirementVersions) && sameBusiness(job.businessBinding, businessBinding));
      if (failedPredecessor) await getJob(sql, failedPredecessor.id, actor, true);
      if (engineering && ((engineering.sourceJob.resultWorkRevision !== current.revision && !failedPredecessor) || current.artifactVersionId !== engineering.patch.id ||
        engineering.receipt.repositoryId !== repository.id || engineering.receipt.repositoryRevision !== repository.revision ||
        engineering.receipt.baseCommit !== input.baseCommit || engineering.receipt.candidateCommit !== input.candidateCommit ||
        engineering.sourceJob.requirementsArtifactId !== input.requirementsArtifactId)) return fail('STALE_ENGINEERING_CANDIDATE', 'The selected source, work revision, or requirements differ from the confirmed engineering candidate.');
      const requirements = await entity<ArtifactVersion>(sql, 'artifact', input.requirementsArtifactId, actor);
      assertScope(current.scope, requirements.scope);
      const workItem = WorkItemSchema.parse({ ...current, revision: current.revision + 1, status: 'running', customerAcceptance: 'pending', inputArtifactIds: [...new Set([...(current.inputArtifactIds ?? []), requirements.id])], ...(prerequisiteBinding ? { prerequisiteBinding } : {}), updatedAt: now() });
      // Validate the proposed dependency graph against its transactional state.
      // An accepted draft produced by this same work must not become its own input.
      await putEntity(sql, 'work', workItem);
      await entity(sql, 'work', workItem.id, actor, true);
      await authorizedInputs(sql, workItem);
      if ((await listEntities<DeliveryJob>(sql, 'delivery-job', current.scope.engagementId)).some((job) => job.workItemId === current.id && (active.has(job.status) || (job.kind === 'release' && job.status === 'uncertain')))) return fail('DELIVERY_ACTIVE', 'Resolve the current delivery job before starting another.');
      const job = DeliveryJobSchema.parse({ id: randomUUID(), scope: current.scope, revision: 1, kind: 'build', status: 'queued', phase: 'queued', summary: 'Waiting for the isolated local build supervisor.', workItemId: current.id, workRevision: workItem.revision, requestedBy: actorRef(actor), repositoryId: repository.id, repositoryRevision: repository.revision, environmentId: environment.id, environmentRevision: environment.revision, verificationProfileDigest: environment.verificationProfileDigest, requirementVersions: environment.requirementVersions, planRevision: environment.planRevision, policyVersion: environment.policyVersion, businessBinding, ...(prerequisiteBinding ? { prerequisiteBinding } : {}), requirementsArtifactId: requirements.id, requirementsDigest: requirements.digest, baseCommit: input.baseCommit, candidateCommit: input.candidateCommit,
        ...(engineering ? { engineeringCandidate: engineering.receipt, engineeringSourceJobId: engineering.sourceJob.id, engineeringPatchArtifactId: engineering.patch.id } : {}),
        grantId: randomUUID(), fencingGeneration: 1, createdAt: now(), updatedAt: now() });
      const reservation = await budgets.admit(sql, { scope: job.scope, workItemId: job.workItemId, executionId: job.id, executionKind: 'delivery-build', fencingGeneration: job.fencingGeneration });
      job.budgetReservationId = reservation.id; job.attemptId = reservation.attemptId;
      await grantFor(sql, job); await putEntity(sql, 'work', workItem); await publish(sql, job);
      return { job, workItem };
    }, async (sql) => {
      await entity(sql, 'artifact', input.requirementsArtifactId, context.get('actor'));
      if (input.candidateReceiptId) await engineeringSource(sql, input.candidateReceiptId, context.get('actor'), await entity<WorkItem>(sql, 'work', original.id, context.get('actor')));
    }), 201);
  });

  app.get('/api/internal/delivery/jobs', async (context) => {
    await reconcileExpired();
    return context.json({ jobs: (await listEntities<DeliveryJob>(database, 'delivery-job')).filter((job) => job.status === (context.req.query('status') ?? 'queued')) });
  });
  app.post('/api/internal/delivery/jobs/:id/claim', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = await parse(context, z.strictObject({ workerId: id }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const current = await getJob(sql, original.id); await authority(sql, current);
      if (current.status !== 'queued') return fail('JOB_CLAIMED', 'This delivery job has already been claimed.');
      if (current.kind === 'integrate') {
        if (current.integrationQueue) {
          const retained = await getEntity<{ scope: Scope; repositoryId: string; repositoryRevision: number; record: unknown }>(sql, 'delivery-integration-queue', current.id);
          if (!retained || retained.repositoryId !== current.repositoryId || retained.repositoryRevision !== current.repositoryRevision || JSON.stringify(retained.record) !== JSON.stringify(current.integrationQueue) || current.integrationQueue.authorizationId !== current.integrationAuthorization?.id) return fail('INTEGRITY_FAILURE', 'The integration queue position differs from its immutable human decision.');
          assertScope(current.scope, retained.scope);
        }
        if (integrationQueueBlocker(current, await listEntities<DeliveryJob>(sql, 'delivery-job', current.scope.engagementId))) return fail('INTEGRATION_WAITING', 'An earlier integration decision or unresolved repository operation must finish before this job can claim execution.');
      }
      const reservation = await budgets.dispatch(sql, current, input.workerId);
      const job: DeliveryJob = { ...current, revision: current.revision + 1, executionDeadlineAt: reservation.deadlineAt!, workerId: input.workerId, leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(), status: 'running', phase: current.kind === 'build' ? 'snapshot-build-verify' : current.kind, summary: 'The scoped delivery supervisor is executing this job.', updatedAt: now() };
      await publish(sql, job); return { job };
    }, async (sql) => { const current = await getJob(sql, original.id); await authority(sql, current); if (current.workerId && current.workerId !== input.workerId) return fail('STALE_FENCE', 'Another worker owns this job.'); }));
  });
  app.get('/api/internal/delivery/jobs/:id/authority', async (context) => {
    const fence = DeliveryFenceSchema.parse({ workerId: context.req.query('workerId'), fencingGeneration: Number(context.req.query('fencingGeneration')) });
    const job = await getJob(database, context.req.param('id'));
    await authority(database, job, fence);
    if (context.req.query('effect') === 'true' && ['release', 'integrate'].includes(job.kind) && job.status !== 'dispatched') return fail('DISPATCH_REQUIRED', 'Record the exact durable operation before requesting effect authority.');
    return context.json({ job });
  });
  for (const operation of ['heartbeat', 'dispatch'] as const) app.post(`/api/internal/delivery/jobs/:id/${operation}`, async (context) => {
    const input = await parse(context, DeliveryDispatchSchema);
    const original = await getJob(database, context.req.param('id'));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const current = await getJob(sql, original.id); await authority(sql, current, input);
      if (operation === 'dispatch' && !['release', 'integrate'].includes(current.kind)) return fail('INVALID_DISPATCH', 'Only authorized staging or development integration owns an external effect.');
      if (input.integrationIntent && (operation !== 'dispatch' || current.kind !== 'integrate')) return fail('INVALID_DISPATCH', 'A Git integration intent belongs only to its integration dispatch.');
      if (operation === 'dispatch' && current.kind === 'integrate') await integrations.dispatch(sql, current, input.integrationIntent);
      const job: DeliveryJob = { ...current, revision: current.revision + 1, leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(), ...(operation === 'dispatch' ? { status: 'dispatched' as const,
        phase: current.kind === 'integrate' ? 'integrating' : 'promoting', summary: current.kind === 'integrate' ? 'The exact Git integration intent is durable. An uncertain outcome requires observation of this operation.' : 'Release dispatch is durable. An uncertain outcome requires reconciliation.' } : {}), updatedAt: now() };
      await publish(sql, job); return { job };
    }, async (sql) => { await authority(sql, await getJob(sql, original.id), input); }));
  });

  app.post('/api/internal/delivery/jobs/:id/checkpoint', async (context) => {
    const input = await parse(context, DeliveryCheckpointSchema, 32_000_000);
    const original = await getJob(database, context.req.param('id'));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const current = await getJob(sql, original.id);
      const work = await authority(sql, current, input);
      if ((input.integrationReceipt || input.reconciliation === 'not-integrated') && current.kind !== 'integrate' && !current.sourceIntegrationJobId) return fail('INVALID_RECEIPT', 'A Git integration result cannot settle a build or staging operation.');
      if (input.integrationConflict) {
        const conflict = input.integrationConflict; assertScope(current.scope, conflict.scope);
        if (current.kind !== 'integrate' || current.status !== 'running' || input.status !== 'blocked' || input.failureCode !== 'STALE_HEAD' || conflict.repositoryId !== current.repositoryId || conflict.repositoryRevision !== current.repositoryRevision || conflict.candidateReceiptId !== current.engineeringCandidate?.id || conflict.expectedBase !== current.baseCommit || conflict.candidateCommit !== current.candidateCommit || conflict.sourceDigest !== current.candidate?.sourceDigest || digest(integrationConflictPayload(conflict)) !== conflict.digest || Date.parse(conflict.observedAt) > Date.now() + 15_000) return fail('INVALID_CONFLICT', 'Conflict evidence must name this exact pre-dispatch candidate and bounded repository observation.');
        await putEntity(sql, 'delivery-integration-conflict', { id: current.id, scope: current.scope, workItemId: current.workItemId, jobId: current.id, record: conflict }, true);
      }
      let job: DeliveryJob = { ...current, ...(input.integrationConflict ? { integrationConflict: input.integrationConflict } : {}), revision: current.revision + 1, status: input.status, summary: input.summary, ...(input.failureCode ? { failureCode: input.failureCode } : {}), ...(input.phase ? { phase: input.phase } : {}), updatedAt: now() };
      if (input.status !== 'succeeded') {
        if (current.status === 'dispatched' && input.status !== 'uncertain') return fail('RECONCILIATION_REQUIRED', 'A dispatched release cannot be declared safe to repeat without inspecting the target.');
        if (input.status === 'uncertain' && current.kind === 'build') return fail('INVALID_RESULT', 'A build has no release effect to reconcile.');
        if (current.kind === 'build' && work.status === 'running') {
          const workItem = transitionWorkItem(work, 'blocked', work.revision, now());
          job.resultWorkRevision = workItem.revision; await putEntity(sql, 'work', workItem);
        }
      } else if (current.kind === 'build') {
        if (!input.candidate || !input.output || !input.verification || input.receipt) return fail('VERIFICATION_REQUIRED', 'A successful build requires immutable source, actual output, and protected verification records.');
        const { candidate, output, verification } = input;
        const { environment } = bindings(current);
        for (const value of [candidate, output.record, verification]) assertScope(current.scope, value.scope);
        if (verification.profileVersion !== (environment.browserProfile ? 'browser-application-verifier@1' : 'static-campaign-verifier@1') || (verification.protectedLog !== undefined && digest(verification.protectedLog) !== verification.logDigest)) return fail('INTEGRITY_FAILURE', 'Protected verification must retain the configured profile identity and exact observed log.');
        if (candidate.repositoryId !== current.repositoryId || candidate.baseCommit !== current.baseCommit || candidate.candidateCommit !== current.candidateCommit || manifestDigest(candidate.files) !== candidate.sourceDigest || output.record.candidateId !== candidate.id || output.record.sourceDigest !== candidate.sourceDigest || manifestDigest(manifest(output.files)) !== output.record.artifactDigest || manifestDigest(output.record.files) !== output.record.artifactDigest || digest(output.log) !== output.record.logDigest || verification.buildId !== output.record.id || verification.candidateId !== candidate.id || verification.sourceDigest !== candidate.sourceDigest || verification.artifactDigest !== output.record.artifactDigest || verification.profileDigest !== current.verificationProfileDigest || verification.verifier.id !== environment.verifierActorId || !current.requirementVersions.every((version) => verification.checks.some((check) => check.requirementVersion === version && check.result === 'passed'))) return fail('INTEGRITY_FAILURE', 'Build output or protected evidence does not match this exact authorized candidate.');
        if (current.engineeringCandidate && (candidate.sourceDigest !== current.engineeringCandidate.sourceDigest || manifestDigest(candidate.files) !== manifestDigest(current.engineeringCandidate.files))) return fail('INTEGRITY_FAILURE', 'The built source differs from its confirmed engineering checkpoint.');
        const audience = (await artifactAudience(sql, current.scope, work)).filter((id) => !current.engineeringCandidate || current.engineeringCandidate.audience.includes(id));
        const contributors = [...new Map([...(current.engineeringCandidate?.contributors ?? []), current.requestedBy, work.assignee].map((actor) => [`${actor.kind}:${actor.id}`, actor])).values()];
        const artifact = await persistArtifact(ArtifactVersionSchema.parse({ id: randomUUID(), scope: work.scope, workItemId: work.id, revision: work.revision, sourceRevision: work.revision, digest: output.record.artifactDigest, body: JSON.stringify(output.record.files), ...(current.prerequisiteBinding ? { prerequisiteBinding: current.prerequisiteBinding } : {}), mediaType: 'application/vnd.coform.build-manifest+json', createdBy: current.requestedBy, contributors, ...(current.engineeringCandidate ? { attributionComplete: true } : {}), createdAt: now(), audience, durable: true }));
        const evidenceIds: string[] = [];
        for (const requirementVersion of current.requirementVersions) {
          const evidence = EvidenceSchema.parse({ id: randomUUID(), scope: work.scope, workItemId: work.id, artifactVersionId: artifact.id, artifactDigest: artifact.digest, requirementVersion, purpose: 'protected-delivery', environment: current.environmentId, evaluatorVersion: `${verification.profileVersion}:${verification.profileDigest}`, createdBy: verification.verifier, result: 'passed', summary: `Protected ${environment.browserProfile ? 'browser' : 'static'} check ${requirementVersion} passed for build ${output.record.id}. This evidence covers that declared check, not every statement in the selected requirements.`, createdAt: now() });
          await putEntity(sql, 'evidence', evidence, true); evidenceIds.push(evidence.id);
        }
        await putEntity(sql, 'artifact', artifact, true);
        for (const [kind, value] of [['delivery-candidate', candidate], ['delivery-build', output.record], ['delivery-verification', verification]] as const) await putEntity(sql, kind, { id: value.id, scope: current.scope, workItemId: work.id, jobId: current.id, record: value }, true);
        const workItem = WorkItemSchema.parse({ ...work, revision: work.revision + 1, status: 'verifying', customerAcceptance: 'pending', artifactVersionId: artifact.id, updatedAt: now() });
        await putEntity(sql, 'work', workItem);
        job = { ...job, candidate, output, verification, artifactVersionId: artifact.id, evidenceIds, resultWorkRevision: workItem.revision, phase: 'verified' };
      } else if (current.kind === 'integrate' || current.sourceIntegrationJobId) {
        if (input.receipt || input.reconciliation === 'not-promoted') return fail('INVALID_RECEIPT', 'A staging result cannot settle Git integration.');
        job = await integrations.checkpoint(sql, current, job, input);
      } else {
        const sourceReleaseId = current.kind === 'reconcile' ? current.sourceReleaseJobId! : current.id;
        if (current.kind === 'release' && current.status !== 'dispatched') return fail('DISPATCH_REQUIRED', 'Release completion requires the durable dispatch record.');
        if (current.kind === 'reconcile' && input.reconciliation === 'not-promoted') {
          if (input.receipt) return fail('INVALID_RECEIPT', 'A not-promoted reconciliation cannot include a successful receipt.');
          const previous = await getJob(sql, sourceReleaseId);
          await publish(sql, { ...previous, revision: previous.revision + 1, status: 'blocked', reconciliation: 'not-promoted', summary: 'Reconciliation confirmed that this release was not promoted. A new human decision may authorize a new operation.', updatedAt: now() });
          job.reconciliation = 'not-promoted';
        } else {
          const receipt = input.receipt;
          if (!receipt || !current.authorization || receipt.operationId !== current.operationId || receipt.authorizationId !== current.authorization.id || receipt.environmentId !== current.environmentId || receipt.environmentRevision !== current.environmentRevision || receipt.artifactDigest !== current.output?.record.artifactDigest || receipt.previousReleaseId !== current.expectedPreviousReleaseId) return fail('INVALID_RECEIPT', 'The receipt must describe this exact dispatched operation and verified bytes.');
          assertScope(current.scope, receipt.scope);
          const pointerId = activeId(current.scope, current.environmentId);
          const prior = await getEntity<ActiveRelease>(sql, 'delivery-active', pointerId, true);
          if (prior && prior.releaseId !== current.expectedPreviousReleaseId && prior.releaseId !== current.operationId) return fail('STALE_TARGET', 'A different release became active; reconcile the actual environment.');
          const retained = await getEntity<{ scope: Scope; workItemId: string; record: unknown }>(sql, 'delivery-receipt', sourceReleaseId);
          if (retained) {
            assertScope(current.scope, retained.scope);
            if (retained.workItemId !== current.workItemId || JSON.stringify(DeploymentReceiptSchema.parse(retained.record)) !== JSON.stringify(receipt)) return fail('INVALID_RECEIPT', 'Observation must preserve the exact previously recorded deployment receipt.');
          } else await putEntity(sql, 'delivery-receipt', { id: sourceReleaseId, scope: current.scope, workItemId: current.workItemId, record: receipt }, true);
          await putEntity(sql, 'delivery-active', { id: pointerId, scope: current.scope, environmentId: current.environmentId, releaseId: current.operationId!, jobId: sourceReleaseId, artifactDigest: receipt.artifactDigest });
          job.receipt = receipt; job.reconciliation = 'confirmed'; job.phase = 'confirmed';
          // A staging authorization approves promotion only. Customer acceptance
          // remains a separate explicit decision through the work review flow.
          if (current.kind === 'reconcile') {
            const previous = await getJob(sql, sourceReleaseId);
            await publish(sql, { ...previous, revision: previous.revision + 1, status: 'succeeded', receipt, reconciliation: 'confirmed', phase: 'confirmed', resultWorkRevision: job.resultWorkRevision ?? current.workRevision, summary: 'The actual staged files and pointer confirmed the prior release without repeating promotion.', updatedAt: now() });
          }
        }
      }
      if (input.status === 'succeeded') await budgets.stopped(sql, current, null);
      else await budgets.fence(sql, current);
      await publish(sql, job); return { job };
    }, async (sql) => { const current = await getJob(sql, original.id); await authority(sql, current, input, current.status === 'succeeded' || current.status === 'blocked' || current.status === 'uncertain'); }));
  });

  app.post('/api/delivery/jobs/:id/authorize-release', async (context) => {
    const original = await getJob(database, context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedWorkRevision: revision, environmentId: id, expectedEnvironmentRevision: revision, expectedPreviousReleaseId: id.nullable(), reason: z.string().trim().min(1).max(20_000) }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'Release authorization requires an explicit human decision.', 403);
      const build = await getJob(sql, original.id, actor, true);
      if (build.kind !== 'build' || build.status !== 'succeeded' || !build.candidate || !build.output || !build.verification || !build.artifactVersionId) return fail('VERIFICATION_REQUIRED', 'Release requires a completed protected verification job.');
      if (build.engineeringCandidate && (!build.integrationReceipt || build.integrationReceipt.candidateReceiptId !== build.engineeringCandidate.id ||
        build.integrationReceipt.candidateCommit !== build.candidateCommit || build.integrationReceipt.buildId !== build.output.record.id)) {
        return fail('INTEGRATION_REQUIRED', 'Confirm the separately authorized development integration before requesting staging promotion.');
      }
      const work = await currentInputs(sql, { ...build, requestedBy: actorRef(actor) });
      assertRevision(work.revision, input.expectedWorkRevision);
      if (work.revision !== build.resultWorkRevision || work.artifactVersionId !== build.artifactVersionId || work.status !== 'verifying') return fail('STALE_ACCEPTANCE', 'The work candidate changed after verification. Request current evidence and a new decision.');
      const { environment } = bindings(build);
      if (environment.id !== input.environmentId || environment.revision !== input.expectedEnvironmentRevision) return fail('STALE_TARGET', 'Release authority must bind the verified environment revision.');
      const prior = await getEntity<ActiveRelease>(sql, 'delivery-active', activeId(work.scope, environment.id), true);
      if ((prior?.releaseId ?? null) !== input.expectedPreviousReleaseId) return fail('STALE_TARGET', 'The staging environment changed since it was reviewed.');
      if ((await listEntities<DeliveryJob>(sql, 'delivery-job', work.scope.engagementId)).some((entry) => entry.environmentId === environment.id && entry.kind !== 'build' && (active.has(entry.status) || (entry.kind === 'release' && entry.status === 'uncertain')))) return fail('RECONCILIATION_REQUIRED', 'Resolve the existing staging operation before authorizing another release.');
      const authorization = ReleaseAuthorizationSchema.parse({ id: randomUUID(), scope: work.scope, actor: actorRef(actor), candidateId: build.candidate.id, repositoryId: build.repositoryId, baseCommit: build.baseCommit, candidateCommit: build.candidateCommit, sourceDigest: build.candidate.sourceDigest, artifactDigest: build.output.record.artifactDigest, verificationId: build.verification.id, verificationProfileVersion: build.verification.profileVersion, verificationProfileDigest: build.verification.profileDigest, environmentId: environment.id, environmentRevision: environment.revision, requirementVersions: build.requirementVersions, planRevision: build.planRevision, policyVersion: build.policyVersion, businessBinding: build.businessBinding, ...(build.prerequisiteBinding ? { prerequisiteBinding: build.prerequisiteBinding } : {}), workItemId: work.id, reviewedWorkRevision: work.revision, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() });
      assertReleaseEligible({ candidate: build.candidate, build: build.output.record, verification: build.verification, authorization, environment: { ...environment, rootPath: '' }, now: now() });
      const jobId = randomUUID();
      const job = DeliveryJobSchema.parse({ ...build, id: jobId, revision: 1, kind: 'release', status: 'queued', phase: 'awaiting-supervisor', summary: 'Human authorization recorded for the exact verified candidate and staging target.', workRevision: work.revision, resultWorkRevision: undefined, requestedBy: actorRef(actor), grantId: randomUUID(), fencingGeneration: 1, workerId: undefined, leaseExpiresAt: undefined, budgetReservationId: undefined, attemptId: undefined, executionDeadlineAt: undefined, sourceBuildJobId: build.id, operationId: jobId, expectedPreviousReleaseId: input.expectedPreviousReleaseId, authorization, createdAt: now(), updatedAt: now() });
      const reservation = await budgets.admit(sql, { scope: job.scope, workItemId: job.workItemId, executionId: job.id, executionKind: 'delivery-release', fencingGeneration: job.fencingGeneration });
      job.budgetReservationId = reservation.id; job.attemptId = reservation.attemptId;
      await putEntity(sql, 'delivery-authorization', { id: authorization.id, scope: work.scope, workItemId: work.id, record: authorization, reason: input.reason, requirementsArtifactId: build.requirementsArtifactId, requirementsDigest: build.requirementsDigest }, true);
      await grantFor(sql, job); await publish(sql, job); return { job, authorization };
    }, async (sql) => { await getJob(sql, original.id, context.get('actor'), true); }), 201);
  });

  app.post('/api/delivery/jobs/:id/reconcile', async (context) => {
    const original = await getJob(database, context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revision }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      const previous = await getJob(sql, original.id, actor, true); assertRevision(previous.revision, input.expectedRevision);
      if (previous.kind !== 'release' || previous.status !== 'uncertain') return fail('NOT_UNCERTAIN', 'Only an uncertain dispatched release needs reconciliation.');
      const work = await currentInputs(sql, { ...previous, kind: 'reconcile', requestedBy: actorRef(actor) });
      if ((await listEntities<DeliveryJob>(sql, 'delivery-job', previous.scope.engagementId)).some((entry) => entry.sourceReleaseJobId === previous.id && active.has(entry.status))) return fail('DELIVERY_ACTIVE', 'This release already has active reconciliation.');
      const job = DeliveryJobSchema.parse({ ...previous, id: randomUUID(), revision: 1, kind: 'reconcile', status: 'queued', phase: 'reconciling', summary: 'Inspect the actual staged pointer and files; do not repeat promotion.', requestedBy: actorRef(actor), workRevision: work.revision, resultWorkRevision: undefined, grantId: randomUUID(), fencingGeneration: 1, workerId: undefined, leaseExpiresAt: undefined, budgetReservationId: undefined, attemptId: undefined, executionDeadlineAt: undefined, sourceReleaseJobId: previous.id, createdAt: now(), updatedAt: now() });
      const reservation = await budgets.admit(sql, { scope: job.scope, workItemId: job.workItemId, executionId: job.id, executionKind: 'delivery-reconcile', fencingGeneration: job.fencingGeneration });
      job.budgetReservationId = reservation.id; job.attemptId = reservation.attemptId;
      await grantFor(sql, job); await publish(sql, job); return { job };
    }, async (sql) => { await getJob(sql, original.id, context.get('actor'), true); }), 201);
  });

  async function previewAuthority(sql: SqlConnection, ticket: PreviewTicket): Promise<DeliveryJob> {
    if (Date.parse(ticket.expiresAt) <= Date.now()) return fail('PREVIEW_EXPIRED', 'The staging preview ticket expired.', 401);
    const job = await getJob(sql, ticket.jobId, ticket.requestedBy);
    if (job.prerequisiteBinding) {
      await prerequisites.container(sql, job.scope, job.workItemId, ticket.requestedBy);
      await prerequisites.retained(sql, job.scope, job.prerequisiteBinding, ticket.requestedBy);
    } else {
      const work = await entity<WorkItem>(sql, 'work', job.workItemId, ticket.requestedBy);
      await authorizedInputs(sql, work);
    }
    const pointer = await getEntity<ActiveRelease>(sql, 'delivery-active', activeId(ticket.scope, ticket.environmentId));
    if (job.kind !== 'release' || job.status !== 'succeeded' || !job.receipt || pointer?.jobId !== job.id || pointer.releaseId !== ticket.operationId || job.environmentId !== ticket.environmentId || pointer.artifactDigest !== job.receipt.artifactDigest) return fail('PREVIEW_STALE', 'This preview no longer points to the active confirmed release.');
    return job;
  }
  app.post('/api/delivery/jobs/:id/preview', async (context) => {
    const original = await getJob(database, context.req.param('id'), context.get('actor'));
    await parse(context, z.strictObject({}));
    return context.json(await command(context, original.scope, {}, async (sql, actor) => {
      if (!configuration.previewOrigin) return fail('PREVIEW_NOT_CONFIGURED', 'The isolated staging preview host is not configured.', 503);
      const token = randomBytes(32).toString('base64url');
      const ticket: PreviewTicket = { id: digest(token), scope: original.scope, requestedBy: actorRef(actor), jobId: original.id, environmentId: original.environmentId, operationId: original.operationId!, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
      await previewAuthority(sql, ticket); await putEntity(sql, 'delivery-preview-ticket', ticket, true);
      return { url: `${new URL(configuration.previewOrigin).origin}/open/${encodeURIComponent(ticket.environmentId)}/${encodeURIComponent(ticket.operationId)}/${token}`, expiresAt: ticket.expiresAt };
    }, async (sql) => { await getJob(sql, original.id, context.get('actor')); }));
  });
  app.get('/api/internal/delivery/preview/authority', async (context) => {
    const token = z.string().min(32).max(200).parse(context.req.query('ticket'));
    const ticket = await getEntity<PreviewTicket>(database, 'delivery-preview-ticket', digest(token));
    if (!ticket || ticket.environmentId !== context.req.query('environmentId') || ticket.operationId !== context.req.query('operationId')) return fail('PREVIEW_DENIED', 'The preview ticket does not authorize this staging operation.', 403);
    const job = await previewAuthority(database, ticket);
    return context.json({ environmentId: ticket.environmentId, operationId: ticket.operationId, artifactDigest: job.receipt!.artifactDigest });
  });

  return {
    async fenceWork(sql: SqlConnection, work: WorkItem, reason: string) {
      for (const job of await listEntities<DeliveryJob>(sql, 'delivery-job', work.scope.engagementId)) if (job.workItemId === work.id && active.has(job.status)) await stopJob(sql, job, reason, 'WORK_CHANGED');
    },
  };
}
