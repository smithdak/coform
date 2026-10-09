import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DecisionSchema, PrerequisiteAcceptanceRefSchema, ReviewPolicySchema, WorkItemSchema, WorkReadinessSchema } from '@coform/contracts';
import { exactDecisionForAcceptance, prerequisiteCommand, PrerequisiteObservations, readinessMatchesWork, requiresPrerequisiteReview } from './WorkPrerequisites';
import type { EngagementData } from './api';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const binding = { schemaVersion: 1, requirements: [{ requirementId: 'condition', versionId: 'condition-v1', artifactVersionId: 'condition-artifact', digest: 'a'.repeat(64), acceptanceId: 'accepted-condition' }], planRevision: 2, policyVersion: 'policy-v1' };
const plan = { revisionId: 'plan-revision', revisionDigest: 'b'.repeat(64), decisionId: 'plan-decision', decisionDigest: 'c'.repeat(64) };
function fixture() {
  const work = WorkItemSchema.parse({ id: 'work', scope, revision: 5, title: 'Downstream draft', objective: 'Wait for an accepted result', status: 'blocked', customerAcceptance: 'pending', accountableOwner: { id: 'alex', kind: 'human' }, assignee: { id: 'atlas', kind: 'agent' }, contributors: [], dependencyIds: ['predecessor'], dependencyPlanBinding: plan, acceptanceRequirementVersions: ['condition-v1'], businessBinding: binding, planRevision: 2, policyVersion: 'policy-v1', createdAt: '2026-09-09T12:00:00.000Z', updatedAt: '2026-09-09T12:00:00.000Z' });
  const acceptance = PrerequisiteAcceptanceRefSchema.parse({ work: { id: 'predecessor', completedWorkRevision: 4, decisionWorkRevision: 3, assignee: { id: 'atlas', kind: 'agent' }, businessBinding: binding, dependencyIds: [] }, decisionId: 'customer-decision', decisionDigest: 'd'.repeat(64), artifactVersionId: 'accepted-output', artifactDigest: 'e'.repeat(64) });
  const readiness = WorkReadinessSchema.parse({ workItemId: work.id, workRevision: work.revision, dependencyPlanBinding: plan, requiresBinding: true, status: 'ready', selectionDigest: 'f'.repeat(64), prerequisites: [{ workItemId: 'predecessor', status: 'accepted', acceptance }] });
  const decision = DecisionSchema.parse({ id: acceptance.decisionId, scope, workItemId: 'predecessor', workRevision: 3, artifactDigest: acceptance.artifactDigest, requirementVersions: ['condition-v1'], planRevision: 2, policyVersion: 'policy-v1', evidenceIds: ['evidence'], actor: { id: 'jordan', kind: 'human' }, outcome: 'accepted', reason: 'The exact condition was independently reviewed.', createdAt: '2026-09-09T12:00:00.000Z' });
  const data: EngagementData = { scope, engagement: { id: scope.engagementId, name: 'Fixture', description: '' }, members: [], workItems: [work, { ...work, id: 'predecessor', title: 'Research findings', status: 'completed' }], channels: [], documents: [], artifacts: [], evidence: [], decisions: [decision], runs: [], events: [] };
  return { work, acceptance, readiness, decision, data };
}

describe('exact prerequisite review', () => {
  it('protects reviewed-empty work while preserving genuinely unplanned empty behavior', () => {
    const { work } = fixture();
    expect(requiresPrerequisiteReview(work)).toBe(true);
    expect(requiresPrerequisiteReview({ ...work, dependencyIds: [] })).toBe(true);
    expect(requiresPrerequisiteReview({ ...work, dependencyIds: [], dependencyPlanBinding: undefined })).toBe(false);
    expect(requiresPrerequisiteReview(undefined)).toBe(false);
  });
  it('matches current work revision, accepted plan decision and the complete exact edge set', () => {
    const { work, readiness } = fixture();
    expect(readinessMatchesWork(work, readiness)).toBe(true);
    expect(readinessMatchesWork({ ...work, revision: 6 }, readiness)).toBe(false);
    expect(readinessMatchesWork(work, { ...readiness, workItemId: 'other' })).toBe(false);
    expect(readinessMatchesWork(work, { ...readiness, dependencyPlanBinding: { ...plan, decisionDigest: '0'.repeat(64) } })).toBe(false);
    expect(readinessMatchesWork(work, { ...readiness, prerequisites: [] })).toBe(false);
    expect(readinessMatchesWork({ ...work, dependencyIds: ['predecessor', 'other'] }, { ...readiness, prerequisites: [readiness.prerequisites[0]!, readiness.prerequisites[0]!] })).toBe(false);
    expect(readinessMatchesWork(work, { ...readiness, requiresBinding: false })).toBe(false);
  });
  it('submits the reviewed semantic selection digest and refuses an unreviewed replacement', () => {
    expect(prerequisiteCommand({ required: true, allowed: true, digest: 'f'.repeat(64) })).toEqual({ expectedPrerequisiteBindingDigest: 'f'.repeat(64) });
    expect(() => prerequisiteCommand({ required: true, allowed: false, digest: undefined })).toThrow('Review the exact');
    expect(() => prerequisiteCommand({ required: true, allowed: true, digest: undefined })).toThrow();
    expect(prerequisiteCommand({ required: false, allowed: true, digest: undefined })).toEqual({});
  });
  it('checks customer decision identity at the pre-completion revision, without borrowing current or mismatched records', () => {
    const { acceptance, data, decision } = fixture();
    expect(exactDecisionForAcceptance(acceptance, data)).toEqual(decision);
    for (const patch of [
      { workRevision: 4 }, { workItemId: 'other' }, { artifactDigest: 'f'.repeat(64) }, { planRevision: 3 },
      { policyVersion: 'other' }, { outcome: 'rejected' as const }, { requirementVersions: ['other'] },
      { scope: { ...scope, workspaceId: 'private' } }, { actor: { id: 'atlas', kind: 'agent' as const } },
    ]) expect(exactDecisionForAcceptance(acceptance, { ...data, decisions: [{ ...decision, ...patch }] })).toBeUndefined();
    expect(exactDecisionForAcceptance(acceptance, { ...data, decisions: [] })).toBeUndefined();
  });
  it('uses actual prerequisite observations instead of a completed badge to claim acceptance', () => {
    const { data } = fixture();
    const incomplete = renderToStaticMarkup(<PrerequisiteObservations observations={[{ workItemId: 'predecessor', status: 'incomplete' }]} data={data} />);
    expect(incomplete).toContain('Research findings'); expect(incomplete).toContain('Awaiting customer acceptance'); expect(incomplete).not.toContain('Acceptance verified');
    let hiddenActionRendered = false;
    const missing = renderToStaticMarkup(<PrerequisiteObservations observations={[{ workItemId: 'private-identity', status: 'acceptance-unavailable' }]} data={data} renderWorkAction={work => { hiddenActionRendered = true; return <a href={`#work=${work.id}`}>Open prerequisite task</a>; }} />);
    expect(missing).toContain('unavailable'); expect(missing).not.toContain('private-identity');
    expect(hiddenActionRendered).toBe(false); expect(missing).not.toContain('Open prerequisite task');
    const unavailable = renderToStaticMarkup(<PrerequisiteObservations observations={[{ workItemId: 'predecessor', status: 'acceptance-unavailable' }]} data={data} />);
    expect(unavailable).toContain('Acceptance receipt unavailable'); expect(unavailable).toContain('completed status alone is insufficient');
  });
  it('displays an exact agent decision only under the matching permitted policy and retained execution references', () => {
    const { acceptance, data, decision } = fixture();
    const policy = ReviewPolicySchema.parse({ schemaVersion: 1, id: 'review-policy', scope, revision: 1, mode: 'independent-agent-or-human', createdBy: { id: 'alex', kind: 'human' }, createdAt: decision.createdAt, digest: '1'.repeat(64) });
    const assignment = { id: 'assignment', digest: '2'.repeat(64) };
    const agent = DecisionSchema.parse({ ...decision, artifactVersionId: acceptance.artifactVersionId, actor: { id: 'reviewer', kind: 'agent' }, reviewPolicy: policy, reviewAssignment: assignment,
      reviewExecution: { assignment, runId: 'review-run', attemptId: 'attempt', workerId: 'worker', fencingGeneration: 1, contextBundleId: 'context', contextBundleDigest: '3'.repeat(64), resultDigest: '4'.repeat(64) } });
    const receipt = { ...acceptance, work: { ...acceptance.work, reviewPolicy: policy } };
    const authorized = { ...data, decisions: [agent] };
    expect(exactDecisionForAcceptance(receipt, authorized)).toEqual(agent);
    for (const patch of [{ reviewExecution: undefined }, { reviewAssignment: undefined }, { artifactVersionId: 'replacement' }, { evidenceIds: [] }, { reviewPolicy: { ...policy, mode: 'independent-human' as const } }, { reviewExecution: { ...agent.reviewExecution!, assignment: { ...assignment, digest: '5'.repeat(64) } } }]) {
      expect(exactDecisionForAcceptance(receipt, { ...data, decisions: [{ ...agent, ...patch }] })).toBeUndefined();
    }
    const humanOnly = { ...policy, mode: 'independent-human' as const };
    expect(exactDecisionForAcceptance({ ...receipt, work: { ...receipt.work, reviewPolicy: humanOnly } }, { ...data, decisions: [{ ...agent, reviewPolicy: humanOnly }] })).toBeUndefined();
  });
  it('preserves a human no-additional-review acceptance without fabricating evidence or agent execution', () => {
    const { acceptance, data, decision } = fixture();
    const policy = ReviewPolicySchema.parse({ schemaVersion: 1, id: 'review-policy', scope, revision: 1, mode: 'none', createdBy: { id: 'alex', kind: 'human' }, createdAt: decision.createdAt, digest: '1'.repeat(64) });
    const human = { ...decision, artifactVersionId: acceptance.artifactVersionId, evidenceIds: [], reviewPolicy: policy };
    const receipt = { ...acceptance, work: { ...acceptance.work, reviewPolicy: policy } };
    expect(exactDecisionForAcceptance(receipt, { ...data, decisions: [human] })).toEqual(human);
    expect(exactDecisionForAcceptance(receipt, { ...data, decisions: [{ ...human, artifactVersionId: undefined }] })).toBeUndefined();
    expect(exactDecisionForAcceptance(receipt, { ...data, decisions: [{ ...human, actor: { id: 'reviewer', kind: 'agent' } }] })).toBeUndefined();
  });
});
