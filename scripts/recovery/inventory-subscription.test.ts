import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createSubscriptionAuth, RegistrationRecoveryMetadataSchema } from '../../packages/subscription-auth/src/index.js';
import { connectionPath, connectionReference } from '../../packages/subscription-auth/src/records.js';
import { atomicPrivate } from '../../packages/subscription-auth/src/store.js';
import { ISSUER, SCOPES, type Registration } from '../../packages/subscription-auth/src/types.js';
import { captureArchive, RecoveryConfigurationSchema, stageRestore, validateBindings, verifyArchive } from './archive.js';
import { compileRecoveryConfiguration } from './activation-configuration.js';
import { inventoryFixture } from './inventory-fixture.js';
import { encodeInventoryEnvironment, parseInventoryEnvironment } from './inventory-common.js';
import { RecoveryInspectionManifestSchema, validateRecoveryInspection, writeComposeInventory } from './inventory.js';
import { postgresAdapter } from './postgres.js';
import { DisposalRequestSchema, prepareDisposal } from './disposal-plan.js';
import { assertUpgradeReviewDirectory, upgradeAuthorityDigest, upgradeInspection } from '../release/upgrade-plan.js';

async function fixture() {
  const f = await inventoryFixture(), directory = join(f.base, 'subscription-credentials');
  const auth = createSubscriptionAuth({ directory }), hostId = await auth.initializeHost(), now = Date.now();
  const selection = { ownerId: 'human:owner', connectionId: 'owner.connection' };
  const record: Registration = { version: 1, app: 'Coform', ...selection, hostId, bindingNonce: randomUUID(), revision: 2, label: 'Synthetic account', clientId: 'oaiapp_fixture', identity: { issuer: ISSUER, subject: 'synthetic-subject', email: 'never-copy@example.test' }, status: 'ready', refreshPending: false,
    credentials: { accessToken: 'SYNTHETIC_BEARER_NEVER_ARCHIVE', refreshToken: 'SYNTHETIC_REFRESH_NEVER_ARCHIVE', idToken: 'SYNTHETIC_ID_NEVER_ARCHIVE', idTokenNonce: 'SYNTHETIC_NONCE_NEVER_ARCHIVE', scopes: SCOPES.split(' '), expiresAt: now + 3_600_000, earliestRefreshAt: now, savedAt: now } };
  const path = connectionPath(directory, selection); await atomicPrivate(path, record);
  const connection = connectionReference(record), declaration = { version: 1, connections: [{ connection, bindings: [{ scope: { organizationId: 'o', workspaceId: 'w', clientId: 'c', clientSpaceId: 's', engagementId: 'e' }, agentIds: ['agent'], purposes: ['document', 'engineering'], models: ['synthetic-model'] }] }] };
  const environment = { COFORM_SUBSCRIPTION_CONFIG: JSON.stringify(declaration), COFORM_SUBSCRIPTION_DATA_DIR: directory };
  Object.assign(f.environments['runner']!, environment);
  const mount = { Type: 'bind' as const, Source: directory, Destination: directory, RW: true }; f.containers[f.selection.containers.runner]!.Mounts.push(mount);
  return { ...f, auth, directory, path, record, connection, selectionIdentity: selection, environment, mount };
}

test('effective subscription inventory archives only current registration metadata, never rotating credentials', { timeout: 20_000 }, async () => {
  const f = await fixture();
  try {
    const before = await readFile(f.path), generated = await writeComposeInventory(f.selection, 'generate', f.dependencies);
    assert.equal(generated.snapshots, 12); assert.equal(generated.configuration.subscription?.credentialDirectory, f.directory);
    assert.ok(generated.configuration.roots.every(root => root.path !== f.directory && !f.directory.startsWith(root.path + '/')));
    const metadataPath = generated.configuration.subscription!.metadataFile;
    const metadataBytes = await readFile(metadataPath, 'utf8'), metadata = RegistrationRecoveryMetadataSchema.parse(JSON.parse(metadataBytes));
    assert.deepEqual(metadata.registrations[0]!.connection, f.connection);
    assert.equal((await lstat(metadataPath)).mode & 0o777, 0o600);
    assert.ok(!metadataBytes.includes('NEVER_ARCHIVE') && !metadataBytes.includes('never-copy'));
    await validateRecoveryInspection(generated.configuration, {}, { dependencies: f.dependencies });
    const { inspection: _inspection, ...configuration } = generated.configuration;
    const archive = await captureArchive({ configuration, destination: f.destination, sourceRevision: f.sourceRevision, adapter: f.adapter, quiesced: true });
    const verified = await verifyArchive(f.destination, archive.manifestSha256);
    for (const entry of verified.entries.filter(entry => entry.type === 'file')) {
      const bytes = await readFile(join(f.destination, entry.path), 'utf8'); assert.ok(!bytes.includes('NEVER_ARCHIVE') && !bytes.includes('never-copy'), entry.path);
    }
    await assert.rejects(stageRestore({ archive: f.destination, manifestSha256: archive.manifestSha256, destination: join(f.directory, 'forbidden-staging') }), /overlaps excluded/);
    await stageRestore({ archive: f.destination, manifestSha256: archive.manifestSha256, destination: join(f.base, 'staged') });
    assert.deepEqual(await readFile(f.path), before);
    // Refreshing token bytes within the same authority is not a metadata change.
    await atomicPrivate(f.path, { ...f.record, credentials: { ...f.record.credentials!, accessToken: 'ROTATED_SYNTHETIC_BEARER' } });
    await validateRecoveryInspection(generated.configuration, {}, { dependencies: f.dependencies });
    await f.auth.disconnect(f.selectionIdentity);
    await assert.rejects(validateRecoveryInspection(generated.configuration, {}, { dependencies: f.dependencies }), /refresh the explicit recovery inventory/);
    const refreshed = await writeComposeInventory(f.selection, 'refresh', f.dependencies);
    assert.deepEqual(refreshed.configuration, generated.configuration);
    await validateRecoveryInspection(refreshed.configuration, {}, { dependencies: f.dependencies });
    assert.equal(RegistrationRecoveryMetadataSchema.parse(JSON.parse(await readFile(metadataPath, 'utf8'))).registrations[0]!.connection.revision, f.connection.revision + 1);
  } finally { await f.cleanup(); }
});

test('subscription capture rejects unrelated roles, nonexact credential binds and credential file roots', { timeout: 20_000 }, async () => {
  const f = await fixture();
  try {
    Object.assign(f.environments['api']!, f.environment);
    await assert.rejects(writeComposeInventory(f.selection, 'generate', f.dependencies), /only to the runner or engineering/);
    for (const key of Object.keys(f.environment)) delete f.environments['api']![key];
    for (const change of [{ Type: 'volume' }, { RW: false }, { Source: f.rootRunner }]) {
      const before = { ...f.mount }; Object.assign(f.mount, change);
      await assert.rejects(writeComposeInventory(f.selection, 'refresh', f.dependencies), /exact separate writable credential bind/); Object.assign(f.mount, before);
    }
    f.selection.operatorConfigurationFiles = [f.path];
    await assert.rejects(writeComposeInventory(f.selection, 'refresh', f.dependencies), /overlaps excluded subscription credentials/);
    delete f.selection.operatorConfigurationFiles;
    await writeComposeInventory(f.selection, 'refresh', f.dependencies);
    const nested = join(f.selection.sourceCheckoutDirectory, 'credentials'); await rename(f.directory, nested);
    f.environments['runner']!['COFORM_SUBSCRIPTION_DATA_DIR'] = nested; f.mount.Source = nested; f.mount.Destination = nested;
    await assert.rejects(writeComposeInventory(f.selection, 'refresh', f.dependencies), /separate from lifecycle authority and the source checkout/);
  } finally { await f.cleanup(); }
});

test('upgrade review pins registration authority across refresh while leaving rotating tokens outside evidence', { timeout: 20_000 }, async () => {
  const f = await fixture();
  try {
    const generated = await writeComposeInventory(f.selection, 'generate', f.dependencies);
    const inspection = async () => RecoveryInspectionManifestSchema.parse(JSON.parse(await readFile(generated.configuration.inspection.manifestFile, 'utf8')));
    const before = upgradeAuthorityDigest(await inspection());
    await atomicPrivate(f.path, { ...f.record, credentials: { ...f.record.credentials!, accessToken: 'ROTATED_UPGRADE_BEARER_MUST_NOT_BE_EVIDENCE' } });
    await writeComposeInventory(f.selection, 'refresh', f.dependencies);
    assert.equal(upgradeAuthorityDigest(await inspection()), before);
    assert.ok(!(await readFile(generated.configuration.subscription!.metadataFile, 'utf8')).includes('ROTATED_UPGRADE_BEARER'));
    await f.auth.disconnect(f.selectionIdentity);
    await writeComposeInventory(f.selection, 'refresh', f.dependencies);
    assert.notEqual(upgradeAuthorityDigest(await inspection()), before, 'A refreshed metadata snapshot must not replace the upgrade plan account authority');
    const request = { directory: join(f.base, 'review'), currentPackage: join(f.base, 'current-release'), candidatePackage: join(f.base, 'candidate-release') };
    assert.doesNotThrow(() => assertUpgradeReviewDirectory(request, generated.configuration));
    for (const directory of [f.directory, join(f.directory, 'review'), f.base, request.currentPackage, join(request.candidatePackage, 'review')]) {
      assert.throws(() => assertUpgradeReviewDirectory({ ...request, directory }, generated.configuration), /outside release, captured data, subscription credentials/);
    }
    assert.doesNotThrow(() => assertUpgradeReviewDirectory({ ...request, directory: f.directory + '-review' }, generated.configuration));
  } finally { await f.cleanup(); }
});

test('metadata omission, root overlap and authority changes during dump cannot certify an archive', { timeout: 20_000 }, async () => {
  const f = await fixture();
  try {
    const generated = await writeComposeInventory(f.selection, 'generate', f.dependencies);
    const { inspection: _inspection, ...configuration } = generated.configuration;
    const { subscription: _subscription, ...omitted } = configuration;
    await assert.rejects(validateBindings(omitted), /explicit registration-only/);
    const overlapping = { ...configuration, roots: [...configuration.roots, { id: 'credentials', path: f.directory, components: ['configuration' as const] }] };
    assert.equal(RecoveryConfigurationSchema.safeParse(overlapping).success, false);
    await assert.rejects(validateBindings(overlapping), /excluded.*credential/);
    assert.equal(RecoveryConfigurationSchema.safeParse({ ...configuration, subscription: { ...configuration.subscription, metadataFile: join(f.directory, 'metadata.json') } }).success, false);
    assert.equal(RecoveryConfigurationSchema.safeParse({ ...configuration, subscription: { ...configuration.subscription, metadataFile: join(f.base, 'uncaptured-metadata.json') } }).success, false);
    const adapter = { ...f.adapter, async dumpDatabase(config: typeof configuration, target: string) { await f.adapter.dumpDatabase(config, target); await f.auth.disconnect(f.selectionIdentity); } };
    await assert.rejects(captureArchive({ configuration, destination: f.destination, sourceRevision: f.sourceRevision, adapter, quiesced: true }), /refresh the explicit recovery inventory/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});

test('excluded credential root is still inspected for live writers and activation remains explicitly unavailable', { timeout: 20_000 }, async () => {
  const f = await fixture();
  try {
    const generated = await writeComposeInventory(f.selection, 'generate', f.dependencies);
    const { inspection: _inspection, ...configuration } = generated.configuration; configuration.stoppedContainers = [];
    const disposal = DisposalRequestSchema.parse({ version: 1, configuration, directory: join(f.base, 'disposal'), sourceRevision: f.sourceRevision, retention: { reason: 'Synthetic retention review', custodian: 'fixture', reviewAfter: new Date(Date.now() + 86_400_000).toISOString(), holds: 'none-confirmed-by-operator', archiveDisposition: 'retain-until-separately-reviewed' }, maxDatabaseBytes: 1_000_000, maxDatabaseEntries: 1000, timeoutMs: 30_000 });
    // Accepting metadata-only configuration never bypasses the stopped-writer
    // boundary or grants the separate destructive plan acceptance.
    await assert.rejects(prepareDisposal(disposal, { password: 'synthetic-unused', quiesced: true, inspectProcesses: async roots => { assert.ok(roots.includes(f.directory)); throw new Error('fixture disposal process-boundary before database access'); } }), /fixture disposal process-boundary/);
    await assert.rejects(upgradeInspection(configuration, { deadline: Date.now() + 1000 }), /current effective installation inventory/);
    const adapter = postgresAdapter({ configuration, password: 'synthetic-unused' }, { inspectProcesses: async roots => { assert.ok(roots.includes(f.directory)); throw new Error('fixture process-boundary reached before any database call'); } });
    await assert.rejects(adapter.checkQuiescence(configuration), /fixture process-boundary/);
    const dispatcher = JSON.parse(parseInventoryEnvironment(await readFile(join(f.selection.directory, 'workflow.env'), 'utf8'))['COFORM_DISPATCHER_BINDINGS']!)[0];
    await assert.rejects(compileRecoveryConfiguration({ sourceConfiguration: configuration, staged: join(f.base, 'staged'), binding: { ...f.lifecycle.binding, generationId: randomUUID() }, bindingFile: join(f.lifecycle.binding.controlDirectory, 'next.binding.json'), webDistDirectory: join(f.base, 'web'), replacementDatabaseUrl: 'postgres://coform:synthetic@127.0.0.1:35432/coform_restore_fixture', temporalAddress: '127.0.0.1:40000', dispatcher, endpoints: { api: 'http://127.0.0.1:40001', runner: 'http://127.0.0.1:40002', realtime: 'http://127.0.0.1:40003' }, environmentFiles: { api: [join(f.selection.directory, 'api.env')], runner: [join(f.selection.directory, 'runner.env')], workflow: [join(f.selection.directory, 'workflow.env')], realtime: [join(f.selection.directory, 'realtime.env')] } }), /fresh-sign-in configuration protocol/);
  } finally { await f.cleanup(); }
});

test('observed optional engineering supervisor shares exactly the selected private subscription store', { timeout: 20_000 }, async () => {
  const f = await fixture(); let child: ReturnType<typeof spawn> | undefined;
  try {
    const host = await f.host('engineering'); await host.stop();
    const environment = { ...host.environment, ...f.environment };
    await writeFile(host.sourceFile, encodeInventoryEnvironment(environment), { mode: 0o600 });
    child = spawn(process.execPath, ['--import', 'tsx', 'apps/engineering-worker/src/server.ts'], { cwd: f.selection.sourceCheckoutDirectory, env: { PATH: process.env['PATH'], ...environment }, stdio: ['ignore', 'pipe', 'pipe'] });
    await Promise.race([once(child.stdout!, 'data'), once(child, 'exit').then(() => { throw new Error('fixture engineering process exited'); })]);
    host.selected.pid = child.pid!;
    const generated = await writeComposeInventory(f.selection, 'generate', f.dependencies);
    assert.equal(generated.snapshots, 13); assert.equal(generated.configuration.subscription?.credentialDirectory, f.directory);
    await assert.rejects(upgradeInspection(generated.configuration, { deadline: Date.now() + 1000 }), /without optional host supervisors/);
    assert.deepEqual(Object.fromEntries(Object.entries(parseInventoryEnvironment(await readFile(join(f.selection.directory, 'engineering.env'), 'utf8'))).filter(([key]) => key.startsWith('COFORM_SUBSCRIPTION_'))), f.environment);
    await validateRecoveryInspection(generated.configuration, {}, { dependencies: f.dependencies });
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { const closed = once(child, 'exit'); child.kill('SIGTERM'); await closed; }
    await f.cleanup();
  }
});
