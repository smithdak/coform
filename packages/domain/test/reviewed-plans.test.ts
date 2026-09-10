import { describe, expect, it } from 'vitest';
import {
  MAX_DEPENDENCY_DEPTH, MAX_DEPENDENCY_CLOSURE, PrerequisiteAcceptanceBindingSchema,
  ReviewedDependencyPlanDecisionSchema, ReviewedDependencyPlanRevisionSchema,
  planningDigest, prerequisiteBindingPayload, prerequisiteSelectionPayload,
  reviewedDependencyPlanDecisionPayload, reviewedDependencyPlanPayload,
  type PrerequisiteAcceptanceBinding, type ReviewedDependencyPlanRevision, type WorkItem,
} from '@coform/contracts';
import {
  assertCandidatePrerequisites, assertCurrentPrerequisites, assertPrerequisiteBindingIntegrity,
  assertPrerequisiteReference, assertRetainedPrerequisites, assertReviewedDependencyPlan,
  assertReviewedPlanChange, createPrerequisiteSelection, materializeArtifact, prerequisiteAcceptance,
  requiresPrerequisiteBinding, type CurrentPrerequisiteRecords,
} from '../src/index.js';
import { agent, artifact, decision, document, evidence, human, later, now, requirements, scope, verifier, work } from './fixtures.js';

async function fixture(dependencyIds = ['predecessor']) {
  const parentArtifact = { ...artifact, id: 'parent-artifact', workItemId: 'predecessor', digest: await planningDigest(artifact.body) };
  const parentDecision = { ...decision, id: 'parent-decision', workItemId: 'predecessor', artifactDigest: parentArtifact.digest, evidenceIds: ['parent-evidence'] };
  const parent: CurrentPrerequisiteRecords = {
    work: { ...work, id: 'predecessor', revision: 2, status: 'completed', customerAcceptance: 'accepted', artifactVersionId: parentArtifact.id },
    artifact: parentArtifact, decision: parentDecision,
    evidence: [{ ...evidence, id: 'parent-evidence', workItemId: 'predecessor', artifactVersionId: parentArtifact.id, artifactDigest: parentArtifact.digest }], requirements,
  };
  const pending: WorkItem = { ...work, id: 'downstream', status: 'blocked', inputArtifactIds: [], artifactVersionId: undefined };
  let plan = ReviewedDependencyPlanRevisionSchema.parse({ schemaVersion: 1, id: 'plan-revision', planId: 'plan', scope, revision: 1, baseAcceptedRevisionId: null,
    nodes: [{ workItemId: pending.id, expectedWorkRevision: pending.revision, expectedPlanRevision: pending.planRevision, businessBinding: pending.businessBinding, previousDependencyIds: [], dependencyIds }],
    reason: 'Review the prerequisite outcome before starting downstream work.', createdBy: human, createdAt: now, digest: '0'.repeat(64) });
  plan = { ...plan, digest: await planningDigest(reviewedDependencyPlanPayload(plan)) };
  let planDecision = ReviewedDependencyPlanDecisionSchema.parse({ schemaVersion: 1, id: 'plan-decision', scope, revisionId: plan.id, revisionDigest: plan.digest, outcome: 'accepted', actor: human,
    reason: 'The ordering is explicit and appropriate.', applied: [{ workItemId: pending.id, workRevision: 2, planRevision: 2 }], createdAt: now, digest: '0'.repeat(64) });
  planDecision = { ...planDecision, digest: await planningDigest(reviewedDependencyPlanDecisionPayload(planDecision)) };
  const selected: WorkItem = { ...pending, revision: 2, planRevision: 2, businessBinding: { ...pending.businessBinding!, planRevision: 2 }, dependencyIds,
    dependencyPlanBinding: { revisionId: plan.id, revisionDigest: plan.digest, decisionId: planDecision.id, decisionDigest: planDecision.digest } };
  const input = { plan, decision: planDecision, prerequisites: dependencyIds.length ? [parent] : [], inputArtifacts: [], requirements };
  const selection = await createPrerequisiteSelection(selected, input);
  let binding = PrerequisiteAcceptanceBindingSchema.parse({ id: 'prerequisite-receipt', scope, selection, selectionDigest: await planningDigest(prerequisiteSelectionPayload(selection)), capturedWorkRevision: 2, createdBy: human, createdAt: later, digest: '0'.repeat(64) });
  binding = { ...binding, digest: await planningDigest(prerequisiteBindingPayload(binding)) };
  const current = { ...selected, prerequisiteBinding: { id: binding.id, digest: binding.digest } };
  const retained = { ...input, binding, prerequisites: input.prerequisites.map(({ work: _work, ...records }, index) => ({ ...records, acceptedWork: binding.selection.prerequisites[index]!.work })) };
  return { parent, pending, plan, planDecision, selected, input, binding, current, retained };
}
async function rehashPlan(plan: ReviewedDependencyPlanRevision): Promise<ReviewedDependencyPlanRevision> {
  return { ...plan, digest: await planningDigest(reviewedDependencyPlanPayload(plan)) };
}
async function rehashBinding(binding: PrerequisiteAcceptanceBinding): Promise<PrerequisiteAcceptanceBinding> {
  return { ...binding, digest: await planningDigest(prerequisiteBindingPayload(binding)) };
}

describe('reviewed dependency plans and exact prerequisite acceptance', () => {
  it('allows unfinished predecessors in a reviewed proposal but blocks capturing their acceptance', async () => {
    const f = await fixture();
    const unfinished = { ...f.parent.work, status: 'verifying' as const, customerAcceptance: 'pending' as const };
    await expect(assertReviewedPlanChange(f.plan, { works: [f.pending, unfinished], acceptedRequirements: [{ workItemId: f.pending.id, records: requirements }] })).resolves.toBeUndefined();
    await expect(createPrerequisiteSelection(f.selected, { ...f.input, prerequisites: [{ ...f.parent, work: unfinished }] })).rejects.toThrow('customer-accepted');
  });

  it('validates completed-minus-one, actual evidence and body instead of a completed flag', async () => {
    const f = await fixture();
    expect((await prerequisiteAcceptance(f.parent)).work).toMatchObject({ id: 'predecessor', completedWorkRevision: 2, decisionWorkRevision: 1, assignee: agent });
    await expect(prerequisiteAcceptance({ ...f.parent, work: { ...f.parent.work, revision: 3 } })).rejects.toThrow('immediately precede');
    await expect(prerequisiteAcceptance({ ...f.parent, evidence: [] })).rejects.toThrow('unavailable');
    await expect(prerequisiteAcceptance({ ...f.parent, artifact: { ...f.parent.artifact, body: 'Changed after acceptance' } })).rejects.toThrow('body');
    await expect(prerequisiteAcceptance({ ...f.parent, evidence: [{ ...f.parent.evidence[0]!, purpose: 'protected-delivery' }] })).rejects.toThrow('Business evidence');
  });

  it('retains original independence after later current ownership changes', async () => {
    const f = await fixture();
    await expect(prerequisiteAcceptance({ ...f.parent, work: { ...f.parent.work, assignee: verifier } })).rejects.toThrow('own work');
    await expect(assertRetainedPrerequisites(scope, f.retained)).resolves.toBeUndefined();
    const tampered = { ...f.retained, prerequisites: [{ ...f.retained.prerequisites[0]!, acceptedWork: { ...f.retained.prerequisites[0]!.acceptedWork, assignee: verifier } }] };
    await expect(assertRetainedPrerequisites(scope, tampered)).rejects.toThrow('own work');
  });

  it('does not accept ambiguous or substituted actual prerequisite rows', async () => {
    const f = await fixture();
    await expect(createPrerequisiteSelection(f.selected, { ...f.input, prerequisites: [f.parent, f.parent] })).rejects.toThrow('Every selected');
    await expect(createPrerequisiteSelection(f.selected, { ...f.input, prerequisites: [{ ...f.parent, work: { ...f.parent.work, scope: { ...scope, clientId: 'other-client' } } }] })).rejects.toThrow();
    await expect(prerequisiteAcceptance({ ...f.parent, decision: { ...f.parent.decision, outcome: 'rejected' } })).rejects.toThrow('not been accepted');
    await expect(prerequisiteAcceptance({ ...f.parent, artifact: { ...f.parent.artifact, attributionComplete: false } })).rejects.toThrow('authorship');
  });

  it('checks all changed nodes atomically and refuses stale work snapshots or active statuses', async () => {
    const f = await fixture();
    for (const changed of [{ ...f.pending, revision: 2 }, { ...f.pending, status: 'running' as const }, { ...f.pending, dependencyIds: ['unreviewed'] }]) {
      await expect(assertReviewedPlanChange(f.plan, { works: [changed, f.parent.work], acceptedRequirements: [{ workItemId: f.pending.id, records: requirements }] })).rejects.toThrow();
    }
    const rejected = { ...f.planDecision, outcome: 'rejected' as const, applied: [] };
    rejected.digest = await planningDigest(reviewedDependencyPlanDecisionPayload(rejected));
    await expect(assertReviewedDependencyPlan(f.plan, rejected)).rejects.toThrow('not been accepted');
    const partial = { ...f.planDecision, applied: [{ ...f.planDecision.applied[0]!, planRevision: 3 }] };
    partial.digest = await planningDigest(reviewedDependencyPlanDecisionPayload(partial));
    await expect(assertReviewedDependencyPlan(f.plan, partial)).rejects.toThrow('exactly once');
  });

  it('requires the full unchanged closure and rejects backedges, excessive depth and cross-client nodes', async () => {
    const f = await fixture();
    const input = { acceptedRequirements: [{ workItemId: f.pending.id, records: requirements }] };
    await expect(assertReviewedPlanChange(f.plan, { ...input, works: [f.pending] })).rejects.toThrow('complete reachable');
    await expect(assertReviewedPlanChange(f.plan, { ...input, works: [f.pending, { ...f.parent.work, dependencyIds: [f.pending.id] }] })).rejects.toThrow('cycle');
    await expect(assertReviewedPlanChange(f.plan, { ...input, works: [f.pending, { ...f.parent.work, scope: { ...scope, clientId: 'another' } }] })).rejects.toThrow();
    const chain = Array.from({ length: MAX_DEPENDENCY_DEPTH + 1 }, (_, index) => ({ ...f.parent.work, id: index ? `chain-${index}` : 'predecessor', dependencyIds: index < MAX_DEPENDENCY_DEPTH ? [`chain-${index + 1}`] : [] }));
    await expect(assertReviewedPlanChange(f.plan, { ...input, works: [f.pending, ...chain] })).rejects.toThrow('depth');
    await expect(assertReviewedPlanChange(f.plan, { ...input, works: Array.from({ length: MAX_DEPENDENCY_CLOSURE + 1 }, (_, index) => ({ ...f.pending, id: `work-${index}` })) })).rejects.toThrow('bounded review');
  });

  it('visits shared DAG nodes once rather than enumerating exponentially many paths', async () => {
    const f = await fixture();
    let reads = 0;
    const layers = Array.from({ length: 8 }, (_, depth) => Array.from({ length: 8 }, (_, index) => `layer-${depth}-${index}`));
    const nodes = layers.flatMap((layer, depth) => layer.map((id) => ({ ...f.parent.work, id, get dependencyIds() { reads += 1; return layers[depth + 1] ?? []; } })));
    const plan = await rehashPlan({ ...f.plan, nodes: [{ ...f.plan.nodes[0]!, dependencyIds: layers[0]! }] });
    await assertReviewedPlanChange(plan, { works: [f.pending, ...nodes], acceptedRequirements: [{ workItemId: f.pending.id, records: requirements }] });
    expect(reads).toBe(nodes.length);
  });

  it('separates the stable readiness selection from receipt audit identity', async () => {
    const f = await fixture();
    const again = await createPrerequisiteSelection({ ...f.selected, revision: 9, status: 'running', updatedAt: later }, f.input);
    expect(await planningDigest(prerequisiteSelectionPayload(again))).toBe(f.binding.selectionDigest);
    const laterReceipt = await rehashBinding({ ...f.binding, id: 'new-receipt', capturedWorkRevision: 9, createdAt: '2026-09-09T12:02:00.000Z' });
    expect(laterReceipt.selectionDigest).toBe(f.binding.selectionDigest);
    expect(laterReceipt.digest).not.toBe(f.binding.digest);
    await expect(assertCurrentPrerequisites({ ...f.current, revision: 9, status: 'running' }, { ...f.input, binding: f.binding })).resolves.toBeUndefined();
  });

  it('requires current source, owner, assignment and plan identity without substituting new receipts', async () => {
    const f = await fixture();
    for (const changed of [
      { ...f.current, assignee: verifier }, { ...f.current, accountableOwner: verifier },
      { ...f.current, origin: { ...f.current.origin!, messageRevision: 2 } },
      { ...f.current, inputArtifactIds: [f.parent.artifact.id] },
      { ...f.current, dependencyPlanBinding: { ...f.current.dependencyPlanBinding!, decisionId: 'other-decision' } },
    ]) await expect(assertCurrentPrerequisites(changed, { ...f.input, binding: f.binding })).rejects.toThrow();
    await expect(assertCurrentPrerequisites({ ...f.current, prerequisiteBinding: { ...f.current.prerequisiteBinding, id: 'other-receipt' } }, { ...f.input, binding: f.binding })).rejects.toThrow('captured');
  });

  it('rejects a newer valid predecessor acceptance while retaining the exact original receipt for observation', async () => {
    const f = await fixture();
    const replaced = { ...f.parent, work: { ...f.parent.work, revision: 3 }, decision: { ...f.parent.decision, id: 'later-decision', workRevision: 2 } };
    await expect(prerequisiteAcceptance(replaced)).resolves.toMatchObject({ decisionId: 'later-decision' });
    await expect(assertCurrentPrerequisites(f.current, { ...f.input, prerequisites: [replaced], binding: f.binding })).rejects.toThrow('changed after capture');
    await expect(assertRetainedPrerequisites(scope, f.retained)).resolves.toBeUndefined();
  });

  it('keeps original input bytes and scope verifiable on retained reads', async () => {
    const f = await fixture();
    const selected = { ...f.selected, inputArtifactIds: [f.parent.artifact.id] };
    const input = { ...f.input, inputArtifacts: [f.parent.artifact] };
    const selection = await createPrerequisiteSelection(selected, input);
    const binding = await rehashBinding({ ...f.binding, selection, selectionDigest: await planningDigest(prerequisiteSelectionPayload(selection)) });
    await expect(assertRetainedPrerequisites(scope, { ...f.retained, binding, inputArtifacts: [f.parent.artifact] })).resolves.toBeUndefined();
    await expect(assertRetainedPrerequisites(scope, { ...f.retained, binding, inputArtifacts: [{ ...f.parent.artifact, body: 'not the recorded source' }] })).rejects.toThrow('body');
    await expect(assertRetainedPrerequisites({ ...scope, clientId: 'another' }, f.retained)).rejects.toThrow();
  });

  it('rejects digest edits and receipts captured before their accepted plan', async () => {
    const f = await fixture();
    await expect(assertPrerequisiteBindingIntegrity({ ...f.binding, capturedWorkRevision: 99 })).rejects.toThrow('immutable receipt');
    await expect(assertPrerequisiteBindingIntegrity({ ...f.binding, selectionDigest: 'f'.repeat(64) })).rejects.toThrow('immutable receipt');
    const tooEarly = await rehashBinding({ ...f.binding, createdAt: '2026-09-09T11:59:00.000Z' });
    await expect(assertRetainedPrerequisites(scope, { ...f.retained, binding: tooEarly })).rejects.toThrow('must follow');
  });

  it('preserves reviewed empty-set authority and rejects a stale candidate after the final edge is removed', async () => {
    const previous = await fixture(); const empty = await fixture([]);
    expect(requiresPrerequisiteBinding(empty.current)).toBe(true);
    await expect(assertCurrentPrerequisites(empty.current, { ...empty.input, binding: empty.binding })).resolves.toBeUndefined();
    expect(() => assertPrerequisiteReference({ ...empty.current, prerequisiteBinding: undefined }, undefined)).toThrow('requires captured');
    expect(() => assertCandidatePrerequisites(empty.current, { prerequisiteBinding: previous.current.prerequisiteBinding })).toThrow('different prerequisite');
    expect(() => assertCandidatePrerequisites(empty.current, { prerequisiteBinding: empty.current.prerequisiteBinding })).not.toThrow();
    expect(requiresPrerequisiteBinding(work)).toBe(false);
    expect(() => assertPrerequisiteReference(work, undefined)).not.toThrow();
    expect(() => assertPrerequisiteReference({ ...work, prerequisiteBinding: empty.current.prerequisiteBinding }, empty.current.prerequisiteBinding)).toThrow('requires captured');
  });

  it('captures immutable proposal/document prerequisite provenance without aliasing mutable refs', async () => {
    const f = await fixture(); const reference = { ...f.current.prerequisiteBinding };
    const saved = materializeArtifact({ ...document, prerequisiteBinding: reference }, { id: 'snapshot', digest: 'a'.repeat(64), createdBy: human, now: later, audience: [human.id] });
    reference.id = 'changed-draft-reference';
    expect(saved.prerequisiteBinding).toEqual(f.current.prerequisiteBinding);
  });
});
