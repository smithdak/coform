import assert from 'node:assert/strict';
import test from 'node:test';
import { DocumentProviderConfigurationSchema } from '../../packages/contracts/src/index.js';
import { assertDocumentProviderBinding, bindDocumentProvider } from '../../packages/domain/src/document-provider.js';
import { assertRunnerDocumentProvider, documentRunnerEnvironment } from '../../apps/runner/src/document-provider.js';
import { validateDocumentProviderEnvironments } from '../recovery/document-provider.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { inventoryFixture } from '../recovery/inventory-fixture.js';
import { writeComposeInventory } from '../recovery/inventory.js';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const agent = { id: 'specialist', kind: 'agent' as const };
const configuration = DocumentProviderConfigurationSchema.parse({ version: 1, id: 'document-provider-test', revision: 1, enabled: true, provider: 'openai', model: 'synthetic-only', reservationMinor: 50, currency: 'USD', bindings: [{ scope, agentIds: [agent.id] }] });

test('API domain and independent runner bind exact scope, actor, declaration and reservation', async () => {
  const admitted = await bindDocumentProvider(configuration, scope, agent);
  for (const check of [assertDocumentProviderBinding, assertRunnerDocumentProvider]) {
    await check(configuration, admitted, scope, agent);
    await check(undefined, undefined, scope, agent);
    for (const changed of [{ ...configuration, revision: 2 }, { ...configuration, model: 'different' }, { ...configuration, reservationMinor: 51 }, { ...configuration, currency: 'EUR' }, { ...configuration, enabled: false }, { ...configuration, bindings: [{ scope, agentIds: ['other'] }] }]) await assert.rejects(async () => check(changed, admitted, scope, agent));
    await assert.rejects(async () => check(configuration, undefined, scope, agent));
    await assert.rejects(async () => check(undefined, admitted, scope, agent));
    await assert.rejects(async () => check(configuration, admitted, { ...scope, clientId: 'other' }, agent));
    await assert.rejects(async () => check(configuration, admitted, scope, { ...agent, kind: 'human' }));
    await assert.rejects(async () => check(configuration, { ...admitted, configurationDigest: 'f'.repeat(64) }, scope, agent));
  }
});

test('runner-only credentials and recovery retain the exact explicit provider mode', () => {
  const api = { COFORM_DOCUMENT_PROVIDER_CONFIG: JSON.stringify(configuration) };
  const runner = { ...api, COFORM_DOCUMENT_OPENAI_API_KEY: 'synthetic-never-live-key' };
  assert.deepEqual(validateDocumentProviderEnvironments(api, runner), configuration);
  assert.deepEqual(documentRunnerEnvironment(runner), { configuration, model: configuration.model, key: runner.COFORM_DOCUMENT_OPENAI_API_KEY });
  for (const [first, second] of [[{ ...api, COFORM_DOCUMENT_OPENAI_API_KEY: 'wrong-recipient' }, runner], [api, api], [api, { ...runner, OPENAI_MODEL: 'legacy' }], [{}, runner], [api, { ...runner, COFORM_DOCUMENT_PROVIDER_CONFIG: JSON.stringify({ ...configuration, reservationMinor: 51 }) }]]) assert.throws(() => validateDocumentProviderEnvironments(first!, second!));
  assert.throws(() => documentRunnerEnvironment({ COFORM_DOCUMENT_OPENAI_API_KEY: 'unscoped' }));
  assert.throws(() => documentRunnerEnvironment({ ...runner, OPENAI_API_KEY: 'legacy' }));
  const disabled = { COFORM_DOCUMENT_PROVIDER_CONFIG: JSON.stringify({ ...configuration, enabled: false }) };
  assert.equal(documentRunnerEnvironment(disabled).key, undefined);
  assert.equal(validateDocumentProviderEnvironments(disabled, disabled)?.enabled, false);
  const legacy = { OPENAI_API_KEY: 'old-key', OPENAI_MODEL: 'old-model' };
  assert.equal(validateDocumentProviderEnvironments(legacy, legacy), undefined);
  assert.deepEqual(documentRunnerEnvironment(legacy), { configuration: undefined, key: 'old-key', model: 'old-model' });
  assert.throws(() => validateDocumentProviderEnvironments(legacy, { ...legacy, OPENAI_MODEL: 'changed' }));
});

test('effective inventory captures scoped API/runner declarations and refuses credential leakage or drift', async () => {
  const inventory = await inventoryFixture();
  try {
    inventory.environments['api']!['COFORM_DOCUMENT_PROVIDER_CONFIG'] = JSON.stringify(configuration);
    inventory.environments['runner']!['COFORM_DOCUMENT_PROVIDER_CONFIG'] = JSON.stringify(configuration);
    inventory.environments['runner']!['COFORM_DOCUMENT_OPENAI_API_KEY'] = 'synthetic-inventory-key';
    await writeComposeInventory(inventory.selection, 'generate', inventory.dependencies);
    for (const name of ['api', 'runner', 'workflow', 'realtime']) {
      const environment = parseEnv(await readFile(join(inventory.selection.directory, `${name}.env`), 'utf8'));
      assert.equal(environment['COFORM_DOCUMENT_OPENAI_API_KEY'], name === 'runner' ? 'synthetic-inventory-key' : undefined);
      assert.equal(environment['COFORM_DOCUMENT_PROVIDER_CONFIG'], ['api', 'runner'].includes(name) ? JSON.stringify(configuration) : undefined);
    }
    inventory.environments['api']!['COFORM_DOCUMENT_OPENAI_API_KEY'] = 'wrong-recipient';
    await assert.rejects(writeComposeInventory(inventory.selection, 'refresh', inventory.dependencies), /without API credentials/);
    delete inventory.environments['api']!['COFORM_DOCUMENT_OPENAI_API_KEY'];
    inventory.environments['runner']!['COFORM_DOCUMENT_PROVIDER_CONFIG'] = JSON.stringify({ ...configuration, model: 'changed' });
    await assert.rejects(writeComposeInventory(inventory.selection, 'refresh', inventory.dependencies), /must agree/);
  } finally { await inventory.cleanup(); }
});
