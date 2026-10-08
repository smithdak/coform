import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';
import { createSubscriptionAuth, SubscriptionInterruptedWritesSchema } from '../../packages/subscription-auth/src/index.js';
import { runSubscriptionSetup } from './cli.js';
import { prepareSubscriptionWorker, readPreparedSubscription } from './prepare.js';
import { subscriptionEngineeringEnvironment } from './start-engineering.js';
import { withInstallationLifecycle } from '../installation-setup.js';
import { retireGeneration } from '../../packages/installation/src/index.js';
import { atomicPrivate, hash } from '../../packages/subscription-auth/src/store.js';
import { connectionPath, connectionReference } from '../../packages/subscription-auth/src/records.js';
import { ISSUER, SCOPES, type Registration } from '../../packages/subscription-auth/src/types.js';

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

async function engineeringFixture() {
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-engineering-launch-'));
  try {
    const directory = join(base, 'credentials'), auth = createSubscriptionAuth({ directory });
    const hostId = await auth.initializeHost(), now = Date.now();
    const record: Registration = { version: 1, app: 'Coform', ownerId: 'owner', connectionId: 'connection', bindingNonce: randomUUID(), hostId,
      revision: 2, label: 'Synthetic subscription', clientId: 'oaiapp_fixture', identity: { issuer: ISSUER, subject: 'fixture-owner' }, status: 'ready', refreshPending: false,
      credentials: { accessToken: 'synthetic-access-never-used', refreshToken: 'synthetic-refresh-never-used', idToken: 'synthetic-id-never-used', idTokenNonce: 'fixture', scopes: SCOPES.split(' '), expiresAt: now + 3_600_000, earliestRefreshAt: now, savedAt: now } };
    await atomicPrivate(connectionPath(directory, { ownerId: record.ownerId, connectionId: record.connectionId }), record);
    const connection = connectionReference(record), scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
    const selectionFile = join(base, 'selection.json'); await writeFile(selectionFile, JSON.stringify({ version: 1, ownerId: 'owner', scope, agentIds: ['engineer'] }), { mode: 0o600 });
    const prepared = join(base, 'prepared'); await prepareSubscriptionWorker({ auth, directory, connectionId: connection.id, selectionFile, model: 'fixture-model', purposes: ['engineering'], output: prepared }, async () => [{ id: 'fixture-model', label: 'Fixture' }]);
    const installation = await withInstallationLifecycle('', { repositoryRoot: base, profile: 'private-team', controlDirectory: join(base, 'control') });
    const config = { version: 1, installationId: installation.binding.installationId, dataRoot: join(base, 'state'), candidateJournalRoot: join(base, 'candidates'),
      committer: { committerName: 'Fixture', committerEmail: 'fixture@example.test' },
      repositories: [{ id: 'repository', scope, rootPath: join(base, 'repository'), ref: 'refs/heads/main', revision: 1, baseCommit: 'a'.repeat(40), effectLockPath: join(base, 'effect.lock') }], fixtures: [],
      providers: [{ runtimeId: 'subscription-runtime', runtimeRevision: 1, adapterVersion: 'fixture@1', repositoryId: 'repository', provider: { provider: 'openai', authentication: 'chatgpt-plan', model: 'fixture-model', connection, maxSteps: 2, maxResponseBytes: 10_000 } }] };
    const configFile = join(base, 'engineering.json'); await writeFile(configFile, JSON.stringify(config), { mode: 0o600 });
    const workerEnvironment = join(base, 'worker.env'), env = `${installation.configuration}COFORM_API_URL=http://127.0.0.1:3001\nCOFORM_ENGINEERING_CONFIG=${configFile}\nCOFORM_ENGINEERING_SERVICE_TOKEN=synthetic-service-token\n`;
    await writeFile(workerEnvironment, env, { mode: 0o600 });
    return { base, auth, scope, prepared, workerEnvironment, config, configFile, installation, env, directory, selectionFile };
  } catch (error) { await rm(base, { recursive: true, force: true }); throw error; }
}

test('engineering launcher uses the selected active private-team worker lifecycle without checkout dotenv or ambient credentials', async () => {
  const f = await engineeringFixture();
  try {
    await assert.rejects(stat(join(f.base, '.env')), { code: 'ENOENT' });
    const env = await subscriptionEngineeringEnvironment(f), source = parseEnv(f.env);
    assert.equal(env.COFORM_INSTALLATION_BINDING, source.COFORM_INSTALLATION_BINDING); assert.equal(env.COFORM_INSTALLATION_CONTROL_DIRECTORY, f.installation.binding.controlDirectory);
    assert.equal(env.COFORM_INSTALLATION_PROFILE, 'private-team'); assert.equal(env.COFORM_SUBSCRIPTION_DATA_DIR, f.directory);
    assert.equal('OPENAI_API_KEY' in env, false); assert.equal('COFORM_ENGINEERING_OPENAI_API_KEY' in env, false);
    await writeFile(f.workerEnvironment, f.env.replace(f.installation.binding.controlDirectory, `${f.installation.binding.controlDirectory}-other`), { mode: 0o600 });
    await assert.rejects(subscriptionEngineeringEnvironment(f));
    await writeFile(f.workerEnvironment, f.env, { mode: 0o600 });
    await retireGeneration(f.installation.binding, { version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
    await assert.rejects(subscriptionEngineeringEnvironment(f), /unavailable/);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('engineering launcher refuses model, purpose, scope and installation substitutions before process creation', async () => {
  const f = await engineeringFixture();
  try {
    for (const changed of [
      { ...f.config, installationId: 'different-installation' },
      { ...f.config, providers: [{ ...f.config.providers[0], provider: { ...f.config.providers[0]!.provider, model: 'other-model' } }] },
      { ...f.config, repositories: [{ ...f.config.repositories[0], scope: { ...f.scope, engagementId: 'other-engagement' } }] },
    ]) { await writeFile(f.configFile, JSON.stringify(changed), { mode: 0o600 }); await assert.rejects(subscriptionEngineeringEnvironment(f), /SUBSCRIPTION_ENGINEERING_(LIFECYCLE_CHANGED|BINDING_REQUIRED)/); }
    await writeFile(f.configFile, JSON.stringify(f.config), { mode: 0o600 });
    const runnerOnly = join(f.base, 'runner-only');
    await prepareSubscriptionWorker({ auth: f.auth, directory: f.directory, connectionId: 'connection', selectionFile: f.selectionFile, model: 'fixture-model', purposes: ['document'], output: runnerOnly }, async () => [{ id: 'fixture-model', label: 'Fixture' }]);
    await assert.rejects(subscriptionEngineeringEnvironment({ ...f, prepared: runnerOnly }), /SUBSCRIPTION_ENGINEERING_BINDING_REQUIRED/);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('partial private writes require explicit physical/hash review and quarantine preserves bytes without adopting them', async () => {
  const f = await engineeringFixture();
  try {
    const metadata = await f.auth.captureRecoveryMetadata(), destinationDirectory = join(f.base, 'restored'), operationId = randomUUID();
    const retirement = { metadata, acceptedMetadataDigest: metadata.digest, destinationDirectory, operationId };
    await assert.rejects(f.auth.retireForRecovery(retirement, { afterIntent: async () => { throw new Error('fixture pause'); } }), /fixture pause/);
    const name = `.write-${hash(connectionPath(f.directory, { ownerId: 'owner', connectionId: 'connection' }))}-${randomUUID()}`, path = join(f.directory, name);
    const bytes = Buffer.concat([Buffer.from('{"partial-secret-never-print":'), Buffer.from([0xff, 0x00])]);
    await writeFile(path, bytes, { mode: 0o600 });
    await assert.rejects(f.auth.retireForRecovery(retirement), /SUBSCRIPTION_RECOVERY_UNKNOWN_FILE/);
    const proofPath = join(f.base, 'write-proof.json'), output: string[] = [];
    await runSubscriptionSetup(['interrupted-writes', '--directory', f.directory, '--output', proofPath], { stdout: value => output.push(value) });
    const proof = SubscriptionInterruptedWritesSchema.parse(JSON.parse(await readFile(proofPath, 'utf8')));
    assert.equal(proof.files.length, 1); assert.equal(proof.files[0]!.name, name); assert.equal(output.join().includes('partial-secret'), false);
    const quarantine = join(f.base, 'quarantine'); await mkdir(quarantine, { mode: 0o700 }); const destination = join(quarantine, 'preserved.bin');
    const args = ['quarantine-write', '--directory', f.directory, '--file', proofPath, '--name', name, '--output', destination];
    await assert.rejects(runSubscriptionSetup(args, { stdout: () => undefined }), /SUBSCRIPTION_QUARANTINE_REVIEW_REQUIRED/);
    await writeFile(path, Buffer.concat([bytes, Buffer.from('changed')]), { mode: 0o600 });
    await assert.rejects(runSubscriptionSetup([...args, '--quiesced'], { stdout: () => undefined }), /SUBSCRIPTION_QUARANTINE_FILE_CHANGED/);
    await writeFile(path, bytes, { mode: 0o600 });
    const result = await runSubscriptionSetup([...args, '--quiesced'], { stdout: () => undefined });
    assert.deepEqual(await runSubscriptionSetup([...args, '--quiesced'], { stdout: () => undefined }), result);
    assert.deepEqual(await readFile(destination), bytes); assert.equal((await stat(destination)).mode & 0o777, 0o600); await assert.rejects(stat(path), { code: 'ENOENT' });
    await f.auth.retireForRecovery(retirement); assert.ok(await f.auth.inspectRecoveryRetirement());
    assert.deepEqual(await readFile(destination), bytes);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});
