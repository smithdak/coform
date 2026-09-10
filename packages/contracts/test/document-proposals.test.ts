import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANCHOR_PROFILE, AnchorRecordSchema, AnchorRequestSchema, ArtifactVersionSchema,
  CreateDocumentProposalSchema, DecideDocumentProposalSchema, DocumentProposalApplicationSchema,
  DocumentProposalDecisionSchema, DocumentProposalDetailSchema, DocumentProposalListSchema,
  DocumentProposalSchema, DocumentProposalSourceBindingSchema, LiveDocumentProposalSchema,
  MAX_APPLIED_DOCUMENT_PROPOSALS, SharedDocumentSchema,
  applicationPayload, decisionPayload, proposalPayload, sourceBindingPayload,
  type DocumentProposalApplication, type DocumentProposalDecision, type DocumentProposalSourceBinding,
  type LiveDocumentProposal,
} from '../src/index.js';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const author = { id: 'agent', kind: 'agent' as const };
const reviewer = { id: 'human', kind: 'human' as const };
const now = '2026-09-09T18:00:00.000Z';
const sha = (char: string) => char.repeat(64);
const anchor = AnchorRecordSchema.parse({
  profile: ANCHOR_PROFILE, start: { type: { client: 1, clock: 1 }, item: { client: 1, clock: 2 }, assoc: 0 },
  end: { type: { client: 1, clock: 1 }, item: { client: 1, clock: 7 }, assoc: -1 },
  expectedText: 'target', textType: { client: 1, clock: 1 }, textDigest: sha('a'), identityDigest: sha('b'),
  marks: { bold: {}, link: { href: '/detail', title: null } },
  ancestors: [{ id: { client: 1, clock: 0 }, nodeName: 'paragraph', attributes: {} }],
});
const request = { profile: anchor.profile, start: anchor.start, end: anchor.end, expectedText: anchor.expectedText };
const source: DocumentProposalSourceBinding = {
  documentAudience: ['human', 'agent'], contextBundle: { id: 'context', digest: sha('c') },
  appliedProposalIds: ['prior-z', 'prior-a'],
  work: { id: 'work', revision: 3, inputArtifacts: [{ id: 'source-z', digest: sha('d') }, { id: 'source-a', digest: sha('e') }],
    businessBinding: { schemaVersion: 1, planRevision: 1, policyVersion: 'business@1', requirements: [
      { requirementId: 'condition-z', versionId: 'version-z', artifactVersionId: 'condition-artifact-z', digest: sha('a'), acceptanceId: 'accept-z' },
      { requirementId: 'condition-a', versionId: 'version-a', artifactVersionId: 'condition-artifact-a', digest: sha('b'), acceptanceId: 'accept-a' },
    ] },
  },
};
function proposal(): LiveDocumentProposal {
  return { id: 'proposal', scope, profile: ANCHOR_PROFILE, documentId: 'document', baseRevision: 2,
    baseStateDigest: sha('a'), baseUpdateDigest: sha('b'), anchor, replacement: 'result', reason: 'Clarify the source text.',
    author, sourceBinding: source, createdAt: now, digest: sha('c') };
}
function decision(): DocumentProposalDecision {
  return { id: 'decision', scope, documentId: 'document', proposalId: 'proposal', proposalDigest: sha('c'),
    intent: 'apply', actor: reviewer, reason: 'Reviewed this proposed edit.', outcome: 'applied',
    observedRevision: 4, observedStateDigest: sha('d'), applicationId: 'application', createdAt: now, digest: sha('e') };
}
function application(): DocumentProposalApplication {
  return { id: 'application', scope, documentId: 'document', proposalId: 'proposal', proposalDigest: sha('c'),
    decisionId: 'decision', author, appliedBy: reviewer,
    before: { revision: 4, stateDigest: sha('d'), updateDigest: sha('e'), contentDigest: sha('f') },
    after: { revision: 5, stateDigest: sha('a'), updateDigest: sha('b'), contentDigest: sha('f') },
    sourceBindingDigest: sha('d'), durable: true, createdAt: now, digest: sha('f') };
}
afterEach(() => vi.unstubAllGlobals());

describe('portable document proposal records', () => {
  it('validates and serializes in an environment without Node Buffer or cryptography', () => {
    vi.stubGlobal('Buffer', undefined); vi.stubGlobal('crypto', undefined);
    expect(AnchorRequestSchema.parse(JSON.parse(JSON.stringify(request)))).toEqual(request);
    expect(LiveDocumentProposalSchema.parse(JSON.parse(JSON.stringify(proposal())))).toEqual(proposal());
    expect(JSON.parse(proposalPayload(proposal())).anchor.expectedText).toBe('target');
    expect(CreateDocumentProposalSchema.safeParse({ baseRevision: 2, baseStateDigest: sha('a'), anchor: { ...request, expectedText: '\ud800' }, replacement: 'valid', reason: 'Reason' }).success).toBe(false);
    expect(CreateDocumentProposalSchema.safeParse({ baseRevision: 2, baseStateDigest: sha('a'), anchor: request, replacement: '🦊', reason: 'Reason' }).success).toBe(true);
  });

  it('does not accept author, source visibility, proven character identities, or durability from a create command', () => {
    const command = { baseRevision: 2, baseStateDigest: sha('a'), anchor: request, replacement: '', reason: 'Remove this text.' };
    expect(CreateDocumentProposalSchema.parse(command).replacement).toBe('');
    for (const injected of [{ author }, { sourceBinding: source }, { durable: true }, { digest: sha('a') }]) {
      expect(CreateDocumentProposalSchema.safeParse({ ...command, ...injected }).success).toBe(false);
    }
    expect(CreateDocumentProposalSchema.safeParse({ ...command, anchor }).success).toBe(false);
    expect(DecideDocumentProposalSchema.safeParse({ expectedProposalDigest: sha('a'), outcome: 'apply', reason: 'Review', actor: reviewer }).success).toBe(false);
  });

  it('preserves engagement-dynamic access as absent rather than synthesizing an audience', () => {
    expect(DocumentProposalSourceBindingSchema.parse({})).toEqual({});
    expect(sourceBindingPayload({})).toBe('{}');
    expect(sourceBindingPayload({ documentAudience: undefined } as unknown as DocumentProposalSourceBinding)).toBe('{}');
    expect(DocumentProposalSourceBindingSchema.safeParse({ documentAudience: [] }).success).toBe(false);
    expect(DocumentProposalSourceBindingSchema.safeParse({ documentAudience: ['human', 'human'] }).success).toBe(false);
    expect(DocumentProposalSourceBindingSchema.safeParse({ appliedProposalIds: ['same', 'same'] }).success).toBe(false);
    expect(DocumentProposalSourceBindingSchema.safeParse({ appliedProposalIds: Array.from({ length: 65 }, (_, i) => `p${i}`) }).success).toBe(false);
    expect(DocumentProposalSourceBindingSchema.parse(JSON.parse(JSON.stringify(source))).appliedProposalIds).toEqual(['prior-z', 'prior-a']);
    expect(DocumentProposalSourceBindingSchema.safeParse({ work: { id: 'work', revision: 1, inputArtifacts: [source.work!.inputArtifacts[0], source.work!.inputArtifacts[0]] } }).success).toBe(false);
    expect(DocumentProposalSourceBindingSchema.safeParse({ work: { id: 'work', revision: 1, inputArtifacts: Array.from({ length: 13 }, (_, i) => ({ id: `a${i}`, digest: sha('a') })) } }).success).toBe(false);
  });

  it('normalizes only unordered source sets and retains every immutable identity without mutating inputs', () => {
    const original = structuredClone(source); const reordered = structuredClone(source);
    reordered.documentAudience!.reverse(); reordered.appliedProposalIds!.reverse(); reordered.work!.inputArtifacts.reverse(); reordered.work!.businessBinding!.requirements.reverse();
    expect(sourceBindingPayload(source)).toBe(sourceBindingPayload(reordered));
    expect(source).toEqual(original);
    expect(proposalPayload(proposal())).toBe(proposalPayload({ ...proposal(), sourceBinding: reordered }));
    expect(proposalPayload({ ...proposal(), sourceBinding: { ...source, contextBundle: { id: 'different', digest: sha('c') } } })).not.toBe(proposalPayload(proposal()));
    expect(sourceBindingPayload({ ...source, appliedProposalIds: ['different-source'] })).not.toBe(sourceBindingPayload(source));
    const nested = structuredClone(proposal()); nested.anchor.ancestors.push({ id: { client: 9, clock: 9 }, nodeName: 'blockquote', attributes: {} });
    expect(proposalPayload(nested)).not.toBe(proposalPayload(proposal()));
  });

  it('omits only each record’s own digest and keeps payloads stable after a JSON round trip', () => {
    for (const [value, payload] of [
      [proposal(), proposalPayload], [decision(), decisionPayload], [application(), applicationPayload],
    ] as const) {
      const encode = payload as (input: typeof value) => string;
      expect(encode(value)).toBe(encode(JSON.parse(JSON.stringify(value))));
      expect(encode({ ...value, digest: sha('0') })).toBe(encode(value));
      expect(JSON.parse(encode(value))).not.toHaveProperty('digest');
      expect(encode({ ...value, id: 'another-record' })).not.toBe(encode(value));
    }
    const optional = { ...proposal(), sourceBinding: { ...source, work: { ...source.work!, origin: undefined } } } as unknown as LiveDocumentProposal;
    expect(proposalPayload(optional)).toBe(proposalPayload(JSON.parse(JSON.stringify(optional))));
    expect(proposalPayload(optional)).not.toContain('undefined');
    expect(JSON.parse(proposalPayload(proposal())).sourceBinding.contextBundle.digest).toBe(sha('c'));
    expect(() => proposalPayload({ ...proposal(), hiddenAuthority: true } as LiveDocumentProposal)).toThrow();
  });

  it('keeps agent authorship distinct from the human decision and applied-by identity', () => {
    expect(LiveDocumentProposalSchema.parse(proposal()).author.kind).toBe('agent');
    expect(DocumentProposalDecisionSchema.safeParse({ ...decision(), actor: author }).success).toBe(false);
    expect(DocumentProposalApplicationSchema.safeParse({ ...application(), appliedBy: author }).success).toBe(false);
    expect(DocumentProposalApplicationSchema.parse(application()).author).toEqual(author);
  });

  it('rejects inconsistent decision intent, outcome, and application claims', () => {
    const { applicationId: _id, ...base } = decision();
    expect(DocumentProposalDecisionSchema.safeParse({ ...base, intent: 'reject', outcome: 'rejected' }).success).toBe(true);
    expect(DocumentProposalDecisionSchema.safeParse({ ...base, outcome: 'stale' }).success).toBe(true);
    for (const invalid of [
      { ...base, outcome: 'applied' }, { ...decision(), outcome: 'stale' },
      { ...base, intent: 'reject', outcome: 'stale' }, { ...base, intent: 'apply', outcome: 'rejected' },
    ]) expect(DocumentProposalDecisionSchema.safeParse(invalid).success).toBe(false);
  });

  it('requires a real one-revision CRDT transition, while permitting unchanged rendered text', () => {
    expect(DocumentProposalApplicationSchema.parse(application()).after.contentDigest).toBe(application().before.contentDigest);
    for (const after of [
      { ...application().after, revision: 4 }, { ...application().after, revision: 6 },
      { ...application().after, stateDigest: application().before.stateDigest },
      { ...application().after, updateDigest: application().before.updateDigest },
    ]) expect(DocumentProposalApplicationSchema.safeParse({ ...application(), after }).success).toBe(false);
    expect(DocumentProposalApplicationSchema.safeParse({ ...application(), durable: false }).success).toBe(false);
  });

  it('validates detail/list relationships rather than displaying mismatched decision or application receipts', () => {
    const detail = { proposal: proposal(), decision: decision(), application: application() };
    expect(DocumentProposalListSchema.parse({ proposals: [detail] }).proposals).toHaveLength(1);
    expect(DocumentProposalDetailSchema.safeParse({ proposal: proposal() }).success).toBe(true);
    for (const broken of [
      { ...detail, decision: { ...decision(), proposalDigest: sha('0') } },
      { ...detail, decision: { ...decision(), scope: { ...scope, clientId: 'other' } } },
      { ...detail, application: { ...application(), decisionId: 'other' } },
      { ...detail, application: { ...application(), author: reviewer } },
      { ...detail, application: { ...application(), before: { ...application().before, stateDigest: sha('0') } } },
      { proposal: proposal(), decision: decision() }, { proposal: proposal(), application: application() },
    ]) expect(DocumentProposalDetailSchema.safeParse(broken).success).toBe(false);
    expect(DocumentProposalListSchema.safeParse({ proposals: [detail, detail] }).success).toBe(false);
  });

  it('keeps legacy offset proposals readable and bounds retained applied-proposal history without backfill', () => {
    expect(DocumentProposalSchema.safeParse({ id: 'old', scope, documentId: 'document', baseRevision: 1, author, anchor: { start: 0, end: 1, expectedText: 'a' }, replacement: 'b', status: 'applied', createdAt: now }).success).toBe(true);
    const document = { id: 'document', scope, title: 'Draft', revision: 1, content: '<p>Draft</p>', durableRevision: 1, updatedAt: now, updatedBy: author };
    const artifact = { id: 'artifact', scope, revision: 1, sourceRevision: 1, digest: sha('a'), mediaType: 'text/html', body: document.content, createdAt: now, createdBy: author, audience: [reviewer.id], durable: true };
    expect(SharedDocumentSchema.parse(document)).not.toHaveProperty('appliedProposalIds');
    expect(ArtifactVersionSchema.parse(artifact)).not.toHaveProperty('appliedProposalIds');
    for (const ids of [['same', 'same'], Array.from({ length: MAX_APPLIED_DOCUMENT_PROPOSALS + 1 }, (_, i) => `p${i}`)]) {
      expect(SharedDocumentSchema.safeParse({ ...document, appliedProposalIds: ids }).success).toBe(false);
      expect(ArtifactVersionSchema.safeParse({ ...artifact, appliedProposalIds: ids }).success).toBe(false);
    }
  });
});
