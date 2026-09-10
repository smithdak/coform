import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnchorRecordSchema, ContextBundleSchema, CreateDocumentSuggestionRequestSchema, DocumentRunSchema,
  DocumentSuggestionCheckpointSchema, DocumentSuggestionDetailSchema, DocumentSuggestionInstructionSchema,
  DocumentSuggestionListSchema, DocumentSuggestionRequestReceiptSchema, DocumentSuggestionResultSchema,
  DocumentSuggestionRuntimeInputSchema, DocumentSuggestionTargetSchema, DocumentTaskSchema, WorkItemSchema,
  documentSuggestionInputCharacters, documentSuggestionTargetPayload, sourceBindingPayload,
  type DocumentSuggestionTarget,
} from '../src/index.js';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const human = { id: 'human', kind: 'human' as const }; const agent = { id: 'agent', kind: 'agent' as const };
const digest = 'a'.repeat(64); const now = '2026-09-09T12:00:00.000Z';
const businessBinding = { schemaVersion: 1 as const, planRevision: 1, policyVersion: 'business@1', requirements: [
  { requirementId: 'condition-b', versionId: 'version-b', artifactVersionId: 'artifact-b', digest, acceptanceId: 'accepted-b' },
  { requirementId: 'condition-a', versionId: 'version-a', artifactVersionId: 'artifact-a', digest, acceptanceId: 'accepted-a' },
] };
const anchor = AnchorRecordSchema.parse({ profile: 'yjs-span-v1', start: { type: { client: 1, clock: 1 }, item: { client: 1, clock: 2 }, assoc: 0 },
  end: { type: { client: 1, clock: 1 }, item: { client: 1, clock: 7 }, assoc: -1 }, expectedText: 'target', textType: { client: 1, clock: 1 },
  textDigest: digest, identityDigest: digest, marks: {}, ancestors: [{ id: { client: 1, clock: 0 }, nodeName: 'paragraph', attributes: {} }] });
const request = { workItemId: 'work', expectedWorkRevision: 2, baseRevision: 4, baseStateDigest: digest,
  anchor: { profile: anchor.profile, start: anchor.start, end: anchor.end, expectedText: anchor.expectedText }, instruction: 'Clarify this wording.' };
const target: DocumentSuggestionTarget = { id: 'target', scope, documentId: 'draft', workItemId: 'work', workRevision: 3,
  requestedBy: human, assignee: agent, instruction: request.instruction, baseRevision: 4, baseStateDigest: digest, baseUpdateDigest: digest,
  baseContentDigest: digest, anchor, sourceBinding: { documentAudience: ['human', 'agent'], appliedProposalIds: ['prior-b', 'prior-a'] }, businessBinding, createdAt: now, digest };
const task = { kind: 'suggest-document' as const, targetId: target.id, targetDigest: target.digest };
const work = WorkItemSchema.parse({ id: 'work', scope, revision: 3, title: 'Suggest wording', objective: 'Make this precise.', status: 'ready',
  executionKind: 'document', documentTask: task, customerAcceptance: 'pending', accountableOwner: human, assignee: agent, contributors: [], dependencyIds: [],
  acceptanceRequirementVersions: ['version-b', 'version-a'], businessBinding, planRevision: 1, policyVersion: 'business@1', createdAt: now, updatedAt: now });
const run = { id: 'run', scope, workItemId: 'work', workRevision: 3, actor: agent, documentTask: task, status: 'running', summary: 'Preparing a suggestion.',
  createdAt: now, updatedAt: now, leaseExpiresAt: '2026-09-09T12:01:00.000Z', fencingGeneration: 2 };
const bundle = ContextBundleSchema.parse({ id: 'bundle', scope, runId: 'run', workItemId: 'work', workRevision: 3, actor: agent,
  issuedBy: human, objective: 'Make this precise.', sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: now, digest });
afterEach(() => vi.unstubAllGlobals());

describe('document suggestion contracts', () => {
  it('keeps requests strict and leaves proven anchors and authority to the server', () => {
    expect(CreateDocumentSuggestionRequestSchema.parse(request)).toEqual(request);
    for (const extra of [{ author: agent }, { sourceBinding: target.sourceBinding }, { targetId: target.id }, { businessBinding }])
      expect(CreateDocumentSuggestionRequestSchema.safeParse({ ...request, ...extra }).success).toBe(false);
    expect(CreateDocumentSuggestionRequestSchema.safeParse({ ...request, anchor }).success).toBe(false);
  });

  it('requires a bounded scalar-safe instruction and permits an exact plain-text deletion result', () => {
    expect(DocumentSuggestionInstructionSchema.safeParse('x'.repeat(8_000)).success).toBe(true);
    for (const invalid of [' ', '\u0000', '\ud800', 'x'.repeat(8_001)]) expect(DocumentSuggestionInstructionSchema.safeParse(invalid).success).toBe(false);
    expect(DocumentSuggestionResultSchema.parse({ replacement: '', reason: 'Remove this span.' }).replacement).toBe('');
    expect(DocumentSuggestionResultSchema.safeParse({ replacement: 'new', reason: 'Reason', author: agent }).success).toBe(false);
    expect(DocumentSuggestionCheckpointSchema.safeParse({ replacement: 'new', reason: 'Reason', targetDigest: digest, contextBundleDigest: digest, targetId: target.id }).success).toBe(false);
  });

  it('counts all input text once in UTF-16 units and rejects one character beyond the allowance', () => {
    const base = { objective: bundle.objective, instruction: 'Improve it.', selectedText: '🦊', sources: [] };
    const available = 60_000 - documentSuggestionInputCharacters(base);
    const source = { kind: 'artifact' as const, id: 'source', revision: 1, digest, mediaType: 'text/plain', body: 'x'.repeat(available) };
    const input = { objective: base.objective, instruction: base.instruction, selectedText: base.selectedText, contextBundle: { ...bundle, sources: [source] } };
    expect(documentSuggestionInputCharacters({ ...base, sources: [source] })).toBe(60_000);
    expect(DocumentSuggestionRuntimeInputSchema.safeParse(input).success).toBe(true);
    expect(DocumentSuggestionRuntimeInputSchema.safeParse({ ...input, instruction: input.instruction + 'x' }).success).toBe(false);
    expect(DocumentSuggestionRuntimeInputSchema.safeParse({ ...input, title: 'Extra uncapped text' }).success).toBe(false);
    expect(DocumentSuggestionRuntimeInputSchema.safeParse({ ...input, objective: 'Changed' }).success).toBe(false);
  });

  it('serializes immutable targets portably and normalizes only unordered source/business sets', () => {
    vi.stubGlobal('Buffer', undefined); vi.stubGlobal('crypto', undefined);
    const reversed = structuredClone(target); reversed.businessBinding.requirements.reverse(); reversed.sourceBinding.documentAudience!.reverse(); reversed.sourceBinding.appliedProposalIds!.reverse();
    expect(documentSuggestionTargetPayload(reversed)).toBe(documentSuggestionTargetPayload(target));
    expect(documentSuggestionTargetPayload(JSON.parse(JSON.stringify({ ...target, sourceBinding: { ...target.sourceBinding, contextBundle: undefined } })))).toBe(documentSuggestionTargetPayload(target));
    expect(documentSuggestionTargetPayload({ ...target, instruction: target.instruction + ' Changed.' })).not.toBe(documentSuggestionTargetPayload(target));
    expect(JSON.parse(documentSuggestionTargetPayload(target))).not.toHaveProperty('digest');
    expect(DocumentSuggestionTargetSchema.parse(JSON.parse(JSON.stringify(target)))).toEqual(target);
  });

  it('preserves the original document context alongside canonical execution provenance', () => {
    const binding = { ...target.sourceBinding, contextBundle: { id: 'old-document-context', digest }, execution: {
      runId: 'run', attemptId: 'attempt', fencingGeneration: 2, targetId: target.id, targetDigest: target.digest,
      contextBundle: { id: bundle.id, digest }, businessBinding,
    } };
    const reversed = structuredClone(binding); reversed.execution.businessBinding.requirements.reverse();
    expect(sourceBindingPayload(reversed)).toBe(sourceBindingPayload(binding));
    const parsed = JSON.parse(sourceBindingPayload(binding));
    expect(parsed.contextBundle.id).toBe('old-document-context'); expect(parsed.execution.contextBundle.id).toBe('bundle');
    expect(parsed.execution.businessBinding.requirements[0].acceptanceId).toBe('accepted-a');
    expect(sourceBindingPayload({ ...binding, execution: { ...binding.execution, targetId: 'other' } })).not.toBe(sourceBindingPayload(binding));
  });

  it('distinguishes an exact request receipt from later target history without inventing admission status', () => {
    expect(DocumentSuggestionRequestReceiptSchema.safeParse({ target, workItem: work }).success).toBe(true);
    expect(DocumentSuggestionRequestReceiptSchema.safeParse({ target, workItem: { ...work, revision: 2 } }).success).toBe(false);
    const displaced = { ...work, revision: 7, status: 'rework', documentTask: { kind: 'prepare-document' } };
    expect(DocumentSuggestionDetailSchema.safeParse({ target, workItem: displaced }).success).toBe(true);
    expect(DocumentSuggestionRequestReceiptSchema.safeParse({ target, workItem: displaced }).success).toBe(false);
    expect(DocumentSuggestionDetailSchema.parse({ target, workItem: work })).not.toHaveProperty('run');
    expect(DocumentSuggestionDetailSchema.safeParse({ target, workItem: work, status: 'budget-blocked' }).success).toBe(false);
  });

  it('binds projected runs to target, original ready revision, actor and scope', () => {
    expect(DocumentSuggestionDetailSchema.safeParse({ target, workItem: { ...work, revision: 4, status: 'running' }, run }).success).toBe(true);
    for (const changed of [{ ...run, workRevision: 4 }, { ...run, actor: human }, { ...run, documentTask: { ...task, targetId: 'other' } },
      { ...run, scope: { ...scope, clientId: 'other' } }]) expect(DocumentSuggestionDetailSchema.safeParse({ target, workItem: work, run: changed }).success).toBe(false);
    expect(DocumentSuggestionListSchema.safeParse({ requests: [{ target, workItem: work }, { target, workItem: work }] }).success).toBe(false);
  });

  it('reads legacy preparation without creating a target, invocation, or provenance', () => {
    const { documentTask: _task, ...legacy } = work;
    expect(WorkItemSchema.parse(legacy)).not.toHaveProperty('documentTask');
    expect(DocumentTaskSchema.parse({ kind: 'prepare-document' })).toEqual({ kind: 'prepare-document' });
    expect(DocumentTaskSchema.safeParse({ kind: 'prepare-document', targetId: 'forged' }).success).toBe(false);
    const { documentTask: _runTask, ...oldRun } = run;
    expect(DocumentRunSchema.parse({ ...oldRun, grantId: 'grant' })).not.toHaveProperty('attemptId');
  });
});
