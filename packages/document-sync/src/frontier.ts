import * as Y from 'yjs';

/** Clocks plus deletion sets, independent of undo/GC retention. */
export function encodeFrontier(document: Y.Doc): Uint8Array<ArrayBuffer> {
  const vector = Y.encodeStateVector(document);
  const deletions = Y.encodeStateAsUpdate(document, vector);
  const frontier = new Uint8Array(vector.length + deletions.length);
  frontier.set(vector); frontier.set(deletions, vector.length);
  return frontier;
}
