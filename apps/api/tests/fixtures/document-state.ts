import * as Y from 'yjs';
import { decodeCanonical, initializeCanonical, type CanonicalState } from '@coform/document-sync/canonical';

/** A complete authorized client edit for protocol fixtures; never placeholder bytes. */
export function replaceCanonicalContent(state: CanonicalState, html: string): string {
  const current = decodeCanonical(state.updateBase64);
  const replacement = decodeCanonical(initializeCanonical(html).updateBase64);
  try {
    current.transact(() => {
      const fragment = current.getXmlFragment('default');
      fragment.delete(0, fragment.length);
      fragment.insert(0, replacement.getXmlFragment('default').toArray().map((node) => {
        if (node instanceof Y.XmlElement || node instanceof Y.XmlText) return node.clone();
        throw new Error('The fixture contains an unsupported node');
      }));
    });
    return Buffer.from(Y.encodeStateAsUpdate(current)).toString('base64');
  } finally { current.destroy(); replacement.destroy(); }
}
