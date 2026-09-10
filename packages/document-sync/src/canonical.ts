import { createHash } from 'node:crypto';
import { getSchema } from '@tiptap/core';
import { generateJSON, generateHTML } from '@tiptap/html/server';
import StarterKit from '@tiptap/starter-kit';
import { TiptapTransformer } from '@hocuspocus/transformer';
import { Window } from 'happy-dom';
import * as Y from 'yjs';
import { z } from 'zod';
import { encodeFrontier } from './frontier.js';

export const MAX_DOCUMENT_BYTES = 2_000_000;
export const MAX_UPDATE_BYTES = 1_800_000;
const MAX_NODES = 20_000;
const MAX_DEPTH = 64;
const extensions = [StarterKit];
const schema = getSchema(extensions);
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const b64 = (value: Uint8Array) => Buffer.from(value).toString('base64');

export class CanonicalDocumentError extends Error {
  constructor(readonly code: string, message: string, readonly status: 400 | 403 | 409 | 413 | 503 = 409) { super(message); }
}
const fail = (code: string, message: string, status: 400 | 409 | 413 | 503 = 409): never => { throw new CanonicalDocumentError(code, message, status); };
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const CanonicalStateSchema = z.object({
  schemaVersion: z.literal(1), materializerVersion: z.literal('starterkit@1'),
  updateBase64: z.string().min(1).max(2_400_000), updateDigest: sha,
  content: z.string().max(MAX_DOCUMENT_BYTES), contentDigest: sha,
  stateVector: z.string().min(1).max(2_400_000), stateDigest: sha,
});
export type CanonicalState = z.infer<typeof CanonicalStateSchema>;

function bytes(value: string): Uint8Array {
  if (typeof value !== 'string' || !value.length || value.length > 2_400_000) return fail('DOCUMENT_TOO_LARGE', 'The encoded document exceeds its size limit.', 413);
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return fail('INVALID_DOCUMENT_UPDATE', 'A canonical base64 Yjs update is required.', 400);
  const result = Buffer.from(value, 'base64');
  if (result.byteLength > MAX_UPDATE_BYTES) return fail('DOCUMENT_TOO_LARGE', 'The document update exceeds its byte limit.', 413);
  if (b64(result) !== value) return fail('INVALID_DOCUMENT_UPDATE', 'The document update has invalid base64 padding.', 400);
  return result;
}
function boundedJson(value: unknown, depth = 0, counter = { nodes: 0 }): void {
  if (depth > MAX_DEPTH || ++counter.nodes > MAX_NODES) fail('DOCUMENT_TOO_COMPLEX', 'The document exceeds its supported structure bounds.');
  if (value && typeof value === 'object') for (const entry of Object.values(value)) boundedJson(entry, depth + 1, counter);
}
function normalizeJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(normalizeJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => `${JSON.stringify(key)}:${normalizeJson(entry)}`).join(',')}}`;
  return JSON.stringify(value);
}
function normalizeEmptyNodeContent(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const node = value as Record<string, unknown>;
  if (typeof node['type'] !== 'string' || !schema.nodes[node['type']] || !Array.isArray(node['content'])) return value;
  const { content, ...rest } = node;
  // An attached, emptied XmlText produces content:[], whereas ProseMirror
  // omits that empty child list. Normalize only node content for comparison;
  // attributes and marks retain every key, and the original Yjs state is kept.
  return content.length ? { ...rest, content: content.map(normalizeEmptyNodeContent) } : rest;
}

/** Reject silent DOM-parser stripping before the supported HTML normalization. */
function faithfulHtml(html: string): void {
  if (Buffer.byteLength(html) > MAX_DOCUMENT_BYTES) fail('DOCUMENT_TOO_LARGE', 'Document HTML exceeds its byte limit.', 413);
  const window = new Window({ settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true, disableIframePageLoading: true, disableComputedStyleRendering: true } });
  try {
    const container = window.document.createElement('div');
    container.innerHTML = html;
    const supported = new Set(['p', 'blockquote', 'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'hr', 'br', 'strong', 'b', 'em', 'i', 's', 'strike', 'del', 'u', 'a']);
    let nodes = 0;
    function visit(node: typeof container, depth: number): void {
      if (++nodes > MAX_NODES || depth > MAX_DEPTH) fail('DOCUMENT_TOO_COMPLEX', 'Document HTML exceeds its supported structure bounds.');
      for (const child of node.childNodes) {
        if (child.nodeType === 3) continue;
        if (child.nodeType !== 1) fail('UNSUPPORTED_DOCUMENT_CONTENT', 'The draft contains unsupported HTML metadata.');
        const element = child as typeof container;
        const tag = element.tagName.toLowerCase();
        if (!supported.has(tag)) fail('UNSUPPORTED_DOCUMENT_CONTENT', `The draft contains an unsupported ${tag} element.`);
        const allowed = tag === 'a' ? ['href', 'target', 'rel', 'class'] : tag === 'ol' ? ['start'] : tag === 'code' && element.parentElement?.tagName === 'PRE' ? ['class'] : [];
        for (const attribute of element.attributes) if (!allowed.includes(attribute.name)) fail('UNSUPPORTED_DOCUMENT_CONTENT', `The draft contains an unsupported ${tag} attribute.`);
        if (tag === 'code' && element.hasAttribute('class') && !/^language-[A-Za-z0-9_+-]+$/.test(element.getAttribute('class')!)) fail('UNSUPPORTED_DOCUMENT_CONTENT', 'The code block language cannot be faithfully represented.');
        if (tag === 'ol' && element.hasAttribute('start') && !/^[1-9]\d{0,8}$/.test(element.getAttribute('start')!)) fail('UNSUPPORTED_DOCUMENT_CONTENT', 'The ordered list start cannot be faithfully represented.');
        if (tag === 'a' && element.hasAttribute('href') && !/^(https?:|mailto:|tel:|\/|#)/i.test(element.getAttribute('href')!)) fail('UNSUPPORTED_DOCUMENT_CONTENT', 'The link target is outside the supported document profile.');
        visit(element, depth + 1);
      }
    }
    visit(container, 0);
  } finally { void window.happyDOM.abort(); void window.happyDOM.close(); }
}

function complete(document: Y.Doc, update: Uint8Array): void {
  // The pinned Yjs API exposes pending dependency stores. Unresolved updates are
  // never acknowledged: a later editor must not activate another writer's data.
  if (document.store.pendingStructs || document.store.pendingDs || !Y.snapshotContainsUpdate(Y.snapshot(document), update)) fail('INCOMPLETE_DOCUMENT_UPDATE', 'The update has missing dependencies. Reconnect and send the complete document.');
}
function materialize(document: Y.Doc): string {
  if (document.getSubdocs().size || [...document.share.keys()].some((name) => name !== 'default')) fail('UNSUPPORTED_DOCUMENT_CONTENT', 'Only the default rich-text document fragment is supported.');
  const fragment = document.getXmlFragment('default');
  let count = 0;
  function visit(value: Y.XmlFragment | Y.XmlElement | Y.XmlText, depth: number): void {
    if (++count > MAX_NODES || depth > MAX_DEPTH) fail('DOCUMENT_TOO_COMPLEX', 'The document exceeds its supported structure bounds.');
    if (value instanceof Y.XmlText) {
      if (Object.keys(value.getAttributes()).length) fail('UNSUPPORTED_DOCUMENT_CONTENT', 'XmlText metadata is outside the supported rich-text profile.');
      for (const operation of value.toDelta()) if (typeof operation.insert !== 'string') fail('UNSUPPORTED_DOCUMENT_CONTENT', 'Embedded content is outside this rich-text profile.');
      return;
    }
    for (const child of value.toArray()) {
      if (child instanceof Y.XmlElement || child instanceof Y.XmlText) visit(child, depth + 1);
      else fail('UNSUPPORTED_DOCUMENT_CONTENT', 'The document contains an unsupported Yjs node.');
    }
  }
  visit(fragment, 0);
  const json: unknown = TiptapTransformer.fromYdoc(document, 'default');
  boundedJson(json);
  const parsed = schema.nodeFromJSON(json); parsed.check();
  // nodeFromJSON ignores unknown attributes; compare after schema normalization.
  const roundTrip = TiptapTransformer.toYdoc(parsed.toJSON(), 'default', extensions);
  try {
    if (normalizeJson(normalizeEmptyNodeContent(TiptapTransformer.fromYdoc(roundTrip, 'default'))) !== normalizeJson(normalizeEmptyNodeContent(json))) fail('UNSUPPORTED_DOCUMENT_CONTENT', 'The document contains attributes outside the supported rich-text schema.');
  } finally { roundTrip.destroy(); }
  const content = generateHTML(parsed.toJSON(), extensions);
  faithfulHtml(content);
  if (Buffer.byteLength(content) > MAX_DOCUMENT_BYTES) fail('DOCUMENT_TOO_LARGE', 'The materialized document exceeds its byte limit.', 413);
  return content;
}

/** The returned document is caller-owned and must be destroyed. */
export function decodeCanonical(updateBase64: string): Y.Doc {
  const document = new Y.Doc();
  try {
    const update = bytes(updateBase64);
    Y.applyUpdate(document, update); complete(document, update); materialize(document);
    return document;
  } catch (error) {
    document.destroy();
    if (error instanceof CanonicalDocumentError) throw error;
    return fail('INVALID_DOCUMENT_UPDATE', 'The update is not a supported complete rich-text document.', 400);
  }
}
function state(document: Y.Doc): CanonicalState {
  const update = Y.encodeStateAsUpdate(document);
  if (update.byteLength > MAX_UPDATE_BYTES) fail('DOCUMENT_TOO_LARGE', 'The merged document exceeds its byte limit.', 413);
  const content = materialize(document);
  return { schemaVersion: 1, materializerVersion: 'starterkit@1', updateBase64: b64(update), updateDigest: digest(update), content, contentDigest: digest(content), stateVector: b64(Y.encodeStateVector(document)), stateDigest: digest(encodeFrontier(document)) };
}
export function canonicalFromUpdate(updateBase64: string): CanonicalState {
  const document = decodeCanonical(updateBase64);
  try { return state(document); } finally { document.destroy(); }
}
export function initializeCanonical(html: string): CanonicalState {
  faithfulHtml(html);
  const json = generateJSON(html || '<p></p>', extensions);
  boundedJson(json);
  const parsed = schema.nodeFromJSON(json); parsed.check();
  const document = TiptapTransformer.toYdoc(parsed.toJSON(), 'default', extensions);
  try { return state(document); } finally { document.destroy(); }
}
export function mergeCanonical(previousUpdateBase64: string, incomingUpdateBase64: string): { state: CanonicalState; changed: boolean } {
  const document = decodeCanonical(previousUpdateBase64);
  try {
    const before = digest(encodeFrontier(document));
    const update = bytes(incomingUpdateBase64);
    try { Y.applyUpdate(document, update); complete(document, update); }
    catch (error) { if (error instanceof CanonicalDocumentError) throw error; return fail('INVALID_DOCUMENT_UPDATE', 'The update cannot be decoded.', 400); }
    const result = state(document);
    return { state: result, changed: result.stateDigest !== before };
  } finally { document.destroy(); }
}
export function validateCanonical(value: unknown): CanonicalState {
  const parsed = CanonicalStateSchema.parse(value);
  const actual = canonicalFromUpdate(parsed.updateBase64);
  // Byte retention can differ under GC, but the persisted snapshot's own digest
  // and its visible content/frontier must all agree with this single decode.
  if (parsed.updateDigest !== digest(bytes(parsed.updateBase64)) || ['content', 'contentDigest', 'stateVector', 'stateDigest'].some((key) => actual[key as keyof CanonicalState] !== parsed[key as keyof CanonicalState])) fail('DOCUMENT_STATE_INTEGRITY_FAILURE', 'The document snapshot, materialization, and save frontier disagree.', 503);
  return parsed;
}
