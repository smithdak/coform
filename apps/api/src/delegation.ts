import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  CreateDelegationProposalSchema, DecideDelegationProposalSchema, DelegationAllocationSchema,
  DelegationDecisionSchema, DelegationExecutionSchema, DelegationMandateSchema, DelegationProposalSchema,
  DelegationRevocationSchema, MAX_DELEGATION_LIFETIME_MS, WorkItemSchema,
  delegationMandatePayload, delegationProposalPayload, delegationWorkSelectionPayload, planningDigest, sameDelegationBinding,
  type Actor, type ActorRef, type ArtifactVersion, type BudgetReservation, type DelegationBinding,
  type DelegationDetail, type DelegationProposal, type DocumentRun, type DocumentRunGrant,
  type Membership, type Scope, type WorkItem,
} from '@coform/contracts';
import { assertDelegatedGrant, assertDelegationCapacity, assertDelegationChildSelection, assertDelegationMandate, assertHumanAdministrator, assertRevision, assertScope, delegatedExecutionGrant, delegationUsage } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import type { ExecutionBudgets } from './budgets.js';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
type Services = {
  database: Database; budgets: ExecutionBudgets;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean): Promise<T>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean): Promise<Membership>;
  authorizeWorkSnapshot(sql: SqlConnection, work: WorkItem, actor: ActorRef, write?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<void>;
  workContainer(sql: SqlConnection, id: string, scope: Scope, actor: ActorRef, write?: boolean): Promise<WorkItem>;
  authorizedInputs(sql: SqlConnection, work: WorkItem): Promise<ArtifactVersion[]>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  fenceChild(sql: SqlConnection, work: WorkItem, reason: string): Promise<unknown>;
};
export class DelegationApiError extends Error {
  constructor(readonly status: 403 | 404 | 409 | 503, readonly code: string, message: string) { super(message); }
}
const fail = (code: string, message: string, status: 403 | 404 | 409 | 503 = 409): never => { throw new DelegationApiError(status, code, message); };
const now = () => new Date().toISOString();
const human = (actor: ActorRef) => { if (actor.kind !== 'human') fail('HUMAN_DELEGATION_REQUIRED', 'A human must review delegation and explicitly start its children.', 403); return { id: actor.id, kind: 'human' as const }; };

export function registerDelegationRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services) {
  const { database, budgets, entity, membership, authorizeWorkSnapshot, authorizedInputs, command, parse } = services;
  const get = async <T>(sql: SqlConnection, kind: string, id: string): Promise<T> => {
    const value = await getEntity<T>(sql, kind, id); if (!value) return fail('DELEGATION_UNAVAILABLE', 'The retained delegation record is unavailable.', 503); return value;
  };
  async function proposal(sql: SqlConnection, id: string, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()) {
    const value = DelegationProposalSchema.parse(await get(sql, 'delegation-proposal', id));
    if (value.id !== id || await planningDigest(delegationProposalPayload(value)) !== value.digest) return fail('DELEGATION_INTEGRITY', 'The reviewed proposal failed its identity check.', 503);
    const container = WorkItemSchema.parse(await get(sql, 'work', value.parent.id));
    if (container.delegationBinding) return fail('DELEGATION_INTEGRITY', 'A shared parent cannot become its own delegated descendant.', 503);
    await authorizeWorkSnapshot(sql, value.parent, actor, false, ancestry, verified);
    return value;
  }
  async function records(sql: SqlConnection, binding: Pick<DelegationBinding, 'mandateId' | 'mandateDigest' | 'allocationId'>, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()) {
    const mandate = DelegationMandateSchema.parse(await get(sql, 'delegation-mandate', binding.mandateId));
    if (mandate.id !== binding.mandateId || mandate.digest !== binding.mandateDigest || mandate.allocationId !== binding.allocationId) return fail('DELEGATION_INTEGRITY', 'The child no longer identifies its exact reviewed mandate.', 503);
    const selected = await proposal(sql, mandate.proposalId, actor, ancestry, verified);
    const allocation = DelegationAllocationSchema.parse(await get(sql, 'delegation-allocation', mandate.allocationId));
    await assertDelegationMandate(selected, mandate, allocation, mandate.createdAt);
    return { proposal: selected, mandate, allocation };
  }
  async function reservations(sql: SqlConnection, allocationId: string, scope: Scope, pending?: BudgetReservation) {
    const all = await listEntities<BudgetReservation>(sql, 'budget-reservation', scope.engagementId);
    const linked = all.filter(value => value.parentAllocationId === allocationId);
    const executions = (await listEntities<z.infer<typeof DelegationExecutionSchema>>(sql, 'delegation-execution', scope.engagementId)).filter(value => value.binding.allocationId === allocationId).map(value => DelegationExecutionSchema.parse(value));
    for (const execution of executions) {
      assertScope(scope, execution.scope);
      const reservation = all.find(value => value.id === execution.reservationId);
      if (!reservation || reservation.parentAllocationId !== allocationId || reservation.executionId !== execution.runId || reservation.attemptId !== execution.attemptId || reservation.fencingGeneration !== execution.fencingGeneration || reservation.workItemId !== execution.workItemId || reservation.costMinor !== execution.grant.maxCostMinor || reservation.runtimeSeconds !== execution.grant.maxRuntimeSeconds) return fail('DELEGATION_ACCOUNTING_INTEGRITY', 'Restore the exact parent-linked leaf reservation ledger before further delegation.', 503);
    }
    if (linked.some(reservation => reservation.id !== pending?.id && executions.filter(execution => execution.reservationId === reservation.id).length !== 1)) return fail('DELEGATION_ACCOUNTING_INTEGRITY', 'Every delegated reservation requires its immutable child execution receipt.', 503);
    return linked;
  }
  async function current(sql: SqlConnection, work: WorkItem, actor: ActorRef) {
    if (!work.delegationBinding) return undefined;
    const selected = await records(sql, work.delegationBinding, actor);
    const node = selected.proposal.children.find(value => value.nodeId === work.delegationBinding!.nodeId);
    if (!node) return fail('DELEGATION_INTEGRITY', 'The reviewed specialist node is unavailable.', 503);
    assertDelegationChildSelection(selected.proposal, selected.mandate, node, work);
    await assertDelegationMandate(selected.proposal, selected.mandate, selected.allocation, now());
    if (await getEntity(sql, 'delegation-revocation', selected.mandate.id)) return fail('DELEGATION_REVOKED', 'The parent delegation was stopped. Review a fresh mandate before further execution.');
    const parent = await entity<WorkItem>(sql, 'work', selected.proposal.parent.id, actor);
    if (parent.revision !== selected.proposal.parent.revision || delegationWorkSelectionPayload(parent) !== delegationWorkSelectionPayload(selected.proposal.parent)) return fail('DELEGATION_PARENT_CHANGED', 'The parent task changed after delegation review. Review a fresh mandate.');
    const pointer = await getEntity<{ mandateId: string; mandateDigest: string }>(sql, 'delegation-parent', parent.id);
    if (pointer?.mandateId !== selected.mandate.id || pointer.mandateDigest !== selected.mandate.digest) return fail('DELEGATION_PARENT_CHANGED', 'The parent no longer selects this delegation.');
    for (const participant of [selected.mandate.actor, parent.accountableOwner, parent.assignee, work.accountableOwner, work.assignee]) await authorizeWorkSnapshot(sql, selected.proposal.parent, participant);
    const inputs = await authorizedInputs(sql, parent);
    if (JSON.stringify(inputs.map(value => ({ id: value.id, digest: value.digest }))) !== JSON.stringify(selected.proposal.inputArtifacts)) return fail('DELEGATION_SOURCE_CHANGED', 'The accepted parent source selection changed after review.');
    const budget = (await budgets.projection(sql, work.scope)).budget;
    if (budget.currency !== selected.allocation.currency) return fail('DELEGATION_CURRENCY_CHANGED', 'The allocation currency no longer matches the engagement budget.');
    return { ...selected, node };
  }
  async function detail(sql: SqlConnection, value: DelegationProposal, actor: ActorRef): Promise<DelegationDetail> {
    await authorizeWorkSnapshot(sql, value.parent, actor);
    const decision = await getEntity(sql, 'delegation-decision', value.id);
    if (!decision) return { proposal: value };
    const parsed = DelegationDecisionSchema.parse(decision);
    assertScope(value.scope, parsed.scope);
    if (parsed.id !== value.id || parsed.proposalId !== value.id || parsed.proposalDigest !== value.digest) return fail('DELEGATION_INTEGRITY', 'The decision no longer identifies its reviewed proposal.', 503);
    if (!parsed.mandateId) return { proposal: value, decision: parsed };
    const mandate = DelegationMandateSchema.parse(await get(sql, 'delegation-mandate', parsed.mandateId));
    if (mandate.proposalId !== value.id || mandate.proposalDigest !== value.digest) return fail('DELEGATION_INTEGRITY', 'The decision and mandate identify different proposals.', 503);
    const selected = await records(sql, { mandateId: mandate.id, mandateDigest: mandate.digest, allocationId: mandate.allocationId }, actor);
    const revocation = await getEntity(sql, 'delegation-revocation', mandate.id);
    return { ...selected, decision: parsed, ...(revocation ? { revocation: DelegationRevocationSchema.parse(revocation) } : {}), usage: delegationUsage(await reservations(sql, mandate.allocationId, mandate.scope)) };
  }
  async function validateProposal(sql: SqlConnection, selected: DelegationProposal, actor: ActorRef) {
    human(actor); const parent = await entity<WorkItem>(sql, 'work', selected.parent.id, actor, true, true);
    assertRevision(parent.revision, selected.parent.revision);
    if (JSON.stringify(WorkItemSchema.parse(parent)) !== JSON.stringify(selected.parent)) return fail('DELEGATION_PARENT_CHANGED', 'The parent task changed during review.');
    if (parent.delegationBinding || parent.assignee.kind !== 'agent' || !parent.businessBinding || ['running', 'cancelled', 'failed'].includes(parent.status)) return fail('DELEGATION_PARENT_UNAVAILABLE', 'Choose shared parent work assigned to an agent with accepted conditions and no active execution.');
    if (Date.parse(selected.expiresAt) <= Date.now() || Date.parse(selected.expiresAt) - Date.parse(selected.createdAt) > MAX_DELEGATION_LIFETIME_MS) return fail('DELEGATION_EXPIRED', 'Review an expiry within the next hour.');
    const inputs = await authorizedInputs(sql, parent);
    if (JSON.stringify(inputs.map(value => ({ id: value.id, digest: value.digest }))) !== JSON.stringify(selected.inputArtifacts)) return fail('DELEGATION_SOURCE_CHANGED', 'Parent source versions changed during review.');
    for (const node of selected.children) {
      const assignee = await getEntity<Actor>(sql, 'actor', node.assignee.id);
      if (!assignee || assignee.kind !== 'agent') return fail('DELEGATION_ASSIGNEE_UNAVAILABLE', 'Choose an existing scoped specialist agent.');
      await membership(sql, assignee, parent.scope, true); await authorizeWorkSnapshot(sql, parent, assignee);
    }
    return parent;
  }
  async function revoke(sql: SqlConnection, mandateId: string, actor: ActorRef, reason: string, channelAdministration?: Scope) {
    const mandate = DelegationMandateSchema.parse(await get(sql, 'delegation-mandate', mandateId));
    const selected = DelegationProposalSchema.parse(await get(sql, 'delegation-proposal', mandate.proposalId));
    if (channelAdministration) {
      // An engagement administrator may only remove execution authority here.
      // Their channel edit can invalidate a parent they cannot themselves read.
      assertScope(channelAdministration, selected.scope); assertScope(channelAdministration, mandate.scope);
      assertHumanAdministrator(actor, await membership(sql, actor, channelAdministration, true));
    } else await services.workContainer(sql, selected.parent.id, selected.scope, actor, true);
    if (mandate.id !== mandateId) return fail('DELEGATION_INTEGRITY', 'The stop request identifies a different retained mandate.', 503);
    const allocation = DelegationAllocationSchema.parse(await get(sql, 'delegation-allocation', mandate.allocationId));
    await assertDelegationMandate(selected, mandate, allocation, mandate.createdAt);
    const existing = await getEntity(sql, 'delegation-revocation', mandate.id);
    if (existing) {
      const retained = DelegationRevocationSchema.parse(existing); assertScope(mandate.scope, retained.scope);
      if (retained.id !== mandate.id || retained.mandateId !== mandate.id || retained.mandateDigest !== mandate.digest) return fail('DELEGATION_INTEGRITY', 'The stop receipt identifies a different reviewed mandate.', 503);
      return retained;
    }
    const revocation = DelegationRevocationSchema.parse({ id: mandate.id, scope: mandate.scope, mandateId: mandate.id, mandateDigest: mandate.digest, actor: human(actor), reason, createdAt: now() });
    await putEntity(sql, 'delegation-revocation', revocation, true);
    for (const node of selected.children) {
      const child = WorkItemSchema.parse(await get(sql, 'work', node.workItemId));
      if (child.delegationBinding?.mandateId !== mandate.id || child.delegationBinding.mandateDigest !== mandate.digest) return fail('DELEGATION_INTEGRITY', 'A descendant no longer identifies its original mandate.', 503);
      assertScope(mandate.scope, child.scope);
      await services.fenceChild(sql, child, reason);
      const latest = WorkItemSchema.parse(await get(sql, 'work', child.id));
      if (['proposed', 'ready', 'running', 'rework'].includes(latest.status)) {
        const blocked = { ...latest, revision: latest.revision + 1, status: 'blocked' as const, updatedAt: now() };
        await putEntity(sql, 'work', blocked); await appendEvent(sql, { type: 'work.updated', scope: child.scope, aggregateId: child.id, payload: { workItem: blocked } });
      }
    }
    await appendEvent(sql, { type: 'delegation.revoked', scope: mandate.scope, aggregateId: selected.parent.id, payload: { workItemId: selected.parent.id } });
    return revocation;
  }
  app.get('/api/work-items/:id/delegations', async context => {
    const actor = context.get('actor'); const parent = await entity<WorkItem>(database, 'work', context.req.param('id'), actor);
    const proposals = parent.delegationBinding
      ? [(await records(database, parent.delegationBinding, actor)).proposal]
      : (await listEntities<DelegationProposal>(database, 'delegation-proposal', parent.scope.engagementId)).filter(value => value.parent.id === parent.id);
    const delegations: DelegationDetail[] = [];
    for (const value of proposals) delegations.push(await detail(database, await proposal(database, value.id, actor), actor));
    return context.json({ delegations });
  });
  app.post('/api/work-items/:id/delegations', async context => {
    const actor = context.get('actor'); human(actor);
    const parent = await entity<WorkItem>(database, 'work', context.req.param('id'), actor, true);
    const input = await parse(context, CreateDelegationProposalSchema, 100_000);
    return context.json(await command(context, parent.scope, input, async (sql, issuer) => {
      const currentParent = await entity<WorkItem>(sql, 'work', parent.id, issuer, true, true); assertRevision(currentParent.revision, input.expectedParentRevision);
      if ((await listEntities(sql, 'delegation-proposal', parent.scope.engagementId)).length >= 200) return fail('DELEGATION_LIMIT', 'This engagement has reached its 200 reviewed delegation proposal limit.');
      const inputs = await authorizedInputs(sql, currentParent);
      let value = DelegationProposalSchema.parse({ version: 1, id: randomUUID(), scope: parent.scope, parent: currentParent,
        inputArtifacts: inputs.map(artifact => ({ id: artifact.id, digest: artifact.digest })),
        children: input.children.map(({ assigneeId, ...child }) => ({ ...child, nodeId: randomUUID(), workItemId: randomUUID(), assignee: { id: assigneeId, kind: 'agent' } })),
        limits: input.limits, currency: (await budgets.projection(sql, parent.scope)).budget.currency, expiresAt: input.expiresAt, reason: input.reason, createdBy: human(issuer), createdAt: now(), digest: '0'.repeat(64),
      });
      value = { ...value, digest: await planningDigest(delegationProposalPayload(value)) }; await validateProposal(sql, value, issuer);
      await putEntity(sql, 'delegation-proposal', value, true);
      await appendEvent(sql, { type: 'delegation.proposed', scope: parent.scope, aggregateId: parent.id, payload: { workItemId: parent.id } });
      return { delegation: { proposal: value } };
    }, async sql => { await entity(sql, 'work', parent.id, context.get('actor'), true); }), 201);
  });
  app.post('/api/delegations/:id/decision', async context => {
    const actor = context.get('actor'); human(actor);
    const selected = await proposal(database, context.req.param('id'), actor); const input = await parse(context, DecideDelegationProposalSchema);
    return context.json(await command(context, selected.scope, input, async (sql, issuer) => {
      const selected = await proposal(sql, context.req.param('id'), issuer);
      if (selected.digest !== input.expectedDigest) return fail('DELEGATION_CHANGED', 'Review the exact immutable delegation proposal.');
      if (await getEntity(sql, 'delegation-decision', selected.id)) return fail('DELEGATION_DECIDED', 'This proposal already has a human decision.');
      let mandateId: string | undefined;
      if (input.outcome === 'accepted') {
        const parent = await validateProposal(sql, selected, issuer);
        const pointer = await getEntity<{ mandateId: string }>(sql, 'delegation-parent', parent.id);
        if (pointer) {
          const prior = DelegationMandateSchema.parse(await get(sql, 'delegation-mandate', pointer.mandateId));
          if (!await getEntity(sql, 'delegation-revocation', prior.id) && Date.parse(prior.rootGrant.expiresAt) > Date.now()) return fail('DELEGATION_ACTIVE', 'Stop the existing parent mandate before accepting another.');
        }
        mandateId = randomUUID(); const allocationId = randomUUID(); const createdAt = now();
        let mandate = DelegationMandateSchema.parse({ version: 1, id: mandateId, scope: selected.scope, proposalId: selected.id, proposalDigest: selected.digest, allocationId, actor: human(issuer), reason: input.reason, createdAt,
          rootGrant: { id: randomUUID(), scope: selected.scope, actor: parent.assignee, issuedBy: human(issuer), operations: ['prepare-document'], targetIds: selected.children.map(child => child.workItemId), environments: ['shared'], maxCostMinor: selected.limits.costMinor, maxRuntimeSeconds: selected.limits.runtimeSeconds, expiresAt: selected.expiresAt, revocationGeneration: 0, delegationDepth: 0, maxDelegationDepth: 1 }, digest: '0'.repeat(64) });
        mandate = { ...mandate, digest: await planningDigest(delegationMandatePayload(mandate)) };
        const allocation = DelegationAllocationSchema.parse({ id: allocationId, scope: selected.scope, mandateId, mandateDigest: mandate.digest, limits: selected.limits, currency: selected.currency, createdAt });
        await assertDelegationMandate(selected, mandate, allocation, createdAt);
        await putEntity(sql, 'delegation-mandate', mandate, true); await putEntity(sql, 'delegation-allocation', allocation, true);
        await putEntity(sql, 'delegation-parent', { id: parent.id, scope: parent.scope, mandateId, mandateDigest: mandate.digest });
        for (const child of selected.children) {
          const work = WorkItemSchema.parse({ ...parent, id: child.workItemId, revision: 1, title: child.title, objective: child.objective, status: 'proposed', executionKind: 'document', documentProfile: child.documentProfile, documentTask: { kind: 'prepare-document' }, customerAcceptance: 'pending', accountableOwner: human(issuer), assignee: child.assignee, contributors: [], dependencyIds: [], dependencyPlanBinding: undefined, prerequisiteBinding: undefined, artifactVersionId: undefined, delegationBinding: { mandateId, mandateDigest: mandate.digest, allocationId, nodeId: child.nodeId }, createdAt, updatedAt: createdAt });
          assertDelegationChildSelection(selected, mandate, child, work); await authorizedInputs(sql, work);
          await putEntity(sql, 'work', work); await appendEvent(sql, { type: 'work.created', scope: work.scope, aggregateId: work.id, payload: { workItem: work } });
        }
      }
      const decision = DelegationDecisionSchema.parse({ id: selected.id, scope: selected.scope, proposalId: selected.id, proposalDigest: selected.digest, outcome: input.outcome, ...(mandateId ? { mandateId } : {}), actor: human(issuer), reason: input.reason, createdAt: now() });
      await putEntity(sql, 'delegation-decision', decision, true);
      await appendEvent(sql, { type: 'delegation.decided', scope: selected.scope, aggregateId: selected.parent.id, payload: { workItemId: selected.parent.id } });
      return { delegation: await detail(sql, selected, issuer) };
    }, async sql => { await proposal(sql, selected.id, context.get('actor')); }));
  });
  app.post('/api/delegation-mandates/:id/revoke', async context => {
    const actor = context.get('actor'); human(actor);
    const mandate = DelegationMandateSchema.parse(await get(database, 'delegation-mandate', context.req.param('id')));
    const selected = DelegationProposalSchema.parse(await get(database, 'delegation-proposal', mandate.proposalId));
    const input = await parse(context, z.strictObject({ expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), reason: z.string().trim().min(1).max(2000) }));
    if (input.expectedDigest !== mandate.digest) return fail('DELEGATION_CHANGED', 'Stop the exact reviewed mandate.');
    return context.json(await command(context, mandate.scope, input, async (sql, issuer) => ({ revocation: await revoke(sql, mandate.id, issuer, input.reason) }), async sql => { await services.workContainer(sql, selected.parent.id, selected.scope, context.get('actor'), true); }));
  });
  return {
    current,
    async authorizeBinding(sql: SqlConnection, scope: Scope, binding: DelegationBinding, workItemId: string, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()) {
      const selected = await records(sql, binding, actor, ancestry, verified); assertScope(scope, selected.mandate.scope);
      if (!selected.proposal.children.some(node => node.nodeId === binding.nodeId && node.workItemId === workItemId)) return fail('DELEGATION_INTEGRITY', 'The retained source refers to another delegated child.', 503);
    },
    async admit<T extends DocumentRunGrant>(sql: SqlConnection, work: WorkItem, run: DocumentRun, reservation: BudgetReservation, grant: T): Promise<T> {
      const selected = await current(sql, work, work.assignee); if (!selected) return grant;
      assertDelegationCapacity(selected.allocation, selected.proposal.children.map(node => node.workItemId), await reservations(sql, selected.allocation.id, work.scope, reservation));
      const delegated = delegatedExecutionGrant(selected.mandate, selected.node, reservation, { id: grant.id, generation: grant.generation, expiresAt: grant.expiresAt, now: now() });
      const execution = DelegationExecutionSchema.parse({ id: run.id, scope: work.scope, binding: work.delegationBinding, workItemId: work.id, workRevision: work.revision, workSelectionDigest: await planningDigest(delegationWorkSelectionPayload(work)), runId: run.id, attemptId: reservation.attemptId, reservationId: reservation.id, fencingGeneration: run.fencingGeneration, grant: delegated, createdAt: now() });
      await putEntity(sql, 'delegation-execution', execution, true);
      return { ...grant, expiresAt: delegated.expiresAt };
    },
    async execution(sql: SqlConnection, run: DocumentRun, work: WorkItem, grant: DocumentRunGrant | undefined) {
      if (!run.delegationBinding && !work.delegationBinding) return;
      if (!run.delegationBinding || !sameDelegationBinding(run.delegationBinding, work.delegationBinding)) return fail('DELEGATION_INTEGRITY', 'The execution differs from its original delegation binding.', 503);
      const selected = await current(sql, work, run.actor); if (!selected || !grant) return fail('DELEGATION_UNAVAILABLE', 'The child has no current delegated authority.');
      const execution = DelegationExecutionSchema.parse(await get(sql, 'delegation-execution', run.id));
      assertScope(run.scope, execution.scope);
      if (execution.id !== run.id || execution.runId !== run.id || execution.attemptId !== run.attemptId || execution.reservationId !== run.budgetReservationId || execution.fencingGeneration !== run.fencingGeneration || execution.workRevision !== run.workRevision || execution.workItemId !== work.id || !sameDelegationBinding(execution.binding, run.delegationBinding) || execution.workSelectionDigest !== await planningDigest(delegationWorkSelectionPayload(work))) return fail('DELEGATION_INTEGRITY', 'The execution no longer matches its immutable parent reservation receipt.', 503);
      const reservation = await budgets.get(sql, run); const child = execution.grant;
      if (reservation.parentAllocationId !== selected.allocation.id || child.maxCostMinor !== reservation.costMinor || child.maxRuntimeSeconds !== reservation.runtimeSeconds || child.id !== grant.id || child.expiresAt !== grant.expiresAt || child.revocationGeneration !== grant.generation || child.actor.id !== grant.actor.id || child.actor.kind !== grant.actor.kind || JSON.stringify(child.operations) !== JSON.stringify(grant.operations) || JSON.stringify(child.targetIds) !== JSON.stringify(grant.targetIds) || grant.revokedAt) return fail('DELEGATION_INTEGRITY', 'The active grant differs from its delegated subset.', 503);
      assertDelegatedGrant(selected.mandate.rootGrant, child, selected.mandate.actor, now());
      assertDelegationCapacity(selected.allocation, selected.proposal.children.map(node => node.workItemId), await reservations(sql, selected.allocation.id, work.scope));
    },
    async fenceParent(sql: SqlConnection, work: WorkItem, actor: ActorRef, reason: string) {
      const pointer = await getEntity<{ mandateId: string }>(sql, 'delegation-parent', work.id);
      if (pointer) await revoke(sql, pointer.mandateId, actor, reason);
    },
    async fenceChannelWork(sql: SqlConnection, work: WorkItem, actor: ActorRef, scope: Scope, reason: string) {
      assertScope(scope, work.scope);
      const pointer = await getEntity<{ mandateId: string }>(sql, 'delegation-parent', work.id);
      for (const mandateId of new Set([pointer?.mandateId, work.delegationBinding?.mandateId].filter((id): id is string => Boolean(id)))) await revoke(sql, mandateId, actor, reason, scope);
    },
  };
}
