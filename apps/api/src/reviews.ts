import { createHash, randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  DEFAULT_REVIEW_POLICY_MODE, ReviewPolicySchema, ReviewPolicyModeSchema, ReviewPolicyCurrentSchema, DeliverableReviewRevocationSchema,
  DeliverableReviewAssignmentSchema, DeliverableReviewExecutionSchema, DeliverableReviewRuntimeInputSchema,
  DeliverableReviewCheckpointSchema, EvidenceSchema, DecisionSchema, WorkItemSchema, ActorSchema,
  canonicalReviewPayload, reviewPolicyPayload, deliverableReviewAssignmentPayload, deliverableReviewExecutionPayload,
  sameReviewPolicy, businessBindingPayload,
  type Actor, type ActorRef, type Scope, type Membership, type WorkItem, type ArtifactVersion,
  type ReviewPolicy, type DeliverableReviewAssignment, type DeliverableReviewExecution, type DeliverableReviewCheckpoint,
  type Evidence, type Decision, type ContextBundle, type DocumentRun, type AcceptedRequirementRecords,
} from '@coform/contracts';
import { assertScope, assertRevision, assertHumanAdministrator, assertReviewActor, requiresIndependentReview, assertBusinessEvidence, transitionWorkItem, sameActor } from '@coform/domain';
import { appendEvent, getEntity, putEntity, type Database, type SqlConnection, type Row } from '@coform/persistence';
import type { registerRequirementRoutes } from './requirements.js';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
type Services = {
  database: Database;
  assertSession(context: ApiContext, sql: SqlConnection): Promise<void>;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<T>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean): Promise<Membership>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  readArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  requirements: ReturnType<typeof registerRequirementRoutes>;
  fenceWork(sql: SqlConnection, work: WorkItem, reason: string): Promise<number>;
};
export class ReviewApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: 403 | 404 | 409 | 503 = 409) { super(message); }
}
const fail = (code: string, message: string, status: ReviewApiError['status'] = 409): never => { throw new ReviewApiError(code, message, status); };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const now = () => new Date().toISOString();
const ref = ({ id, kind }: ActorRef): ActorRef => ({ id, kind });
const same = (a: unknown, b: unknown) => canonicalReviewPayload(a) === canonicalReviewPayload(b);
const nonService = (actor: ActorRef) => { if (actor.kind !== 'human') fail('HUMAN_DECISION_REQUIRED', 'A person must configure review policy or assign a reviewer.', 403); };

export function registerReviewRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services) {
  const { database, entity, command, parse, requirements } = services;
  async function policyRecord(sql: SqlConnection, policy: ReviewPolicy): Promise<ReviewPolicy> {
    const stored = ReviewPolicySchema.parse(await getEntity(sql, 'review-policy', policy.id));
    if (!same(stored, policy) || hash(reviewPolicyPayload(stored)) !== stored.digest) return fail('REVIEW_INTEGRITY', 'The immutable review policy changed.', 503);
    return stored;
  }
  async function policy(sql: SqlConnection, scope: Scope): Promise<ReviewPolicy | null> {
    const raw = await getEntity(sql, 'review-policy-current', scope.engagementId);
    if (!raw) return null;
    const current = ReviewPolicyCurrentSchema.parse(raw);
    assertScope(scope, current.scope);
    const stored = ReviewPolicySchema.parse(await getEntity(sql, 'review-policy', current.policyId));
    assertScope(scope, stored.scope);
    if (stored.digest !== current.policyDigest) return fail('REVIEW_INTEGRITY', 'The selected review policy pointer changed.', 503);
    return policyRecord(sql, stored);
  }
  async function writePolicy(sql: SqlConnection, scope: Scope, actor: ActorRef, mode: ReviewPolicy['mode'], revision: number): Promise<ReviewPolicy> {
    nonService(actor);
    const value = ReviewPolicySchema.parse({ schemaVersion: 1, id: randomUUID(), scope, revision, mode, createdBy: ref(actor), createdAt: now(), digest: '0'.repeat(64) });
    value.digest = hash(reviewPolicyPayload(value));
    await putEntity(sql, 'review-policy', value, true);
    await putEntity(sql, 'review-policy-current', ReviewPolicyCurrentSchema.parse({ id: scope.engagementId, scope, policyId: value.id, policyDigest: value.digest }));
    await appendEvent(sql, { type: 'review.policy-changed', scope, aggregateId: value.id, payload: { policy: value } });
    return value;
  }
  async function ensurePolicy(sql: SqlConnection, scope: Scope, actor: ActorRef): Promise<ReviewPolicy> {
    return await policy(sql, scope) ?? writePolicy(sql, scope, actor, DEFAULT_REVIEW_POLICY_MODE, 1);
  }
  async function rawAssignment(sql: SqlConnection, id: string): Promise<DeliverableReviewAssignment> {
    const raw = await getEntity(sql, 'deliverable-review-assignment', id);
    if (!raw) return fail('NOT_FOUND', 'The review assignment is unavailable.', 404);
    const assignment = DeliverableReviewAssignmentSchema.parse(raw);
    if (hash(deliverableReviewAssignmentPayload(assignment)) !== assignment.digest || !sameReviewPolicy(assignment.policy, assignment.targetWork.reviewPolicy) || assignment.targetWork.artifactVersionId !== assignment.artifact.id) return fail('REVIEW_INTEGRITY', 'The immutable review assignment changed.', 503);
    assertScope(assignment.scope, assignment.targetWork.scope); await policyRecord(sql, assignment.policy);
    return assignment;
  }
  async function assignmentSources(sql: SqlConnection, assignment: DeliverableReviewAssignment, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<ArtifactVersion> {
    await entity(sql, 'work', assignment.targetWork.id, actor, false, false, ancestry, verified);
    const artifact = await services.readArtifact(await entity<ArtifactVersion>(sql, 'artifact', assignment.artifact.id, actor, false, false, ancestry, verified));
    assertScope(assignment.scope, artifact.scope);
    if (artifact.digest !== assignment.artifact.digest || artifact.revision !== assignment.artifact.revision || hash(artifact.body) !== artifact.digest.replace(/^sha256:/, '')) return fail('REVIEW_INTEGRITY', 'The review candidate differs from its immutable bytes.', 503);
    for (const id of assignment.targetWork.inputArtifactIds ?? []) await entity(sql, 'artifact', id, actor, false, false, ancestry, verified);
    if (!assignment.targetWork.businessBinding) return fail('REVIEW_INTEGRITY', 'The original accepted review conditions are unavailable.', 503);
    await requirements.recordsFor(sql, assignment.scope, assignment.targetWork.businessBinding, actor, ancestry, verified);
    return artifact;
  }
  async function currentAssignment(sql: SqlConnection, assignment: DeliverableReviewAssignment): Promise<{ work: WorkItem; artifact: ArtifactVersion; records: AcceptedRequirementRecords[] }> {
    const revocation = await getEntity(sql, 'deliverable-review-revocation', assignment.id);
    if (revocation) { const retained = DeliverableReviewRevocationSchema.parse(revocation); assertScope(assignment.scope, retained.scope); if (retained.assignmentDigest !== assignment.digest) return fail('REVIEW_INTEGRITY', 'The review withdrawal differs from its original assignment.', 503); return fail('REVIEW_REVOKED', 'This review assignment was withdrawn.'); }
    const work = WorkItemSchema.parse(await entity(sql, 'work', assignment.targetWork.id, assignment.requestedBy, true, true));
    if (!same(work, assignment.targetWork) || !['verifying', 'waiting-for-decision'].includes(work.status)) return fail('STALE_REVIEW', 'The task, candidate, conditions, or review policy changed. Assign a fresh review.');
    const artifact = await assignmentSources(sql, assignment, assignment.reviewer);
    await assignmentSources(sql, assignment, assignment.requestedBy);
    await services.membership(sql, assignment.reviewer, assignment.scope, true);
    assertReviewActor(work, artifact, assignment.reviewer);
    return { work, artifact, records: await requirements.currentRecords(sql, work) };
  }
  async function taskAssignment(sql: SqlConnection, work: Pick<WorkItem, 'id' | 'scope' | 'documentTask' | 'assignee'>, live = false): Promise<DeliverableReviewAssignment | undefined> {
    if (work.documentTask?.kind !== 'review-deliverable') return;
    const assignment = await rawAssignment(sql, work.documentTask.targetId); assertScope(work.scope, assignment.scope);
    if (assignment.digest !== work.documentTask.targetDigest || assignment.reviewWorkItemId !== work.id || !sameActor(assignment.reviewer, work.assignee)) return fail('REVIEW_INTEGRITY', 'This task no longer matches its assigned review.', 503);
    if (live) await currentAssignment(sql, assignment);
    return assignment;
  }
  async function taskSources(sql: SqlConnection, work: WorkItem, actor: ActorRef, ancestry: ReadonlySet<string>, verified: Set<string>): Promise<void> {
    const assignment = await taskAssignment(sql, work);
    if (assignment) await assignmentSources(sql, assignment, actor, ancestry, verified);
  }
  async function candidateInput(sql: SqlConnection, work: WorkItem): Promise<ArtifactVersion | undefined> {
    const assignment = await taskAssignment(sql, work, true);
    if (!assignment) return;
    return assignmentSources(sql, assignment, work.assignee);
  }
  async function admission(sql: SqlConnection, work: WorkItem): Promise<void> {
    const assignment = await taskAssignment(sql, work, true);
    if (!assignment) return;
    const completed = await sql.query<Row>("SELECT id FROM entities WHERE kind='deliverable-review-execution' AND engagement_id=$1 AND body->'assignment'->>'id'=$2 LIMIT 1", [work.scope.engagementId, assignment.id]);
    if (completed.length) return fail('FRESH_REVIEW_REQUIRED', 'This assigned review already has a retained result. Preserve its outcome and explicitly assign a fresh review.');
    const prior = await sql.query<Row>("SELECT id FROM entities WHERE kind='run' AND engagement_id=$1 AND body->>'workItemId'=$2 LIMIT 1", [work.scope.engagementId, work.id]);
    if (prior.length) return fail('FRESH_REVIEW_REQUIRED', 'This assigned review already has an attempt. Preserve its outcome and explicitly assign a fresh review.');
  }
  async function forRun(sql: SqlConnection, run: DocumentRun, live: boolean): Promise<DeliverableReviewAssignment | undefined> {
    if (run.documentTask?.kind !== 'review-deliverable') return;
    const assignment = await taskAssignment(sql, { id: run.workItemId, scope: run.scope, documentTask: run.documentTask, assignee: run.actor }, live);
    const work = WorkItemSchema.parse(await getEntity(sql, 'work', run.workItemId));
    if (!assignment || !sameActor(work.assignee, run.actor) || !same(work.documentTask, run.documentTask) || !sameReviewPolicy(work.reviewPolicy, assignment.policy) || !work.businessBinding || !run.businessBinding || businessBindingPayload(work.businessBinding) !== businessBindingPayload(run.businessBinding) || businessBindingPayload(work.businessBinding) !== businessBindingPayload(assignment.targetWork.businessBinding!)) return fail('REVIEW_INTEGRITY', 'The review run differs from its original assignment.', 503);
    return assignment;
  }
  async function runtimeInput(sql: SqlConnection, run: DocumentRun, bundle: ContextBundle) {
    const assignment = await forRun(sql, run, true); if (!assignment) return;
    const artifact = await assignmentSources(sql, assignment, run.actor);
    const records = await requirements.recordsFor(sql, assignment.scope, assignment.targetWork.businessBinding!, run.actor);
    return DeliverableReviewRuntimeInputSchema.parse({ assignment: { id: assignment.id, digest: assignment.digest }, target: { workItemId: assignment.targetWork.id, workRevision: assignment.targetWork.revision, policyDigest: assignment.policy.digest },
      title: `Review: ${assignment.targetWork.title}`.slice(0, 240), objective: bundle.objective, contextBundle: bundle,
      artifact: { id: artifact.id, revision: artifact.sourceRevision, digest: artifact.digest, mediaType: artifact.mediaType, body: artifact.body },
      conditions: records.map(record => ({ id: record.version.id, digest: record.version.digest, acceptanceId: record.acceptance.id, title: record.version.title, body: record.artifact.body })),
      ...(assignment.targetWork.documentProfile ? { documentProfile: assignment.targetWork.documentProfile } : {}),
    });
  }
  async function humanEvidence(sql: SqlConnection, work: WorkItem, artifact: ArtifactVersion, actor: ActorRef, assignmentId?: string) {
    if (actor.kind !== 'human') return fail('REVIEW_EXECUTION_REQUIRED', 'Agent reviews must be recorded by their authorized, fenced execution.', 403);
    if (work.reviewPolicy) await policyRecord(sql, work.reviewPolicy);
    if (requiresIndependentReview(work.reviewPolicy) && artifact.attributionComplete !== true) return fail('ATTRIBUTION_INCOMPLETE', 'Independent review requires complete implementation authorship history.');
    assertReviewActor(work, artifact, actor);
    if (!assignmentId) {
      if (work.reviewPolicy?.mode === 'any-assigned-reviewer') return fail('REVIEW_ASSIGNMENT_REQUIRED', 'Assign this reviewer before recording evidence.');
      return undefined;
    }
    const assignment = await rawAssignment(sql, assignmentId); await currentAssignment(sql, assignment);
    if (assignment.targetWork.id !== work.id || assignment.artifact.id !== artifact.id || !sameActor(assignment.reviewer, actor)) return fail('REVIEW_ASSIGNMENT_REQUIRED', 'This review is assigned to another actor or candidate.', 403);
    return { id: assignment.id, digest: assignment.digest };
  }
  async function rawExecution(sql: SqlConnection, runId: string): Promise<DeliverableReviewExecution> {
    const receipt = DeliverableReviewExecutionSchema.parse(await getEntity(sql, 'deliverable-review-execution', runId));
    if (hash(deliverableReviewExecutionPayload(receipt)) !== receipt.digest || receipt.id !== runId || receipt.execution.runId !== runId || hash(canonicalReviewPayload(receipt.result)) !== receipt.execution.resultDigest || !same(receipt.assignment, receipt.execution.assignment)) return fail('REVIEW_INTEGRITY', 'The retained review result changed.', 503);
    return receipt;
  }
  async function authorizeEvidence(sql: SqlConnection, evidence: Evidence, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<void> {
    if (evidence.reviewPolicy) await policyRecord(sql, evidence.reviewPolicy);
    if (!evidence.reviewAssignment) {
      if (evidence.reviewExecution || evidence.createdBy.kind === 'agent' && evidence.purpose === 'business-acceptance') return fail('REVIEW_INTEGRITY', 'The agent evidence has no original review assignment.', 503);
      return;
    }
    const assignment = await rawAssignment(sql, evidence.reviewAssignment.id);
    if (assignment.digest !== evidence.reviewAssignment.digest || assignment.targetWork.id !== evidence.workItemId || assignment.artifact.id !== evidence.artifactVersionId || !sameActor(assignment.reviewer, evidence.createdBy) || !sameReviewPolicy(assignment.policy, evidence.reviewPolicy)) return fail('REVIEW_INTEGRITY', 'The evidence differs from its original review assignment.', 503);
    await assignmentSources(sql, assignment, actor, ancestry, verified);
    if (evidence.createdBy.kind === 'agent') {
      if (!evidence.reviewExecution) return fail('REVIEW_INTEGRITY', 'Agent evidence has no execution receipt.', 503);
      const receipt = await rawExecution(sql, evidence.reviewExecution.runId);
      const check = receipt.result.checks.find(check => check.requirementVersion === evidence.requirementVersion);
      if (!receipt.evidenceIds.includes(evidence.id) || !same(receipt.execution, evidence.reviewExecution) || !sameActor(receipt.reviewer, evidence.createdBy) || !check || check.result !== evidence.result || check.summary !== evidence.summary || !same(check.disciplineReview, evidence.disciplineReview)) return fail('REVIEW_INTEGRITY', 'The evidence differs from its actual review execution result.', 503);
    }
  }
  async function evidenceCurrent(sql: SqlConnection, evidence: Evidence): Promise<void> {
    if (evidence.reviewAssignment) await currentAssignment(sql, await rawAssignment(sql, evidence.reviewAssignment.id));
  }
  async function authorizeDecision(sql: SqlConnection, decision: Decision, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<void> {
    if (decision.reviewPolicy) await policyRecord(sql, decision.reviewPolicy);
    if (decision.actor.kind !== 'agent') {
      if (decision.reviewExecution) return fail('REVIEW_INTEGRITY', 'A person’s decision cannot claim an agent execution receipt.', 503);
      return;
    }
    if (!decision.reviewAssignment || !decision.reviewExecution) return fail('REVIEW_INTEGRITY', 'The agent decision has no original assigned execution.', 503);
    const assignment = await rawAssignment(sql, decision.reviewAssignment.id);
    const receipt = await rawExecution(sql, decision.reviewExecution.runId);
    assertScope(decision.scope, assignment.scope); assertScope(decision.scope, receipt.scope);
    const allPassed = receipt.result.checks.every(check => check.result === 'passed');
    const failed = receipt.result.checks.some(check => check.result === 'failed');
    const outcome = allPassed ? 'accepted' : failed ? 'rejected' : undefined;
    if (assignment.decision !== 'review-and-decide' || !same(decision.reviewAssignment, receipt.assignment)
      || assignment.digest !== decision.reviewAssignment.digest || !same(receipt.execution, decision.reviewExecution)
      || receipt.decisionId !== decision.id || !sameActor(assignment.reviewer, decision.actor) || !sameActor(receipt.reviewer, decision.actor)
      || !sameReviewPolicy(assignment.policy, decision.reviewPolicy) || assignment.targetWork.id !== decision.workItemId
      || assignment.targetWork.revision !== decision.workRevision || assignment.artifact.id !== decision.artifactVersionId
      || assignment.artifact.digest !== decision.artifactDigest || !same(assignment.targetWork.acceptanceRequirementVersions, decision.requirementVersions)
      || assignment.targetWork.planRevision !== decision.planRevision || assignment.targetWork.policyVersion !== decision.policyVersion
      || !same(receipt.evidenceIds, decision.evidenceIds) || outcome !== decision.outcome || receipt.result.summary !== decision.reason) {
      return fail('REVIEW_INTEGRITY', 'The decision differs from its actual assigned review result.', 503);
    }
    await assignmentSources(sql, assignment, actor, ancestry, verified);
  }
  async function publish(sql: SqlConnection, run: DocumentRun, bundle: ContextBundle, raw: DeliverableReviewCheckpoint) {
    const input = DeliverableReviewCheckpointSchema.parse(raw);
    const assignment = await forRun(sql, run, true); if (!assignment) return fail('REVIEW_OPERATION_REQUIRED', 'This execution cannot publish review evidence.', 403);
    const { work, artifact, records } = await currentAssignment(sql, assignment);
    await runtimeInput(sql, run, bundle);
    if (input.assignmentDigest !== assignment.digest || input.contextBundleDigest !== bundle.digest || run.contextBundleId !== bundle.id || run.contextBundleDigest !== bundle.digest || !run.attemptId || !run.workerId || !run.executionDeadlineAt) return fail('STALE_REVIEW', 'The review result differs from its dispatched assignment or context.');
    if (input.result.checks.length !== records.length || records.some(record => !input.result.checks.some(check => check.requirementVersion === record.version.id))) return fail('INCOMPLETE_REVIEW', 'The agent must report each selected condition exactly once.');
    const execution = { assignment: { id: assignment.id, digest: assignment.digest }, runId: run.id, attemptId: run.attemptId, workerId: run.workerId, fencingGeneration: run.fencingGeneration, contextBundleId: bundle.id, contextBundleDigest: bundle.digest, resultDigest: hash(canonicalReviewPayload(input.result)) };
    const evidence = input.result.checks.map(check => {
      const record = records.find(record => record.version.id === check.requirementVersion)!;
      const result = EvidenceSchema.parse({ id: randomUUID(), scope: work.scope, workItemId: work.id, artifactVersionId: artifact.id, artifactDigest: artifact.digest,
        requirementDigest: record.version.digest, acceptanceId: record.acceptance.id,
        purpose: 'business-acceptance', environment: `agent-review:${run.id}`, evaluatorVersion: 'agent-review@1', createdBy: run.actor,
        ...check, createdAt: now(), reviewPolicy: assignment.policy, reviewAssignment: execution.assignment, reviewExecution: execution });
      assertBusinessEvidence(work, artifact, record, result); return result;
    });
    let decision: Decision | undefined; let targetWork = work;
    const allPassed = evidence.every(item => item.result === 'passed'); const failed = evidence.some(item => item.result === 'failed');
    if (assignment.decision === 'review-and-decide' && (allPassed || failed)) {
      decision = DecisionSchema.parse({ id: randomUUID(), scope: work.scope, workItemId: work.id, workRevision: work.revision, artifactVersionId: artifact.id, artifactDigest: artifact.digest,
        requirementVersions: work.acceptanceRequirementVersions, planRevision: work.planRevision, policyVersion: work.policyVersion,
        evidenceIds: evidence.map(item => item.id), actor: run.actor, outcome: allPassed ? 'accepted' : 'rejected', reason: input.result.summary, createdAt: now(),
        reviewPolicy: assignment.policy, reviewAssignment: execution.assignment, reviewExecution: execution });
      targetWork = allPassed ? transitionWorkItem(work, 'completed', work.revision, now(), { artifact, evidence, decision, requirements: records })
        : { ...transitionWorkItem(work, 'rework', work.revision, now()), customerAcceptance: 'rejected' };
    }
    const receipt = DeliverableReviewExecutionSchema.parse({ id: run.id, scope: work.scope, assignment: execution.assignment, execution, reviewer: run.actor, result: input.result, evidenceIds: evidence.map(item => item.id), ...(decision ? { decisionId: decision.id } : {}), createdAt: now(), digest: '0'.repeat(64) });
    receipt.digest = hash(deliverableReviewExecutionPayload(receipt));
    await putEntity(sql, 'deliverable-review-execution', receipt, true);
    for (const item of evidence) { await putEntity(sql, 'evidence', item, true); await appendEvent(sql, { type: 'evidence.recorded', scope: work.scope, aggregateId: item.id, payload: { evidence: item } }); }
    if (decision) { await putEntity(sql, 'decision', decision, true); await putEntity(sql, 'work', targetWork); await appendEvent(sql, { type: 'work.decision', scope: work.scope, aggregateId: work.id, payload: { workItem: targetWork, decision } }); }
    return receipt;
  }

  app.get('/api/engagements/:id/review-policy', context => database.transaction(async sql => {
    context.header('Cache-Control', 'private, no-store');
    await sql.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ ONLY');
    await sql.query("SET LOCAL statement_timeout='10s'");
    await sql.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', [context.req.param('id')]);
    await services.assertSession(context, sql);
    const actor = context.get('actor'); const engagement = await entity<{ scope: Scope }>(sql, 'engagement', context.req.param('id'), actor);
    const member = await services.membership(sql, actor, engagement.scope);
    const current = await policy(sql, engagement.scope);
    await services.assertSession(context, sql);
    return context.json({ policy: current, defaultMode: DEFAULT_REVIEW_POLICY_MODE, canConfigure: actor.kind === 'human' && member.role === 'admin' });
  }));
  app.post('/api/engagements/:id/review-policy', async context => {
    const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedPolicyDigest: z.string().nullable(), mode: ReviewPolicyModeSchema }));
    const administrator = async (sql: SqlConnection) => assertHumanAdministrator(context.get('actor'), await services.membership(sql, context.get('actor'), engagement.scope, true));
    return context.json(await command(context, engagement.scope, input, async (sql, actor) => {
      await administrator(sql); const current = await policy(sql, engagement.scope);
      if ((current?.digest ?? null) !== input.expectedPolicyDigest) return fail('REVISION_CONFLICT', 'The review policy changed. Review the current settings.');
      return { policy: await writePolicy(sql, engagement.scope, actor, input.mode, (current?.revision ?? 0) + 1) };
    }, administrator));
  });
  app.post('/api/work-items/:id/review-policy', async context => {
    const original = await entity<WorkItem>(database, 'work', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: z.number().int().positive(), expectedPolicyDigest: z.string().nullable() }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      nonService(actor); const work = await entity<WorkItem>(sql, 'work', original.id, actor, true, true); assertRevision(work.revision, input.expectedRevision);
      if (['running', 'completed', 'cancelled'].includes(work.status) || work.documentTask?.kind === 'review-deliverable') return fail('REVIEW_POLICY_LOCKED', 'Stop running execution first. Closed tasks retain their policy; create a follow-up task for new work.');
      const current = await policy(sql, work.scope); if ((current?.digest ?? null) !== input.expectedPolicyDigest) return fail('REVISION_CONFLICT', 'The engagement review policy changed.');
      const selected = current ?? await ensurePolicy(sql, work.scope, actor);
      await services.fenceWork(sql, work, 'The task review policy changed. Existing review evidence is retained under its original policy.');
      const workItem = WorkItemSchema.parse({ ...work, reviewPolicy: selected, revision: work.revision + 1, updatedAt: now() });
      await putEntity(sql, 'work', workItem); await appendEvent(sql, { type: 'work.review-policy-changed', scope: work.scope, aggregateId: work.id, payload: { workItem } });
      return { workItem };
    }, async sql => { nonService(context.get('actor')); await entity(sql, 'work', original.id, context.get('actor'), true); }));
  });
  app.get('/api/work-items/:id/reviews', context => database.transaction(async sql => {
    context.header('Cache-Control', 'private, no-store');
    await sql.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ ONLY');
    await sql.query("SET LOCAL statement_timeout='10s'");
    const raw = await getEntity<WorkItem>(sql, 'work', context.req.param('id'));
    if (!raw) return fail('NOT_FOUND', 'The task is unavailable.', 404);
    await sql.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', [raw.scope.engagementId]);
    await services.assertSession(context, sql);
    const actor = context.get('actor'); const work = await entity<WorkItem>(sql, 'work', context.req.param('id'), actor);
    const rows = work.documentTask?.kind === 'review-deliverable' ? [{ id: work.documentTask.targetId }] : await sql.query<{ id: string }>("SELECT id FROM entities WHERE kind='deliverable-review-assignment' AND engagement_id=$1 AND body->'targetWork'->>'id'=$2 ORDER BY created_at DESC LIMIT 64", [work.scope.engagementId, work.id]);
    const reviews = [];
    for (const row of rows) {
      const assignment = await rawAssignment(sql, row.id); await assignmentSources(sql, assignment, actor);
      const revocation = await getEntity(sql, 'deliverable-review-revocation', assignment.id);
      const reviewerWork = assignment.reviewWorkItemId ? await entity<WorkItem>(sql, 'work', assignment.reviewWorkItemId, actor) : undefined;
      reviews.push({ assignment, revoked: Boolean(revocation), ...(reviewerWork ? { work: reviewerWork } : {}) });
    }
    await services.assertSession(context, sql);
    return context.json({ reviews });
  }));
  app.post('/api/work-items/:id/reviews', async context => {
    const original = await entity<WorkItem>(database, 'work', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: z.number().int().positive(), artifactVersionId: z.string().min(1).max(128), reviewerId: z.string().min(1).max(128), decision: z.enum(['evidence-only', 'review-and-decide']) }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      nonService(actor); const work = WorkItemSchema.parse(await entity(sql, 'work', original.id, actor, true, true)); assertRevision(work.revision, input.expectedRevision);
      if (!work.reviewPolicy) return fail('REVIEW_POLICY_REQUIRED', 'Select the current review policy for this older task first.');
      if (!['verifying', 'waiting-for-decision'].includes(work.status) || work.documentTask?.kind === 'review-deliverable' || work.artifactVersionId !== input.artifactVersionId) return fail('NOT_REVIEWABLE', 'Choose the current deliverable of a task awaiting review.');
      if (work.reviewPolicy.mode === 'none') return fail('REVIEW_NOT_REQUIRED', 'This task has no additional review requirement; record a human acceptance decision.');
      await policyRecord(sql, work.reviewPolicy);
      const reviewer = ActorSchema.parse(await getEntity(sql, 'actor', input.reviewerId)); await services.membership(sql, reviewer, work.scope, true);
      const artifact = await services.readArtifact(await entity<ArtifactVersion>(sql, 'artifact', input.artifactVersionId, reviewer));
      await entity(sql, 'artifact', artifact.id, actor); assertReviewActor(work, artifact, reviewer);
      await requirements.currentRecords(sql, work);
      const count = await sql.query<Row>("SELECT id FROM entities WHERE kind='deliverable-review-assignment' AND engagement_id=$1 AND body->'targetWork'->>'id'=$2 LIMIT 64", [work.scope.engagementId, work.id]);
      if (count.length >= 64) return fail('REVIEW_LIMIT', 'This task has reached its retained review assignment limit.');
      const reviewWorkId = reviewer.kind === 'agent' ? randomUUID() : undefined;
      const assignment = DeliverableReviewAssignmentSchema.parse({ id: randomUUID(), scope: work.scope, targetWork: work, artifact: { id: artifact.id, revision: artifact.revision, digest: artifact.digest }, policy: work.reviewPolicy, reviewer: ref(reviewer), requestedBy: ref(actor), decision: input.decision, ...(reviewWorkId ? { reviewWorkItemId: reviewWorkId } : {}), createdAt: now(), digest: '0'.repeat(64) });
      assignment.digest = hash(deliverableReviewAssignmentPayload(assignment));
      await assignmentSources(sql, assignment, reviewer); await assignmentSources(sql, assignment, actor);
      await putEntity(sql, 'deliverable-review-assignment', assignment, true);
      let reviewWork: WorkItem | undefined;
      if (reviewWorkId) {
        reviewWork = WorkItemSchema.parse({ id: reviewWorkId, scope: work.scope, revision: 1, title: `Review: ${work.title}`.slice(0, 240), objective: `Review the exact assigned deliverable against every accepted condition. Report only observations supported by the supplied bytes. External checks that cannot be observed must be inconclusive. ${input.decision === 'review-and-decide' ? 'You are assigned to record the resulting acceptance decision when all conditions pass, or request changes when a condition fails.' : 'Record evidence only; do not decide acceptance.'}`,
          status: 'proposed', executionKind: 'document', documentTask: { kind: 'review-deliverable', targetId: assignment.id, targetDigest: assignment.digest }, reviewPolicy: work.reviewPolicy,
          customerAcceptance: 'pending', accountableOwner: ref(actor), assignee: ref(reviewer), contributors: [], dependencyIds: [], acceptanceRequirementVersions: work.acceptanceRequirementVersions,
          businessBinding: work.businessBinding, planRevision: work.planRevision, policyVersion: work.policyVersion, inputArtifactIds: work.inputArtifactIds ?? [], ...(work.origin ? { origin: work.origin } : {}), createdAt: now(), updatedAt: now() });
        await putEntity(sql, 'work', reviewWork); await appendEvent(sql, { type: 'work.created', scope: work.scope, aggregateId: reviewWork.id, payload: { workItem: reviewWork } });
      }
      await appendEvent(sql, { type: 'review.assigned', scope: work.scope, aggregateId: work.id, payload: { assignmentId: assignment.id, reviewer: assignment.reviewer } });
      return { assignment, ...(reviewWork ? { work: reviewWork } : {}) };
    }, async sql => { nonService(context.get('actor')); await entity(sql, 'work', original.id, context.get('actor'), true); await entity(sql, 'artifact', input.artifactVersionId, context.get('actor')); }), 201);
  });
  app.post('/api/reviews/:id/revoke', async context => {
    const original = await rawAssignment(database, context.req.param('id')); await assignmentSources(database, original, context.get('actor'));
    const input = await parse(context, z.strictObject({ expectedDigest: z.string(), reason: z.string().trim().min(1).max(2000) }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      nonService(actor); const assignment = await rawAssignment(sql, original.id); await entity(sql, 'work', assignment.targetWork.id, actor, true);
      if (assignment.digest !== input.expectedDigest) return fail('REVISION_CONFLICT', 'The review assignment differs from the selected version.');
      if (await getEntity(sql, 'deliverable-review-revocation', assignment.id)) return fail('REVIEW_REVOKED', 'The review was already withdrawn.');
      const revocation = DeliverableReviewRevocationSchema.parse({ id: assignment.id, scope: assignment.scope, assignmentDigest: assignment.digest, actor: ref(actor), reason: input.reason, createdAt: now() });
      await putEntity(sql, 'deliverable-review-revocation', revocation, true);
      if (assignment.reviewWorkItemId) {
        const work = WorkItemSchema.parse(await getEntity(sql, 'work', assignment.reviewWorkItemId)); await services.fenceWork(sql, work, 'The review assignment was withdrawn.');
        if (!['completed', 'cancelled'].includes(work.status)) { const workItem = WorkItemSchema.parse({ ...work, revision: work.revision + 1, status: 'cancelled', updatedAt: now() }); await putEntity(sql, 'work', workItem); await appendEvent(sql, { type: 'work.updated', scope: work.scope, aggregateId: work.id, payload: { workItem } }); }
      }
      await appendEvent(sql, { type: 'review.revoked', scope: assignment.scope, aggregateId: assignment.targetWork.id, payload: { assignmentId: assignment.id } }); return { revocation };
    }, async sql => { nonService(context.get('actor')); await assignmentSources(sql, original, context.get('actor')); }));
  });
  return { policy, ensurePolicy, policyRecord, rawAssignment, assignmentSources, currentAssignment, taskSources, candidateInput, admission, forRun, runtimeInput, humanEvidence, authorizeEvidence, authorizeDecision, evidenceCurrent, publish, rawExecution };
}
