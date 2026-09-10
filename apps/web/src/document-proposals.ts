import type { Editor } from '@tiptap/react';
import { createMappablePosition } from '@tiptap/extension-collaboration';
import * as Y from 'yjs';
import {
  ANCHOR_PROFILE, AnchorMarksSchema, AnchorRequestSchema, MAX_ANCHOR_TEXT_UNITS,
  isProposalScalarText, type AnchorRequest, type CreateDocumentProposal,
} from '@coform/contracts';

export type ProposalSelection = Pick<CreateDocumentProposal, 'baseRevision' | 'baseStateDigest' | 'anchor'>;

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${stable(entry)}`).join(',')}}`;
  return JSON.stringify(value);
}

/** A bounded UX check; only the API captures trusted character provenance. */
export function selectionAnchor(document: Y.Doc, start: Y.RelativePosition, last: Y.RelativePosition): AnchorRequest {
  const first = Y.createAbsolutePositionFromRelativePosition(start, document, false);
  const final = Y.createAbsolutePositionFromRelativePosition(last, document, false);
  if (!first || !final || !(first.type instanceof Y.XmlText) || first.type !== final.type || final.index < first.index || final.index >= first.type.length) {
    throw new Error('Select text within one paragraph or text span. Suggestions cannot cross text nodes.');
  }
  if (first.type.length > MAX_ANCHOR_TEXT_UNITS) throw new Error('This text span is too large for an anchored suggestion. Split it into shorter paragraphs first.');
  let plain = ''; let uniform: string | undefined;
  for (const operation of first.type.toDelta()) {
    if (typeof operation.insert !== 'string') throw new Error('Select plain text without embedded content.');
    const offset = plain.length; plain += operation.insert;
    if (offset <= final.index && plain.length > first.index) {
      const marks = AnchorMarksSchema.safeParse(operation.attributes ?? {});
      if (!marks.success) throw new Error('This selection uses unsupported formatting. Select a uniformly formatted text span.');
      const actual = stable(marks.data);
      if (uniform !== undefined && uniform !== actual) throw new Error('Select text with the same formatting throughout. Mixed formatting is not supported for suggestions.');
      uniform = actual;
    }
  }
  if (!isProposalScalarText(plain)) throw new Error('This text contains an unsupported character.');
  const parsed = AnchorRequestSchema.safeParse({
    profile: ANCHOR_PROFILE,
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(first.type, first.index, 0)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(first.type, final.index + 1, -1)),
    expectedText: plain.slice(first.index, final.index + 1),
  });
  if (!parsed.success) throw new Error('Select between 1 and 2,048 characters without splitting a Unicode character.');
  return parsed.data;
}

export function editorSelectionAnchor(editor: Editor, document: Y.Doc): AnchorRequest {
  const { from, to, empty } = editor.state.selection;
  if (empty || to <= from) throw new Error('Select the saved text you want to replace first.');
  // Map the first and last selected characters, avoiding an end boundary that
  // could resolve to the following paragraph. The end association is rebuilt -1.
  const first = createMappablePosition(from, editor.state).yRelativePosition as Y.RelativePosition | null;
  const last = createMappablePosition(to - 1, editor.state).yRelativePosition as Y.RelativePosition | null;
  if (!first || !last) throw new Error('Wait for the shared editor to finish synchronizing.');
  const anchor = selectionAnchor(document, first, last);
  if (anchor.expectedText !== editor.state.doc.textBetween(from, to, '\n', '\ufffc')) throw new Error('Select one continuous text span without inline objects.');
  return anchor;
}
