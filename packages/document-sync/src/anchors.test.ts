import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ANCHOR_PROFILE, AnchorRecordSchema, AnchorRequestSchema, DocumentAnchorError,
  MAX_ANCHOR_TEXT_UNITS, MAX_ANCHOR_UNITS, applyAnchor, captureAnchor, resolveAnchor,
  type AnchorRequest,
} from './anchors.js';
import { canonicalFromUpdate, decodeCanonical, initializeCanonical } from './canonical.js';

const documents = new Set<Y.Doc>();
const keep = (document: Y.Doc) => { documents.add(document); return document; };
afterEach(() => { for (const document of documents) document.destroy(); documents.clear(); });
function fixture(value = 'before target after') {
  const document = keep(new Y.Doc());
  const root = document.getXmlFragment('default');
  const paragraph = new Y.XmlElement('paragraph');
  const text = new Y.XmlText();
  root.push([paragraph]); paragraph.push([text]); text.insert(0, value);
  return { document, root, paragraph, text };
}
function clone(document: Y.Doc) {
  const result = keep(new Y.Doc()); Y.applyUpdate(result, Y.encodeStateAsUpdate(document)); return result;
}
function firstText(document: Y.Doc): Y.XmlText {
  return (document.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText;
}
function plain(text: Y.XmlText): string { return text.toDelta().map((item: { insert: unknown }) => item.insert).join(''); }
function request(text: Y.XmlText, start = 7, end = 13, expectedText = plain(text).slice(start, end)): AnchorRequest {
  return AnchorRequestSchema.parse({ profile: ANCHOR_PROFILE,
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, start, 0)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, end, -1)), expectedText });
}
function stale(fn: () => unknown) {
  expect(fn).toThrowError(expect.objectContaining({ code: 'STALE_ANCHOR' }));
}

describe('yjs-span-v1 character identity and attachment', () => {
  it('round-trips serializable provenance and applies a replacement to a clone', () => {
    const { document, text } = fixture();
    const anchor = captureAnchor(document, request(text));
    expect(AnchorRecordSchema.parse(JSON.parse(JSON.stringify(anchor)))).toEqual(anchor);
    expect(anchor.ancestors).toEqual([{ id: expect.any(Object), nodeName: 'paragraph', attributes: {} }]);
    const result = keep(applyAnchor(document, anchor, 'replacement'));
    expect(plain(firstText(result))).toBe('before replacement after');
    expect(plain(text)).toBe('before target after');
    stale(() => resolveAnchor(result, anchor));
  });

  it('preserves concurrent outside and boundary insertions after merging actual client updates', () => {
    const { document, text } = fixture();
    const anchor = captureAnchor(document, request(text));
    const first = clone(document); const second = clone(document);
    firstText(first).insert(0, 'prefix ');
    firstText(first).insert(14, '['); // Immediately before the original first selected character.
    firstText(second).insert(13, ']'); // Immediately after the original last selected character.
    Y.applyUpdate(document, Y.encodeStateAsUpdate(first));
    Y.applyUpdate(document, Y.encodeStateAsUpdate(second));
    const resolved = resolveAnchor(document, anchor);
    expect(resolved.index).toBe(15);
    expect(plain(resolved.text).slice(resolved.index, resolved.index + resolved.length)).toBe('target');
    const result = keep(applyAnchor(document, anchor, 'done'));
    expect(plain(firstText(result))).toBe('prefix before [done] after');
    // A stale full client snapshot cannot resurrect the server-deleted span.
    Y.applyUpdate(result, Y.encodeStateAsUpdate(second));
    expect(plain(firstText(result))).toBe('prefix before [done] after');
    Y.applyUpdate(first, Y.encodeStateAsUpdate(result));
    Y.applyUpdate(second, Y.encodeStateAsUpdate(result));
    expect(plain(firstText(first))).toBe(plain(firstText(second)));
  });

  it('preserves outside deletion and formatting changes', () => {
    const { document, text } = fixture(); const anchor = captureAnchor(document, request(text));
    text.delete(0, 3); text.format(10, 6, { bold: {} });
    expect(resolveAnchor(document, anchor).index).toBe(4);
    const result = keep(applyAnchor(document, anchor, 'done'));
    expect(firstText(result).toDelta()).toEqual([{ insert: 'ore done' }, { insert: ' after', attributes: { bold: {} } }]);
  });

  it.each(['replace', 'undo'] as const)('rejects identical text after an internal %s without relying on endpoint changes', (mode) => {
    const { document, text } = fixture(); const anchor = captureAnchor(document, request(text));
    const undo = new Y.UndoManager(text);
    text.delete(9, 1);
    if (mode === 'replace') text.insert(9, 'r'); else undo.undo();
    expect(plain(text)).toBe('before target after');
    expect(Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 7, 0))).toEqual(anchor.start);
    expect(Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 13, -1))).toEqual(anchor.end);
    stale(() => resolveAnchor(document, anchor));
    undo.destroy();
  });

  it.each([7, 12])('rejects same-text recreation of endpoint %s even at initial capture', (index) => {
    const { document, text } = fixture(); const input = request(text);
    const old = plain(text)[index]!; text.delete(index, 1); text.insert(index, old);
    stale(() => captureAnchor(document, input));
  });

  it.each(['insert', 'delete', 'change'] as const)('rejects an internal %s', (kind) => {
    const { document, text } = fixture(); const anchor = captureAnchor(document, request(text));
    if (kind === 'insert') text.insert(10, 'new');
    else { text.delete(10, 1); if (kind === 'change') text.insert(10, 'X'); }
    stale(() => resolveAnchor(document, anchor));
  });

  it('rejects removal of an ancestor even when the old object retains a parent', () => {
    const { document, root, text } = fixture(); document.gc = false;
    const anchor = captureAnchor(document, request(text)); root.delete(0, 1);
    expect(text.parent).not.toBeNull();
    expect(() => resolveAnchor(document, anchor)).toThrow(DocumentAnchorError);
  });

  it('rejects a same-text ancestor replacement', () => {
    const { document, root, paragraph, text } = fixture(); const anchor = captureAnchor(document, request(text));
    const replacement = paragraph.clone(); root.delete(0, 1); root.push([replacement]);
    expect(plain(firstText(document))).toBe('before target after');
    expect(() => resolveAnchor(document, anchor)).toThrow(DocumentAnchorError);
  });

  it('binds every ancestor identity and its attributes while allowing siblings to move', () => {
    const { document, root, paragraph, text } = fixture();
    paragraph.nodeName = 'heading'; paragraph.setAttribute('level', 2 as unknown as string);
    const anchor = captureAnchor(document, request(text));
    root.insert(0, [new Y.XmlElement('paragraph')]);
    expect(resolveAnchor(document, anchor).text).toBe(text);
    paragraph.setAttribute('level', 3 as unknown as string);
    stale(() => resolveAnchor(document, anchor));
  });

  it('hashes every unit across fragmented insertions and preserves the digest through encoding', () => {
    const { document, text } = fixture('');
    for (let index = 0; index < 256; index++) {
      // Distinct client clocks produce actual separate Yjs structures with uniform marks.
      document.clientID = index + 1; text.insert(index, String.fromCharCode(97 + index % 26));
    }
    const input = request(text, 40, 220); const anchor = captureAnchor(document, input);
    expect(captureAnchor(clone(document), input)).toEqual(anchor);
    text.insert(0, 'outside'); expect(resolveAnchor(document, anchor).index).toBe(47);
    const old = plain(text)[130]!; text.delete(130, 1); text.insert(130, old);
    stale(() => resolveAnchor(document, anchor));
  });
});

describe('formatting and plain replacement', () => {
  it('reads text through toDelta and preserves exact uniform link and bold attributes', () => {
    const state = initializeCanonical('<p>before <a href="https://example.com/path"><strong>target</strong></a> after</p>');
    const document = keep(decodeCanonical(state.updateBase64)); const text = firstText(document);
    expect(text.toString()).toContain('<bold>');
    const anchor = captureAnchor(document, request(text));
    expect(anchor.expectedText).toBe('target');
    expect(anchor.marks).toMatchObject({ bold: {}, link: { href: 'https://example.com/path' } });
    const result = keep(applyAnchor(document, anchor, '<plain>'));
    expect(firstText(result).toDelta().find((chunk: { insert: unknown }) => chunk.insert === '<plain>')?.attributes).toEqual(anchor.marks);
    const output = canonicalFromUpdate(Buffer.from(Y.encodeStateAsUpdate(result)).toString('base64'));
    expect(output.content).toContain('&lt;plain&gt;');
    expect(output.content).toContain('href="https://example.com/path"');
  });

  it('does not inherit adjacent marks when replacing unformatted text', () => {
    const { document, text } = fixture(); text.format(0, 7, { bold: {} }); text.format(13, 6, { italic: {} });
    const anchor = captureAnchor(document, request(text)); expect(anchor.marks).toEqual({});
    const result = keep(applyAnchor(document, anchor, 'plain'));
    expect(firstText(result).toDelta()).toEqual([
      { insert: 'before ', attributes: { bold: {} } }, { insert: 'plain' }, { insert: ' after', attributes: { italic: {} } },
    ]);
  });

  it('preserves hashed overlapping mark names exactly', () => {
    const { document, text } = fixture();
    const marks = { 'link--abcdefgh': { href: '/target', target: null, title: null, class: null, rel: null } };
    text.format(7, 6, marks); const anchor = captureAnchor(document, request(text));
    const result = keep(applyAnchor(document, anchor, 'new'));
    expect(firstText(result).toDelta()[1]?.attributes).toEqual(marks);
  });

  it.each(['partial bold', 'uniform bold', 'link target'] as const)('rejects a selected %s change', (kind) => {
    const { document, text } = fixture();
    if (kind === 'link target') text.format(7, 6, { link: { href: '/original' } });
    const anchor = captureAnchor(document, request(text));
    if (kind === 'partial bold') text.format(8, 2, { bold: {} });
    else if (kind === 'uniform bold') text.format(7, 6, { bold: {} });
    else text.format(7, 6, { link: { href: '/changed' } });
    stale(() => resolveAnchor(document, anchor));
  });

  it('rejects initial mixed or unsupported marks instead of flattening them', () => {
    const { document, text } = fixture(); text.format(8, 2, { bold: {} });
    expect(() => captureAnchor(document, request(text))).toThrow(DocumentAnchorError);
    text.format(7, 6, { bold: null, custom: {} });
    expect(() => captureAnchor(document, request(text))).toThrowError(expect.objectContaining({ code: 'UNSUPPORTED_ANCHOR' }));
  });

  it('allows explicit deletion without changing the original document', () => {
    const { document, text } = fixture(); const anchor = captureAnchor(document, request(text));
    const result = keep(applyAnchor(document, anchor, ''));
    expect(plain(firstText(result))).toBe('before  after'); expect(plain(text)).toBe('before target after');
  });
});

describe('strict bounded anchor input', () => {
  it('accepts complete Unicode scalars and rejects a split surrogate boundary', () => {
    const { document, text } = fixture('a😀b');
    const anchor = captureAnchor(document, request(text, 1, 3));
    expect(resolveAnchor(document, anchor).length).toBe(2);
    const result = keep(applyAnchor(document, anchor, '🦊'));
    expect(plain(firstText(result))).toBe('a🦊b');
    const split = { ...request(text, 1, 3), end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 2, -1)) };
    stale(() => captureAnchor(document, split));
    expect(() => captureAnchor(document, { ...request(text, 1, 3), expectedText: '\ud83d' })).toThrowError(expect.objectContaining({ code: 'INVALID_ANCHOR' }));
    expect(() => applyAnchor(document, anchor, '\ud83d')).toThrow(DocumentAnchorError);
  });

  it('enforces exact selection and text-node bounds without partially mutating the source', () => {
    const { document, text } = fixture('a'.repeat(MAX_ANCHOR_TEXT_UNITS));
    const anchor = captureAnchor(document, request(text, 0, MAX_ANCHOR_UNITS));
    expect(anchor.expectedText.length).toBe(MAX_ANCHOR_UNITS);
    expect(() => captureAnchor(document, { ...request(text, 0, MAX_ANCHOR_UNITS), expectedText: 'a'.repeat(MAX_ANCHOR_UNITS + 1) })).toThrow(DocumentAnchorError);
    const short = captureAnchor(document, request(text, 0, 1));
    expect(() => applyAnchor(document, short, 'longer')).toThrowError(expect.objectContaining({ code: 'ANCHOR_LIMIT' }));
    expect(text.length).toBe(MAX_ANCHOR_TEXT_UNITS);
    text.insert(text.length, 'a');
    expect(() => resolveAnchor(document, anchor)).toThrowError(expect.objectContaining({ code: 'ANCHOR_LIMIT' }));
  });

  it('rejects cross-node, wrong-root, forged type, empty, and extra-field positions', () => {
    const { document, text, paragraph } = fixture(); const input = request(text);
    const other = new Y.XmlText(); paragraph.push([other]); other.insert(0, 'target');
    stale(() => captureAnchor(document, { ...input, end: request(other, 0, 6).end }));
    stale(() => captureAnchor(document, { ...input, start: { ...input.start, type: { client: 999, clock: 1 } } }));
    const elsewhere = document.getXmlFragment('other'); const parent = new Y.XmlElement('paragraph'); const privateText = new Y.XmlText();
    elsewhere.push([parent]); parent.push([privateText]); privateText.insert(0, 'target');
    stale(() => captureAnchor(document, request(privateText, 0, 6)));
    expect(() => captureAnchor(document, { ...input, expectedText: '' })).toThrow(DocumentAnchorError);
    expect(() => captureAnchor(document, { ...input, author: 'forged' })).toThrow(DocumentAnchorError);
    expect(() => captureAnchor(document, { ...input, start: { ...input.start, assoc: -1 } })).toThrow(DocumentAnchorError);
  });

  it('rejects embeds anywhere in the selected text node', () => {
    const { document, text } = fixture(); const input = request(text);
    text.insertEmbed(text.length, { unsafe: 'embed' });
    expect(() => captureAnchor(document, input)).toThrowError(expect.objectContaining({ code: 'UNSUPPORTED_ANCHOR' }));
  });

  it('rejects a modified stored identity or text digest', () => {
    const { document, text } = fixture(); const anchor = captureAnchor(document, request(text));
    stale(() => resolveAnchor(document, { ...anchor, identityDigest: '0'.repeat(64) }));
    stale(() => resolveAnchor(document, { ...anchor, textDigest: '0'.repeat(64) }));
  });
});
