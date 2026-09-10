import { describe, expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { canonicalFromUpdate, decodeCanonical, initializeCanonical, mergeCanonical, validateCanonical } from '../src/canonical.js';
import { encodeFrontier } from '../src/frontier.js';

const b64 = (value: Uint8Array) => Buffer.from(value).toString('base64');
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const span = (document: Y.Doc) => (document.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText;
function capture(document: Y.Doc, action: () => void): Uint8Array {
  const updates: Uint8Array[] = []; const listener = (update: Uint8Array) => updates.push(update);
  document.on('update', listener); action(); document.off('update', listener);
  return Y.mergeUpdates(updates);
}

describe('canonical rich-text state', () => {
  test('normalizes supported legacy HTML and binds actual snapshot, content, and frontier', () => {
    const state = initializeCanonical('<h2>Brief</h2><p>A <b>bold</b> and <i>clear</i> plan.</p><ol start="3"><li><p>Deliver.</p></li></ol>');
    expect(state.content).toContain('<strong>bold</strong>');
    expect(state.content).toContain('<em>clear</em>');
    expect(state.updateDigest).toBe(sha(Buffer.from(state.updateBase64, 'base64')));
    expect(state.contentDigest).toBe(sha(state.content));
    expect(validateCanonical(state)).toEqual(state);
    expect(canonicalFromUpdate(state.updateBase64)).toEqual(state);
    expect(() => validateCanonical({ ...state, content: '<p>Forged HTML</p>' })).toThrow(/disagree/);
    expect(() => validateCanonical({ ...state, stateDigest: '0'.repeat(64) })).toThrow(/disagree/);
  });
  test('rejects unsupported legacy content instead of silently stripping it', () => {
    for (const html of ['<p><img src="x"></p>', '<table><tr><td>Lost table</td></tr></table>', '<p style="color:red">Style</p>', '<script>ignored()</script>', '<a href="javascript:alert(1)">Unsafe</a>']) expect(() => initializeCanonical(html), html).toThrow();
  });
  test('merges concurrent edits against current state and treats a repeated update as a no-op', () => {
    const base = initializeCanonical('<p>Shared.</p>');
    const alex = decodeCanonical(base.updateBase64); const jordan = decodeCanonical(base.updateBase64);
    try {
      const a = capture(alex, () => span(alex).insert(0, 'Alex: '));
      const b = capture(jordan, () => span(jordan).insert(span(jordan).length, ' Jordan.'));
      const first = mergeCanonical(base.updateBase64, b64(a));
      const second = mergeCanonical(first.state.updateBase64, b64(b));
      expect(second.state.content).toBe('<p>Alex: Shared. Jordan.</p>');
      expect(mergeCanonical(second.state.updateBase64, b64(a))).toEqual({ state: second.state, changed: false });
      Y.applyUpdate(alex, Buffer.from(second.state.updateBase64, 'base64'));
      expect(sha(encodeFrontier(alex))).toBe(second.state.stateDigest);
    } finally { alex.destroy(); jordan.destroy(); }
  });
  test('includes deletion-only changes and remains stable across undo retention and server GC', () => {
    const base = initializeCanonical('<p>Delete a word.</p>'); const client = decodeCanonical(base.updateBase64);
    const undo = new Y.UndoManager(span(client));
    try {
      const before = Y.encodeStateVector(client);
      const update = capture(client, () => span(client).delete(0, 7));
      expect(Y.encodeStateVector(client)).toEqual(before);
      const merged = mergeCanonical(base.updateBase64, b64(update));
      expect(merged.changed).toBe(true); expect(merged.state.content).toBe('<p>a word.</p>');
      expect(sha(encodeFrontier(client))).toBe(merged.state.stateDigest);
      expect(merged.state.stateDigest).not.toBe(base.stateDigest);
    } finally { undo.destroy(); client.destroy(); }
  });
  test('persists deleting all paragraph text and merges immediate typing without discarding its XmlText', () => {
    const base = initializeCanonical('<p>A shared campaign brief. Independently refined.</p>');
    const client = decodeCanonical(base.updateBase64);
    try {
      const vector = Y.encodeStateVector(client);
      const deletion = capture(client, () => span(client).delete(0, span(client).length));
      expect(Y.encodeStateVector(client)).toEqual(vector);
      const empty = mergeCanonical(base.updateBase64, b64(deletion));
      expect(empty.changed).toBe(true); expect(empty.state.content).toBe('<p></p>');
      expect(empty.state.stateDigest).not.toBe(base.stateDigest);
      expect(canonicalFromUpdate(b64(Y.encodeStateAsUpdate(client))).stateDigest).toBe(empty.state.stateDigest);
      expect(validateCanonical(empty.state)).toEqual(empty.state);
      const saved = decodeCanonical(empty.state.updateBase64);
      try { expect(span(saved)).toBeInstanceOf(Y.XmlText); expect(span(saved).length).toBe(0); }
      finally { saved.destroy(); }
      const typing = capture(client, () => span(client).insert(0, 'A rewritten brief.'));
      const rewritten = mergeCanonical(empty.state.updateBase64, b64(typing));
      expect(rewritten.state.content).toBe('<p>A rewritten brief.</p>');
      expect(rewritten.state.stateDigest).toBe(sha(encodeFrontier(client)));
      expect(mergeCanonical(rewritten.state.updateBase64, b64(deletion)).changed).toBe(false);
      expect(mergeCanonical(rewritten.state.updateBase64, b64(typing)).changed).toBe(false);
    } finally { client.destroy(); }
  });
  test('preserves multiple empty paragraphs alongside untouched text and formatting', () => {
    const base = initializeCanonical('<p>First</p><p>Keep <strong>this</strong>.</p><p>Last</p>');
    const client = decodeCanonical(base.updateBase64);
    try {
      for (const index of [0, 2]) {
        const text = (client.getXmlFragment('default').get(index) as Y.XmlElement).get(0) as Y.XmlText;
        text.delete(0, text.length);
      }
      const empty = canonicalFromUpdate(b64(Y.encodeStateAsUpdate(client)));
      expect(empty.content).toBe('<p></p><p>Keep <strong>this</strong>.</p><p></p>');
      const restored = decodeCanonical(empty.updateBase64);
      try {
        expect(restored.getXmlFragment('default').length).toBe(3);
        for (const index of [0, 2]) expect(((restored.getXmlFragment('default').get(index) as Y.XmlElement).get(0) as Y.XmlText).length).toBe(0);
      } finally { restored.destroy(); }
    } finally { client.destroy(); }
  });
  test('accepts empty formatted blocks and rejects unknown metadata on their retained nodes', () => {
    const base = initializeCanonical('<h2>Heading</h2><p><strong>Bold</strong> and <em>italic</em></p>');
    const client = decodeCanonical(base.updateBase64);
    try {
      const heading = span(client);
      const paragraph = client.getXmlFragment('default').get(1) as Y.XmlElement;
      const text = paragraph.get(0) as Y.XmlText;
      heading.delete(0, heading.length); text.delete(0, text.length);
      expect(canonicalFromUpdate(b64(Y.encodeStateAsUpdate(client))).content).toBe('<h2></h2><p></p>');
      text.insert(0, 'New bold text', { bold: {} });
      expect(canonicalFromUpdate(b64(Y.encodeStateAsUpdate(client))).content).toBe('<h2></h2><p><strong>New bold text</strong></p>');
      text.delete(0, text.length);
      paragraph.setAttribute('content', [] as unknown as string);
      expect(() => canonicalFromUpdate(b64(Y.encodeStateAsUpdate(client)))).toThrow(/attributes outside/);
      paragraph.removeAttribute('content');
      text.setAttribute('onclick', 'hidden()');
      expect(() => canonicalFromUpdate(b64(Y.encodeStateAsUpdate(client)))).toThrow(/XmlText metadata/);
    } finally { client.destroy(); }
  });
  test('rejects pending structs and future deletions, then accepts complete reconnect state', () => {
    const base = initializeCanonical('<p>Base</p>'); const offline = decodeCanonical(base.updateBase64);
    try {
      capture(offline, () => span(offline).insert(4, ' missing'));
      const dependent = capture(offline, () => span(offline).insert(12, ' later'));
      expect(() => mergeCanonical(base.updateBase64, b64(dependent))).toThrow(/missing dependencies/);
      const deletion = capture(offline, () => span(offline).delete(4, 8));
      expect(() => mergeCanonical(base.updateBase64, b64(deletion))).toThrow(/missing dependencies/);
      expect(mergeCanonical(base.updateBase64, b64(Y.encodeStateAsUpdate(offline))).state.content).toBe('<p>Base later</p>');
    } finally { offline.destroy(); }
  });
  test('rejects malformed bytes, extra roots, unknown attributes, embeds, and oversized content', () => {
    expect(() => canonicalFromUpdate('AQID')).toThrow();
    expect(() => canonicalFromUpdate(' YQ==')).toThrow();
    const base = initializeCanonical('<p>Base</p>');
    const extra = decodeCanonical(base.updateBase64); extra.getMap('private').set('hidden', 'data');
    expect(() => canonicalFromUpdate(b64(Y.encodeStateAsUpdate(extra)))).toThrow(/default rich-text/); extra.destroy();
    const attributes = decodeCanonical(base.updateBase64); (attributes.getXmlFragment('default').get(0) as Y.XmlElement).setAttribute('onclick', 'fake()');
    expect(() => canonicalFromUpdate(b64(Y.encodeStateAsUpdate(attributes)))).toThrow(); attributes.destroy();
    const hidden = decodeCanonical(base.updateBase64); span(hidden).setAttribute('onclick', 'unrepresented()');
    expect(() => canonicalFromUpdate(b64(Y.encodeStateAsUpdate(hidden)))).toThrow(/XmlText metadata/); hidden.destroy();
    const embed = decodeCanonical(base.updateBase64); span(embed).insertEmbed(0, { image: 'x' });
    expect(() => canonicalFromUpdate(b64(Y.encodeStateAsUpdate(embed)))).toThrow(/Embedded content/); embed.destroy();
    expect(() => initializeCanonical(`<p>${'x'.repeat(2_000_000)}</p>`)).toThrow(/byte limit/);
  });
});
