import StarterKit from '@tiptap/starter-kit';

// Opening a saved document must not append a paragraph or create a local Yjs
// update. Paragraphs remain available through normal, explicit editor actions.
export const documentStarterKit = StarterKit.configure({ trailingNode: false });
