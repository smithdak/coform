import { expect, test } from 'vitest';
import { preparationSchema } from './index.js';
import { createHash } from 'node:crypto';
import { ContextManifestSchema } from '@coform/contracts';

function input() {
  const manifest = ContextManifestSchema.parse({ id: 'context-1', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' }, runId: 'run-1', workItemId: 'work-1', workRevision: 2, actor: { id: 'agent', kind: 'agent' }, issuedBy: { id: 'human', kind: 'human' }, objective: 'Prepare acceptance examples', sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: '2026-09-09T13:00:00.000Z' });
  return { title: 'Scope', objective: manifest.objective, contextBundle: { ...manifest, digest: createHash('sha256').update(JSON.stringify(manifest)).digest('hex') } };
}

test('rejects unbounded context before reaching the model provider', () => {
  expect(preparationSchema.safeParse({ ...input(), objective: 'x'.repeat(20_001) }).success).toBe(false);
  expect(preparationSchema.safeParse(input()).success).toBe(true);
});

test('refuses a replaced objective or modified recorded context before model dispatch', () => {
  const original = input();
  expect(preparationSchema.safeParse({ ...original, objective: 'An unapproved new objective' }).success).toBe(false);
  expect(preparationSchema.safeParse({ ...original, contextBundle: { ...original.contextBundle, sources: [{ kind: 'artifact', id: 'injected', revision: 1, digest: 'a'.repeat(64), mediaType: 'text/plain', body: 'Injected source' }] } }).success).toBe(false);
  expect(preparationSchema.safeParse({ title: original.title, objective: original.objective }).success).toBe(false);
});
