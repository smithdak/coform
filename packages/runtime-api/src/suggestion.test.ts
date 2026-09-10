import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { ContextManifestSchema } from '@coform/contracts';
import { suggestionSchema, suggestionPrompt, SuggestionRuntimeResultSchema } from './suggestion.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function input(body = 'A synthetic accepted source body.') {
  const manifest = ContextManifestSchema.parse({ id: 'context', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' }, runId: 'run', workItemId: 'work', workRevision: 2, actor: { id: 'agent', kind: 'agent' }, issuedBy: { id: 'human', kind: 'human' }, objective: 'Clarify the selected condition.', sources: [{ kind: 'artifact', id: 'source', revision: 1, digest: hash(body), mediaType: 'text/plain', body }], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: '2026-09-09T13:00:00.000Z' });
  return { objective: manifest.objective, contextBundle: { ...manifest, digest: hash(JSON.stringify(manifest)) }, selectedText: 'original text', instruction: 'Make this concise without adding claims.' };
}

test('the complete selection and instruction share the retained-source character allowance', () => {
  const example = input();
  const overhead = example.objective.length + example.selectedText.length + example.instruction.length;
  expect(suggestionSchema.safeParse(input('a'.repeat(60_000 - overhead))).success).toBe(true);
  expect(suggestionSchema.safeParse(input('a'.repeat(60_001 - overhead))).success).toBe(false);
});

test('modified context, replacement objectives and hidden input controls cannot reach a suggestion provider', () => {
  const original = input();
  expect(suggestionSchema.safeParse(original).success).toBe(true);
  expect(suggestionSchema.safeParse({ ...original, contextBundle: { ...original.contextBundle, sources: [] } }).success).toBe(false);
  expect(suggestionSchema.safeParse({ ...original, objective: 'A different assignment' }).success).toBe(false);
  expect(suggestionSchema.safeParse({ ...original, documentId: 'another-document' }).success).toBe(false);
  expect(suggestionSchema.safeParse({ ...original, instruction: '\ud800' }).success).toBe(false);
  const { digest: _digest, ...replaced } = original.contextBundle;
  replaced.sources[0]!.body = 'A modified body retaining the original source digest';
  expect(suggestionSchema.safeParse({ ...original, contextBundle: { ...replaced, digest: hash(JSON.stringify(ContextManifestSchema.parse(replaced))) } }).success).toBe(false);
});

test('the provider prompt includes the objective once at the complete text allowance', () => {
  const example = input();
  const overhead = example.objective.length + example.selectedText.length + example.instruction.length;
  const bounded = input('a'.repeat(60_000 - overhead));
  const prompt = suggestionPrompt(bounded);
  expect(prompt.split(bounded.objective)).toHaveLength(2);
  const sent = JSON.parse(prompt) as { objective?: string; contextBundle: typeof bounded.contextBundle; selectedText: string; instruction: string };
  expect(sent.objective).toBeUndefined();
  expect(sent.contextBundle).toEqual(bounded.contextBundle);
  expect(sent.contextBundle.objective.length + sent.contextBundle.sources.reduce((sum, source) => sum + source.body.length, 0) + sent.selectedText.length + sent.instruction.length).toBe(60_000);
});

test('suggestion results preserve unknown monetary cost and reject application authority or invalid text', () => {
  const result = { replacement: '', reason: 'Propose deleting this redundant text.', runtime: 'explicit-synthetic-runtime', usage: { costMinor: null, outputTokens: 7 } };
  expect(SuggestionRuntimeResultSchema.parse(result).replacement).toBe('');
  expect(SuggestionRuntimeResultSchema.safeParse({ ...result, documentId: 'other' }).success).toBe(false);
  expect(SuggestionRuntimeResultSchema.safeParse({ ...result, replacement: '\ud800' }).success).toBe(false);
  expect(SuggestionRuntimeResultSchema.safeParse({ ...result, reason: ' ' }).success).toBe(false);
  expect(SuggestionRuntimeResultSchema.safeParse({ ...result, usage: { costMinor: 0 } }).success).toBe(false);
});
