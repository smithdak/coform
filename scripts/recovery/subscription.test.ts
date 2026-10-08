import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { connectionPath, connectionReference } from '../../packages/subscription-auth/src/records.js';
import { atomicPrivate } from '../../packages/subscription-auth/src/store.js';
import { ISSUER, SCOPES, type Registration } from '../../packages/subscription-auth/src/types.js';
import { assertSubscriptionCaptureLayout, assertSubscriptionMetadataConnections, captureSubscriptionMetadata, inspectSubscriptionRecoverySource, selectedSubscriptionConnections } from './subscription.js';

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-inventory-')), credentialDirectory = join(base, 'credentials'), configurationDirectory = join(base, 'configuration');
  try {
    await mkdir(configurationDirectory, { mode: 0o700 });
    const auth = createSubscriptionAuth({ directory: credentialDirectory }), hostId = await auth.initializeHost(), now = Date.now();
    const record: Registration = { version: 1, app: 'Coform', ownerId: 'human:owner', connectionId: 'selected.connection', bindingNonce: randomUUID(), hostId,
      revision: 2, label: 'Owner account', clientId: 'oaiapp_fixture', identity: { issuer: ISSUER, subject: 'private-subject', email: 'private@example.test' }, status: 'ready', refreshPending: false,
      credentials: { accessToken: 'never-archive-this-bearer', idToken: 'never-archive-this-id-token', idTokenNonce: 'private-nonce', scopes: SCOPES.split(' '), expiresAt: now + 3_600_000, earliestRefreshAt: now, savedAt: now } };
    await atomicPrivate(connectionPath(credentialDirectory, { ownerId: record.ownerId, connectionId: record.connectionId }), record);
    const connection = connectionReference(record), source = { version: 1 as const, mode: 'registration-only' as const, credentialDirectory, metadataFile: join(configurationDirectory, 'subscription-registration.json') };
    const roots = [{ path: configurationDirectory, components: ['configuration'] }], connections = [connection];
    return { base, auth, record, connection, source, roots, connections, credentialDirectory };
  } catch (error) { await rm(base, { recursive: true, force: true }); throw error; }
}
test('subscription inventory captures registration metadata only and rechecks current authority', async () => {
  const f = await fixture();
  try {
    const snapshot = await captureSubscriptionMetadata(f); assert.equal(snapshot.bytes.includes('never-archive'), false); assert.equal(snapshot.bytes.includes('private@example'), false);
    await writeFile(f.source.metadataFile, snapshot.bytes, { mode: 0o600 });
    assert.deepEqual(await inspectSubscriptionRecoverySource(f), snapshot.metadata);
    await f.auth.disconnect({ ownerId: f.connection.ownerId, connectionId: f.connection.id });
    await assert.rejects(inspectSubscriptionRecoverySource(f), /refresh the explicit recovery inventory/);
    assert.equal(await readFile(f.source.metadataFile, 'utf8'), snapshot.bytes);
    const current = await captureSubscriptionMetadata(f); assert.equal(current.metadata.registrations[0]!.connection.revision, f.connection.revision + 1);
    await writeFile(f.source.metadataFile, current.bytes, { mode: 0o600 }); assert.deepEqual(await inspectSubscriptionRecoverySource(f), current.metadata);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});
test('excluded subscription credentials cannot be inside any archive root or contain a captured root', async () => {
  const f = await fixture();
  try {
    assert.doesNotThrow(() => assertSubscriptionCaptureLayout(f.source, f.roots));
    for (const path of [f.base, f.credentialDirectory, join(f.credentialDirectory, 'connection.json')]) assert.throws(() => assertSubscriptionCaptureLayout(f.source, [...f.roots, { path, components: ['configuration'] }]), /overlaps excluded/);
    assert.throws(() => assertSubscriptionCaptureLayout({ ...f.source, metadataFile: join(f.credentialDirectory, 'metadata.json') }, f.roots), /separate/);
    assert.throws(() => assertSubscriptionCaptureLayout(f.source, [{ path: f.roots[0]!.path, components: ['runner'] }]), /not captured/);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});
test('effective subscription selections require one exact store and agreed connection authority', async () => {
  const f = await fixture();
  try {
    const configuration = { version: 1, connections: [{ connection: f.connection, bindings: [{ scope: { organizationId: 'o', workspaceId: 'w', clientId: 'c', clientSpaceId: 's', engagementId: 'e' }, agentIds: ['engineer'], purposes: ['engineering'], models: ['fixture-model'] }] }] };
    const environment = { COFORM_SUBSCRIPTION_CONFIG: JSON.stringify(configuration), COFORM_SUBSCRIPTION_DATA_DIR: f.credentialDirectory };
    assert.deepEqual(selectedSubscriptionConnections([{}, environment, environment]), { credentialDirectory: f.credentialDirectory, connections: f.connections });
    assert.equal(selectedSubscriptionConnections([{}]), undefined);
    assert.throws(() => selectedSubscriptionConnections([{ COFORM_SUBSCRIPTION_CONFIG: environment.COFORM_SUBSCRIPTION_CONFIG }]), /both/);
    assert.throws(() => selectedSubscriptionConnections([environment, { ...environment, COFORM_SUBSCRIPTION_DATA_DIR: `${f.credentialDirectory}-other` }]), /one shared/);
    const changed = structuredClone(configuration); changed.connections[0]!.connection.revision++;
    assert.throws(() => selectedSubscriptionConnections([environment, { ...environment, COFORM_SUBSCRIPTION_CONFIG: JSON.stringify(changed) }]), /disagree/);
    const { metadata } = await captureSubscriptionMetadata(f);
    for (const connection of [{ ...f.connection, revision: f.connection.revision + 1 }, { ...f.connection, digest: 'a'.repeat(64) }, { ...f.connection, ownerId: 'other-owner' }]) assert.throws(() => assertSubscriptionMetadataConnections(metadata, [connection]), /older than, or disagrees/);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});
test('only the exact completed retirement can inspect a fenced source and deadlines cannot publish metadata', async () => {
  const f = await fixture();
  try {
    const { metadata, bytes } = await captureSubscriptionMetadata(f); await writeFile(f.source.metadataFile, bytes, { mode: 0o600 });
    const operationId = randomUUID(), destinationDirectory = join(f.base, 'restored');
    await f.auth.retireForRecovery({ metadata, acceptedMetadataDigest: metadata.digest, operationId, destinationDirectory });
    await assert.rejects(inspectSubscriptionRecoverySource(f), /SUBSCRIPTION_STORE_RETIRED/);
    const retirement = { operationId, destinationDirectory, metadataDigest: metadata.digest };
    assert.deepEqual(await inspectSubscriptionRecoverySource({ ...f, retirement }), metadata);
    await assert.rejects(inspectSubscriptionRecoverySource({ ...f, retirement: { ...retirement, operationId: randomUUID() } }), /differs from the reviewed/);
    const before = await readdir(f.credentialDirectory);
    await assert.rejects(captureSubscriptionMetadata(f, { deadline: Date.now() - 1 }), /deadline expired/);
    await assert.rejects(captureSubscriptionMetadata(f, { signal: AbortSignal.abort(new Error('fixture cancellation')) }), /fixture cancellation/);
    assert.deepEqual(await readdir(f.credentialDirectory), before); assert.equal(await readFile(f.source.metadataFile, 'utf8'), bytes);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});
test('pending retirement inspection requires the retained exact operation and never permits ordinary capture', async () => {
  const f = await fixture();
  try {
    const { metadata, bytes } = await captureSubscriptionMetadata(f); await writeFile(f.source.metadataFile, bytes, { mode: 0o600 });
    const retirement = { operationId: randomUUID(), destinationDirectory: join(f.base, 'restored'), metadataDigest: metadata.digest, allowPending: true as const };
    await assert.rejects(inspectSubscriptionRecoverySource({ ...f, retirement }), /ENOENT/);
    await assert.rejects(f.auth.retireForRecovery({ metadata, acceptedMetadataDigest: metadata.digest, operationId: retirement.operationId, destinationDirectory: retirement.destinationDirectory }, { afterIntent: async () => { throw new Error('intent interrupted'); } }), /intent interrupted/);
    assert.deepEqual(await inspectSubscriptionRecoverySource({ ...f, retirement }), metadata);
    for (const changed of [{ ...retirement, operationId: randomUUID() }, { ...retirement, destinationDirectory: join(f.base, 'another-target') }, { ...retirement, metadataDigest: '0'.repeat(64) }]) {
      await assert.rejects(inspectSubscriptionRecoverySource({ ...f, retirement: changed }), /differs from the reviewed/);
    }
    await assert.rejects(inspectSubscriptionRecoverySource(f), /SUBSCRIPTION_STORE_RETIRED/);
    const { allowPending: _pending, ...completedOnly } = retirement;
    await assert.rejects(inspectSubscriptionRecoverySource({ ...f, retirement: completedOnly }), /differs from the reviewed/);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});
