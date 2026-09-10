import { createHash, randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  ArtifactVersionSchema, DecisionSchema, WorkItemSchema, PrerequisiteAcceptanceBindingSchema, ScopeSchema,
  ReviewedDependencyPlanRevisionSchema, ReviewedDependencyPlanDecisionSchema, DependencyPlanDetailSchema,
  CreateDependencyPlanSchema, DecideDependencyPlanSchema, WorkReadinessSchema,
  prerequisiteBindingPayload, prerequisiteSelectionPayload, reviewedDependencyPlanPayload, reviewedDependencyPlanDecisionPayload,
  MAX_DEPENDENCY_CLOSURE, MAX_DEPENDENCY_DEPTH, businessBindingPayload,
  type Actor, type ActorRef, type Scope, type WorkItem, type PrerequisiteAcceptanceBindingRef,
  type ReviewedDependencyPlanRevision, type ReviewedDependencyPlanDecision, type DependencyPlanBinding,
  type PrerequisiteAcceptanceBinding, type PrerequisiteSelection, type PrerequisiteAcceptanceRef,
  type ArtifactVersion, type Evidence, type Decision, type AcceptedRequirementRecords, type BusinessBinding,
  type MessageRevision, type Channel, type PrerequisiteAcceptedWork, type WorkReadiness,
} from '@coform/contracts';
import { assertScope, assertRevision, DomainError, assertAcceptedRequirements, prerequisiteAcceptance, createPrerequisiteSelection, assertCurrentPrerequisites, assertRetainedPrerequisites, assertReviewedDependencyPlan, assertReviewedPlanChange } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';

export class DependencyPlanApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: 400 | 403 | 404 | 409 | 503 = 409) { super(message); }
}
export interface Prerequisites {
  capture(sql: SqlConnection, work: WorkItem, actor: ActorRef, expectedDigest?: string): Promise<PrerequisiteAcceptanceBindingRef | undefined>;
  current(sql: SqlConnection, work: WorkItem, binding: PrerequisiteAcceptanceBindingRef | undefined, actor: ActorRef): Promise<void>;
  retained(sql: SqlConnection, scope: Scope, binding: PrerequisiteAcceptanceBindingRef, actor: ActorRef, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<void>;
  same(left: PrerequisiteAcceptanceBindingRef | undefined, right: PrerequisiteAcceptanceBindingRef | undefined): boolean;
  container(sql: SqlConnection, scope: Scope, workItemId: string, actor: ActorRef): Promise<WorkItem>;
  provenance(work: WorkItem, binding: PrerequisiteAcceptanceBindingRef | undefined, context?: { id: string; digest: string }): { prerequisiteBinding?: PrerequisiteAcceptanceBindingRef; sourceRevision: number; contextBundleId?: string };
}
const fail = (code: string, message: string, status: DependencyPlanApiError['status'] = 409): never => { throw new DependencyPlanApiError(code, message, status); };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const now = () => new Date().toISOString();
const actorRef = (actor: ActorRef): ActorRef => ({ id: actor.id, kind: actor.kind });
export const samePrerequisiteBinding = (left: PrerequisiteAcceptanceBindingRef | undefined, right: PrerequisiteAcceptanceBindingRef | undefined): boolean => left === undefined || right === undefined ? left === right : left.id === right.id && left.digest === right.digest;

type ApiContext = Context<{ Variables: { actor: Actor } }>;
type Walk = { ancestry: ReadonlySet<string>; verified: Set<string> };
type Services = {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<T>;
  channel(sql: SqlConnection, id: string, actor: ActorRef, write?: boolean): Promise<Channel>;
  workContainer(sql: SqlConnection, id: string, scope: Scope, actor: ActorRef, write?: boolean): Promise<WorkItem>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>): Promise<T>;
  readArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  currentRecords(sql: SqlConnection, work: WorkItem): Promise<AcceptedRequirementRecords[]>;
  recordsFor(sql: SqlConnection, scope: Scope, binding: BusinessBinding, actor: ActorRef, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<AcceptedRequirementRecords[]>;
};
type CurrentAcceptance = { work: WorkItem; artifact: ArtifactVersion; decision: Decision; evidence: Evidence[]; requirements: AcceptedRequirementRecords[] };
type RetainedAcceptance = Omit<CurrentAcceptance, 'work'> & { acceptedWork: PrerequisiteAcceptedWork };
const planned = (work: Pick<WorkItem, 'dependencyIds' | 'dependencyPlanBinding' | 'prerequisiteBinding'>) => work.dependencyIds.length > 0 || Boolean(work.dependencyPlanBinding || work.prerequisiteBinding);
const denied = (error: unknown) => error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH'].includes(error.code) || Boolean(error && typeof error === 'object' && 'status' in error && [403, 404].includes(Number(error.status)));

export function registerDependencyPlanRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services) {
  const { database, entity, command } = services;
  const planId = (scope: Scope) => `dependency-plan:${hash(JSON.stringify(ScopeSchema.parse(scope)))}`;
  async function rawRevision(sql: SqlConnection, id: string): Promise<ReviewedDependencyPlanRevision> {
    const raw = await getEntity(sql, 'dependency-plan', id);
    if (!raw) return fail('NOT_FOUND', 'The reviewed dependency revision is unavailable.', 404);
    const parsed = ReviewedDependencyPlanRevisionSchema.safeParse(raw);
    if (!parsed.success || hash(reviewedDependencyPlanPayload(parsed.data)) !== parsed.data.digest || parsed.data.planId !== planId(parsed.data.scope)) return fail('DEPENDENCY_INTEGRITY_FAILURE', 'The immutable dependency revision failed its digest check.', 503);
    return parsed.data;
  }
  async function rawDecision(sql: SqlConnection, revision: ReviewedDependencyPlanRevision): Promise<ReviewedDependencyPlanDecision | undefined> {
    const rows = await sql.query<{ body: unknown }>("SELECT body FROM entities WHERE kind='dependency-plan-decision' AND engagement_id=$1 AND body->>'revisionId'=$2", [revision.scope.engagementId, revision.id]);
    if (rows.length > 1) return fail('DEPENDENCY_INTEGRITY_FAILURE', 'The dependency revision has ambiguous decisions.', 503);
    if (!rows[0]) return undefined;
    const parsed = ReviewedDependencyPlanDecisionSchema.safeParse(rows[0].body);
    if (!parsed.success || hash(reviewedDependencyPlanDecisionPayload(parsed.data)) !== parsed.data.digest || parsed.data.revisionId !== revision.id || parsed.data.revisionDigest !== revision.digest) return fail('DEPENDENCY_INTEGRITY_FAILURE', 'The immutable dependency decision failed its binding check.', 503);
    assertScope(revision.scope, parsed.data.scope); return parsed.data;
  }
  async function acceptedPlan(sql: SqlConnection, scope: Scope, ref: DependencyPlanBinding | undefined) {
    if (!ref) return fail('DEPENDENCY_PLAN_REQUIRED', 'Review and accept this dependency plan before starting work.');
    const plan = await rawRevision(sql, ref.revisionId); assertScope(scope, plan.scope);
    const decision = await rawDecision(sql, plan);
    if (!decision || decision.outcome !== 'accepted' || plan.digest !== ref.revisionDigest || decision.id !== ref.decisionId || decision.digest !== ref.decisionDigest) return fail('DEPENDENCY_PLAN_REQUIRED', 'This work does not bind an accepted dependency revision.');
    await assertReviewedDependencyPlan(plan, decision);
    return { plan, decision };
  }
  async function rawBinding(sql: SqlConnection, scope: Scope, ref: PrerequisiteAcceptanceBindingRef): Promise<PrerequisiteAcceptanceBinding> {
    const parsed = PrerequisiteAcceptanceBindingSchema.safeParse(await getEntity(sql, 'prerequisite-binding', ref.id));
    if (!parsed.success || parsed.data.id !== ref.id || parsed.data.digest !== ref.digest || hash(prerequisiteBindingPayload(parsed.data)) !== ref.digest || hash(prerequisiteSelectionPayload(parsed.data.selection)) !== parsed.data.selectionDigest) return fail('DEPENDENCY_INTEGRITY_FAILURE', 'The original prerequisite receipt failed its integrity check.', 503);
    assertScope(scope, parsed.data.scope); assertScope(scope, parsed.data.selection.scope); return parsed.data;
  }
  async function inputArtifacts(sql: SqlConnection, work: Pick<WorkItem, 'scope' | 'inputArtifactIds'>, actor: ActorRef, walk?: Walk): Promise<ArtifactVersion[]> {
    const result: ArtifactVersion[] = [];
    for (const id of work.inputArtifactIds ?? []) {
      const artifact = await entity<ArtifactVersion>(sql, 'artifact', id, actor, false, false, walk?.ancestry, walk?.verified);
      assertScope(work.scope, artifact.scope); result.push(await services.readArtifact(artifact));
    }
    return result;
  }
  async function acceptanceRecords(sql: SqlConnection, work: WorkItem, actor: ActorRef): Promise<CurrentAcceptance | undefined> {
    if (work.status !== 'completed' || work.customerAcceptance !== 'accepted' || !work.artifactVersionId || !work.businessBinding) return undefined;
    const artifact = await services.readArtifact(await entity<ArtifactVersion>(sql, 'artifact', work.artifactVersionId, actor));
    const rows = await sql.query<{ body: unknown }>("SELECT body FROM entities WHERE kind='decision' AND engagement_id=$1 AND body->>'workItemId'=$2 AND body->>'outcome'='accepted' AND body->>'workRevision'=$3", [work.scope.engagementId, work.id, String(work.revision - 1)]);
    if (rows.length !== 1) return undefined;
    const decision = DecisionSchema.parse(rows[0]!.body);
    const evidence: Evidence[] = [];
    for (const id of decision.evidenceIds) evidence.push(await entity<Evidence>(sql, 'evidence', id, actor));
    const requirements = await services.recordsFor(sql, work.scope, work.businessBinding, actor);
    const records = { work, artifact, decision, evidence, requirements };
    await prerequisiteAcceptance(records); return records;
  }
  async function retainedAcceptance(sql: SqlConnection, scope: Scope, selected: PrerequisiteAcceptanceRef, actor: ActorRef, walk: Walk): Promise<RetainedAcceptance> {
    await services.workContainer(sql, selected.work.id, scope, actor);
    const artifact = await services.readArtifact(await entity<ArtifactVersion>(sql, 'artifact', selected.artifactVersionId, actor, false, false, walk.ancestry, walk.verified));
    const decision = DecisionSchema.parse(await getEntity(sql, 'decision', selected.decisionId)); assertScope(scope, decision.scope);
    const evidence: Evidence[] = [];
    for (const id of decision.evidenceIds) evidence.push(await entity<Evidence>(sql, 'evidence', id, actor, false, false, walk.ancestry, walk.verified));
    const requirements = await services.recordsFor(sql, scope, selected.work.businessBinding, actor, walk.ancestry, walk.verified);
    return { acceptedWork: selected.work, artifact, decision, evidence, requirements };
  }
  async function originalSources(sql: SqlConnection, binding: PrerequisiteAcceptanceBinding, actor: ActorRef, walk: Walk) {
    const work = binding.selection.work;
    if (work.origin) {
      await services.channel(sql, work.origin.channelId, actor);
      const source = await getEntity<MessageRevision>(sql, 'message-revision', `${work.origin.messageId}:${work.origin.messageRevision}`);
      if (!source || source.channelId !== work.origin.channelId || source.threadId !== work.origin.threadId) return fail('DEPENDENCY_INTEGRITY_FAILURE', 'The original accepted conversation revision is unavailable.', 503);
      assertScope(binding.scope, source.scope);
    }
    const artifacts = await inputArtifacts(sql, { scope: binding.scope, inputArtifactIds: work.inputArtifacts.map((entry) => entry.id) }, actor, walk);
    if (artifacts.some((artifact) => work.inputArtifacts.find((entry) => entry.id === artifact.id)?.digest !== artifact.digest)) return fail('DEPENDENCY_INTEGRITY_FAILURE', 'The original selected source digest changed.', 503);
    return { inputArtifacts: artifacts, requirements: await services.recordsFor(sql, binding.scope, work.businessBinding, actor, walk.ancestry, walk.verified) };
  }
  async function retained(sql: SqlConnection, scope: Scope, ref: PrerequisiteAcceptanceBindingRef, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<void> {
    const address = `prerequisite-source:${ref.id}`;
    if (ancestry.has(address) || ancestry.size > 64) return fail('ACCESS_DENIED', 'The original prerequisite graph cannot be authorized.', 403);
    const key = `${address}:${ref.digest}:${actor.kind}:${actor.id}`; if (verified.has(key)) return;
    const walk = { ancestry: new Set([...ancestry, address]), verified };
    const binding = await rawBinding(sql, scope, ref);
    const accepted = await acceptedPlan(sql, scope, binding.selection.work.dependencyPlanBinding);
    const sources = await originalSources(sql, binding, actor, walk);
    const prerequisites: RetainedAcceptance[] = [];
    for (const selected of binding.selection.prerequisites) prerequisites.push(await retainedAcceptance(sql, scope, selected, actor, walk));
    await assertRetainedPrerequisites(scope, { binding, ...accepted, prerequisites, ...sources });
    verified.add(key);
  }
  async function currentData(sql: SqlConnection, work: WorkItem, actor: ActorRef) {
    const accepted = await acceptedPlan(sql, work.scope, work.dependencyPlanBinding);
    const prerequisites: CurrentAcceptance[] = [];
    for (const id of work.dependencyIds) {
      const previous = await entity<WorkItem>(sql, 'work', id, actor);
      assertScope(work.scope, previous.scope);
      const records = await acceptanceRecords(sql, previous, actor);
      if (!records) return fail('DEPENDENCY_NOT_READY', 'Required work needs independent evidence and a customer acceptance decision before this task can start.');
      prerequisites.push(records);
    }
    const artifacts = await inputArtifacts(sql, work, actor);
    const requirements = await services.recordsFor(sql, work.scope, work.businessBinding!, actor);
    return { ...accepted, prerequisites, inputArtifacts: artifacts, requirements };
  }
  async function current(sql: SqlConnection, work: WorkItem, bindingRef: PrerequisiteAcceptanceBindingRef | undefined, actor: ActorRef): Promise<void> {
    if (!planned(work) && !bindingRef) return;
    if (!bindingRef) return fail('PREREQUISITE_BINDING_REQUIRED', 'Review the exact accepted prerequisites and start this work explicitly.');
    const binding = await rawBinding(sql, work.scope, bindingRef);
    if (!samePrerequisiteBinding(work.prerequisiteBinding, bindingRef)) return fail('STALE_PREREQUISITE_BINDING', 'The execution does not retain this work’s selected prerequisite receipt.');
    for (const participant of [...new Map([actor, work.accountableOwner, work.assignee].map((entry) => [`${entry.kind}:${entry.id}`, entry])).values()]) {
      const data = await currentData(sql, work, participant);
      await assertCurrentPrerequisites(work, { binding, ...data });
    }
  }
  async function capture(sql: SqlConnection, work: WorkItem, actor: ActorRef, expectedDigest?: string): Promise<PrerequisiteAcceptanceBindingRef | undefined> {
    if (!planned(work)) {
      if (expectedDigest) return fail('STALE_PREREQUISITE_BINDING', 'This unplanned work has no prerequisite selection to confirm.');
      return undefined;
    }
    if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must confirm the exact prerequisite selection.', 403);
    if (!expectedDigest) return fail('PREREQUISITE_BINDING_REQUIRED', 'Review the exact accepted prerequisites before starting this work.');
    const data = await currentData(sql, work, actor);
    const selection = await createPrerequisiteSelection(work, data); const selectionDigest = hash(prerequisiteSelectionPayload(selection));
    if (selectionDigest !== expectedDigest) return fail('STALE_PREREQUISITE_BINDING', 'The prerequisite selection changed. Review the current accepted outcomes.');
    for (const participant of [work.accountableOwner, work.assignee]) await createPrerequisiteSelection(work, await currentData(sql, work, participant));
    if (work.prerequisiteBinding) {
      const existing = await rawBinding(sql, work.scope, work.prerequisiteBinding);
      if (existing.selectionDigest === selectionDigest) return work.prerequisiteBinding;
    }
    const raw = { id: randomUUID(), scope: work.scope, selection, selectionDigest, capturedWorkRevision: work.revision, createdBy: { ...actorRef(actor), kind: 'human' as const }, createdAt: now() };
    const binding = PrerequisiteAcceptanceBindingSchema.parse({ ...raw, digest: hash(prerequisiteBindingPayload(raw)) });
    await putEntity(sql, 'prerequisite-binding', binding, true);
    return { id: binding.id, digest: binding.digest };
  }
  const provenance: Prerequisites['provenance'] = (work, binding, context) => {
    if (planned(work) && (!binding || !samePrerequisiteBinding(work.prerequisiteBinding, binding))) return fail('PREREQUISITE_BINDING_REQUIRED', 'A new candidate must retain its current prerequisite receipt.');
    return { ...(binding ? { prerequisiteBinding: binding } : {}), sourceRevision: work.revision, ...(context ? { contextBundleId: context.id } : {}) };
  };
  async function candidate(sql: SqlConnection, work: WorkItem, artifact: ArtifactVersion, actor: ActorRef): Promise<void> {
    await current(sql, work, work.prerequisiteBinding, actor);
    if ((planned(work) || artifact.prerequisiteBinding) && !samePrerequisiteBinding(work.prerequisiteBinding, artifact.prerequisiteBinding)) return fail('STALE_PREREQUISITE_BINDING', 'Submit a new candidate under the current reviewed prerequisites before collecting evidence or accepting it.');
  }
  async function workSources(sql: SqlConnection, work: WorkItem, actor: ActorRef, ancestry: ReadonlySet<string>, verified: Set<string>): Promise<void> {
    if (work.dependencyPlanBinding) {
      const { plan, decision } = await acceptedPlan(sql, work.scope, work.dependencyPlanBinding);
      const node = plan.nodes.find((entry) => entry.workItemId === work.id);
      if (!node || !decision.applied.some((entry) => entry.workItemId === work.id) || JSON.stringify([...node.dependencyIds].sort()) !== JSON.stringify([...work.dependencyIds].sort())) return fail('DEPENDENCY_INTEGRITY_FAILURE', 'The current dependency edges differ from their accepted revision.', 503);
      await services.recordsFor(sql, work.scope, node.businessBinding, actor, ancestry, verified);
    }
    for (const id of work.dependencyIds) {
      const predecessor = await entity<WorkItem>(sql, 'work', id, actor, false, false, ancestry, verified); assertScope(work.scope, predecessor.scope);
    }
    if (work.prerequisiteBinding) await retained(sql, work.scope, work.prerequisiteBinding, actor, ancestry, verified);
  }
  async function observation(sql: SqlConnection, work: WorkItem, actor: ActorRef): Promise<WorkReadiness['prerequisites'][number]> {
    if (work.status !== 'completed' || work.customerAcceptance !== 'accepted') return { workItemId: work.id, status: 'incomplete' };
    try {
      const records = await acceptanceRecords(sql, work, actor);
      return records ? { workItemId: work.id, status: 'accepted', acceptance: await prerequisiteAcceptance(records) } : { workItemId: work.id, status: 'acceptance-unavailable' };
    } catch (error) {
      if (denied(error)) throw error;
      if (error instanceof DomainError || error instanceof DependencyPlanApiError) return { workItemId: work.id, status: 'acceptance-unavailable' };
      throw error;
    }
  }
  async function readiness(sql: SqlConnection, work: WorkItem, actor: ActorRef): Promise<WorkReadiness> {
    if (!planned(work)) return WorkReadinessSchema.parse({ workItemId: work.id, workRevision: work.revision, requiresBinding: false, status: 'unplanned', prerequisites: [] });
    const observations: WorkReadiness['prerequisites'] = [];
    for (const id of work.dependencyIds) {
      const previous = await entity<WorkItem>(sql, 'work', id, actor); assertScope(work.scope, previous.scope);
      observations.push(await observation(sql, previous, actor));
    }
    const base = { workItemId: work.id, workRevision: work.revision, dependencyPlanBinding: work.dependencyPlanBinding, requiresBinding: true, prerequisites: observations };
    try {
      await acceptedPlan(sql, work.scope, work.dependencyPlanBinding);
      if (observations.some((entry) => entry.status !== 'accepted')) return WorkReadinessSchema.parse({ ...base, status: 'waiting' });
      const selection = await createPrerequisiteSelection(work, await currentData(sql, work, actor));
      for (const participant of [work.accountableOwner, work.assignee]) await createPrerequisiteSelection(work, await currentData(sql, work, participant));
      return WorkReadinessSchema.parse({ ...base, status: 'ready', selectionDigest: hash(prerequisiteSelectionPayload(selection)) });
    } catch (error) {
      if (denied(error)) throw error;
      if (error instanceof DomainError || error instanceof DependencyPlanApiError) return WorkReadinessSchema.parse({ ...base, status: 'invalid-plan' });
      throw error;
    }
  }
  async function head(sql: SqlConnection, scope: Scope): Promise<string | null> {
    return (await getEntity<{ scope: Scope; acceptedRevisionId: string }>(sql, 'dependency-plan-head', planId(scope)))?.acceptedRevisionId ?? null;
  }
  async function closure(sql: SqlConnection, scope: Scope, changes: readonly { workItemId: string; dependencyIds: string[] }[], actor: ActorRef) {
    const replacements = new Map(changes.map((entry) => [entry.workItemId, entry.dependencyIds]));
    const result = new Map<string, WorkItem>(); const done = new Set<string>();
    async function visit(id: string, ancestors: ReadonlySet<string>) {
      if (ancestors.has(id)) return fail('DEPENDENCY_CYCLE', 'The reviewed ordering would create a dependency cycle.');
      if (ancestors.size > MAX_DEPENDENCY_DEPTH || result.size >= MAX_DEPENDENCY_CLOSURE && !result.has(id)) return fail('DEPENDENCY_GRAPH_LIMIT', 'This dependency graph exceeds the supported depth or closure size.');
      if (done.has(id)) return;
      let work = result.get(id); if (!work) { work = await entity<WorkItem>(sql, 'work', id, actor); assertScope(scope, work.scope); result.set(id, work); }
      for (const dependency of replacements.get(id) ?? work.dependencyIds) await visit(dependency, new Set([...ancestors, id]));
      done.add(id);
    }
    for (const node of changes) await visit(node.workItemId, new Set()); return result;
  }
  async function editable(sql: SqlConnection, work: WorkItem, actor: ActorRef) {
    await entity(sql, 'work', work.id, actor, true);
    if (!['proposed', 'blocked', 'rework'].includes(work.status)) return fail('DEPENDENCY_PLAN_NOT_EDITABLE', 'Only proposed, blocked or rework items can receive a reviewed ordering change.');
    assertAcceptedRequirements(work, await services.currentRecords(sql, work));
    for (const kind of ['run', 'engineering-job', 'delivery-job']) {
      const jobs = await listEntities<{ workItemId: string; status: string; candidateOperationId?: string; candidateOutcome?: string }>(sql, kind, work.scope.engagementId);
      if (jobs.some((job) => job.workItemId === work.id && (['queued', 'running', 'dispatched', 'uncertain'].includes(job.status) || Boolean(job.candidateOperationId && !job.candidateOutcome)))) return fail('RECONCILIATION_REQUIRED', 'Stop or reconcile outstanding execution before changing this dependency plan.');
    }
  }
  async function graphAuthority(sql: SqlConnection, scope: Scope, changes: readonly { workItemId: string; dependencyIds: string[] }[], actor: ActorRef) {
    const graph = await closure(sql, scope, changes, actor);
    for (const node of changes) {
      const work = graph.get(node.workItemId)!;
      for (const participant of [work.accountableOwner, work.assignee]) {
        const visible = await closure(sql, scope, [node], participant);
        for (const id of node.dependencyIds) await observation(sql, visible.get(id)!, participant);
      }
    }
    return graph;
  }
  async function detail(sql: SqlConnection, revision: ReviewedDependencyPlanRevision, actor: ActorRef) {
    const graph = await closure(sql, revision.scope, revision.nodes, actor);
    for (const node of revision.nodes) {
      await services.recordsFor(sql, revision.scope, node.businessBinding, actor);
      // Removed identities remain part of the immutable review diff even after
      // the current Work no longer traverses them.
      for (const id of node.previousDependencyIds) {
        const previous = await entity<WorkItem>(sql, 'work', id, actor); assertScope(revision.scope, previous.scope);
      }
    }
    const observations = [];
    for (const id of [...new Set(revision.nodes.flatMap((node) => node.dependencyIds))]) observations.push(await observation(sql, graph.get(id)!, actor));
    const decision = await rawDecision(sql, revision);
    return DependencyPlanDetailSchema.parse({ revision, ...(decision ? { decision } : {}), observations });
  }
  async function authorizePlan(sql: SqlConnection, id: string, actor: ActorRef) { return detail(sql, await rawRevision(sql, id), actor); }
  app.get('/api/work-items/:id/readiness', async (context) => database.transaction(async (sql) => {
    const work = await entity<WorkItem>(sql, 'work', context.req.param('id'), context.get('actor'));
    return context.json(await readiness(sql, work, context.get('actor')));
  }));
  app.get('/api/dependency-plans/:id', async (context) => context.json(await authorizePlan(database, context.req.param('id'), context.get('actor'))));
  app.get('/api/prerequisite-bindings/:id', async (context) => {
    const raw = await getEntity<PrerequisiteAcceptanceBinding>(database, 'prerequisite-binding', context.req.param('id'));
    if (!raw) return fail('NOT_FOUND', 'The prerequisite receipt is unavailable.', 404);
    const binding = await rawBinding(database, raw.scope, { id: raw.id, digest: raw.digest });
    await services.workContainer(database, binding.selection.work.id, binding.scope, context.get('actor'));
    await retained(database, binding.scope, { id: binding.id, digest: binding.digest }, context.get('actor'));
    return context.json({ binding });
  });
  app.get('/api/engagements/:id/dependency-plans', async (context) => {
    const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), context.get('actor'));
    const plans = [];
    for (const record of await listEntities<ReviewedDependencyPlanRevision>(database, 'dependency-plan', engagement.scope.engagementId)) {
      try { plans.push(await authorizePlan(database, record.id, context.get('actor'))); } catch (error) { if (!denied(error)) throw error; }
    }
    const acceptedRevisionId = await head(database, engagement.scope);
    // Do not disclose an inaccessible current head through the collection.
    return context.json({ acceptedRevisionId: acceptedRevisionId && plans.some((entry) => entry.revision.id === acceptedRevisionId) ? acceptedRevisionId : null, plans });
  });
  app.post('/api/engagements/:id/dependency-plans', async (context) => {
    const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), context.get('actor'), true);
    const input = await services.parse(context, CreateDependencyPlanSchema);
    return context.json(await command(context, engagement.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must propose a reviewed dependency change.', 403);
      if (await head(sql, engagement.scope) !== input.expectedAcceptedRevisionId) return fail('STALE_DEPENDENCY_PLAN', 'The accepted dependency revision changed. Reload the plan before proposing an update.');
      const graph = await graphAuthority(sql, engagement.scope, input.changes, actor);
      const nodes = [];
      for (const change of input.changes) {
        const work = graph.get(change.workItemId)!; assertRevision(work.revision, change.expectedWorkRevision); await editable(sql, work, actor);
        nodes.push({ ...change, expectedPlanRevision: work.planRevision, businessBinding: work.businessBinding!, previousDependencyIds: work.dependencyIds });
      }
      const revisions = await listEntities<ReviewedDependencyPlanRevision>(sql, 'dependency-plan', engagement.scope.engagementId);
      const raw = { schemaVersion: 1 as const, id: randomUUID(), planId: planId(engagement.scope), scope: engagement.scope, revision: Math.max(0, ...revisions.map((entry) => entry.revision)) + 1, baseAcceptedRevisionId: input.expectedAcceptedRevisionId, nodes, reason: input.reason, createdBy: { ...actorRef(actor), kind: 'human' as const }, createdAt: now() };
      const revision = ReviewedDependencyPlanRevisionSchema.parse({ ...raw, digest: hash(reviewedDependencyPlanPayload(raw)) });
      await assertReviewedPlanChange(revision, { works: [...graph.values()], acceptedRequirements: await Promise.all(nodes.map(async (node) => ({ workItemId: node.workItemId, records: await services.currentRecords(sql, graph.get(node.workItemId)!) }))) });
      await putEntity(sql, 'dependency-plan', revision, true);
      await appendEvent(sql, { type: 'dependency-plan.proposed', scope: engagement.scope, aggregateId: revision.id, payload: { revisionId: revision.id } });
      return detail(sql, revision, actor);
    }, async (sql) => { await graphAuthority(sql, engagement.scope, input.changes, context.get('actor')); }), 201);
  });
  app.post('/api/dependency-plans/:id/decisions', async (context) => {
    const original = await rawRevision(database, context.req.param('id'));
    const input = await services.parse(context, DecideDependencyPlanSchema);
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must decide the exact dependency revision.', 403);
      const revision = await rawRevision(sql, original.id);
      if (input.expectedRevisionDigest !== revision.digest) return fail('STALE_DEPENDENCY_PLAN', 'The reviewed revision digest does not match.');
      if (await rawDecision(sql, revision)) return fail('DEPENDENCY_PLAN_DECIDED', 'This dependency revision already has its immutable decision.');
      const graph = await graphAuthority(sql, revision.scope, revision.nodes, actor);
      const applied: ReviewedDependencyPlanDecision['applied'] = [];
      if (input.outcome === 'accepted') {
        if (await head(sql, revision.scope) !== revision.baseAcceptedRevisionId) return fail('STALE_DEPENDENCY_PLAN', 'The accepted dependency plan changed while this proposal was under review.');
        await assertReviewedPlanChange(revision, { works: [...graph.values()], acceptedRequirements: await Promise.all(revision.nodes.map(async (node) => ({ workItemId: node.workItemId, records: await services.currentRecords(sql, graph.get(node.workItemId)!) }))) });
        for (const node of revision.nodes) {
          const work = graph.get(node.workItemId)!; assertRevision(work.revision, node.expectedWorkRevision); await editable(sql, work, actor);
          if (work.planRevision !== node.expectedPlanRevision || businessBindingPayload(work.businessBinding!) !== businessBindingPayload(node.businessBinding) || JSON.stringify([...work.dependencyIds].sort()) !== JSON.stringify([...node.previousDependencyIds].sort())) return fail('STALE_DEPENDENCY_PLAN', 'A changed work item no longer matches the reviewed snapshot.');
          applied.push({ workItemId: work.id, workRevision: work.revision + 1, planRevision: work.planRevision + 1 });
        }
      }
      const raw = { schemaVersion: 1 as const, id: randomUUID(), scope: revision.scope, revisionId: revision.id, revisionDigest: revision.digest, outcome: input.outcome, actor: { ...actorRef(actor), kind: 'human' as const }, reason: input.reason, applied, createdAt: now() };
      const decision = ReviewedDependencyPlanDecisionSchema.parse({ ...raw, digest: hash(reviewedDependencyPlanDecisionPayload(raw)) });
      await putEntity(sql, 'dependency-plan-decision', decision, true);
      if (decision.outcome === 'accepted') {
        for (const node of revision.nodes) {
          const currentWork = graph.get(node.workItemId)!;
          const { prerequisiteBinding: _previousReceipt, ...previous } = currentWork;
          const work = WorkItemSchema.parse({ ...previous, revision: currentWork.revision + 1, dependencyIds: node.dependencyIds, planRevision: currentWork.planRevision + 1, businessBinding: { ...currentWork.businessBinding!, planRevision: currentWork.planRevision + 1 }, dependencyPlanBinding: { revisionId: revision.id, revisionDigest: revision.digest, decisionId: decision.id, decisionDigest: decision.digest }, updatedAt: now() });
          await putEntity(sql, 'work', work);
        }
        // Fresh walks see every changed row together. A source backedge or an
        // unreadable resulting graph rolls the entire decision and outbox back.
        for (const node of revision.nodes) for (const participant of [actor, graph.get(node.workItemId)!.accountableOwner, graph.get(node.workItemId)!.assignee]) {
          try { await entity(sql, 'work', node.workItemId, participant); }
          catch (error) { if (denied(error)) return fail('DEPENDENCY_SOURCE_INVALID', 'The reviewed plan would create an unsupported or inaccessible source dependency.'); throw error; }
        }
        await putEntity(sql, 'dependency-plan-head', { id: planId(revision.scope), scope: revision.scope, acceptedRevisionId: revision.id });
        for (const node of revision.nodes) await appendEvent(sql, { type: 'work.dependencies-reviewed', scope: revision.scope, aggregateId: node.workItemId, payload: { workItem: await getEntity(sql, 'work', node.workItemId), revisionId: revision.id } });
      }
      await appendEvent(sql, { type: 'dependency-plan.decided', scope: revision.scope, aggregateId: revision.id, payload: { revisionId: revision.id, decisionId: decision.id } });
      return detail(sql, revision, actor);
    }, async (sql) => { await authorizePlan(sql, original.id, context.get('actor')); }), 201);
  });
  return { capture, current, retained, same: samePrerequisiteBinding, provenance, container: (sql: SqlConnection, scope: Scope, workItemId: string, actor: ActorRef) => services.workContainer(sql, workItemId, scope, actor), candidate, readiness, rawBinding, acceptedPlan, authorizePlan, workSources };
}
