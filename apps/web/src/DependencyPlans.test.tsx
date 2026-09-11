import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkItemSchema, type WorkItem } from '@coform/contracts';
import { Modal } from './components';
import { dependencyDiff, dependencyDraftChanged, dependencyDraftIssue, dependencyDraftSelection, dependencyDraftStale, dependencyPlanReviewNode } from './dependency-plans';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
function work(id: string, dependencyIds: string[] = []): WorkItem {
  return WorkItemSchema.parse({ id, scope, revision: 2, title: `Work ${id}`, objective: 'Review ordering', status: 'proposed', customerAcceptance: 'pending', accountableOwner: { id: 'alex', kind: 'human' }, assignee: { id: 'atlas', kind: 'agent' }, contributors: [], dependencyIds, acceptanceRequirementVersions: ['condition-v1'], planRevision: 1, policyVersion: 'policy-v1',
    businessBinding: { schemaVersion: 1, requirements: [{ requirementId: 'condition', versionId: 'condition-v1', artifactVersionId: 'condition-artifact', digest: 'a'.repeat(64), acceptanceId: 'acceptance' }], planRevision: 1, policyVersion: 'policy-v1' }, createdAt: '2026-09-09T12:00:00.000Z', updatedAt: '2026-09-09T12:00:00.000Z' });
}

describe('dependency plan review helpers', () => {
  it('keeps each concurrent review dialog bound to its own accessible title', () => {
    const html = renderToStaticMarkup(<><Modal title="Work review" onClose={() => undefined}><Modal title="Exact plan review" onClose={() => undefined}>Selected conditions</Modal></Modal></>);
    const ids = [...html.matchAll(/aria-labelledby="([^"]+)"/g)].map((match) => match[1]!);
    expect(ids).toHaveLength(2); expect(new Set(ids).size).toBe(2);
    const headings = [...html.matchAll(/<h2 id="([^"]+)"[^>]*>([^<]+)<\/h2>/g)].map(match => ({ id: match[1], title: match[2] }));
    expect(headings).toEqual([{ id: ids[0], title: 'Work review' }, { id: ids[1], title: 'Exact plan review' }]);
  });
  it('compares exact edges without treating reorder or duplicates as newly added work', () => {
    expect(dependencyDiff(['a', 'b'], ['b', 'c', 'c'])).toEqual({ added: ['c'], removed: ['a'], unchanged: ['b'] });
    expect(dependencyDraftChanged([{ work: work('c', ['a', 'b']), dependencyIds: ['b', 'a'] }])).toBe(false);
    expect(dependencyDraftChanged([{ work: work('c', ['a']), dependencyIds: [] }])).toBe(true);
  });
  it('permits ordering before predecessors complete without claiming execution readiness', () => {
    const a = work('a'), b = work('b'), c = work('c');
    expect(dependencyDraftIssue([{ work: b, dependencyIds: ['a'] }, { work: c, dependencyIds: ['b'] }], [a, b, c])).toBeUndefined();
  });
  it('permits explicitly reaffirming the same edges for current conditions without silently including other unchanged work', () => {
    const a = work('a'), b = work('b', ['a']), c = work('c');
    b.businessBinding = { ...b.businessBinding!, requirements: [{ ...b.businessBinding!.requirements[0]!, versionId: 'condition-v2', digest: 'b'.repeat(64), acceptanceId: 'acceptance-v2' }] };
    const reaffirmed = { work: b, dependencyIds: ['a'], reaffirmOrdering: true };
    const untouched = { work: c, dependencyIds: [] };
    expect(dependencyDraftChanged([reaffirmed])).toBe(false);
    expect(dependencyDraftIssue([reaffirmed, untouched], [a, b, c])).toBeUndefined();
    expect(dependencyDraftSelection([reaffirmed, untouched])).toEqual([reaffirmed]);
    expect(dependencyDraftSelection([{ ...reaffirmed, reaffirmOrdering: false }, untouched])).toEqual([]);
    expect(dependencyDraftIssue([{ ...reaffirmed, reaffirmOrdering: false }], [a, b, c])).toContain('explicitly reaffirm');
    expect(dependencyDraftStale([reaffirmed], [{ ...b, revision: b.revision + 1 }])).toBe(true);
  });
  it('allows a reviewed empty ordering only through explicit reaffirmation and retains graph safety checks', () => {
    const a = work('a'), b = work('b');
    const reaffirmed = { work: b, dependencyIds: [], reaffirmOrdering: true };
    expect(dependencyDraftIssue([reaffirmed], [a, b])).toBeUndefined();
    expect(dependencyDraftSelection([reaffirmed])).toEqual([reaffirmed]);
    expect(dependencyDraftIssue([{ work: { ...b, dependencyIds: ['b'] }, dependencyIds: ['b'], reaffirmOrdering: true }], [a, b])).toContain('itself');
  });
  it('reconstructs historical condition and policy versions from the plan instead of today’s work policy', () => {
    const original = work('b', ['a']);
    const current = { ...original, revision: 8, planRevision: 4, policyVersion: 'new-policy', businessBinding: { ...original.businessBinding!, planRevision: 4, policyVersion: 'new-policy' } };
    const node = { workItemId: original.id, expectedWorkRevision: original.revision, expectedPlanRevision: original.planRevision, businessBinding: original.businessBinding!, previousDependencyIds: ['a'], dependencyIds: [] };
    const reviewed = dependencyPlanReviewNode(current, node);
    expect(reviewed.work).toMatchObject({ revision: 2, planRevision: 1, policyVersion: 'policy-v1', dependencyIds: ['a'], businessBinding: original.businessBinding, acceptanceRequirementVersions: ['condition-v1'] });
    expect(reviewed.dependencyIds).toEqual([]);
    expect(current.policyVersion).toBe('new-policy');
    expect(() => dependencyPlanReviewNode(work('other'), node)).toThrow('does not match');
  });
  it('detects a cycle through an unchanged outside edge and a self-edge', () => {
    const a = work('a', ['c']), b = work('b', ['a']), c = work('c');
    expect(dependencyDraftIssue([{ work: c, dependencyIds: ['b'] }], [a, b, c])).toContain('cycle');
    expect(dependencyDraftIssue([{ work: c, dependencyIds: ['c'] }], [a, b, c])).toContain('itself');
  });
  it('fails missing source feedback without disclosing its private identity', () => {
    const b = work('b', ['private-work-id']);
    const issue = dependencyDraftIssue([{ work: b, dependencyIds: [] }], [b]);
    expect(issue).toContain('unavailable'); expect(issue).not.toContain('private-work-id');
  });
  it('bounds nodes and predecessors and does not silently accept no-op or duplicate submissions', () => {
    const nodes = Array.from({ length: 33 }, (_, index) => work(`work-${index}`));
    expect(dependencyDraftIssue(nodes.map(item => ({ work: item, dependencyIds: [] })), nodes)).toContain('32');
    const a = work('a'), b = work('b');
    expect(dependencyDraftIssue([{ work: b, dependencyIds: ['a', 'a'] }], [a, b])).toContain('distinct');
    expect(dependencyDraftIssue([{ work: b, dependencyIds: [] }], [a, b])).toContain('Change at least');
    expect(dependencyDraftIssue([{ work: b, dependencyIds: ['a'] }, { work: b, dependencyIds: [] }], [a, b])).toContain('once');
  });
  it('keeps Ready and active/review/closed work outside ordering changes', () => {
    const a = work('a'), b = work('b');
    for (const status of ['ready', 'running', 'verifying', 'waiting-for-decision', 'completed', 'cancelled', 'failed'] as const) expect(dependencyDraftIssue([{ work: { ...b, status }, dependencyIds: ['a'] }], [a, b])).toContain('Only proposed');
  });
  it('detects stale work, business-plan conditions and actor snapshots without replacing the reviewed values', () => {
    const b = work('b'); const nodes = [{ work: b, dependencyIds: [] }];
    expect(dependencyDraftStale(nodes, [b])).toBe(false);
    for (const updated of [
      { ...b, revision: 3 }, { ...b, planRevision: 2 }, { ...b, status: 'ready' as const },
      { ...b, assignee: { kind: 'agent' as const, id: 'other' } },
      { ...b, businessBinding: { ...b.businessBinding!, policyVersion: 'other-policy' } },
    ]) expect(dependencyDraftStale(nodes, [updated])).toBe(true);
    expect(dependencyDraftStale(nodes, [])).toBe(true);
    expect(nodes[0]?.work.revision).toBe(2);
  });
});
