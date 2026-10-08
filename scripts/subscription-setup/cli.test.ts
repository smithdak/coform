import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { runSubscriptionSetup } from './cli.js';
import { readPreparedSubscription } from './prepare.js';

test('catalog emits only bounded owner metadata and never overwrites an existing receipt', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-subscription-cli-'));
  const connection = { id: 'connection-1', ownerId: 'owner-1', revision: 3, digest: 'a'.repeat(64) };
  let credentials = 0; const output: string[] = [];
  const auth = createSubscriptionAuth({ directory });
  auth.observe = async () => ({ connection, status: 'ready', label: 'Personal ChatGPT', planUsageEnabled: true });
  auth.accessToken = async (input) => { assert.deepEqual(input.expectedConnection, connection); credentials++; return { accessToken: 'synthetic-secret-never-publish', connection, expiresAt: new Date(Date.now() + 10_000).toISOString() }; };
  const catalog: typeof import('../../packages/runtime-subscription/src/index.js').listSubscriptionModels = async (access, signal) => {
    await access.authorize(); assert.equal((await access.credential(signal)).accessToken, 'synthetic-secret-never-publish');
    return [{ id: 'fixture-account-model', label: 'Available account model' }];
  };
  const path = join(directory, 'owner-receipt.json');
  const argv = ['catalog', '--directory', directory, '--owner', connection.ownerId, '--connection', connection.id, '--receipt', path];
  try {
    await runSubscriptionSetup(argv, { auth, catalog, stdout: (value) => output.push(value) });
    const serialized = await readFile(path, 'utf8'); assert.equal(serialized.includes('secret-never'), false); assert.equal(output.join().includes('secret-never'), false);
    const receipt = JSON.parse(serialized); assert.deepEqual(Object.keys(receipt), ['version', 'connection', 'label', 'models']); assert.deepEqual(receipt.connection, connection);
    assert.equal((await stat(path)).mode & 0o777, 0o600); assert.equal(credentials, 1);
    await assert.rejects(runSubscriptionSetup(argv, { auth, catalog, stdout: () => undefined }), /SUBSCRIPTION_RECEIPT_ALREADY_EXISTS/);
    assert.equal(await readFile(path, 'utf8'), serialized); assert.equal((await readdir(directory)).some((name) => name.includes('.tmp-')), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('status never initializes a missing auth host; expired or changed authority cannot publish catalog', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-subscription-cli-'));
  try {
    const args = ['--directory', directory, '--owner', 'owner', '--connection', 'connection'];
    await assert.rejects(runSubscriptionSetup(['status', ...args], { stdout: () => undefined }), /SUBSCRIPTION_HOST_INVALID/);
    assert.deepEqual(await readdir(directory), []);
    const auth = createSubscriptionAuth({ directory });
    const connection = { id: 'connection', ownerId: 'owner', revision: 1, digest: 'a'.repeat(64) };
    let observations = 0;
    auth.observe = async () => ({ connection: { ...connection, revision: ++observations }, status: 'ready', label: 'Account', planUsageEnabled: true });
    const catalog: typeof import('../../packages/runtime-subscription/src/index.js').listSubscriptionModels = async (access) => {
      await access.authorize(); return [{ id: 'fixture-account-model', label: 'Available' }];
    };
    await assert.rejects(runSubscriptionSetup(['catalog', ...args], { auth, catalog, stdout: () => undefined }), /SUBSCRIPTION_AUTHORITY_CHANGED/);
    assert.deepEqual(await readdir(directory), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('prepare-worker pins downloaded owner scope and current catalog, emits runner-only credential mount', async () => {
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-prepare-'));
  const directory = join(base, 'credentials'); const output = join(base, 'prepared'); const selectionFile = join(base, 'selection.json');
  const connection = { id: 'connection', ownerId: 'owner', revision: 4, digest: 'b'.repeat(64) };
  const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
  const auth = createSubscriptionAuth({ directory });
  auth.observe = async (selection) => { assert.equal(selection.ownerId, connection.ownerId); return { connection, status: 'ready', label: 'Account', planUsageEnabled: true }; };
  const catalog: typeof import('../../packages/runtime-subscription/src/index.js').listSubscriptionModels = async () => [{ id: 'fixture-model', label: 'Fixture model' }];
  const args = ['prepare-worker', '--directory', directory, '--connection', connection.id, '--selection', selectionFile, '--model', 'fixture-model', '--purposes', 'document,participation', '--output', output];
  try {
    await writeFile(selectionFile, JSON.stringify({ version: 1, ownerId: 'owner', scope, agentIds: ['writer', 'reviewer'] }), { mode: 0o600 });
    await runSubscriptionSetup(args, { auth, catalog, stdout: () => undefined });
    const config = await readPreparedSubscription(output); assert.deepEqual(config.connections[0]?.connection, connection);
    assert.deepEqual(config.connections[0]?.bindings[0], { scope, agentIds: ['writer', 'reviewer'], purposes: ['document', 'participation'], models: ['fixture-model'] });
    const overlay = JSON.parse(await readFile(join(output, 'compose.subscription.json'), 'utf8')); assert.deepEqual(Object.keys(overlay.services), ['runner']);
    assert.deepEqual(overlay.services.runner.volumes, [{ type: 'bind', source: directory, target: directory, read_only: false, bind: { create_host_path: false } }]);
    for (const file of await readdir(output)) assert.equal((await stat(join(output, file))).mode & 0o777, 0o600);
    await assert.rejects(runSubscriptionSetup(args, { auth, catalog, stdout: () => undefined }), { code: 'EEXIST' });
    await writeFile(join(output, 'runner.env'), 'COFORM_SUBSCRIPTION_DATA_DIR=/different\n', { mode: 0o600 });
    await assert.rejects(readPreparedSubscription(output), /SUBSCRIPTION_PREPARATION_CHANGED/);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('prepare-worker refuses unavailable models and agent expansion before publishing any files', async () => {
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-prepare-'));
  const output = join(base, 'prepared'); const selectionFile = join(base, 'selection.json'); const directory = join(base, 'credentials');
  const auth = createSubscriptionAuth({ directory });
  auth.observe = async () => ({ connection: { id: 'connection', ownerId: 'owner', revision: 1, digest: 'a'.repeat(64) }, status: 'ready', label: 'Account', planUsageEnabled: true });
  const catalog: typeof import('../../packages/runtime-subscription/src/index.js').listSubscriptionModels = async () => [];
  const args = ['prepare-worker', '--directory', directory, '--connection', 'connection', '--selection', selectionFile, '--model', 'unavailable', '--purposes', 'document', '--output', output];
  try {
    await writeFile(selectionFile, JSON.stringify({ version: 1, ownerId: 'owner', scope: { organizationId: 'o', workspaceId: 'w', clientId: 'c', clientSpaceId: 's', engagementId: 'e' }, agentIds: ['permitted'] }), { mode: 0o600 });
    await assert.rejects(runSubscriptionSetup(args, { auth, catalog, stdout: () => undefined }), /SUBSCRIPTION_MODEL_UNAVAILABLE/);
    await assert.rejects(runSubscriptionSetup([...args, '--agents', 'foreign-agent'], { auth, catalog, stdout: () => undefined }));
    await assert.rejects(stat(output), { code: 'ENOENT' });
  } finally { await rm(base, { recursive: true, force: true }); }
});
