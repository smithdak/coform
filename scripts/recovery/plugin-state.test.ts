import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { coformPluginCatalog } from '../../packages/contracts/src/index.js';
import { validatePluginHistory } from './plugin-state.js';
const manifest = coformPluginCatalog[0]!;
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const actor = { id: 'owner', kind: 'human' }; const time = '2026-10-09T12:00:00.000Z';
const digest = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
const version = { kind: 'plugin-version', id: 'version', body: { id: 'version', scope, manifest, digest, installedBy: actor, installedAt: time } };
const installation = { kind: 'plugin-installation', id: 'installation', body: { id: 'installation', scope, pluginId: manifest.id, revision: 1, versionId: version.id, digest, enabled: true, changedBy: actor, changedAt: time } };
test('current disabled plugin authority and exact package remain valid after an enabled backup', () => {
  const current = { ...installation, body: { ...installation.body, revision: 2, enabled: false } };
  assert.doesNotThrow(() => validatePluginHistory([version, current], [version, installation]));
  assert.throws(() => validatePluginHistory([version, installation], [version, current]), /rewind/);
  assert.throws(() => validatePluginHistory([version], [version, installation]), /omit/);
  assert.throws(() => validatePluginHistory([version, { ...current, body: { ...current.body, scope: { ...scope, clientId: 'other' } } }], [version, installation]), /history/);
});
test('package mutation, missing versions and rewritten same revisions cannot authorize recovery', () => {
  assert.throws(() => validatePluginHistory([{ ...version, body: { ...version.body, manifest: { ...manifest, name: 'Changed' } } }, installation]), /integrity/);
  assert.throws(() => validatePluginHistory([installation]), /history/);
  assert.throws(() => validatePluginHistory([version, { ...installation, body: { ...installation.body, enabled: false } }], [version, installation]), /rewrite/);
});
