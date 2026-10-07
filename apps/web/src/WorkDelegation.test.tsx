import { expect, test } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActorSchema, DelegationDetailSchema, type WorkItem } from '@coform/contracts';
import { DelegationEvidence } from './WorkDelegation';
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const actor = { id: 'human', kind: 'human' as const }; const assignee = { id: 'agent', kind: 'agent' as const };
const createdAt = '2026-10-07T12:00:00.000Z';
function fixture() {
  return DelegationDetailSchema.parse({ proposal: { version: 1, id: 'proposal', scope, parent: { id: 'parent', scope, revision: 7, title: 'Reviewed parent scope', objective: 'Bound the work', status: 'proposed', customerAcceptance: 'pending', accountableOwner: actor, assignee, contributors: [], dependencyIds: [], acceptanceRequirementVersions: [], planRevision: 1, policyVersion: 'v1', createdAt, updatedAt: createdAt }, inputArtifacts: [{ id: 'source', digest: 'a'.repeat(64) }], children: [{ nodeId: 'node', workItemId: 'child', title: '<script>untrusted title</script>', objective: 'Compare the explicit alternatives.', assignee, documentProfile: 'architecture@1' }], limits: { costMinor: 100, runtimeSeconds: 240, generations: 2, concurrency: 1 }, currency: 'USD', expiresAt: '2026-10-07T12:30:00.000Z', reason: 'Bounded specialist review', createdBy: actor, createdAt, digest: 'b'.repeat(64) }, usage: { costMinor: 50, runtimeSeconds: 120, generations: 1, concurrency: 1, unknownMoney: 1 } });
}
test('review displays exact scope, versions, profiles and aggregate limits without claiming reserved parent spend', () => {
  const detail = fixture(); const html = renderToStaticMarkup(<DelegationEvidence detail={detail} data={{ members: [ActorSchema.parse({ ...assignee, name: 'Atlas', role: 'Specialist', availability: 'idle' })], artifacts: [], workItems: [] }} />);
  for (const text of ['parent revision 7', 'Architecture decision', 'Atlas', '50 / 100', '120 / 240', '1 / 2', 'Awaiting human review', detail.proposal.digest, 'a'.repeat(64), 'no entitlement to future engagement capacity', 'monetary holds are retained']) expect(html).toContain(text);
  expect(html).toContain('&lt;script&gt;'); expect(html).not.toContain('<script>'); expect(html).not.toContain('Start');
});
test('stopped delegation preserves child status and explicit stop reason', () => {
  const detail = fixture(); detail.revocation = { id: 'mandate', scope, mandateId: 'mandate', mandateDigest: 'c'.repeat(64), actor, reason: 'Human takeover', createdAt };
  const work = { ...detail.proposal.parent, id: 'child', status: 'blocked' as const } satisfies WorkItem;
  const html = renderToStaticMarkup(<DelegationEvidence detail={detail} data={{ members: [], artifacts: [], workItems: [work] }} renderTask={value => <button type="button">Review {value.id}</button>} />);
  expect(html).toContain('Stopped'); expect(html).toContain('blocked'); expect(html).toContain('Human takeover'); expect(html).toContain('Review child'); expect(html).toContain('uncertain holds remain included');
});
