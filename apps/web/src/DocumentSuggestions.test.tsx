import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import * as Y from 'yjs';
import { ActorSchema, DocumentProposalDetailSchema, LiveDocumentProposalSchema, type DocumentProposalDetail } from '@coform/contracts';
import { selectionAnchor } from './document-proposals';
import { SuggestionCard, SuggestionPreview } from './DocumentSuggestions';

const documents: Y.Doc[] = [];
afterEach(() => { for (const document of documents.splice(0)) document.destroy(); });
function textFixture(value = 'Choose clear words.') {
  const document = new Y.Doc(); documents.push(document);
  const paragraph = new Y.XmlElement('paragraph'); const text = new Y.XmlText();
  document.getXmlFragment('default').insert(0, [paragraph]); paragraph.insert(0, [text]); text.insert(0, value);
  const select = (start: number, end: number) => selectionAnchor(document, Y.createRelativePositionFromTypeIndex(text, start, 0), Y.createRelativePositionFromTypeIndex(text, end - 1, 0));
  return { document, paragraph, text, select };
}
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const createdAt = '2026-09-09T18:00:00.000Z';
const reviewer = ActorSchema.parse({ id: 'human-jordan', kind: 'human', name: 'Jordan', role: 'member', availability: 'active' });
const proposer = ActorSchema.parse({ id: 'agent-analyst', kind: 'agent', name: 'Analyst', role: 'analyst', availability: 'idle' });
function detailFixture(): DocumentProposalDetail {
  const { select } = textFixture(); const anchor = select(7, 12);
  const proposal = LiveDocumentProposalSchema.parse({ id: 'proposal', scope, profile: 'yjs-span-v1', documentId: 'document', baseRevision: 2, baseStateDigest: 'a'.repeat(64), baseUpdateDigest: 'b'.repeat(64),
    anchor: { ...anchor, textType: anchor.start.type, textDigest: 'c'.repeat(64), identityDigest: 'd'.repeat(64), marks: {}, ancestors: [{ id: { client: 1, clock: 1 }, nodeName: 'paragraph', attributes: {} }] },
    replacement: 'precise', reason: 'Synthetic display suggestion: use a more specific word.', author: { id: proposer.id, kind: proposer.kind }, sourceBinding: {}, createdAt, digest: 'e'.repeat(64) });
  return { proposal };
}
function renderCard(detail: DocumentProposalDetail, ready = true, actor = reviewer) {
  return renderToStaticMarkup(<SuggestionCard detail={detail} members={[reviewer, proposer]} ready={ready} actor={actor} busy={false} onDecide={() => undefined} />);
}

describe('bounded browser selection and attributed suggestion display', () => {
  it('captures formatted plain text with opposite endpoint associations, including a span ending at the text boundary', () => {
    const { select, text } = textFixture(); text.format(7, 12, { bold: {} });
    const anchor = select(7, text.length);
    expect(anchor.expectedText).toBe('clear words.');
    expect(anchor.start.assoc).toBe(0); expect(anchor.end.assoc).toBe(-1);
    expect(anchor.start.type).toEqual(anchor.end.type);
    expect(anchor.expectedText).not.toContain('<bold>');
  });
  it('rejects two XmlText siblings even within one paragraph', () => {
    const { document, paragraph, text } = textFixture();
    const second = new Y.XmlText(); paragraph.insert(1, [second]); second.insert(0, 'same paragraph');
    expect(() => selectionAnchor(document, Y.createRelativePositionFromTypeIndex(text, 0), Y.createRelativePositionFromTypeIndex(second, 4))).toThrow('cannot cross text nodes');
  });
  it('rejects mixed formatting and unsupported embeds before opening a proposal modal', () => {
    const { select, text } = textFixture(); text.format(0, 6, { bold: {} });
    expect(() => select(0, text.length)).toThrow('same formatting');
    text.insertEmbed(text.length, { synthetic: true });
    expect(() => select(0, 3)).toThrow('embedded content');
  });
  it('preserves Unicode scalars and enforces bounded selections and text nodes', () => {
    const emoji = textFixture('A🦊B');
    expect(emoji.select(1, 3).expectedText).toBe('🦊');
    expect(() => emoji.select(1, 2)).toThrow('Unicode');
    expect(() => textFixture('x'.repeat(2049)).select(0, 2049)).toThrow('2,048');
    expect(() => textFixture('x'.repeat(16385)).select(0, 1)).toThrow('too large');
  });
  it('escapes proposal text as text and makes empty replacement an explicit deletion preview', () => {
    const html = renderToStaticMarkup(<SuggestionPreview original={'<script>alert("x")</script>'} replacement="" />);
    expect(html).not.toContain('<script>'); expect(html).toContain('&lt;script&gt;'); expect(html).toContain('Delete the selected text');
  });
  it('allows only a human with a confirmed draft to apply, while rejection does not require editing', () => {
    const detail = detailFixture();
    const buttons = (html: string) => html.match(/<button[\s\S]*?<\/button>/g)!;
    const waiting = buttons(renderCard(detail, false));
    expect(waiting.find((button) => button.includes('Apply to draft'))).toContain('disabled');
    expect(waiting.find((button) => button.includes('Reject'))).not.toContain('disabled');
    expect(buttons(renderCard(detail, true, proposer)).every((button) => button.includes('disabled'))).toBe(true);
    expect(buttons(renderCard(detail)).find((button) => button.includes('Apply to draft'))).not.toContain('disabled');
  });
  it('keeps agent content authorship separate from the human application and awaits matching editor state', () => {
    const { proposal } = detailFixture();
    const decision = { id: 'decision', scope, documentId: proposal.documentId, proposalId: proposal.id, proposalDigest: proposal.digest, intent: 'apply', actor: { id: reviewer.id, kind: 'human' }, reason: 'The proposed wording is appropriate.', outcome: 'applied', observedRevision: 2, observedStateDigest: 'a'.repeat(64), applicationId: 'application', createdAt, digest: 'f'.repeat(64) };
    const application = { id: 'application', scope, documentId: proposal.documentId, proposalId: proposal.id, proposalDigest: proposal.digest, decisionId: decision.id, author: proposal.author, appliedBy: decision.actor,
      before: { revision: 2, stateDigest: 'a'.repeat(64), updateDigest: 'b'.repeat(64), contentDigest: 'c'.repeat(64) }, after: { revision: 3, stateDigest: 'd'.repeat(64), updateDigest: 'e'.repeat(64), contentDigest: 'f'.repeat(64) }, sourceBindingDigest: 'a'.repeat(64), durable: true, createdAt, digest: 'b'.repeat(64) };
    const detail = DocumentProposalDetailSchema.parse({ proposal, decision, application });
    const waiting = renderCard(detail, false);
    expect(waiting).toContain('Applied by Jordan · Human'); expect(waiting).toContain('Content author: Analyst · Agent'); expect(waiting).toContain('waiting for the shared editor');
    const saved = renderCard(detail);
    expect(saved).toContain('Applied to shared draft v3.'); expect(saved).not.toContain('waiting for the shared editor');
  });
  it('shows server-recorded stale outcome as no edit with fresh selection guidance', () => {
    const { proposal } = detailFixture();
    const detail = DocumentProposalDetailSchema.parse({ proposal, decision: { id: 'stale-decision', scope, documentId: proposal.documentId, proposalId: proposal.id, proposalDigest: proposal.digest, intent: 'apply', actor: { id: reviewer.id, kind: 'human' }, reason: 'Apply if unchanged.', outcome: 'stale', observedRevision: 4, observedStateDigest: 'f'.repeat(64), createdAt, digest: 'f'.repeat(64) } });
    const html = renderCard(detail);
    expect(html).toContain('This suggestion made no edit'); expect(html).toContain('Select the current text'); expect(html).not.toContain('Apply to draft</button>');
  });
});
