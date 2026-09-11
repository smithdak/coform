// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { Editor } from '@tiptap/react';
import Collaboration from '@tiptap/extension-collaboration';
import * as Y from 'yjs';
import { initializeCanonical } from '@coform/document-sync/canonical';
import { encodeFrontier } from '@coform/document-sync/frontier';
import { documentStarterKit } from './document-editor';

describe('document editor hydration', () => {
  test.each([false, true])('opening a saved list does not author changes (already synchronized: %s)', async synchronized => {
    const content = '<h2>Saved brief</h2><ul><li><p>Review the exact requirements.</p></li></ul>';
    const canonical = initializeCanonical(content);
    const shared = new Y.Doc();
    const provider = {};
    const localUpdates: unknown[] = [];
    shared.on('update', (_update: Uint8Array, origin: unknown) => { if (origin !== provider) localUpdates.push(origin); });
    if (synchronized) Y.applyUpdate(shared, Buffer.from(canonical.updateBase64, 'base64'), provider);
    const editor = new Editor({ element: document.createElement('div'), extensions: [documentStarterKit.configure({ undoRedo: false }), Collaboration.configure({ document: shared })], editable: false });
    try {
      if (!synchronized) Y.applyUpdate(shared, Buffer.from(canonical.updateBase64, 'base64'), provider);
      // The live view updates its editability as authentication and sync settle.
      editor.setEditable(true); editor.setEditable(false);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(editor.getHTML()).toBe(content);
      expect(localUpdates).toHaveLength(0);
      expect(createHash('sha256').update(encodeFrontier(shared)).digest('hex')).toBe(canonical.stateDigest);
      editor.setEditable(true);
      editor.commands.insertContentAt(editor.state.doc.content.size, { type: 'paragraph', content: [{ type: 'text', text: 'Authored follow-up.' }] });
      expect(localUpdates.length).toBeGreaterThan(0);
      expect(editor.getHTML()).toBe(content + '<p>Authored follow-up.</p>');
      expect(createHash('sha256').update(encodeFrontier(shared)).digest('hex')).not.toBe(canonical.stateDigest);
    } finally { editor.destroy(); shared.destroy(); }
  });

  test('opening a standalone draft preserves content until an explicit edit', async () => {
    const content = '<h2>Saved heading</h2>';
    const changed = vi.fn();
    const editor = new Editor({ element: document.createElement('div'), extensions: [documentStarterKit], content, onUpdate: changed });
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(editor.getHTML()).toBe(content); expect(changed).not.toHaveBeenCalled();
      editor.commands.insertContentAt(editor.state.doc.content.size, { type: 'paragraph', content: [{ type: 'text', text: 'Authored paragraph.' }] });
      expect(changed).toHaveBeenCalled(); expect(editor.getHTML()).toBe(content + '<p>Authored paragraph.</p>');
    } finally { editor.destroy(); }
  });
});
