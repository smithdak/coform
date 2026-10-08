import { randomUUID } from 'node:crypto';
import { registerEngineeringBaseRoutes } from './engineering-base.js';
import { SourceIngestionError } from './github-source.js';
import { assertInternalTeamAccess } from './client-visibility.js';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  ArtifactVersionSchema, ContextBundleSchema, EngineeringAdmissionRejectionSchema, EngineeringAttemptSchema, EngineeringBrokerActionSchema,
  EngineeringBrokerRequestSchema, EngineeringConfigurationSchema, EngineeringFileSchema, EngineeringJobSchema,
  EngineeringOpaqueRefSchema, EngineeringObservationSchema, EngineeringProviderUsageSchema, EngineeringSpecSchema, ExecutionGrantSchema, WorkspaceCheckpointSchema,
  WorkItemSchema, RepositoryCandidateReceiptSchema, engineeringSpecPayload,
  type AcceptedRequirementRecords, type Actor, type ActorRef, type ArtifactVersion, type BusinessBinding, type ContextBundle, type EngineeringAttempt,
  type EngineeringConfiguration, type EngineeringJob, type EngineeringObservation, type EngineeringSpec, type ExecutionGrant,
  type Membership, type MessageRevision, type Scope, type WorkItem, type WorkspaceCheckpoint,
} from '@coform/contracts';
import {
  assertEngineeringAttemptAuthority, assertEngineeringCheckpoint, assertEngineeringEligibility, assertEngineeringCandidateReceipt, assertGrant,
  assertRevision, assertScope, DomainError, engineeringDigest,
  type EngineeringAuthorityInput, type EngineeringEligibilityInput, type EngineeringSourceAuthority,
} from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import { CandidatePublicationIntentSchema, engineeringCandidateRefId, type CandidatePublicationIntent, type EngineeringBaseProof } from '@coform/delivery';
import type { SubscriptionPolicy } from './subscription.js';
import type { ExecutionBudgets } from './budgets.js';
import { RequirementApiError } from './requirements.js';
import { contextDigestMatches } from './context.js';
import { DependencyPlanApiError, type Prerequisites } from './dependency-plans.js';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
type Services = {
  database: Database; budgets: ExecutionBudgets; subscription: SubscriptionPolicy; prerequisites: Prerequisites;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean): Promise<T>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  authorizedInputs(sql: SqlConnection, work: WorkItem): Promise<ArtifactVersion[]>;
  artifactAudience(sql: SqlConnection, scope: Scope, work?: WorkItem): Promise<string[]>;
  persistArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  acceptedRequirements(sql: SqlConnection, work: WorkItem): Promise<AcceptedRequirementRecords[]>;
  assertBusinessBinding(sql: SqlConnection, scope: Scope, binding: BusinessBinding, actor: ActorRef): Promise<void>;
  contextForRun(sql: SqlConnection, run: { id: string; actor: ActorRef }, work: WorkItem): Promise<ContextBundle>;
};
export class EngineeringApiError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 503, readonly code: string, message: string) { super(message); }
}
const fail = (code: string, message: string, status: 400 | 403 | 404 | 409 | 503 = 409): never => { throw new EngineeringApiError(status, code, message); };
const now = () => new Date().toISOString();
const active = (job: EngineeringJob) => job.status === 'queued' || job.status === 'running';
const fenceSchema = z.strictObject({ workerId: EngineeringOpaqueRefSchema, fencingGeneration: z.number().int().positive() });
type Fence = z.infer<typeof fenceSchema>;
const denied = (error: unknown) => error instanceof DomainError || error instanceof EngineeringApiError || error instanceof DependencyPlanApiError && error.status !== 503 || error instanceof RequirementApiError && error.status !== 503 || error instanceof Error && 'status' in error && [401, 403, 404].includes(Number(error.status));

export function registerEngineeringRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services, rawConfiguration?: EngineeringConfiguration) {
  const { database, budgets, subscription, entity, command, parse, authorizedInputs, artifactAudience, persistArtifact, contextForRun, acceptedRequirements, prerequisites } = services;
  const configuration = EngineeringConfigurationSchema.parse(rawConfiguration ?? { repositories: [], runtimes: [], conformance: [] });
  for (const entries of [configuration.repositories, configuration.runtimes, configuration.conformance.map((entry) => entry.record)]) {
    if (new Set(entries.map((entry) => entry.id)).size !== entries.length) throw new Error('Engineering configuration identifiers must be unique.');
  }
  const bases = registerEngineeringBaseRoutes(app, { ...services, fail }, configuration.repositories);
  function bindings(scope: Scope, repositoryId: string, runtimeId: string) {
    const repository = configuration.repositories.find((entry) => entry.id === repositoryId);
    const runtime = configuration.runtimes.find((entry) => entry.id === runtimeId);
    const conformance = configuration.conformance.find((entry) => entry.record.id === runtime?.conformanceId);
    if (!repository || !runtime || !conformance) return fail('ENGINEERING_NOT_CONFIGURED', 'The operator must register the scoped repository, runtime, and conformance evidence.', 503);
    for (const record of [repository, runtime, conformance.record]) {
      try { assertScope(scope, record.scope); } catch { return fail('SCOPE_MISMATCH', 'The engineering binding belongs to another client or engagement.', 403); }
    }
    if (runtime.mode === 'native') return fail('NATIVE_UNAVAILABLE', 'Native account execution is unavailable in this installation profile.', 503);
    return { repository, runtime, conformance: conformance.record, conformanceEvidence: conformance.evidence };
  }
  async function getJob(sql: SqlConnection, id: string, actor?: ActorRef): Promise<EngineeringJob> {
    const value = actor ? await entity<EngineeringJob>(sql, 'engineering-job', id, actor) : await getEntity(sql, 'engineering-job', id, true);
    if (!value) return fail('NOT_FOUND', 'The engineering job was not found.', 404);
    return EngineeringJobSchema.parse(value);
  }
  async function publish(sql: SqlConnection, job: EngineeringJob) {
    await putEntity(sql, 'engineering-job', EngineeringJobSchema.parse(job));
    await appendEvent(sql, { type: 'engineering.updated', scope: job.scope, aggregateId: job.id, payload: { jobId: job.id, workItemId: job.workItemId, status: job.status } });
  }
  async function currentInputs(sql: SqlConnection, job: EngineeringJob, observation = false) {
    const currentWork = observation && job.prerequisiteBinding
      ? await prerequisites.container(sql, job.scope, job.workItemId, job.requestedBy)
      : await entity<WorkItem>(sql, 'work', job.workItemId, job.requestedBy, true, true);
    if (observation) {
      if (job.prerequisiteBinding) await prerequisites.retained(sql, job.scope, job.prerequisiteBinding, job.requestedBy);
    } else await prerequisites.current(sql, currentWork, job.prerequisiteBinding, job.requestedBy);
    const requirements = await entity<ArtifactVersion>(sql, 'artifact', job.requirementsArtifactId, job.requestedBy);
    if ((!observation && !currentWork.inputArtifactIds?.includes(requirements.id)) || requirements.digest !== job.requirementsDigest) return fail('STALE_REQUIREMENTS', 'The accepted requirements binding changed.');
    if (job.artifactVersionId) {
      const artifact = await entity<ArtifactVersion>(sql, 'artifact', job.artifactVersionId, job.requestedBy);
      if (!prerequisites.same(artifact.prerequisiteBinding, job.prerequisiteBinding)) return fail('STALE_PREREQUISITES', 'The engineering artifact differs from its original prerequisite proof.');
    }
    const artifacts = observation ? [] : await authorizedInputs(sql, currentWork);
    const configured = bindings(job.scope, job.repositoryId, job.runtimeId);
    if ((job.mode ?? 'fixture') !== configured.runtime.mode || JSON.stringify(job.provider) !== JSON.stringify(configured.runtime.provider)) return fail('STALE_CONFIGURATION', 'The pinned engineering execution mode or provider settings changed.');
    const spec = EngineeringSpecSchema.parse(await getEntity(sql, 'engineering-spec', job.specId));
    if (job.subscription) {
      const owner = { kind: 'human', id: job.subscription.connection.ownerId } as const;
      await entity(sql, 'work', job.workItemId, owner);
      const retained = ContextBundleSchema.parse(await getEntity(sql, 'context-bundle', spec.contextBundleId));
      for (const source of [...retained.sources, ...retained.omissions]) await entity(sql, source.kind, source.id, owner);
      await subscription.authorize(sql, job, spec.work.assignee, 'engineering');
    }
    if (!prerequisites.same(spec.work.prerequisiteBinding, job.prerequisiteBinding)) return fail('STALE_PREREQUISITES', 'The engineering job differs from its immutable prerequisite proof.');
    if (observation) {
      const bundle = ContextBundleSchema.parse(await getEntity(sql, 'context-bundle', spec.contextBundleId));
      if (job.businessBinding) await services.assertBusinessBinding(sql, job.scope, job.businessBinding, job.requestedBy);
      if (await engineeringDigest(engineeringSpecPayload(spec)) !== spec.digest || !contextDigestMatches(bundle) || bundle.digest !== spec.contextBundleDigest) return fail('CONTEXT_INTEGRITY_FAILURE', 'Restore the original immutable engineering context before observation.', 503);
      for (const source of [...bundle.sources, ...bundle.omissions]) await entity(sql, source.kind, source.id, job.requestedBy);
    }
    assertScope(job.scope, currentWork.scope);
    if (configured.repository.revision !== spec.repositoryRevision || configured.runtime.revision !== spec.runtimeRevision) return fail('STALE_CONFIGURATION', 'The pinned engineering configuration changed.');
    const baseProof = await bases.proof(sql, configured.repository, spec.baseCommit, spec.baseAdoption, job.requestedBy);
    if (!observation) for (const actor of [currentWork.accountableOwner, currentWork.assignee]) await bases.proof(sql, configured.repository, spec.baseCommit, spec.baseAdoption, actor);
    return { currentWork, artifacts, spec, ...configured, repository: { ...configured.repository, baseCommit: spec.baseCommit }, baseProof };
  }
  async function load(sql: SqlConnection, job: EngineeringJob, fence?: Fence): Promise<EngineeringEligibilityInput & { baseProof: EngineeringBaseProof }> {
    const loaded = await currentInputs(sql, job);
    assertRevision(loaded.currentWork.revision, job.workRevision);
    if (!active(job)) return fail('STALE_FENCE', 'This engineering attempt has stopped.');
    if (fence && (job.fencingGeneration !== fence.fencingGeneration || job.workerId && job.workerId !== fence.workerId)) return fail('STALE_FENCE', 'Another worker owns this engineering attempt.');
    if (job.status === 'running' && (!job.leaseExpiresAt || Date.parse(job.leaseExpiresAt) <= Date.now())) return fail('STALE_FENCE', 'The engineering worker lease expired.');
    const reservation = await budgets.authorize(sql, job, fence?.workerId ?? job.workerId, job.status === 'queued');
    const grant = ExecutionGrantSchema.parse(await getEntity(sql, 'engineering-grant', job.grantId));
    const contextBundle = ContextBundleSchema.parse(await getEntity(sql, 'context-bundle', loaded.spec.contextBundleId));
    const sources: EngineeringSourceAuthority[] = loaded.artifacts.map((artifact) => ({ kind: 'artifact', id: artifact.id, revision: artifact.sourceRevision, digest: artifact.digest, scope: artifact.scope, audience: artifact.audience }));
    if (loaded.currentWork.origin) {
      const origin = loaded.currentWork.origin;
      // authorizedInputs checked the current channel for both accountable owner and agent.
      const message = await getEntity<MessageRevision>(sql, 'message-revision', `${origin.messageId}:${origin.messageRevision}`);
      if (!message || message.channelId !== origin.channelId || message.threadId !== origin.threadId) return fail('SOURCE_MISSING', 'The pinned message revision is unavailable.');
      sources.push({ kind: 'message', id: origin.messageId, revision: message.revision, digest: await engineeringDigest(message.body), scope: message.scope, audience: await artifactAudience(sql, job.scope, loaded.currentWork) });
    }
    const input: EngineeringEligibilityInput & { baseProof: EngineeringBaseProof } = { ...loaded, contextBundle, sources, acceptedRequirements: await acceptedRequirements(sql, loaded.currentWork), memberships: await listEntities<Membership>(sql, 'membership', job.scope.engagementId), dependencies: await listEntities<WorkItem>(sql, 'work', job.scope.engagementId), grant, reservation, budget: (await budgets.projection(sql, job.scope)).budget, now: now() };
    await assertEngineeringEligibility(input);
    return input;
  }
  async function currentAttempt(sql: SqlConnection, job: EngineeringJob, fence: Fence) {
    if (job.status !== 'running' || !job.workerId || job.workerId !== fence.workerId || job.fencingGeneration !== fence.fencingGeneration) return fail('STALE_FENCE', 'The engineering attempt has no current worker authority.');
    const authority = await load(sql, job, fence);
    const attempt = EngineeringAttemptSchema.parse(await getEntity(sql, 'engineering-attempt', job.attemptId));
    return { ...authority, attempt };
  }
  async function terminalReceipt(sql: SqlConnection, job: EngineeringJob, fence: Fence) {
    const loaded = await currentInputs(sql, job);
    assertRevision(loaded.currentWork.revision, job.resultWorkRevision ?? job.workRevision);
    if (job.workerId !== fence.workerId || job.fencingGeneration !== fence.fencingGeneration) return fail('STALE_FENCE', 'This receipt belongs to another attempt.');
    await budgets.receipt(sql, job, fence.workerId);
  }
  async function stop(sql: SqlConnection, job: EngineeringJob, summary: string) {
    if (!active(job)) return;
    await budgets.fence(sql, job);
    const grant = ExecutionGrantSchema.parse(await getEntity(sql, 'engineering-grant', job.grantId));
    await putEntity(sql, 'engineering-grant', { ...grant, revokedAt: now(), revocationGeneration: grant.revocationGeneration + 1 });
    const attempt = await getEntity<EngineeringAttempt>(sql, 'engineering-attempt', job.attemptId);
    if (attempt) await putEntity(sql, 'engineering-attempt', { ...attempt, status: 'uncertain' });
    const changed: EngineeringJob = { ...job, revision: job.revision + 1, status: 'blocked', summary, fencingGeneration: job.fencingGeneration + 1, updatedAt: now() };
    const work = await getEntity<WorkItem>(sql, 'work', job.workItemId, true);
    if (work?.revision === job.workRevision && work.status === 'running') {
      const blocked = WorkItemSchema.parse({ ...work, revision: work.revision + 1, status: 'blocked', updatedAt: now() });
      await putEntity(sql, 'work', blocked); changed.resultWorkRevision = blocked.revision;
      await appendEvent(sql, { type: 'work.updated', scope: blocked.scope, aggregateId: blocked.id, payload: { workItem: blocked } });
    }
    await publish(sql, changed);
  }
  async function reconcileExpired() {
    const unavailable = new Set<string>();
    await budgets.reapAll();
    for (const original of (await listEntities<EngineeringJob>(database, 'engineering-job')).filter(active)) await database.transaction(async (sql) => {
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [original.scope.engagementId]);
      const job = await getJob(sql, original.id);
      if (!active(job)) return;
      try { await load(sql, job); }
      catch (error) { if (error instanceof SourceIngestionError && [429, 503].includes(error.status)) { unavailable.add(job.id); return; } if (!denied(error)) throw error; await stop(sql, job, 'Engineering authority expired or changed. The prior attempt cannot execute again.'); }
    });
    return unavailable;
  }
  app.get('/api/engagements/:id/engineering', async (context) => {
    const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), context.get('actor'));
    await assertInternalTeamAccess(database, context.get('actor'), engagement.scope);
    const scoped = (value: { scope: Scope }) => { try { assertScope(engagement.scope, value.scope); return true; } catch { return false; } };
    const jobs: EngineeringJob[] = [];
    for (const job of await listEntities<EngineeringJob>(database, 'engineering-job', engagement.scope.engagementId)) {
      try { jobs.push(await getJob(database, job.id, context.get('actor'))); } catch (error) { if (!(error instanceof SourceIngestionError) && !denied(error)) throw error; }
    }
    const repositories = [];
    for (const repository of configuration.repositories.filter(scoped)) {
      try { const selected = await bases.current(database, repository, context.get('actor')); repositories.push({ ...selected.repository, ...(selected.baseAdoption ? { baseAdoption: selected.baseAdoption } : {}) }); }
      catch (error) { if (!(error instanceof SourceIngestionError) && !denied(error)) throw error; }
    }
    return context.json({ repositories, runtimes: configuration.runtimes.filter(scoped), jobs });
  });
  app.get('/api/engineering/jobs/:id/context', async (context) => {
    const actor = context.get('actor');
    const job = await getJob(database, context.req.param('id'), actor);
    const spec = EngineeringSpecSchema.parse(await getEntity(database, 'engineering-spec', job.specId));
    const contextBundle = ContextBundleSchema.parse(await getEntity(database, 'context-bundle', spec.contextBundleId));
    for (const record of [spec, contextBundle]) assertScope(job.scope, record.scope);
    if (spec.work.id !== job.workItemId || spec.work.revision !== job.workRevision || await engineeringDigest(engineeringSpecPayload(spec)) !== spec.digest || !contextDigestMatches(contextBundle) || contextBundle.digest !== spec.contextBundleDigest || contextBundle.workItemId !== job.workItemId || contextBundle.workRevision !== job.workRevision || contextBundle.runId !== job.id) return fail('CONTEXT_INTEGRITY_FAILURE', 'The recorded engineering specification or context failed its immutable binding check.', 503);
    for (const source of [...contextBundle.sources, ...contextBundle.omissions]) await entity(database, source.kind, source.id, actor);
    return context.json({ spec, contextBundle });
  });
  app.get('/api/engineering/jobs/:id', async (context) => context.json({ job: await getJob(database, context.req.param('id'), context.get('actor')) }));
  app.get('/api/engineering/candidates/:id', async (context) => context.json({ candidate: await entity(database, 'engineering-candidate', context.req.param('id'), context.get('actor')) }));
  app.post('/api/work-items/:id/engineering', async (context) => {
    const original = await entity<WorkItem>(database, 'work', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: z.number().int().positive(), expectedPrerequisiteBindingDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(), repositoryId: EngineeringOpaqueRefSchema, repositoryRevision: z.number().int().positive(), baseCommit: EngineeringSpecSchema.shape.baseCommit, pathPolicyVersion: z.string().min(1).max(128), runtimeId: EngineeringOpaqueRefSchema, runtimeRevision: z.number().int().positive(), requirementsArtifactId: z.string().min(1).max(128) }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must choose the accepted inputs and engineering profile.', 403);
      const work = await entity<WorkItem>(sql, 'work', original.id, actor, true, true);
      assertRevision(work.revision, input.expectedRevision);
      if (work.executionKind !== 'engineering' || work.assignee.kind !== 'agent' || !['proposed', 'ready', 'blocked', 'rework'].includes(work.status)) return fail('NOT_EXECUTABLE', 'Engineering work must explicitly select its agent and be available for admission.');
      const registered = bindings(work.scope, input.repositoryId, input.runtimeId);
      const selectedBase = await bases.current(sql, registered.repository, actor);
      const configured = { ...registered, repository: selectedBase.repository };
      if (configured.repository.revision !== input.repositoryRevision || configured.repository.baseCommit !== input.baseCommit || configured.repository.pathPolicy.version !== input.pathPolicyVersion || configured.runtime.revision !== input.runtimeRevision) return fail('STALE_CONFIGURATION', 'Select the exact current repository base, path policy, and runtime revision.');
      for (const kind of ['run', 'delivery-job', 'engineering-job']) {
        const existing = await listEntities<{ workItemId: string; status: string }>(sql, kind, work.scope.engagementId);
        if (kind === 'engineering-job' && (existing as EngineeringJob[]).some((record) => record.workItemId === work.id && record.candidateOperationId && !record.candidateOutcome)) return fail('CANDIDATE_PENDING', 'The original repository publication must be reconciled before retrying.');
        if (existing.some((record) => record.workItemId === work.id && ['queued', 'running', 'dispatched', 'uncertain'].includes(record.status))) return fail('RUN_ACTIVE', 'Resolve the existing execution before starting engineering work.');
      }
      const requirements = await entity<ArtifactVersion>(sql, 'artifact', input.requirementsArtifactId, actor);
      assertScope(work.scope, requirements.scope);
      if ((work.dependencyPlanBinding || work.dependencyIds.length) && !work.inputArtifactIds?.includes(requirements.id)) return fail('PLANNED_INPUT_REQUIRED', 'Select the accepted requirements input when creating work, before reviewing its dependency plan.');
      const prerequisiteBinding = await prerequisites.capture(sql, work, actor, input.expectedPrerequisiteBindingDigest);
      const currentWork = WorkItemSchema.parse({ ...work, revision: work.revision + 1, status: 'running', customerAcceptance: 'pending', inputArtifactIds: [...new Set([...(work.inputArtifactIds ?? []), requirements.id])], ...(prerequisiteBinding ? { prerequisiteBinding } : {}), updatedAt: now() });
      await putEntity(sql, 'work', currentWork);
      await entity(sql, 'work', work.id, actor, true);
      const artifacts = await authorizedInputs(sql, currentWork);
      const id = randomUUID(); const workspaceId = randomUUID(); const grantId = randomUUID();
      const prior = await listEntities<EngineeringJob>(sql, 'engineering-job', work.scope.engagementId);
      const fencingGeneration = Math.max(0, ...prior.filter((job) => job.workItemId === work.id).map((job) => job.fencingGeneration)) + 1;
      const subscriptionProvider = configured.runtime.provider && 'authentication' in configured.runtime.provider && configured.runtime.provider.authentication === 'chatgpt-plan';
      const subscriptionBinding = subscriptionProvider ? await subscription.binding(sql, work.scope, work.assignee, 'engineering') : undefined;
      if (subscriptionProvider && (!subscriptionBinding || subscriptionBinding.model !== configured.runtime.provider?.model)) return fail('SUBSCRIPTION_CONSENT_REQUIRED', 'Select the owner-consented subscription account and exact model for this engineering runtime.', 403);
      if (subscriptionProvider && configured.runtime.provider && 'connection' in configured.runtime.provider && JSON.stringify(configured.runtime.provider.connection) !== JSON.stringify(subscriptionBinding?.connection)) return fail('SUBSCRIPTION_CONSENT_REQUIRED', 'The engineering conformance and owner consent must identify the same account connection.', 403);
      if (subscriptionBinding) { await entity(sql, 'work', work.id, { kind: 'human', id: subscriptionBinding.connection.ownerId }); await subscription.admit(sql, { id, scope: work.scope, subscription: subscriptionBinding }, work.assignee, 'engineering'); }
      const reservation = await budgets.admit(sql, { scope: work.scope, workItemId: work.id, executionId: id, executionKind: 'engineering', fencingGeneration, ...(subscriptionBinding ? { subscription: subscriptionBinding } : {}), ...(configured.runtime.provider && 'reservationMinor' in configured.runtime.provider ? { providerReservationMinor: configured.runtime.provider.reservationMinor } : {}) });
      const grant = ExecutionGrantSchema.parse({ id: grantId, scope: work.scope, actor: work.assignee, issuedBy: work.accountableOwner, operations: ['repository.readFiles', 'workspace.applyChanges', 'workspace.checkpoint'], targetIds: [configured.repository.id, workspaceId], environments: ['development'], maxCostMinor: reservation.costMinor, maxRuntimeSeconds: reservation.runtimeSeconds, expiresAt: new Date(Date.now() + 600_000).toISOString(), revocationGeneration: fencingGeneration, delegationDepth: 0, maxDelegationDepth: 0 });
      const bundle = await contextForRun(sql, { id, actor: work.assignee }, currentWork);
      let spec = EngineeringSpecSchema.parse({ id: randomUUID(), scope: work.scope, work: { id: work.id, revision: currentWork.revision, scope: work.scope, accountableOwner: work.accountableOwner, assignee: work.assignee, ...(work.origin ? { origin: work.origin } : {}), objective: work.objective, capabilityVersion: configured.runtime.profileVersion, inputArtifactDigests: artifacts.map((artifact) => artifact.digest), dependencyIds: work.dependencyIds, acceptanceRequirementVersions: work.acceptanceRequirementVersions, businessBinding: work.businessBinding, ...(work.dependencyPlanBinding ? { dependencyPlanBinding: work.dependencyPlanBinding } : {}), ...(prerequisiteBinding ? { prerequisiteBinding } : {}), planRevision: work.planRevision, policyVersion: work.policyVersion, executionGrantId: grantId, budgetReservationId: reservation.id }, contextBundleId: bundle.id, contextBundleDigest: bundle.digest, repositoryId: configured.repository.id, repositoryRevision: configured.repository.revision, baseCommit: configured.repository.baseCommit, ...(selectedBase.baseAdoption ? { baseAdoption: selectedBase.baseAdoption } : {}), pathPolicy: configured.repository.pathPolicy, runtimeId: configured.runtime.id, runtimeRevision: configured.runtime.revision, requiredCapabilities: configured.runtime.capabilities, outputAudience: await artifactAudience(sql, work.scope, currentWork), digest: '0'.repeat(64) });
      spec = { ...spec, digest: await engineeringDigest(engineeringSpecPayload(spec)) };
      const job = EngineeringJobSchema.parse({ ...(subscriptionBinding ? { subscription: subscriptionBinding } : {}), id, scope: work.scope, revision: 1, workItemId: work.id, workRevision: currentWork.revision, requestedBy: { id: actor.id, kind: actor.kind }, specId: spec.id, businessBinding: work.businessBinding, ...(prerequisiteBinding ? { prerequisiteBinding } : {}), runtimeId: spec.runtimeId, repositoryId: spec.repositoryId, mode: configured.runtime.mode, ...(configured.runtime.provider ? { provider: configured.runtime.provider } : {}), requirementsArtifactId: requirements.id, requirementsDigest: requirements.digest, status: 'queued', summary: subscriptionBinding ? 'Reserved for the owner-consented ChatGPT plan and bounded file tools. Plan allowance and monetary usage remain unmeasured.' : configured.runtime.mode === 'provider' ? 'Reserved for the configured provider and bounded file tools; provider cost remains held until reconciled.' : 'Reserved for the deterministic engineering fixture; no native account invocation is authorized.', budgetReservationId: reservation.id, attemptId: reservation.attemptId, grantId, workspaceId, fencingGeneration, createdAt: now(), updatedAt: now() });
      await putEntity(sql, 'engineering-grant', grant, true); await putEntity(sql, 'context-bundle', bundle, true); await putEntity(sql, 'engineering-spec', spec, true);
      await load(sql, job);
      await publish(sql, job);
      await appendEvent(sql, { type: 'work.updated', scope: work.scope, aggregateId: work.id, payload: { workItem: currentWork } });
      return { job, workItem: currentWork };
    }, async (sql) => { await entity(sql, 'artifact', input.requirementsArtifactId, context.get('actor')); }), 201);
  });
  app.get('/api/internal/engineering/jobs', async (context) => {
    const unavailable = await reconcileExpired();
    const status = z.enum(['queued', 'running', 'blocked']).parse(context.req.query('status') ?? 'queued');
    return context.json({ jobs: (await listEntities<EngineeringJob>(database, 'engineering-job')).filter((job) => !unavailable.has(job.id) && job.status === status && (status !== 'blocked' || job.candidateOperationId && !job.candidateOutcome && job.executionDeadlineAt && Date.parse(job.executionDeadlineAt) <= Date.now())) });
  });
  app.post('/api/internal/engineering/jobs/:id/dispatch', async (context) => {
    const original = await getJob(database, context.req.param('id')); const input = await parse(context, fenceSchema);
    try { return context.json(await command(context, original.scope, input, async (sql) => {
      let job = await getJob(sql, original.id); const authority = await load(sql, job, input);
      if (job.status === 'running') return { job, attempt: EngineeringAttemptSchema.parse(await getEntity(sql, 'engineering-attempt', job.attemptId)), reservation: authority.reservation };
      const reservation = await budgets.dispatch(sql, job, input.workerId);
      job = EngineeringJobSchema.parse({ ...job, status: 'running', revision: job.revision + 1, workerId: input.workerId, executionDeadlineAt: reservation.deadlineAt, leaseExpiresAt: new Date(Math.min(Date.now() + 60_000, Date.parse(reservation.deadlineAt!))).toISOString(), updatedAt: now() });
      const { spec, runtime, conformance, grant } = authority;
      const attempt = EngineeringAttemptSchema.parse({ ...(job.subscription ? { subscription: job.subscription } : {}), id: job.attemptId, scope: job.scope, specId: spec.id, specDigest: spec.digest, workItemId: job.workItemId, workRevision: job.workRevision, runId: job.id, attemptId: job.attemptId, actor: spec.work.assignee, runtimeId: runtime.id, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion, mode: runtime.mode, conformanceId: conformance.id, repositoryId: spec.repositoryId, repositoryRevision: spec.repositoryRevision, baseCommit: spec.baseCommit, ...(spec.baseAdoption ? { baseAdoption: spec.baseAdoption } : {}), contextBundleId: spec.contextBundleId, contextBundleDigest: spec.contextBundleDigest, budgetReservationId: job.budgetReservationId, grantId: grant.id, grantGeneration: grant.revocationGeneration, workspaceId: job.workspaceId, workerId: input.workerId, fencingGeneration: job.fencingGeneration, deadlineAt: reservation.deadlineAt, status: 'dispatched' });
      await putEntity(sql, 'engineering-attempt', attempt); await publish(sql, job);
      return { job, attempt, reservation };
    }, async (sql) => { await load(sql, await getJob(sql, original.id), input); })); }
    catch (error) {
      if (!(error instanceof SourceIngestionError) || ![429, 503].includes(error.status)) throw error;
      // The command promise has rejected after rollback, including a failed
      // final source-publication check. Reacquire the engagement lock and prove
      // no dispatch committed before allowing an unchanged local marker retry.
      const admission = await database.transaction(async sql => {
        await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [original.scope.engagementId]);
        const job = await getJob(sql, original.id); const reservation = await budgets.get(sql, job);
        if (job.status !== 'queued' || job.workerId || job.executionDeadlineAt || job.fencingGeneration !== input.fencingGeneration || reservation.status !== 'reserved' || reservation.dispatchedAt || reservation.deadlineAt || reservation.workerId || reservation.fencingGeneration !== job.fencingGeneration || await getEntity(sql, 'engineering-attempt', job.attemptId)) return undefined;
        return EngineeringAdmissionRejectionSchema.parse({ version: 1, status: 'not-dispatched', jobId: job.id, attemptId: job.attemptId, workerId: input.workerId, fencingGeneration: job.fencingGeneration, queuedJobDigest: await engineeringDigest(JSON.stringify(job)), sourceCode: error.code });
      });
      if (!admission) throw error;
      return context.json({ error: { code: 'ENGINEERING_ADMISSION_SOURCE_UNAVAILABLE', message: 'Current source access is unavailable. This exact attempt has not dispatched; retry only after its current authority returns.', admission } }, 503);
    }
  });
  app.post('/api/internal/engineering/jobs/:id/provider-usage', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = await parse(context, fenceSchema.extend({ usage: EngineeringProviderUsageSchema }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const job = await getJob(sql, original.id); const authority = await currentAttempt(sql, job, input);
      if (authority.runtime.mode !== 'provider' || JSON.stringify(authority.runtime.provider) !== JSON.stringify(input.usage.provider) || input.usage.steps > input.usage.provider.maxSteps) return fail('IMMUTABLE_VERSION', 'Provider usage must identify this exact configured runtime.');
      if (job.providerUsage && JSON.stringify(job.providerUsage) !== JSON.stringify(input.usage)) return fail('IMMUTABLE_VERSION', 'Recorded provider usage cannot be replaced.');
      const changed = { ...job, revision: job.revision + 1, providerUsage: input.usage, updatedAt: now() };
      await publish(sql, changed); return { job: changed };
    }, async (sql) => { await currentAttempt(sql, await getJob(sql, original.id), input); }));
  });
  app.get('/api/internal/engineering/jobs/:id/authority', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const fence = fenceSchema.parse({ workerId: context.req.query('workerId'), fencingGeneration: Number(context.req.query('fencingGeneration')) });
    return context.json(await database.transaction(async (sql) => {
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [original.scope.engagementId]);
      const job = await getJob(sql, original.id);
      return { authority: { ...await currentAttempt(sql, job, fence), toolEffectsAllowed: !job.candidateOperationId } };
    }));
  });
  app.post('/api/internal/engineering/jobs/:id/authority', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = await parse(context, z.strictObject({ request: EngineeringBrokerRequestSchema, action: EngineeringBrokerActionSchema }), 31_000_000);
    return context.json(await database.transaction(async (sql) => {
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [original.scope.engagementId]);
      const job = await getJob(sql, original.id);
      if (job.candidateOperationId) return fail('CANDIDATE_PENDING', 'The candidate intent froze the workspace. Further broker actions require a new admitted attempt.');
      const loaded = await currentAttempt(sql, job, input.request);
      const authority: EngineeringAuthorityInput = { ...loaded, ...input };
      await assertEngineeringAttemptAuthority(authority); return { authority };
    }));
  });
  app.post('/api/internal/engineering/jobs/:id/heartbeat', async (context) => {
    const original = await getJob(database, context.req.param('id')); const input = await parse(context, fenceSchema);
    return context.json(await command(context, original.scope, input, async (sql) => {
      const job = await getJob(sql, original.id);
      const changed = EngineeringJobSchema.parse({ ...job, revision: job.revision + 1, leaseExpiresAt: new Date(Math.min(Date.now() + 60_000, Date.parse(job.executionDeadlineAt!))).toISOString(), updatedAt: now() });
      await publish(sql, changed); return { job: changed };
    }, async (sql) => { await currentAttempt(sql, await getJob(sql, original.id), input); }));
  });
  app.post('/api/internal/engineering/jobs/:id/checkpoint', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    // Each source and patch body is bounded independently; JSON escapes can use six bytes per character.
    const input = await parse(context, fenceSchema.extend({ checkpoint: WorkspaceCheckpointSchema, patchArtifact: ArtifactVersionSchema, files: z.array(EngineeringFileSchema).min(1).max(256), complete: z.literal(false) }), 61_000_000);
    if (new TextEncoder().encode(input.patchArtifact.body).byteLength > 5_000_000 || input.files.reduce((sum, file) => sum + new TextEncoder().encode(file.body).byteLength, 0) > 5_000_000) return fail('BODY_TOO_LARGE', 'Source and patch content must each fit the 5 MB profile.', 400);
    return context.json(await command(context, original.scope, input, async (sql) => {
      const job = await getJob(sql, original.id);
      const loaded = await currentAttempt(sql, job, input);
      if (job.candidateOperationId) return fail('CANDIDATE_PENDING', 'The final checkpoint is frozen by its candidate publication intent.');
      const previous = loaded.attempt.checkpointId ? WorkspaceCheckpointSchema.parse(await getEntity(sql, 'engineering-checkpoint', loaded.attempt.checkpointId)) : undefined;
      await assertEngineeringCheckpoint({ spec: loaded.spec, attempt: loaded.attempt, checkpoint: input.checkpoint, patchArtifact: input.patchArtifact, files: input.files, ...(previous ? { previous } : {}) });
      if (input.patchArtifact.bodyRef) return fail('UNTRUSTED_REFERENCE', 'The API assigns immutable storage references.', 400);
      const artifact = await persistArtifact(input.patchArtifact);
      await putEntity(sql, 'artifact', artifact, true); await putEntity(sql, 'engineering-checkpoint', input.checkpoint, true);
      const attempt = EngineeringAttemptSchema.parse({ ...loaded.attempt, checkpointId: input.checkpoint.id, checkpointDigest: input.checkpoint.digest });
      await putEntity(sql, 'engineering-attempt', attempt);
      const changed: EngineeringJob = { ...job, revision: job.revision + 1, checkpointId: input.checkpoint.id, checkpointDigest: input.checkpoint.digest, artifactVersionId: artifact.id, summary: 'The attributed source checkpoint is durable; repository publication remains pending.', updatedAt: now() };
      await publish(sql, changed);
      await appendEvent(sql, { type: 'artifact.created', scope: artifact.scope, aggregateId: artifact.id, payload: { artifactVersionId: artifact.id, workItemId: job.workItemId } });
      if (job.subscription) await subscription.authorize(sql, job, loaded.spec.work.assignee, 'engineering');
      return { job: changed, checkpoint: input.checkpoint, artifact };
    }, async (sql) => {
      const job = await getJob(sql, original.id);
      await currentAttempt(sql, job, input);
      const existingArtifact = await getEntity<ArtifactVersion>(sql, 'artifact', input.patchArtifact.id);
      if (existingArtifact) await entity(sql, 'artifact', existingArtifact.id, job.requestedBy);
    }));
  });
  app.post('/api/internal/engineering/jobs/:id/candidate-intent', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = await parse(context, fenceSchema.extend({ checkpointDigest: WorkspaceCheckpointSchema.shape.digest }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const job = await getJob(sql, original.id);
      const loaded = await currentAttempt(sql, job, input);
      if (!job.checkpointId || job.checkpointDigest !== input.checkpointDigest) return fail('IMMUTABLE_VERSION', 'Publish only the current durable source checkpoint.');
      const checkpoint = WorkspaceCheckpointSchema.parse(await getEntity(sql, 'engineering-checkpoint', job.checkpointId));
      if (job.candidateOperationId) return { job, operationId: job.candidateOperationId, checkpoint };
      const operationId = randomUUID();
      const grant = ExecutionGrantSchema.parse({ ...loaded.grant, id: operationId, actor: { id: 'service-engineering', kind: 'service' }, operations: ['repository.publishCandidate'], targetIds: [loaded.spec.repositoryId], expiresAt: loaded.attempt.deadlineAt });
      await putEntity(sql, 'engineering-publication-grant', grant, true);
      const changed: EngineeringJob = { ...job, revision: job.revision + 1, candidateOperationId: operationId, summary: 'The exact source checkpoint is frozen for private candidate publication.', updatedAt: now() };
      await publish(sql, changed); return { job: changed, operationId, checkpoint };
    }, async (sql) => { await currentAttempt(sql, await getJob(sql, original.id), input); }));
  });
  type IntentRecord = { id: string; scope: Scope; jobId: string; intent: CandidatePublicationIntent };
  async function recordedIntent(sql: SqlConnection, job: EngineeringJob) {
    if (!job.candidateOperationId) return fail('CANDIDATE_PENDING', 'No candidate operation has been prepared.');
    const stored = await getEntity<IntentRecord>(sql, 'engineering-candidate-intent', job.candidateOperationId);
    if (!stored || stored.jobId !== job.id) return fail('CANDIDATE_PENDING', 'The exact repository effect has no durable dispatch intent.');
    assertScope(job.scope, stored.scope);
    return CandidatePublicationIntentSchema.parse(stored.intent);
  }
  async function publicationAuthority(sql: SqlConnection, job: EngineeringJob, fence: Fence, operationId: string, requireIntent = true) {
    const loaded = await currentAttempt(sql, job, fence);
    if (!job.candidateOperationId || job.candidateOperationId !== operationId || !job.checkpointId || job.checkpointDigest !== loaded.attempt.checkpointDigest) return fail('CANDIDATE_PENDING', 'The repository effect requires its exact durable candidate intent.');
    const grant = ExecutionGrantSchema.parse(await getEntity(sql, 'engineering-publication-grant', operationId));
    assertGrant(grant, { scope: job.scope, actor: { id: 'service-engineering', kind: 'service' }, operation: 'repository.publishCandidate', targetId: loaded.spec.repositoryId, environment: 'development', grantGeneration: job.fencingGeneration, estimatedCostMinor: 0, estimatedRuntimeSeconds: 0 }, now());
    if (requireIntent) await recordedIntent(sql, job);
    return loaded;
  }
  app.post('/api/internal/engineering/jobs/:id/candidate-dispatch', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = await parse(context, fenceSchema.extend({ operationId: EngineeringOpaqueRefSchema, intent: CandidatePublicationIntentSchema }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const job = await getJob(sql, original.id); const loaded = await publicationAuthority(sql, job, input, input.operationId, false);
      const intent = input.intent;
      const checkpoint = WorkspaceCheckpointSchema.parse(await getEntity(sql, 'engineering-checkpoint', job.checkpointId!));
      const { fingerprint, ...payload } = intent;
      if (intent.operationId !== input.operationId || intent.repositoryId !== loaded.spec.repositoryId || intent.repositoryRevision !== loaded.spec.repositoryRevision || intent.createdBy.id !== 'service-engineering' || JSON.stringify(intent.checkpoint) !== JSON.stringify(checkpoint) || intent.candidateRefId !== engineeringCandidateRefId(checkpoint) || fingerprint !== await engineeringDigest(JSON.stringify(payload))) return fail('IMMUTABLE_VERSION', 'The trusted Git effect intent does not match the exact admitted checkpoint and operation.');
      assertScope(job.scope, intent.scope);
      await putEntity(sql, 'engineering-candidate-intent', { id: intent.operationId, scope: job.scope, jobId: job.id, intent }, true);
      return { job, operationId: intent.operationId, durable: true };
    }, async (sql) => { await publicationAuthority(sql, await getJob(sql, original.id), input, input.operationId, false); }));
  });
  app.get('/api/internal/engineering/jobs/:id/candidate-authority', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = fenceSchema.extend({ operationId: EngineeringOpaqueRefSchema }).parse({ workerId: context.req.query('workerId'), fencingGeneration: Number(context.req.query('fencingGeneration')), operationId: context.req.query('operationId') });
    return context.json(await database.transaction(async (sql) => {
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [original.scope.engagementId]);
      const job = await getJob(sql, original.id); await publicationAuthority(sql, job, input, input.operationId, context.req.query('effect') === 'true');
      return { job, operationId: input.operationId, checkpoint: WorkspaceCheckpointSchema.parse(await getEntity(sql, 'engineering-checkpoint', job.checkpointId!)) };
    }));
  });
  app.post('/api/internal/engineering/jobs/:id/candidate', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = await parse(context, fenceSchema.extend({ receipt: RepositoryCandidateReceiptSchema }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const job = await getJob(sql, original.id);
      const loaded = await publicationAuthority(sql, job, input, input.receipt.operationId);
      const checkpoint = WorkspaceCheckpointSchema.parse(await getEntity(sql, 'engineering-checkpoint', job.checkpointId!));
      const intent = await recordedIntent(sql, job);
      if (input.receipt.createdBy.id !== 'service-engineering') return fail('GRANT_DENIED', 'The registered engineering supervisor must attest candidate publication.', 403);
      await assertEngineeringCandidateReceipt({ spec: loaded.spec, attempt: loaded.attempt, checkpoint, receipt: input.receipt, expectedOperationId: job.candidateOperationId!, expectedCandidateCommit: intent.candidateCommit, expectedCandidateRefId: intent.candidateRefId });
      const candidate = { id: input.receipt.id, scope: job.scope, workItemId: job.workItemId, jobId: job.id, record: input.receipt };
      await putEntity(sql, 'engineering-candidate', candidate, true);
      const work = WorkItemSchema.parse({ ...loaded.currentWork, revision: loaded.currentWork.revision + 1, status: 'verifying', customerAcceptance: 'pending', artifactVersionId: checkpoint.patchArtifactId, contributors: checkpoint.contributors, updatedAt: now() });
      await putEntity(sql, 'work', work);
      await putEntity(sql, 'engineering-attempt', { ...loaded.attempt, status: 'stopped' });
      await budgets.stopped(sql, job, null);
      const changed: EngineeringJob = { ...job, revision: job.revision + 1, candidateOutcome: 'confirmed', candidateReceiptId: candidate.id, candidateCommit: input.receipt.candidateCommit, resultWorkRevision: work.revision, status: 'verifying', summary: 'The private repository candidate is confirmed. Independent build, development integration, and customer acceptance remain separate.', updatedAt: now() };
      await publish(sql, changed);
      await appendEvent(sql, { type: 'work.updated', scope: work.scope, aggregateId: work.id, payload: { workItem: work } });
      return { job: changed, candidate };
    }, async (sql) => {
      const job = await getJob(sql, original.id);
      if (job.status === 'verifying') await terminalReceipt(sql, job, input);
      else await publicationAuthority(sql, job, input, input.receipt.operationId);
    }));
  });
  app.post('/api/internal/engineering/jobs/:id/blocked', async (context) => {
    const original = await getJob(database, context.req.param('id')); const input = await parse(context, fenceSchema.extend({ summary: z.string().min(1).max(20_000) }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      await stop(sql, await getJob(sql, original.id), input.summary); return { job: await getJob(sql, original.id) };
    }, async (sql) => {
      const job = await getJob(sql, original.id);
      if (job.status === 'blocked' && job.fencingGeneration === input.fencingGeneration + 1) {
        const loaded = await currentInputs(sql, job);
        assertRevision(loaded.currentWork.revision, job.resultWorkRevision ?? job.workRevision);
        if (job.workerId !== input.workerId) return fail('STALE_FENCE', 'This stopped attempt belongs to another worker.');
        await budgets.receipt(sql, { ...job, fencingGeneration: input.fencingGeneration }, input.workerId);
      } else await currentAttempt(sql, job, input);
    }));
  });
  async function observationInputs(sql: SqlConnection, job: EngineeringJob, operationId: string) {
    const loaded = await currentInputs(sql, job, true);
    if (!job.candidateOperationId || job.candidateOperationId !== operationId) return fail('CANDIDATE_PENDING', 'Reconciliation must name the original candidate operation.');
    const original = await budgets.get(sql, job);
    if (!original.deadlineAt || Date.parse(original.deadlineAt) > Date.now() || active(job)) return fail('RUN_ACTIVE', 'The original fixed execution deadline must elapse before a new observer can inspect its outcome.');
    const stored = await getEntity<IntentRecord>(sql, 'engineering-candidate-intent', operationId);
    return { ...loaded, intent: stored ? await recordedIntent(sql, job) : null };
  }
  async function observationAuthority(sql: SqlConnection, job: EngineeringJob, input: Fence & { operationId: string }, terminal = false) {
    const loaded = await observationInputs(sql, job, input.operationId);
    const observation = EngineeringObservationSchema.parse(await getEntity(sql, 'engineering-observation', job.reconciliationId ?? ''));
    if (observation.jobId !== job.id || observation.operationId !== input.operationId || observation.workerId !== input.workerId || observation.fencingGeneration !== input.fencingGeneration) return fail('STALE_FENCE', 'Another bounded observer owns this candidate reconciliation.');
    assertScope(job.scope, observation.scope);
    if (terminal) await budgets.receipt(sql, observation, input.workerId);
    else {
      if (observation.status !== 'running') return fail('STALE_FENCE', 'This observer has stopped.');
      await budgets.authorize(sql, observation, input.workerId);
      const grant = ExecutionGrantSchema.parse(await getEntity(sql, 'engineering-observation-grant', observation.grantId));
      assertGrant(grant, { scope: job.scope, actor: { id: 'service-engineering', kind: 'service' }, operation: 'repository.observeCandidate', targetId: loaded.spec.repositoryId, environment: 'development', grantGeneration: observation.fencingGeneration, estimatedCostMinor: 0, estimatedRuntimeSeconds: 0 }, now());
    }
    return { ...loaded, observation };
  }
  app.post('/api/internal/engineering/jobs/:id/candidate-reconciliation/claim', async (context) => {
    await reconcileExpired();
    const original = await getJob(database, context.req.param('id'));
    const input = await parse(context, z.strictObject({ workerId: EngineeringOpaqueRefSchema }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      let job = await getJob(sql, original.id);
      const loaded = await observationInputs(sql, job, job.candidateOperationId ?? '');
      if (job.candidateOutcome) return fail('IMMUTABLE_VERSION', 'This candidate operation already has a conclusive observation.');
      const prior = job.reconciliationId ? EngineeringObservationSchema.parse(await getEntity(sql, 'engineering-observation', job.reconciliationId)) : undefined;
      if (prior && Date.parse(prior.executionDeadlineAt) > Date.now()) return fail('RUN_ACTIVE', 'The previous observer still owns its bounded execution allowance.');
      const id = randomUUID(); const generation = (prior?.fencingGeneration ?? 0) + 1;
      const held = await budgets.admit(sql, { scope: job.scope, workItemId: job.workItemId, executionId: id, executionKind: 'engineering-reconcile', fencingGeneration: generation });
      const execution = { id, scope: job.scope, budgetReservationId: held.id, attemptId: held.attemptId, fencingGeneration: generation };
      const dispatched = await budgets.dispatch(sql, execution, input.workerId);
      const observation = EngineeringObservationSchema.parse({ ...execution, revision: 1, jobId: job.id, workItemId: job.workItemId, operationId: job.candidateOperationId, status: 'running', grantId: randomUUID(), workerId: input.workerId, executionDeadlineAt: dispatched.deadlineAt, createdAt: now(), updatedAt: now() });
      const grant = ExecutionGrantSchema.parse({ id: observation.grantId, scope: job.scope, actor: { id: 'service-engineering', kind: 'service' }, issuedBy: job.requestedBy, operations: ['repository.observeCandidate'], targetIds: [loaded.spec.repositoryId], environments: ['development'], maxCostMinor: 0, maxRuntimeSeconds: 30, expiresAt: observation.executionDeadlineAt, revocationGeneration: generation, delegationDepth: 0, maxDelegationDepth: 0 });
      await putEntity(sql, 'engineering-observation', observation); await putEntity(sql, 'engineering-observation-grant', grant, true);
      job = { ...job, revision: job.revision + 1, reconciliationId: id, updatedAt: now() }; await publish(sql, job);
      return { observation, job, operationId: observation.operationId, intent: loaded.intent, checkpoint: WorkspaceCheckpointSchema.parse(await getEntity(sql, 'engineering-checkpoint', job.checkpointId!)) };
    }, async (sql) => { const job = await getJob(sql, original.id); await observationInputs(sql, job, job.candidateOperationId ?? ''); }));
  });
  app.get('/api/internal/engineering/jobs/:id/candidate-reconciliation', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = fenceSchema.extend({ operationId: EngineeringOpaqueRefSchema }).parse({ workerId: context.req.query('workerId'), fencingGeneration: Number(context.req.query('fencingGeneration')), operationId: context.req.query('operationId') });
    return context.json(await database.transaction(async (sql) => {
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [original.scope.engagementId]);
      const job = await getJob(sql, original.id); const loaded = await observationAuthority(sql, job, input);
      return { job, observation: loaded.observation, operationId: input.operationId, intent: loaded.intent, checkpoint: WorkspaceCheckpointSchema.parse(await getEntity(sql, 'engineering-checkpoint', job.checkpointId!)) };
    }));
  });
  app.post('/api/internal/engineering/jobs/:id/candidate-reconciliation/intent', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = await parse(context, fenceSchema.extend({ operationId: EngineeringOpaqueRefSchema, intent: CandidatePublicationIntentSchema }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const job = await getJob(sql, original.id); const loaded = await observationAuthority(sql, job, input);
      const checkpoint = WorkspaceCheckpointSchema.parse(await getEntity(sql, 'engineering-checkpoint', job.checkpointId!));
      const { fingerprint, ...payload } = input.intent;
      if (input.intent.operationId !== input.operationId || input.intent.repositoryId !== loaded.spec.repositoryId || input.intent.repositoryRevision !== loaded.spec.repositoryRevision || input.intent.createdBy.id !== 'service-engineering' || JSON.stringify(input.intent.checkpoint) !== JSON.stringify(checkpoint) || input.intent.candidateRefId !== engineeringCandidateRefId(checkpoint) || fingerprint !== await engineeringDigest(JSON.stringify(payload))) return fail('IMMUTABLE_VERSION', 'The restored historical intent differs from the original frozen checkpoint and operation.');
      assertScope(job.scope, input.intent.scope);
      await putEntity(sql, 'engineering-candidate-intent', { id: input.operationId, scope: job.scope, jobId: job.id, intent: input.intent }, true);
      return { recorded: true };
    }, async (sql) => { await observationAuthority(sql, await getJob(sql, original.id), input); }));
  });
  app.post('/api/internal/engineering/jobs/:id/candidate-reconciliation', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = await parse(context, fenceSchema.extend({ operationId: EngineeringOpaqueRefSchema, result: z.enum(['confirmed', 'not-published']), receipt: RepositoryCandidateReceiptSchema.optional() }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const job = await getJob(sql, original.id); const loaded = await observationAuthority(sql, job, input);
      if (job.candidateOutcome) return fail('IMMUTABLE_VERSION', 'This candidate operation already has a conclusive observation.');
      const attempt = EngineeringAttemptSchema.parse(await getEntity(sql, 'engineering-attempt', job.attemptId));
      const checkpoint = WorkspaceCheckpointSchema.parse(await getEntity(sql, 'engineering-checkpoint', job.checkpointId!));
      const changed: EngineeringJob = { ...job, revision: job.revision + 1, candidateOutcome: input.result, summary: input.result === 'confirmed' ? 'The original private candidate was observed and recorded; no repository publication was repeated.' : 'The original private candidate was not published. A new explicitly admitted attempt may proceed.', updatedAt: now() };
      let candidate;
      if (input.result === 'confirmed') {
        if (!loaded.intent || !input.receipt || input.receipt.createdBy.id !== 'service-engineering') return fail('IMMUTABLE_VERSION', 'Confirmed recovery requires its durable original dispatch intent and trusted receipt.');
        await assertEngineeringCandidateReceipt({ spec: loaded.spec, attempt, checkpoint, receipt: input.receipt, expectedOperationId: input.operationId, expectedCandidateCommit: loaded.intent.candidateCommit, expectedCandidateRefId: loaded.intent.candidateRefId });
        candidate = { id: input.receipt.id, scope: job.scope, workItemId: job.workItemId, jobId: job.id, record: input.receipt };
        await putEntity(sql, 'engineering-candidate', candidate, true);
        changed.candidateReceiptId = candidate.id; changed.candidateCommit = input.receipt.candidateCommit; changed.status = 'verifying';
        if (loaded.currentWork.revision === job.workRevision || loaded.currentWork.revision === job.resultWorkRevision && loaded.currentWork.status === 'blocked') {
          const work = WorkItemSchema.parse({ ...loaded.currentWork, revision: loaded.currentWork.revision + 1, status: 'verifying', customerAcceptance: 'pending', artifactVersionId: checkpoint.patchArtifactId, contributors: checkpoint.contributors, updatedAt: now() });
          await putEntity(sql, 'work', work); changed.resultWorkRevision = work.revision;
          await appendEvent(sql, { type: 'work.updated', scope: work.scope, aggregateId: work.id, payload: { workItem: work } });
        }
      } else if (input.receipt) return fail('IMMUTABLE_VERSION', 'A not-published observation cannot contain a confirmed receipt.');
      await putEntity(sql, 'engineering-candidate-observation', { id: input.operationId, scope: job.scope, jobId: job.id, result: input.result, observerId: loaded.observation.id, ...(input.receipt ? { receipt: input.receipt } : {}), observedAt: now() }, true);
      // Only this bounded observer is stopped. Reference truth is not proof that
      // the original runtime stopped; its slot was held to its fixed deadline.
      await budgets.stopped(sql, loaded.observation, null);
      await putEntity(sql, 'engineering-observation', { ...loaded.observation, revision: loaded.observation.revision + 1, status: 'succeeded', updatedAt: now() });
      await publish(sql, changed); return { job: changed, ...(candidate ? { candidate } : {}) };
    }, async (sql) => {
      const job = await getJob(sql, original.id);
      await observationAuthority(sql, job, input, Boolean(job.candidateOutcome));
    }));
  });
  return { reconcileExpired, async authorizeSubscriptionReceipt(sql: SqlConnection, raw: unknown) {
    const job = EngineeringJobSchema.parse(raw);
    if (job.subscription) await currentInputs(sql, job, true);
  }, async fenceWork(sql: SqlConnection, work: WorkItem, reason: string) {
    for (const job of (await listEntities<EngineeringJob>(sql, 'engineering-job', work.scope.engagementId)).filter((entry) => entry.workItemId === work.id && active(entry))) await stop(sql, job, reason);
  } };
}
