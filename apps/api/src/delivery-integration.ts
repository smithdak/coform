import { createHash, randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Actor, ActorRef, Scope, WorkItem } from '@coform/contracts';
import { assertRevision, assertScope } from '@coform/domain';
import { getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import {
  DeliveryJobSchema, DevelopmentIntegrationAuthorizationSchema, DevelopmentIntegrationIntentSchema, IntegrationQueueTicketSchema, MAXIMUM_QUEUED_INTEGRATIONS, sameIntegrationRepository,
  type DeliveryJob, type DevelopmentIntegrationIntent, type DevelopmentIntegrationReceipt,
} from '@coform/delivery';
import type { ExecutionBudgets } from './budgets.js';
import type { Prerequisites } from './dependency-plans.js';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
type IntentRecord = { id: string; scope: Scope; workItemId: string; record: DevelopmentIntegrationIntent };
type Services = {
  database: Database; budgets: ExecutionBudgets; prerequisites: Prerequisites;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  getJob(sql: SqlConnection, id: string, actor?: ActorRef, write?: boolean): Promise<DeliveryJob>;
  currentInputs(sql: SqlConnection, job: DeliveryJob): Promise<WorkItem>;
  publish(sql: SqlConnection, job: DeliveryJob): Promise<void>;
  grantFor(sql: SqlConnection, job: DeliveryJob): Promise<void>;
  authority(sql: SqlConnection, job: DeliveryJob, fence: { workerId: string; fencingGeneration: number }): Promise<WorkItem>;
  fail(code: string, message: string): never;
};
const now = () => new Date().toISOString();
const actorRef = ({ id, kind }: ActorRef): ActorRef => ({ id, kind });
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const active = (job: DeliveryJob) => ['queued', 'running', 'dispatched', 'uncertain'].includes(job.status);
export function registerDevelopmentIntegrationRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services) {
  const { database, budgets, command, parse, getJob, currentInputs, publish, grantFor, authority, prerequisites, fail } = services;
  function assertIntent(job: DeliveryJob, raw: DevelopmentIntegrationIntent): DevelopmentIntegrationIntent {
    const intent = DevelopmentIntegrationIntentSchema.parse(raw); const { fingerprint, ...body } = intent;
    assertScope(job.scope, intent.scope);
    if (hash(body) !== fingerprint || intent.operationId !== job.operationId || intent.repositoryId !== job.repositoryId || intent.repositoryRevision !== job.repositoryRevision ||
      JSON.stringify(intent.candidateReceipt) !== JSON.stringify(job.engineeringCandidate) || JSON.stringify(intent.candidate) !== JSON.stringify(job.candidate) ||
      JSON.stringify(intent.build) !== JSON.stringify(job.output?.record) || JSON.stringify(intent.verification) !== JSON.stringify(job.verification) ||
      JSON.stringify(intent.authorization) !== JSON.stringify(job.integrationAuthorization)) return fail('INTEGRITY_FAILURE', 'The Git integration intent differs from the authorized verified source and decision.');
    return intent;
  }
  function assertReceipt(job: DeliveryJob, receipt: DevelopmentIntegrationReceipt): void {
    const auth = job.integrationAuthorization;
    assertScope(job.scope, receipt.scope);
    if (!auth || receipt.operationId !== job.operationId || receipt.repositoryId !== job.repositoryId || receipt.repositoryRevision !== job.repositoryRevision ||
      receipt.baseCommit !== job.baseCommit || receipt.candidateCommit !== job.candidateCommit || receipt.candidateReceiptId !== job.engineeringCandidate?.id ||
      receipt.checkpointDigest !== job.engineeringCandidate.checkpointDigest || receipt.sourceDigest !== job.candidate?.sourceDigest ||
      receipt.authorizationId !== auth.id || receipt.buildId !== job.output?.record.id || receipt.verificationId !== job.verification?.id || receipt.artifactDigest !== job.output.record.artifactDigest ||
      Date.parse(receipt.observedAt) > Date.now() + 15_000) return fail('INVALID_RECEIPT', 'The integration receipt must name this exact verified candidate and original development decision.');
  }
  async function readIntent(sql: SqlConnection, job: DeliveryJob) {
    const record = await getEntity<IntentRecord>(sql, 'delivery-integration-intent', job.operationId!);
    if (!record) return fail('RECONCILIATION_REQUIRED', 'The original durable Git integration intent is unavailable.');
    assertScope(job.scope, record.scope); return assertIntent(job, record.record);
  }
  app.post('/api/delivery/jobs/:id/authorize-integration', async (context) => {
    const original = await getJob(database, context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedWorkRevision: z.number().int().positive(), reason: z.string().trim().min(1).max(20_000) }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'Development integration requires an explicit human decision.');
      const build = await getJob(sql, original.id, actor, true);
      if (build.kind !== 'build' || build.status !== 'succeeded' || !build.engineeringCandidate || !build.candidate || !build.output || !build.verification || !build.artifactVersionId) {
        return fail('VERIFICATION_REQUIRED', 'Development integration requires an independently verified engineering build.');
      }
      const work = await currentInputs(sql, { ...build, requestedBy: actorRef(actor) }); assertRevision(work.revision, input.expectedWorkRevision);
      if (work.revision !== build.resultWorkRevision || work.artifactVersionId !== build.artifactVersionId || work.status !== 'verifying') return fail('STALE_ACCEPTANCE', 'Review the current verified work candidate before authorizing integration.');
      if (build.integrationReceipt) return fail('ALREADY_INTEGRATED', 'This candidate already has a confirmed development integration receipt.');
      const repositoryJobs = (await listEntities<DeliveryJob>(sql, 'delivery-job', work.scope.engagementId)).filter(job => sameIntegrationRepository(job, build));
      if (repositoryJobs.some(job => job.kind === 'integrate' && job.sourceBuildJobId === build.id && active(job))) return fail('INTEGRATION_ACTIVE', 'This exact build already has a pending integration decision.');
      if (repositoryJobs.filter(job => job.kind === 'integrate' && active(job)).length >= MAXIMUM_QUEUED_INTEGRATIONS) return fail('INTEGRATION_QUEUE_FULL', 'The repository already has twenty pending integration decisions. Resolve them before adding another.');
      const integrationAuthorization = DevelopmentIntegrationAuthorizationSchema.parse({ id: randomUUID(), scope: work.scope, actor: actorRef(actor), authorityKind: 'human-decision',
        repositoryId: build.repositoryId, repositoryRevision: build.repositoryRevision, candidateReceiptId: build.engineeringCandidate.id,
        baseCommit: build.baseCommit, candidateCommit: build.candidateCommit, checkpointDigest: build.engineeringCandidate.checkpointDigest,
        sourceDigest: build.candidate.sourceDigest, buildId: build.output.record.id, artifactDigest: build.output.record.artifactDigest,
        verificationId: build.verification.id, verificationProfileDigest: build.verificationProfileDigest, requirementVersions: build.requirementVersions,
        planRevision: build.planRevision, policyVersion: build.policyVersion, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        businessBinding: build.businessBinding, ...(build.prerequisiteBinding ? { prerequisiteBinding: build.prerequisiteBinding } : {}), workItemId: work.id, reviewedWorkRevision: work.revision });
      const jobId = randomUUID();
      const integrationQueue = IntegrationQueueTicketSchema.parse({ sequence: Math.max(0, ...repositoryJobs.map(job => job.integrationQueue?.sequence ?? 0)) + 1, admittedAt: now(), authorizationId: integrationAuthorization.id });
      const job = DeliveryJobSchema.parse({ ...build, id: jobId, revision: 1, kind: 'integrate', status: 'queued', phase: 'awaiting-integration-turn', integrationQueue,
        summary: 'Human integration decision queued for this exact verified candidate. Earlier decisions and unresolved repository effects must finish first; authority expires without renewal.',
        workRevision: work.revision, resultWorkRevision: undefined, requestedBy: actorRef(actor), grantId: randomUUID(), fencingGeneration: 1,
        workerId: undefined, leaseExpiresAt: undefined, budgetReservationId: undefined, attemptId: undefined, executionDeadlineAt: undefined,
        sourceBuildJobId: build.id, operationId: jobId, integrationAuthorization, createdAt: now(), updatedAt: now() });
      const reservation = await budgets.admit(sql, { scope: job.scope, workItemId: job.workItemId, executionId: job.id, executionKind: 'delivery-integrate', fencingGeneration: job.fencingGeneration });
      job.budgetReservationId = reservation.id; job.attemptId = reservation.attemptId;
      await putEntity(sql, 'delivery-integration-authorization', { id: integrationAuthorization.id, scope: job.scope, workItemId: work.id, jobId, record: integrationAuthorization, reason: input.reason }, true);
      await putEntity(sql, 'delivery-integration-queue', { id: job.id, scope: job.scope, repositoryId: job.repositoryId, repositoryRevision: job.repositoryRevision, record: integrationQueue }, true);
      await grantFor(sql, job); await publish(sql, job); return { job, integrationAuthorization };
    }, async (sql) => { await getJob(sql, original.id, context.get('actor'), true); }), 201);
  });
  app.post('/api/delivery/jobs/:id/reconcile-integration', async (context) => {
    const original = await getJob(database, context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: z.number().int().positive() }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'Integration reconciliation requires a human request.');
      const previous = await getJob(sql, original.id, actor, true); assertRevision(previous.revision, input.expectedRevision);
      if (previous.kind !== 'integrate' || previous.status !== 'uncertain') return fail('NOT_UNCERTAIN', 'Only an uncertain development integration needs this reconciliation.');
      const work = await currentInputs(sql, { ...previous, kind: 'reconcile', requestedBy: actorRef(actor) });
      if ((await listEntities<DeliveryJob>(sql, 'delivery-job', work.scope.engagementId)).some((job) => job.sourceIntegrationJobId === previous.id && ['queued', 'running', 'dispatched'].includes(job.status))) return fail('DELIVERY_ACTIVE', 'This integration already has active reconciliation.');
      const job = DeliveryJobSchema.parse({ ...previous, id: randomUUID(), revision: 1, kind: 'reconcile', status: 'queued', phase: 'reconciling-integration',
        summary: 'Inspect the original Git operation and reference without repeating integration.', requestedBy: actorRef(actor), workRevision: work.revision,
        resultWorkRevision: undefined, grantId: randomUUID(), fencingGeneration: 1, workerId: undefined, leaseExpiresAt: undefined,
        budgetReservationId: undefined, attemptId: undefined, executionDeadlineAt: undefined, sourceIntegrationJobId: previous.id, createdAt: now(), updatedAt: now() });
      const reservation = await budgets.admit(sql, { scope: job.scope, workItemId: job.workItemId, executionId: job.id, executionKind: 'delivery-reconcile', fencingGeneration: job.fencingGeneration });
      job.budgetReservationId = reservation.id; job.attemptId = reservation.attemptId;
      await grantFor(sql, job); await publish(sql, job); return { job };
    }, async (sql) => { await getJob(sql, original.id, context.get('actor'), true); }), 201);
  });
  app.post('/api/delivery/jobs/:id/cancel-integration', async context => {
    const original = await getJob(database, context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: z.number().int().positive(), reason: z.string().trim().min(1).max(2000) }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must withdraw this queued integration decision.');
      const job = await getJob(sql, original.id, actor, true); assertRevision(job.revision, input.expectedRevision);
      if (job.kind !== 'integrate' || job.status !== 'queued') return fail('INTEGRATION_ALREADY_STARTED', 'Only a queued integration can be withdrawn before dispatch. Observe any started or uncertain effect.');
      await budgets.fence(sql, job);
      const grant = await getEntity<{ id: string; scope: Scope; fencingGeneration: number }>(sql, 'delivery-grant', job.grantId);
      if (grant) await putEntity(sql, 'delivery-grant', { ...grant, fencingGeneration: job.fencingGeneration + 1, revokedAt: now() });
      await putEntity(sql, 'delivery-integration-cancellation', { id: job.id, scope: job.scope, authorizationId: job.integrationAuthorization!.id, actor: actorRef(actor), reason: input.reason, createdAt: now() }, true);
      const changed: DeliveryJob = { ...job, revision: job.revision + 1, fencingGeneration: job.fencingGeneration + 1, status: 'cancelled', phase: 'integration-withdrawn', summary: 'A human withdrew this integration decision before execution. No Git effect was dispatched.', updatedAt: now() };
      await publish(sql, changed); return { job: changed };
    }, async sql => { await getJob(sql, original.id, context.get('actor'), true); }));
  });
  app.get('/api/internal/delivery/jobs/:id/integration-intent', async (context) => {
    const job = await getJob(database, context.req.param('id'));
    await authority(database, job, { workerId: z.string().min(1).parse(context.req.query('workerId')), fencingGeneration: z.coerce.number().int().positive().parse(context.req.query('fencingGeneration')) });
    if (job.kind !== 'integrate' && !job.sourceIntegrationJobId) return fail('INVALID_OPERATION', 'This job does not own an integration operation.');
    const record = await getEntity<IntentRecord>(database, 'delivery-integration-intent', job.operationId!);
    return context.json({ intent: record ? await readIntent(database, job) : null });
  });
  app.post('/api/internal/delivery/jobs/:id/integration-intent', async (context) => {
    const original = await getJob(database, context.req.param('id'));
    const input = await parse(context, z.strictObject({ workerId: z.string().min(1), fencingGeneration: z.number().int().positive(), intent: DevelopmentIntegrationIntentSchema }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const job = await getJob(sql, original.id); await authority(sql, job, input);
      if (job.kind !== 'reconcile' || !job.sourceIntegrationJobId) return fail('INVALID_OPERATION', 'Only the authorized observer can restore a historical integration intent.');
      const record = assertIntent(job, input.intent);
      const retained = await getEntity<IntentRecord>(sql, 'delivery-integration-intent', job.operationId!, true);
      if (retained) {
        assertScope(job.scope, retained.scope);
        if (retained.id !== job.operationId || retained.workItemId !== job.workItemId || JSON.stringify(assertIntent(job, retained.record)) !== JSON.stringify(record)) {
          return fail('INTEGRITY_FAILURE', 'The observer cannot replace the original immutable Git integration intent.');
        }
      } else {
        await putEntity(sql, 'delivery-integration-intent', { id: job.operationId!, scope: job.scope, workItemId: job.workItemId, record }, true);
      }
      return { recorded: true };
    }, async (sql) => { await authority(sql, await getJob(sql, original.id), input); }));
  });
  return {
    async dispatch(sql: SqlConnection, job: DeliveryJob, intent: DevelopmentIntegrationIntent | undefined) {
      if (!intent) return fail('INTENT_REQUIRED', 'Persist the exact Git integration intent before requesting effect authority.');
      const record = assertIntent(job, intent);
      await putEntity(sql, 'delivery-integration-intent', { id: job.operationId!, scope: job.scope, workItemId: job.workItemId, record }, true);
    },
    async checkpoint(sql: SqlConnection, current: DeliveryJob, job: DeliveryJob, input: { integrationReceipt?: DevelopmentIntegrationReceipt | undefined; reconciliation?: string | undefined }) {
      await readIntent(sql, current);
      if (current.kind === 'integrate' && current.status !== 'dispatched') return fail('DISPATCH_REQUIRED', 'Integration completion requires the original durable Git dispatch.');
      const originalId = current.sourceIntegrationJobId ?? current.id;
      if (current.kind === 'reconcile' && input.reconciliation === 'not-integrated') {
        if (input.integrationReceipt) return fail('INVALID_RECEIPT', 'A nonintegration result cannot include a successful receipt.');
        const original = await getJob(sql, originalId);
        await publish(sql, { ...original, revision: original.revision + 1, status: 'blocked', reconciliation: 'not-integrated', summary: 'The original Git operation did not advance the registered development branch. A new human decision is required for another operation.', updatedAt: now() });
        return { ...job, reconciliation: 'not-integrated' as const, phase: 'not-integrated' };
      }
      if (!input.integrationReceipt) return fail('INVALID_RECEIPT', 'A confirmed integration requires its exact Git receipt.');
      const receipt = input.integrationReceipt; assertReceipt(current, receipt);
      await putEntity(sql, 'delivery-integration-receipt', { id: originalId, scope: current.scope, workItemId: current.workItemId, record: receipt }, true);
      const build = await getJob(sql, current.sourceBuildJobId!);
      if (!prerequisites.same(build.prerequisiteBinding, current.prerequisiteBinding)) return fail('STALE_PREREQUISITES', 'The integration must retain the original build prerequisite proof.');
      if (build.engineeringCandidate?.id !== receipt.candidateReceiptId || build.output?.record.id !== receipt.buildId || build.verification?.id !== receipt.verificationId) return fail('INTEGRITY_FAILURE', 'The historical build differs from the integrated candidate.');
      await publish(sql, { ...build, revision: build.revision + 1, integrationReceipt: receipt, phase: 'integrated', updatedAt: now() });
      if (current.kind === 'reconcile') {
        const original = await getJob(sql, originalId);
        await publish(sql, { ...original, revision: original.revision + 1, status: 'succeeded', integrationReceipt: receipt, reconciliation: 'confirmed', phase: 'integrated', summary: 'The original Git integration was confirmed without repeating its effect.', updatedAt: now() });
      }
      return { ...job, integrationReceipt: receipt, reconciliation: 'confirmed' as const, phase: 'integrated' };
    },
  };
}
