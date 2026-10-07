import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { EngineeringBaseAdoptionRefSchema, EngineeringBaseAdoptionSchema, MAXIMUM_ENGINEERING_BASE_ADOPTIONS, engineeringBaseAdoptionPayload,
  WorkItemSchema, type Actor, type ActorRef, type EngineeringBaseAdoptionRef, type EngineeringConfiguration, type Scope, type WorkItem } from '@coform/contracts';
import { assertRevision, assertScope, transitionWorkItem } from '@coform/domain';
import { assertEngineeringBaseProof, DeliveryJobSchema, DevelopmentIntegrationReceiptSchema, IntegrationConflictSchema, digest, integrationReceiptDigest,
  type EngineeringBaseProof, type DevelopmentIntegrationReceipt } from '@coform/delivery';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';

type Repository = EngineeringConfiguration['repositories'][number];
type ApiContext = Context<{ Variables: { actor: Actor } }>;
type Services = {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean): Promise<T>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  fail(code: string, message: string, status?: number): never;
};
const pointerSchema = z.strictObject({ id: z.string(), scope: EngineeringBaseAdoptionSchema.shape.scope,
  repositoryId: z.string(), repositoryRevision: z.number().int().positive(), operatorBaseCommit: EngineeringBaseAdoptionSchema.shape.operatorBaseCommit,
  baseCommit: EngineeringBaseAdoptionSchema.shape.baseCommit, baseAdoption: EngineeringBaseAdoptionRefSchema,
});
const pointerId = (repository: Repository) => digest(JSON.stringify([repository.scope, repository.id, repository.revision]));
const ref = (value: { id: string; digest: string }): EngineeringBaseAdoptionRef => ({ id: value.id, digest: value.digest });

export function registerEngineeringBaseRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services, repositories: readonly Repository[]) {
  const { database, entity, command, parse, fail } = services;
  async function confirmedReceipt(sql: SqlConnection, id: string, actor: ActorRef): Promise<DevelopmentIntegrationReceipt> {
    const job = DeliveryJobSchema.parse(await entity(sql, 'delivery-job', id, actor));
    const retained = await getEntity<{ scope: Scope; record: DevelopmentIntegrationReceipt }>(sql, 'delivery-integration-receipt', id);
    if (job.kind !== 'integrate' || job.status !== 'succeeded' || !job.integrationReceipt || !retained) return fail('INTEGRATION_REQUIRED', 'Select a confirmed development integration before reviewing its base.');
    const receipt = DevelopmentIntegrationReceiptSchema.parse(retained.record); assertScope(job.scope, retained.scope); assertScope(job.scope, receipt.scope);
    if (JSON.stringify(receipt) !== JSON.stringify(job.integrationReceipt) || receipt.operationId !== job.id || receipt.repositoryId !== job.repositoryId ||
      receipt.repositoryRevision !== job.repositoryRevision || receipt.baseCommit !== job.baseCommit || receipt.candidateCommit !== job.candidateCommit ||
      receipt.candidateReceiptId !== job.engineeringCandidate?.id || receipt.checkpointDigest !== job.engineeringCandidate.checkpointDigest ||
      receipt.sourceDigest !== job.candidate?.sourceDigest || receipt.authorizationId !== job.integrationAuthorization?.id || receipt.buildId !== job.output?.record.id ||
      receipt.verificationId !== job.verification?.id || receipt.artifactDigest !== job.output?.record.artifactDigest) return fail('BASE_PROOF_CHANGED', 'The retained integration differs from its verified source and exact human delivery decision.');
    return receipt;
  }
  async function proof(sql: SqlConnection, repository: Repository, baseCommit: string, reference: EngineeringBaseAdoptionRef | undefined, actor: ActorRef): Promise<EngineeringBaseProof> {
    const chain: EngineeringBaseProof = []; let current = reference;
    while (current) {
      if (chain.length >= MAXIMUM_ENGINEERING_BASE_ADOPTIONS) return fail('BASE_LINEAGE_LIMIT', 'This repository needs a new operator revision before another base can be adopted.');
      const adoption = EngineeringBaseAdoptionSchema.parse(await getEntity(sql, 'engineering-base-adoption', current.id));
      if (adoption.id !== current.id || adoption.digest !== current.digest) return fail('BASE_PROOF_CHANGED', 'The original human base decision is unavailable.');
      chain.push({ adoption, receipt: await confirmedReceipt(sql, adoption.integrationJobId, actor) }); current = adoption.previous;
    }
    return assertEngineeringBaseProof(repository, baseCommit, reference, chain.reverse());
  }
  async function current(sql: SqlConnection, repository: Repository, actor: ActorRef) {
    const retained = await getEntity(sql, 'engineering-base-pointer', pointerId(repository));
    if (!retained) return { repository, baseAdoption: undefined, baseProof: [] as EngineeringBaseProof };
    const pointer = pointerSchema.parse(retained); assertScope(repository.scope, pointer.scope);
    if (pointer.id !== pointerId(repository) || pointer.repositoryId !== repository.id || pointer.repositoryRevision !== repository.revision || pointer.operatorBaseCommit !== repository.baseCommit) return fail('BASE_PROOF_CHANGED', 'The reviewed base pointer differs from the operator repository registration.');
    const baseProof = await proof(sql, repository, pointer.baseCommit, pointer.baseAdoption, actor);
    return { repository: { ...repository, baseCommit: pointer.baseCommit }, baseAdoption: pointer.baseAdoption, baseProof };
  }
  app.post('/api/engineering/repositories/:id/adopt-base', async context => {
    const repository = repositories.find(value => value.id === context.req.param('id'));
    if (!repository) return fail('ENGINEERING_NOT_CONFIGURED', 'The repository is unavailable in the operator configuration.', 404);
    const input = await parse(context, z.strictObject({ repositoryRevision: z.number().int().positive(), expectedBaseCommit: EngineeringBaseAdoptionSchema.shape.baseCommit,
      expectedAdoption: EngineeringBaseAdoptionRefSchema.nullable(), integrationJobId: z.string().min(1).max(128), reason: z.string().trim().min(1).max(2000) }));
    async function access(sql: SqlConnection, actor: Actor) {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must explicitly review the next engineering base.', 403);
      await entity(sql, 'engagement', repository!.scope.engagementId, actor, true);
      await confirmedReceipt(sql, input.integrationJobId, actor);
      await proof(sql, repository!, input.expectedBaseCommit, input.expectedAdoption ?? undefined, actor);
    }
    return context.json(await command(context, repository.scope, input, async (sql, actor) => {
      await access(sql, actor); const selected = await current(sql, repository, actor);
      if (input.repositoryRevision !== repository.revision || input.expectedBaseCommit !== selected.repository.baseCommit ||
        JSON.stringify(input.expectedAdoption ?? undefined) !== JSON.stringify(selected.baseAdoption)) return fail('STALE_CONFIGURATION', 'Review the current repository base and prior adoption before applying this decision.');
      const receipt = await confirmedReceipt(sql, input.integrationJobId, actor); assertScope(repository.scope, receipt.scope);
      if (receipt.repositoryId !== repository.id || receipt.repositoryRevision !== repository.revision || receipt.baseCommit !== selected.repository.baseCommit || Date.parse(receipt.observedAt) > Date.now()) return fail('STALE_CONFIGURATION', 'The integration must advance the exact current reviewed repository base.');
      if (selected.baseProof.length >= MAXIMUM_ENGINEERING_BASE_ADOPTIONS) return fail('BASE_LINEAGE_LIMIT', 'The operator must register a new repository revision after 256 reviewed integrations.');
      let adoption = EngineeringBaseAdoptionSchema.parse({ id: randomUUID(), scope: repository.scope, repositoryId: repository.id, repositoryRevision: repository.revision,
        sequence: selected.baseProof.length + 1, operatorBaseCommit: repository.baseCommit, previousCommit: receipt.baseCommit, baseCommit: receipt.candidateCommit,
        ...(selected.baseAdoption ? { previous: selected.baseAdoption } : {}), integrationJobId: input.integrationJobId, integrationReceiptDigest: integrationReceiptDigest(receipt),
        actor: { id: actor.id, kind: actor.kind }, reason: input.reason, createdAt: new Date().toISOString(), digest: '0'.repeat(64) });
      adoption = { ...adoption, digest: digest(engineeringBaseAdoptionPayload(adoption)) };
      assertEngineeringBaseProof(repository, adoption.baseCommit, ref(adoption), [...selected.baseProof, { adoption, receipt }]);
      await putEntity(sql, 'engineering-base-adoption', adoption, true);
      await putEntity(sql, 'engineering-base-pointer', pointerSchema.parse({ id: pointerId(repository), scope: repository.scope, repositoryId: repository.id, repositoryRevision: repository.revision,
        operatorBaseCommit: repository.baseCommit, baseCommit: adoption.baseCommit, baseAdoption: ref(adoption) }));
      await appendEvent(sql, { type: 'engineering.updated', scope: repository.scope, aggregateId: repository.id, payload: { repositoryId: repository.id, adoptionId: adoption.id } });
      return { adoption };
    }, sql => access(sql, context.get('actor'))), 201);
  });
  app.post('/api/delivery/jobs/:id/rework-integration', async context => {
    const original = DeliveryJobSchema.parse(await entity(database, 'delivery-job', context.req.param('id'), context.get('actor'), true));
    const input = await parse(context, z.strictObject({ expectedRevision: z.number().int().positive(), expectedWorkRevision: z.number().int().positive(),
      expectedAdoption: EngineeringBaseAdoptionRefSchema, objective: z.string().trim().min(1).max(20_000), reason: z.string().trim().min(1).max(2000) }));
    const repository = repositories.find(value => value.id === original.repositoryId && value.revision === original.repositoryRevision);
    if (!repository) return fail('STALE_CONFIGURATION', 'The conflicted repository registration changed. Review it with the operator.');
    async function access(sql: SqlConnection, actor: Actor) {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must review the conflict and revised objective.', 403);
      const job = DeliveryJobSchema.parse(await entity(sql, 'delivery-job', original.id, actor, true));
      const selected = await current(sql, repository!, actor);
      return { job, selected };
    }
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      const { job, selected } = await access(sql, actor); assertRevision(job.revision, input.expectedRevision);
      const retained = await getEntity<{ record: unknown }>(sql, 'delivery-integration-conflict', job.id);
      if (job.kind !== 'integrate' || job.status !== 'blocked' || !job.integrationConflict || !retained ||
        JSON.stringify(IntegrationConflictSchema.parse(retained.record)) !== JSON.stringify(job.integrationConflict)) return fail('CONFLICT_REQUIRED', 'Rework requires the retained pre-dispatch integration conflict. Observe uncertain effects first.');
      if (JSON.stringify(selected.baseAdoption) !== JSON.stringify(input.expectedAdoption) || selected.repository.baseCommit === job.baseCommit) return fail('STALE_CONFIGURATION', 'Explicitly adopt and review the current confirmed integration before reworking this conflict.');
      const work = WorkItemSchema.parse(await entity(sql, 'work', job.workItemId, actor, true, true)); assertRevision(work.revision, input.expectedWorkRevision);
      const build = DeliveryJobSchema.parse(await entity(sql, 'delivery-job', job.sourceBuildJobId!, actor));
      if (work.executionKind !== 'engineering' || work.status !== 'verifying' || work.revision !== build.resultWorkRevision || work.artifactVersionId !== build.artifactVersionId) return fail('STALE_ACCEPTANCE', 'The conflict must still refer to this task’s current verified candidate.');
      for (const kind of ['run', 'engineering-job', 'delivery-job']) {
        const jobs = await listEntities<{ workItemId: string; status: string; candidateOperationId?: string; candidateOutcome?: string }>(sql, kind, work.scope.engagementId);
        if (jobs.some(value => value.workItemId === work.id && (['queued', 'running', 'dispatched', 'uncertain'].includes(value.status) || kind === 'engineering-job' && value.candidateOperationId && !value.candidateOutcome))) return fail('RUN_ACTIVE', 'Resolve existing execution and uncertain publication before requesting rework.');
      }
      for (const principal of [work.accountableOwner, work.assignee]) await proof(sql, repository, selected.repository.baseCommit, selected.baseAdoption, principal);
      const updatedAt = new Date().toISOString();
      const workItem = WorkItemSchema.parse({ ...transitionWorkItem(work, 'rework', work.revision, updatedAt), objective: input.objective, customerAcceptance: 'pending' });
      const rework = { id: randomUUID(), scope: work.scope, workItemId: work.id, previousWorkRevision: work.revision, workRevision: workItem.revision,
        integrationJobId: job.id, sourceBuildJobId: build.id, conflictDigest: job.integrationConflict.digest, baseAdoption: selected.baseAdoption,
        baseCommit: selected.repository.baseCommit, previousObjective: work.objective, objective: input.objective, reason: input.reason, actor: { id: actor.id, kind: actor.kind }, createdAt: updatedAt };
      await putEntity(sql, 'engineering-rework', rework, true); await putEntity(sql, 'work', workItem);
      await appendEvent(sql, { type: 'work.updated', scope: work.scope, aggregateId: work.id, payload: { workItem } });
      return { workItem, rework };
    }, async sql => { await access(sql, context.get('actor')); }), 201);
  });
  return { current, proof };
}
