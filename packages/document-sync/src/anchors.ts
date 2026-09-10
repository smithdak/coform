import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { z } from 'zod';
import {
  ANCHOR_PROFILE, MAX_ANCHOR_UNITS, MAX_ANCHOR_BYTES, MAX_ANCHOR_TEXT_UNITS, MAX_ANCHOR_DEPTH,
  AnchorRequestSchema, AnchorRecordSchema, AnchorItemIdSchema as IdSchema,
  AnchorStartPositionSchema as StartSchema, AnchorMarksSchema as MarksSchema,
  AnchorAncestorSchema as ancestor, DocumentProposalReplacementSchema as boundedText,
  isProposalScalarText as scalarText,
  type AnchorRequest, type AnchorRecord, type AnchorMarks, type AnchorItemId as ItemId,
} from '@coform/contracts';

export {
  ANCHOR_PROFILE, MAX_ANCHOR_UNITS, MAX_ANCHOR_BYTES, MAX_ANCHOR_TEXT_UNITS,
  AnchorRequestSchema, AnchorRecordSchema,
  type AnchorRequest, type AnchorRecord, type AnchorMarks,
} from '@coform/contracts';

const MAX_TREE_NODES = 20_000;
const MAX_TREE_DEPTH = MAX_ANCHOR_DEPTH;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export class DocumentAnchorError extends Error {
  constructor(readonly code: 'INVALID_ANCHOR' | 'STALE_ANCHOR' | 'UNSUPPORTED_ANCHOR' | 'ANCHOR_LIMIT', message: string, readonly status: 400 | 409 | 413 = 409) {
    super(message);
    this.name = 'DocumentAnchorError';
  }
}
function fail(code: DocumentAnchorError['code'], message: string, status: DocumentAnchorError['status'] = 409): never {
  throw new DocumentAnchorError(code, message, status);
}
function requireValue(condition: unknown, code: DocumentAnchorError['code'], message: string): asserts condition {
  if (!condition) fail(code, message);
}
export interface ResolvedAnchor { text: Y.XmlText; index: number; length: number }

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) return fail('INVALID_ANCHOR', 'The selection or stored anchor is outside the strict anchor profile.', 400);
  return result.data;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
  return JSON.stringify(value);
}
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
function typeId(type: Y.XmlElement | Y.XmlText): ItemId {
  const id: unknown = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(type, 0, 0)).type;
  return parse(IdSchema, id);
}

/** Inspect only public, visible children. A deleted parent may still have a parent pointer. */
function attachedAncestors(document: Y.Doc, target: Y.XmlText): AnchorRecord['ancestors'] {
  requireValue(document.share.has('default'), 'STALE_ANCHOR', 'The original document fragment is unavailable.');
  const root = document.getXmlFragment('default');
  let count = 0;
  let found: Y.XmlElement[] | undefined;
  function visit(node: Y.XmlFragment | Y.XmlElement | Y.XmlText, chain: Y.XmlElement[]): void {
    if (++count > MAX_TREE_NODES || chain.length > MAX_TREE_DEPTH) fail('ANCHOR_LIMIT', 'The document tree exceeds the anchor traversal limit.', 413);
    if (node === target) { found = chain; return; }
    if (node instanceof Y.XmlText) return;
    for (const child of node.toArray()) {
      requireValue(child instanceof Y.XmlElement || child instanceof Y.XmlText, 'UNSUPPORTED_ANCHOR', 'The document contains an unsupported node.');
      visit(child, child instanceof Y.XmlElement ? [...chain, child] : chain);
      if (found) return;
    }
  }
  visit(root, []);
  requireValue(found?.length, 'STALE_ANCHOR', 'The original text is no longer attached beneath the default fragment.');
  return found.map((node) => {
    const parsed = ancestor.safeParse({ id: typeId(node), nodeName: node.nodeName, attributes: node.getAttributes() });
    if (!parsed.success) return fail('UNSUPPORTED_ANCHOR', 'The selection has unsupported ancestor attributes or node types.');
    return parsed.data;
  });
}

function positions(document: Y.Doc, request: AnchorRequest): ResolvedAnchor {
  const start = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(request.start), document, false);
  const end = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(request.end), document, false);
  requireValue(start && end && start.type instanceof Y.XmlText && start.type === end.type, 'STALE_ANCHOR', 'The selection no longer resolves within the same text node.');
  requireValue(same(request.start.type, request.end.type) && same(typeId(start.type), request.start.type), 'STALE_ANCHOR', 'The selection text identity changed.');
  const length = end.index - start.index;
  requireValue(start.index >= 0 && length > 0 && end.index <= start.type.length, 'STALE_ANCHOR', 'The original selection is empty or no longer present.');
  if (length > MAX_ANCHOR_UNITS || start.type.length > MAX_ANCHOR_TEXT_UNITS) fail('ANCHOR_LIMIT', 'The selection or its text node exceeds the anchor size limit.', 413);
  requireValue(same(Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(start.type, start.index, 0)), request.start) && same(Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(start.type, end.index, -1)), request.end), 'STALE_ANCHOR', 'An endpoint character was deleted or recreated.');
  return { text: start.type, index: start.index, length };
}

function readSpan(resolved: ResolvedAnchor): { selected: string; marks: AnchorMarks } {
  let plain = '';
  let marks: AnchorMarks | undefined;
  const end = resolved.index + resolved.length;
  for (const operation of resolved.text.toDelta()) {
    requireValue(typeof operation.insert === 'string', 'UNSUPPORTED_ANCHOR', 'Embedded content is outside the text anchor profile.');
    const chunk = operation.insert as string;
    const offset = plain.length;
    plain += chunk;
    if (offset < end && plain.length > resolved.index) {
      const parsed = MarksSchema.safeParse(operation.attributes ?? {});
      if (!parsed.success) return fail('UNSUPPORTED_ANCHOR', 'The selected text has unsupported formatting.');
      if (marks !== undefined && !same(marks, parsed.data)) return fail('STALE_ANCHOR', 'The selected text must have one unchanged uniform mark set.');
      marks = parsed.data;
    }
  }
  requireValue(scalarText(plain), 'UNSUPPORTED_ANCHOR', 'The text node contains unsupported Unicode.');
  const selected = plain.slice(resolved.index, end);
  requireValue(scalarText(selected) && Buffer.byteLength(selected) <= MAX_ANCHOR_BYTES, 'STALE_ANCHOR', 'The selection splits a Unicode scalar or exceeds the byte limit.');
  requireValue(marks !== undefined, 'STALE_ANCHOR', 'The selected text is no longer present.');
  return { selected, marks };
}

/** Capture only from a caller-validated canonical document under current authorization. */
export function captureAnchor(document: Y.Doc, input: unknown): AnchorRecord {
  const request = parse(AnchorRequestSchema, input);
  const resolved = positions(document, request);
  const ancestors = attachedAncestors(document, resolved.text);
  const span = readSpan(resolved);
  requireValue(span.selected === request.expectedText, 'STALE_ANCHOR', 'The selected text differs from the proposed base.');
  const identities: [number, number][] = [];
  for (let index = resolved.index; index < resolved.index + resolved.length; index++) {
    const position = parse(StartSchema, Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(resolved.text, index, 0)));
    identities.push([position.item.client, position.item.clock]);
  }
  return { ...request, textType: typeId(resolved.text), textDigest: hash(span.selected), identityDigest: hash(JSON.stringify(identities)), marks: span.marks, ancestors };
}

/** A plain-text match alone never authorizes an edit of recreated characters. */
export function resolveAnchor(document: Y.Doc, value: unknown): ResolvedAnchor {
  const record = parse(AnchorRecordSchema, value);
  const actual = captureAnchor(document, { profile: record.profile, start: record.start, end: record.end, expectedText: record.expectedText });
  requireValue(same(actual, record), 'STALE_ANCHOR', 'The selected character identities, formatting, or ancestry changed. Select a new span.');
  return positions(document, record);
}

/** Return a caller-owned clone; persistence, attribution, and broadcast belong to the API transaction. */
export function applyAnchor(document: Y.Doc, record: unknown, replacement: unknown): Y.Doc {
  const text = parse(boundedText, replacement);
  const anchor = parse(AnchorRecordSchema, record);
  const result = new Y.Doc();
  try {
    Y.applyUpdate(result, Y.encodeStateAsUpdate(document));
    const resolved = resolveAnchor(result, anchor);
    if (resolved.text.length - resolved.length + text.length > MAX_ANCHOR_TEXT_UNITS) fail('ANCHOR_LIMIT', 'The replacement would exceed the text node limit.', 413);
    result.transact(() => {
      resolved.text.delete(resolved.index, resolved.length);
      if (text.length) resolved.text.insert(resolved.index, text, structuredClone(anchor.marks));
    }, `coform:proposal:${ANCHOR_PROFILE}`);
    return result;
  } catch (error) { result.destroy(); throw error; }
}
