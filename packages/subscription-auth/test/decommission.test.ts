import { afterEach, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, cp, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syntheticSubscriptionAuth } from '../../../scripts/verification/subscription-fixture-auth.js';
import { createSubscriptionAuth, restoreSubscriptionRegistrationMetadata, SubscriptionDecommissionReceiptSchema, SubscriptionRetirementReceiptSchema } from '../src/index.js';
import { connectionPath } from '../src/records.js';
import { RecordSchema } from '../src/types.js';

const roots: string[] = [];
const owner = { ownerId: 'human:decommission-owner', connectionId: 'subscription-primary' };
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, part]) => [key, canonical(part)]));
  return value;
}
async function fixture(second = false) {
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-decommission-')); roots.push(base); await chmod(base, 0o700);
  const directory = join(base, 'credentials'), retentionDirectory = join(base, 'retained-review');
  const local = syntheticSubscriptionAuth(directory, owner), ready = await local.connect();
  const other = { ...owner, connectionId: 'subscription-secondary' };
  if (second) await syntheticSubscriptionAuth(directory, other).connect();
  const metadata = await local.auth.captureRecoveryMetadata();
  return { base, directory, retentionDirectory, local, ready, other, metadata,
    input: { metadata, acceptedMetadataDigest: metadata.digest, operationId: randomUUID(), retentionDirectory, planDigest: 'a'.repeat(64) } };
}
async function bytes(directory: string) {
  return Object.fromEntries(await Promise.all((await readdir(directory)).filter(name => name.endsWith('.json')).sort().map(async name => [name, await readFile(join(directory, name), 'utf8')])));
}
async function assertRedacted(directory: string, selection = owner) {
  const record = RecordSchema.parse(JSON.parse(await readFile(connectionPath(directory, selection), 'utf8')));
  expect(record.status).toBe('disconnected'); expect(record.credentials).toBeUndefined(); expect(record.pending).toBeUndefined();
  expect(record.transferPending).toBeUndefined(); expect(record.refreshPending).toBe(false);
}
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe('purpose-bound local subscription decommission', () => {
  it('redacts credentials and pending authorization, permanently denies checkout, and never grants restore authority', async () => {
    const f = await fixture();
    await f.local.auth.beginAuthorization({ ...owner, label: 'Pending synthetic reconnect', redirectUri: 'http://127.0.0.1:1455/auth/callback' });
    const receipt = await f.local.auth.retireForDecommission(f.input);
    expect(SubscriptionDecommissionReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(SubscriptionRetirementReceiptSchema.safeParse(receipt).success).toBe(false);
    expect(receipt.purpose).toBe('decommission'); expect(receipt.remoteRevocation).toBe('not-requested');
    expect(JSON.stringify(receipt)).not.toMatch(/"(?:accessToken|refreshToken|idToken|credentials|verifier|destinationDirectory)":/);
    await assertRedacted(f.directory);
    await expect(f.local.auth.accessToken({ expectedConnection: f.ready.connection })).rejects.toThrow('SUBSCRIPTION_STORE_RETIRED');
    await expect(f.local.auth.observe(owner)).rejects.toThrow('SUBSCRIPTION_STORE_RETIRED');
    await expect(f.local.auth.beginAuthorization({ ...owner, label: 'Refused', redirectUri: 'http://127.0.0.1:1455/auth/callback' })).rejects.toThrow('SUBSCRIPTION_STORE_RETIRED');
    expect(await f.local.auth.inspectDecommissionRetirement()).toEqual(receipt);
    expect(await f.local.auth.retireForDecommission(f.input)).toEqual(receipt);
    await expect(f.local.auth.inspectRecoveryRetirement()).rejects.toThrow();
    await expect(f.local.auth.retireForRecovery({ ...f.input, destinationDirectory: join(f.base, 'restore') })).rejects.toThrow();
    const directory = join(f.base, 'forged-restore');
    const body = { version: 1 as const, operationId: receipt.operationId, metadataDigest: receipt.metadataDigest, source: receipt.source,
      destinationDirectory: directory, retiredAt: receipt.retiredAt, remoteRevocation: 'not-requested' as const };
    const forged = SubscriptionRetirementReceiptSchema.parse({ ...body, digest: createHash('sha256').update(JSON.stringify(canonical(body))).digest('hex') });
    // A valid-looking recovery object still cannot replace the actual on-disk purpose.
    await expect(restoreSubscriptionRegistrationMetadata({ metadata: f.metadata, acceptedMetadataDigest: f.metadata.digest, retirement: forged,
      acceptedRetirementDigest: forged.digest, directory, operationId: receipt.operationId })).rejects.toThrow();
    await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.local.counts()).toEqual({ syntheticExchanges: 1, syntheticRefreshes: 0, realAccountCalls: 0 });
  });

  it('refuses to reinterpret an ordinary recovery retirement as decommission', async () => {
    const f = await fixture();
    const receipt = await f.local.auth.retireForRecovery({ ...f.input, destinationDirectory: join(f.base, 'restore') });
    const retained = await bytes(f.directory);
    await expect(f.local.auth.retireForDecommission(f.input)).rejects.toThrow();
    await expect(f.local.auth.inspectDecommissionRetirement()).rejects.toThrow();
    expect(await bytes(f.directory)).toEqual(retained); expect(await f.local.auth.inspectRecoveryRetirement()).toEqual(receipt);
  });

  it.each(['intent', 'first-redaction'] as const)('resumes %s interruption only for the exact accepted plan, operation and retention destination', async phase => {
    const f = await fixture(true), interruption = () => { throw new Error('synthetic decommission interruption'); };
    await expect(f.local.auth.retireForDecommission(f.input, phase === 'intent' ? { afterIntent: async () => interruption() }
      : { afterRedaction: async index => { if (index === 0) interruption(); } })).rejects.toThrow('synthetic decommission interruption');
    const retained = await bytes(f.directory);
    expect(retained['retirement-intent.json']).toBeDefined(); expect(retained['retired.json']).toBeUndefined();
    await expect(f.local.auth.accessToken({ expectedConnection: f.ready.connection })).rejects.toThrow('SUBSCRIPTION_STORE_RETIRED');
    for (const change of [{ operationId: randomUUID() }, { planDigest: 'b'.repeat(64) }, { retentionDirectory: join(f.base, 'other-retention') }]) {
      await expect(f.local.auth.retireForDecommission({ ...f.input, ...change })).rejects.toThrow('SUBSCRIPTION_RECOVERY_ALREADY_RETIRED');
      expect(await bytes(f.directory)).toEqual(retained);
    }
    await expect(f.local.auth.retireForRecovery({ ...f.input, destinationDirectory: join(f.base, 'restore') })).rejects.toThrow();
    expect(await bytes(f.directory)).toEqual(retained);
    const receipt = await createSubscriptionAuth({ directory: f.directory }).retireForDecommission(f.input);
    expect(await f.local.auth.inspectDecommissionRetirement()).toEqual(receipt);
    await assertRedacted(f.directory); await assertRedacted(f.directory, f.other);
  });

  it('refuses stale registration metadata and wrong acceptance before writing a retirement intent', async () => {
    const f = await fixture(); const before = await bytes(f.directory);
    await expect(f.local.auth.retireForDecommission({ ...f.input, acceptedMetadataDigest: '0'.repeat(64) })).rejects.toThrow('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
    expect(await bytes(f.directory)).toEqual(before);
    await f.local.connect(); const changed = await bytes(f.directory);
    await expect(f.local.auth.retireForDecommission(f.input)).rejects.toThrow('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
    expect(await bytes(f.directory)).toEqual(changed); expect(changed['retirement-intent.json']).toBeUndefined();
  });

  it.each(['credential-resurrection', 'extra-registration'] as const)('refuses completed certification after %s without deleting the changed material', async mutation => {
    const f = await fixture(); const original = await readFile(connectionPath(f.directory, owner));
    await f.local.auth.retireForDecommission(f.input);
    if (mutation === 'credential-resurrection') await writeFile(connectionPath(f.directory, owner), original, { mode: 0o600 });
    else {
      const record = RecordSchema.parse(JSON.parse(await readFile(connectionPath(f.directory, owner), 'utf8')));
      await writeFile(connectionPath(f.directory, f.other), JSON.stringify({ ...record, connectionId: f.other.connectionId }) + '\n', { mode: 0o600 });
    }
    const changed = await bytes(f.directory);
    await expect(f.local.auth.inspectDecommissionRetirement()).rejects.toThrow();
    await expect(f.local.auth.retireForDecommission(f.input)).rejects.toThrow();
    expect(await bytes(f.directory)).toEqual(changed);
    await expect(f.local.auth.accessToken({ expectedConnection: f.ready.connection })).rejects.toThrow('SUBSCRIPTION_STORE_RETIRED');
  });

  it('refuses an equivalent copied credential root at the original pathname', async () => {
    const f = await fixture(); await f.local.auth.retireForDecommission(f.input);
    const retained = join(f.base, 'original-retired-root'); await rename(f.directory, retained); await cp(retained, f.directory, { recursive: true });
    const before = await bytes(f.directory);
    await expect(f.local.auth.inspectDecommissionRetirement()).rejects.toThrow('SUBSCRIPTION_RECOVERY_SOURCE_CHANGED');
    await expect(f.local.auth.retireForDecommission(f.input)).rejects.toThrow('SUBSCRIPTION_RECOVERY_SOURCE_CHANGED');
    expect(await bytes(f.directory)).toEqual(before);
  });

  it('requires the exact retained intent even after completed redaction', async () => {
    const f = await fixture(), receipt = await f.local.auth.retireForDecommission(f.input);
    const path = join(f.directory, 'retirement-intent.json'), original = await readFile(path);
    const { digest: _digest, ...body } = receipt;
    const changed = { ...body, operationId: randomUUID(), planDigest: 'b'.repeat(64) };
    const conflicting = SubscriptionDecommissionReceiptSchema.parse({ ...changed,
      digest: createHash('sha256').update(JSON.stringify(canonical(changed))).digest('hex') });
    await writeFile(path, JSON.stringify(conflicting) + '\n', { mode: 0o600 });
    const before = await bytes(f.directory);
    await expect(f.local.auth.inspectDecommissionRetirement()).rejects.toThrow();
    await expect(f.local.auth.retireForDecommission(f.input)).rejects.toThrow();
    expect(await bytes(f.directory)).toEqual(before);
    await rm(path);
    await expect(f.local.auth.inspectDecommissionRetirement()).rejects.toThrow();
    await writeFile(path, original, { mode: 0o600 });
    expect(await f.local.auth.inspectDecommissionRetirement()).toEqual(receipt);
  });
});
