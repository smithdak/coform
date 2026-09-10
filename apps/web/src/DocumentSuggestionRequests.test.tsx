import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ActorSchema, DocumentSuggestionDetailSchema, DocumentSuggestionTargetSchema,
  RequirementAcceptanceSchema, RequirementVersionSchema, WorkItemSchema,
  type DocumentSuggestionDetail,
} from '@coform/contracts';
import { suggestionRequestState, suggestionWorkIssue } from './document-suggestion-requests';
import { SuggestionRequestCard } from './DocumentSuggestionRequests';
import type { EngagementData, ExecutionRun } from './api';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const createdAt = '2026-09-09T12:00:00.000Z';
const actor = { id: 'human', kind: 'human' as const };
const assignee = { id: 'agent', kind: 'agent' as const };
const digest = 'a'.repeat(64);
function fixture() {
  const version = RequirementVersionSchema.parse({ schemaVersion: 1, id: 'condition-v1', requirementId: 'condition', revision: 1, scope,
    title: 'Clear instruction', condition: 'The revised sentence describes the supported next step.', source: { artifactVersionId: 'source', artifactDigest: 'b'.repeat(64) },
    verification: { kind: 'human-review', profileVersion: 'human-review@1' }, createdBy: actor, createdAt, artifactVersionId: 'condition-artifact', digest });
  const acceptance = RequirementAcceptanceSchema.parse({ id: 'condition-decision', scope, requirementVersionId: version.id, requirementDigest: digest, actor, outcome: 'accepted', reason: 'Synthetic display fixture condition.', createdAt });
  const ref = { requirementId: version.requirementId, versionId: version.id, artifactVersionId: version.artifactVersionId, digest, acceptanceId: acceptance.id };
  const work = WorkItemSchema.parse({ id: 'work', scope, revision: 4, title: 'Improve the instruction', objective: 'Synthetic display fixture', status: 'ready', customerAcceptance: 'pending', accountableOwner: actor, assignee,
    documentTask: { kind: 'suggest-document', targetId: 'target', targetDigest: digest }, contributors: [], dependencyIds: [], acceptanceRequirementVersions: [version.id],
    businessBinding: { schemaVersion: 1, requirements: [ref], planRevision: 1, policyVersion: 'business@1' }, planRevision: 1, policyVersion: 'business@1', createdAt, updatedAt: createdAt });
  const target = DocumentSuggestionTargetSchema.parse({ id: 'target', scope, documentId: 'document', workItemId: work.id, workRevision: work.revision, requestedBy: actor, assignee,
    instruction: 'Suggest a clearer next step.', baseRevision: 2, baseStateDigest: digest, baseUpdateDigest: 'b'.repeat(64), baseContentDigest: 'c'.repeat(64),
    anchor: { profile: 'yjs-span-v1', start: { type: { client: 1, clock: 1 }, item: { client: 1, clock: 2 }, assoc: 0 }, end: { type: { client: 1, clock: 1 }, item: { client: 1, clock: 6 }, assoc: -1 }, expectedText: 'clear',
      textType: { client: 1, clock: 1 }, textDigest: digest, identityDigest: digest, marks: {}, ancestors: [{ id: { client: 1, clock: 0 }, nodeName: 'paragraph', attributes: {} }] },
    sourceBinding: {}, businessBinding: work.businessBinding, createdAt, digest });
  const detail = DocumentSuggestionDetailSchema.parse({ target, workItem: work });
  const run: ExecutionRun = { id: 'run', scope, workItemId: work.id, workRevision: work.revision, actor: assignee, fencingGeneration: 1, grantId: 'grant', status: 'running', summary: 'Checking the captured context before dispatch.', createdAt, updatedAt: createdAt, leaseExpiresAt: '2026-09-09T12:02:00.000Z', documentTask: work.documentTask };
  const data: EngagementData = { scope, engagement: { id: scope.engagementId, name: 'Fixture', description: '' }, members: [ActorSchema.parse({ ...actor, name: 'Alex', role: 'admin', availability: 'active' }), ActorSchema.parse({ ...assignee, name: 'Atlas', role: 'analyst', availability: 'idle' })], workItems: [work], channels: [], documents: [], artifacts: [], evidence: [], runs: [], events: [], requirementVersions: [version], requirementAcceptances: [acceptance] };
  const withRun = (changes: Partial<ExecutionRun> = {}): DocumentSuggestionDetail => {
    const { grantId: _grant, ...projection } = { ...run, ...changes };
    return DocumentSuggestionDetailSchema.parse({ ...detail, run: projection });
  };
  return { data, work, target, detail, run, withRun };
}

describe('saved selection agent request display', () => {
  it('admits display-eligible document work with current conditions while leaving prerequisite proof to authorized readiness', () => {
    const { data, work } = fixture();
    for (const status of ['proposed', 'ready', 'blocked', 'rework'] as const) expect(suggestionWorkIssue({ ...work, status }, data)).toBeUndefined();
    expect(suggestionWorkIssue({ ...work, executionKind: 'engineering' }, data)).toContain('document work');
    expect(suggestionWorkIssue({ ...work, assignee: actor }, data)).toContain('Assign');
    expect(suggestionWorkIssue(work, { ...data, requirementAcceptances: [] })).toContain('accepted business conditions');
    expect(suggestionWorkIssue({ ...work, planRevision: 2 }, data)).toContain('accepted business conditions');
    expect(suggestionWorkIssue({ ...work, dependencyIds: ['dependency'] }, data)).toBeUndefined();
    expect(suggestionWorkIssue({ ...work, dependencyIds: ['dependency'] }, { ...data, workItems: [work, { ...work, id: 'dependency', status: 'completed' }] })).toBeUndefined();
  });
  it('requires explicit rework for review states and does not ignore an expired but still running execution', () => {
    const { work, data, run } = fixture();
    for (const status of ['verifying', 'waiting-for-decision'] as const) expect(suggestionWorkIssue({ ...work, status }, data)).toContain('Rework');
    for (const status of ['completed', 'cancelled', 'failed'] as const) expect(suggestionWorkIssue({ ...work, status }, data)).toContain('closed');
    expect(suggestionWorkIssue(work, { ...data, runs: [{ ...run, leaseExpiresAt: '2020-01-01T00:00:00.000Z' }] })).toContain('reconciliation');
  });
  it('shows awaiting admission only for the exact current ready revision and target', () => {
    const { detail } = fixture();
    expect(suggestionRequestState(detail).label).toBe('Awaiting admission');
    for (const workItem of [
      { ...detail.workItem, revision: detail.workItem.revision + 1 },
      { ...detail.workItem, documentTask: { kind: 'prepare-document' as const } },
      { ...detail.workItem, documentTask: { kind: 'suggest-document' as const, targetId: 'different', targetDigest: digest } },
      { ...detail.workItem, status: 'blocked' as const },
    ]) expect(suggestionRequestState({ ...detail, workItem }).label).toBe('No execution recorded');
    expect(suggestionRequestState(detail).description).not.toMatch(/unconfigured|exhausted|failed/i);
  });
  it('keeps actual blocked reasons and treats an expired active run as awaiting reconciliation', () => {
    const { withRun } = fixture();
    const blocked = withRun({ status: 'blocked', summary: 'No provider is configured; dispatch did not occur.' });
    expect(suggestionRequestState(blocked)).toMatchObject({ label: 'Blocked', description: blocked.run?.summary });
    expect(suggestionRequestState(withRun(), Date.parse('2026-09-09T12:03:00.000Z')).label).toBe('Awaiting reconciliation');
    expect(suggestionRequestState(withRun(), Date.parse(createdAt)).label).toBe('Running');
  });
  it('never fabricates a proposal from a terminal status or attaches an unrelated run output', () => {
    const { withRun, detail } = fixture();
    expect(suggestionRequestState(withRun({ status: 'verifying' })).label).toBe('No proposal recorded');
    const output = withRun({ status: 'verifying', outputProposalId: 'proposal' });
    expect(suggestionRequestState(output).label).toBe('Proposal recorded');
    expect(suggestionRequestState(output).description).toContain('does not edit the draft');
    expect(suggestionRequestState({ ...output, target: { ...detail.target, workRevision: detail.target.workRevision + 1 } }).label).toBe('Record unavailable');
    expect(suggestionRequestState(withRun({ status: 'cancelled' })).label).toBe('Cancelled');
  });
  it('renders server attribution, saved selection and escaped blocker text without model progress or output controls', () => {
    const { withRun, data } = fixture();
    const detail = withRun({ status: 'blocked', summary: 'Unconfigured provider <script>not executable</script>' });
    const html = renderToStaticMarkup(<SuggestionRequestCard detail={detail} data={data} onSelectWork={() => undefined} />);
    expect(html).toContain('Atlas'); expect(html).toContain('Requested by Alex · Human'); expect(html).toContain('saved draft v2');
    expect(html).toContain('Suggest a clearer next step.'); expect(html).toContain('&lt;script&gt;'); expect(html).not.toContain('<script>');
    expect(html).not.toContain('Review recorded proposal'); expect(html).not.toContain('Apply to draft'); expect(html).not.toContain('Retry');
  });
});
