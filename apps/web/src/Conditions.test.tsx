import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArtifactVersionSchema, EvidenceSchema, RequirementAcceptanceSchema, RequirementVersionSchema, WorkItemSchema } from '@coform/contracts';
import { acceptedConditions, BusinessConditions, currentConditions, passingBusinessEvidence } from './Conditions';
import type { EngagementData } from './api';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const actor = { id: 'human-author', kind: 'human' as const };
const createdAt = '2026-09-09T12:00:00.000Z';
const digest = 'a'.repeat(64);
function fixture() {
  const version = RequirementVersionSchema.parse({ schemaVersion: 1, id: 'condition-v1', requirementId: 'condition', revision: 1, scope,
    title: 'Readable launch details', condition: 'A visitor can open launch details and return to the campaign.', source: { artifactVersionId: 'source', artifactDigest: 'b'.repeat(64) },
    verification: { kind: 'human-review', profileVersion: 'human-review@1' }, createdBy: actor, createdAt, artifactVersionId: 'condition-artifact', digest });
  const acceptance = RequirementAcceptanceSchema.parse({ id: 'definition-decision', scope, requirementVersionId: version.id, requirementDigest: version.digest, actor, outcome: 'accepted', reason: 'Accept this synthetic display fixture definition.', createdAt });
  const ref = { requirementId: version.requirementId, versionId: version.id, artifactVersionId: version.artifactVersionId, digest: version.digest, acceptanceId: acceptance.id };
  const work = WorkItemSchema.parse({ id: 'work', scope, revision: 4, title: 'Campaign', objective: 'Synthetic display fixture', status: 'verifying', customerAcceptance: 'pending', accountableOwner: actor, assignee: { id: 'agent', kind: 'agent' }, contributors: [], dependencyIds: [], acceptanceRequirementVersions: [version.id], businessBinding: { schemaVersion: 1, requirements: [ref], planRevision: 2, policyVersion: 'business@1' }, planRevision: 2, policyVersion: 'business@1', artifactVersionId: 'output', createdAt, updatedAt: createdAt });
  const artifact = ArtifactVersionSchema.parse({ id: 'output', scope, revision: 1, workItemId: work.id, digest: 'c'.repeat(64), mediaType: 'text/plain', body: 'Synthetic display candidate', createdBy: actor, contributors: [actor], attributionComplete: true, createdAt, audience: ['human-reviewer'], sourceRevision: 3, durable: true });
  const evidence = EvidenceSchema.parse({ id: 'review', scope, workItemId: work.id, artifactVersionId: artifact.id, artifactDigest: artifact.digest, requirementVersion: version.id, requirementDigest: digest, acceptanceId: acceptance.id, purpose: 'business-acceptance', environment: 'Synthetic display fixture', evaluatorVersion: 'human-review@1', createdBy: { id: 'human-reviewer', kind: 'human' }, result: 'passed', summary: 'Observed the exact condition.', createdAt });
  const data: EngagementData = { scope, engagement: { id: scope.engagementId, name: 'Fixture', description: '' }, channels: [], members: [], documents: [], artifacts: [artifact], workItems: [work], runs: [], events: [], evidence: [evidence], requirementVersions: [version], requirementAcceptances: [acceptance] };
  return { version, acceptance, ref, work, artifact, evidence, data };
}

describe('explicit business condition display and coverage', () => {
  it('does not make merely proposed, rejected, or mismatched definitions selectable', () => {
    const { data, acceptance } = fixture();
    expect(acceptedConditions(data)).toHaveLength(1);
    expect(acceptedConditions({ ...data, requirementAcceptances: [] })).toEqual([]);
    expect(acceptedConditions({ ...data, requirementAcceptances: [{ ...acceptance, outcome: 'rejected' }] })).toEqual([]);
    expect(acceptedConditions({ ...data, requirementAcceptances: [{ ...acceptance, requirementDigest: 'd'.repeat(64) }] })).toEqual([]);
  });

  it('renders exact definition text and its independent review method separately from protected checks', () => {
    const { work, data, version } = fixture();
    const html = renderToStaticMarkup(<BusinessConditions binding={work.businessBinding} data={data} />);
    expect(html).toContain(version.condition);
    expect(html).toContain('definition v1');
    expect(html).toContain(version.digest);
    expect(html).toContain(version.source.artifactDigest);
    expect(html).toContain('human-review@1');
    expect(html).toContain('Protected build checks do not establish these outcomes.');
    expect(html).not.toContain('passed');
  });

  it('keeps legacy records readable with an actionable explicit selection path', () => {
    const { data, work } = fixture();
    const { businessBinding: _binding, ...legacy } = work;
    expect(currentConditions(legacy, data)).toEqual([]);
    const html = renderToStaticMarkup(<BusinessConditions binding={undefined} data={data} />);
    expect(html).toContain('Select an accepted condition in Work details');
    expect(html).toContain('historical record remains readable');
    expect(html).not.toContain('Definition accepted');
  });

  it('does not use protected or unclassified evidence, wrong acceptance identities, or a previous deliverable as business coverage', () => {
    const { work, artifact, evidence, data } = fixture();
    expect(passingBusinessEvidence(work, artifact, data)).toEqual([evidence]);
    const { purpose: _purpose, ...historical } = evidence;
    for (const invalid of [historical, { ...evidence, purpose: 'protected-delivery' as const }, { ...evidence, requirementDigest: 'd'.repeat(64) }, { ...evidence, acceptanceId: 'other-decision' }, { ...evidence, artifactDigest: 'd'.repeat(64) }, { ...evidence, artifactVersionId: 'previous-output' }, { ...evidence, result: 'inconclusive' as const }]) {
      expect(passingBusinessEvidence(work, artifact, { ...data, evidence: [invalid] })).toEqual([]);
    }
  });

  it('excludes implementation authors, contributors, assignees, and incomplete legacy attribution even if they accepted the condition', () => {
    const { work, artifact, evidence, data } = fixture();
    for (const id of [artifact.createdBy.id, work.assignee.id]) {
      expect(passingBusinessEvidence(work, artifact, { ...data, evidence: [{ ...evidence, createdBy: { id, kind: 'human' } }] })).toEqual([]);
    }
    expect(passingBusinessEvidence(work, { ...artifact, contributors: [evidence.createdBy] }, data)).toEqual([]);
    expect(passingBusinessEvidence(work, { ...artifact, attributionComplete: false }, data)).toEqual([]);
  });

  it('requires the selected exact definition and current business plan/policy without invalidating unchanged evidence on unrelated revisions', () => {
    const { work, artifact, data } = fixture();
    expect(passingBusinessEvidence({ ...work, revision: work.revision + 1 }, artifact, data)).toHaveLength(1);
    for (const changed of [{ planRevision: 3 }, { policyVersion: 'business@2' }, { acceptanceRequirementVersions: ['changed-condition'] }]) {
      expect(currentConditions({ ...work, ...changed }, data)).toEqual([]);
      expect(passingBusinessEvidence({ ...work, ...changed }, artifact, data)).toEqual([]);
    }
  });
});
