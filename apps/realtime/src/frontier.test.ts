import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { encodeFrontier } from './frontier.js';

test('save frontier detects deletion-only changes and agrees across undo retention and server GC', () => {
  const client = new Y.Doc(); const server = new Y.Doc();
  const text = client.getText('draft');
  text.insert(0, 'A durable idea');
  Y.applyUpdate(server, Y.encodeStateAsUpdate(client));
  const before = encodeFrontier(client);
  const vectorBefore = Y.encodeStateVector(client);
  const undo = new Y.UndoManager(text);
  text.delete(0, 2);
  expect(Y.encodeStateVector(client)).toEqual(vectorBefore);
  expect(encodeFrontier(client)).not.toEqual(before);
  Y.applyUpdate(server, Y.encodeStateAsUpdate(client));
  expect(Y.encodeStateAsUpdate(client)).not.toEqual(Y.encodeStateAsUpdate(server));
  expect(encodeFrontier(client)).toEqual(encodeFrontier(server));
  undo.destroy(); client.destroy(); server.destroy();
});
