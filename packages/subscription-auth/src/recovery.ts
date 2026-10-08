import { constants } from 'node:fs';
import { lstat, mkdtemp, open, readdir, rename, rm, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { SubscriptionConnectionRefSchema } from '@coform/contracts';
import { AUTHORITY_LOCK, assertStoreAvailable, atomicPrivate, hash, privateDirectory, readPrivate, withStoreLock } from './store.js';
import { connectionPath, connectionReference, HostSchema, parsePrivateJson, readHost, readRegistration } from './records.js';
import { ISSUER, RecordSchema, SelectionSchema, fail, type Registration } from './types.js';

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const absolute = z.string().max(4096).refine(path => isAbsolute(path) && resolve(path) === path && path !== '/');
const hostId = HostSchema.shape.hostId;
const identity = z.object({ issuer: z.literal(ISSUER), subject: z.string().min(1).max(500) }).strict();
const registration = z.object({
  connection: SubscriptionConnectionRefSchema, bindingNonce: z.string().uuid(), label: z.string().min(1).max(100),
  clientId: z.string().min(1).max(500).refine(value => value !== 'dynamic_agent_client').optional(), identity: identity.optional(),
}).strict();
const physicalStore = z.object({ directory: absolute, device: z.string().regex(/^\d+$/), inode: z.string().regex(/^\d+$/), hostId }).strict();
const metadataBody = z.object({ version: z.literal(1), app: z.literal('Coform'), purpose: z.literal('registration-only'),
  source: physicalStore, registrations: z.array(registration).min(1).max(128),
}).strict();
type MetadataBody = z.infer<typeof metadataBody>;
type RecoveryRegistration = z.infer<typeof registration>;
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, part]) => [key, canonical(part)]));
  return value;
}
const canonicalDigest = (body: unknown) => hash(JSON.stringify(canonical(body)) ?? 'undefined');
const equal = (left: unknown, right: unknown) => canonicalDigest(left) === canonicalDigest(right);
function reconstructed(entry: RecoveryRegistration, host: string): Registration {
  return { version: 1, app: 'Coform', ownerId: entry.connection.ownerId, connectionId: entry.connection.id,
    revision: entry.connection.revision, hostId: host, bindingNonce: entry.bindingNonce, label: entry.label,
    ...(entry.clientId ? { clientId: entry.clientId } : {}), ...(entry.identity ? { identity: entry.identity } : {}),
    status: 'disconnected', refreshPending: false, remoteRevocation: 'not-requested' };
}
function selectionKey(entry: RecoveryRegistration) { return JSON.stringify({ ownerId: entry.connection.ownerId, connectionId: entry.connection.id }); }
function entriesValid(entries: RecoveryRegistration[], host: string): boolean {
  const keys = entries.map(selectionKey);
  return new Set(keys).size === keys.length && keys.every((key, index) => index === 0 || keys[index - 1]! < key)
    && entries.every(entry => Number.isSafeInteger(entry.connection.revision) && entry.connection.revision < Number.MAX_SAFE_INTEGER - 2
      && (!entry.identity || !!entry.clientId) && connectionReference(reconstructed(entry, host)).digest === entry.connection.digest);
}
export const RegistrationRecoveryMetadataSchema = metadataBody.extend({ digest: sha }).superRefine((value, context) => {
  const { digest, ...body } = value;
  if (canonicalDigest(body) !== digest || !entriesValid(value.registrations, value.source.hostId)) context.addIssue({ code: 'custom', message: 'Invalid subscription recovery metadata' });
});
export type RegistrationRecoveryMetadata = z.infer<typeof RegistrationRecoveryMetadataSchema>;
const retirementBody = z.object({ version: z.literal(1), operationId: z.string().uuid(), metadataDigest: sha, source: physicalStore,
  destinationDirectory: absolute, retiredAt: z.string().datetime(), remoteRevocation: z.literal('not-requested'),
}).strict();
export const SubscriptionRetirementReceiptSchema = retirementBody.extend({ digest: sha }).refine(({ digest, ...body }) => canonicalDigest(body) === digest, 'Invalid subscription retirement receipt');
export type SubscriptionRetirementReceipt = z.infer<typeof SubscriptionRetirementReceiptSchema>;
// This is deliberately not a recovery receipt: no destination authority can be
// extracted from a decommission operation, even with an otherwise valid digest.
const decommissionBody = retirementBody.omit({ destinationDirectory: true }).extend({
  purpose: z.literal('decommission'), retentionDirectory: absolute, planDigest: sha,
}).strict();
export const SubscriptionDecommissionReceiptSchema = decommissionBody.extend({ digest: sha }).refine(({ digest, ...body }) => canonicalDigest(body) === digest, 'Invalid subscription decommission receipt');
export type SubscriptionDecommissionReceipt = z.infer<typeof SubscriptionDecommissionReceiptSchema>;
type RetirementReceipt = SubscriptionRetirementReceipt | SubscriptionDecommissionReceipt;
type RetirementBinding = { destinationDirectory: string } | { purpose: 'decommission'; retentionDirectory: string; planDigest: string };
function retirementBinding(receipt: RetirementReceipt): RetirementBinding {
  return 'purpose' in receipt ? { purpose: receipt.purpose, retentionDirectory: receipt.retentionDirectory, planDigest: receipt.planDigest } : { destinationDirectory: receipt.destinationDirectory };
}
type RetirementInput = { metadata: RegistrationRecoveryMetadata; acceptedMetadataDigest: string; operationId: string; signal?: AbortSignal };
type RetirementHooks = { afterIntent?: () => Promise<void>; afterRedaction?: (index: number) => Promise<void> };
const restoreBody = z.object({ version: z.literal(1), operationId: z.string().uuid(), metadataDigest: sha, source: physicalStore,
  destination: physicalStore, registrations: z.array(registration).min(1).max(128),
  status: z.literal('disconnected'), requiresOwnerSignIn: z.literal(true),
}).strict();
export const SubscriptionRestoreReceiptSchema = restoreBody.extend({ digest: sha }).superRefine((value, context) => {
  const { digest, ...body } = value;
  if (canonicalDigest(body) !== digest || value.destination.hostId === value.source.hostId || !entriesValid(value.registrations, value.destination.hostId)) context.addIssue({ code: 'custom', message: 'Invalid subscription restore receipt' });
});
export type SubscriptionRestoreReceipt = z.infer<typeof SubscriptionRestoreReceiptSchema>;
type Options = { directory: string; assertActive?: () => Promise<void> | void; now?: () => number };
type Limits = { signal?: AbortSignal };
function parse<T>(schema: z.ZodType<T>, input: unknown): T { const parsed = schema.safeParse(input); if (!parsed.success) fail('SUBSCRIPTION_RECOVERY_INVALID'); return parsed.data; }
async function storeIdentity(directory: string, host: string) {
  await privateDirectory(directory);
  const stat = await lstat(directory, { bigint: true });
  return { directory, hostId: host, device: String(stat.dev), inode: String(stat.ino) };
}
async function syncDirectory(directory: string) {
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}
function disjoint(source: string, destination: string) {
  parse(absolute, destination);
  if (source === destination || source.startsWith(`${destination}/`) || destination.startsWith(`${source}/`)) fail('SUBSCRIPTION_RECOVERY_PATH_OVERLAP');
}
function recoveryEntry(record: Registration): RecoveryRegistration {
  return { connection: connectionReference(record), bindingNonce: record.bindingNonce, label: record.label,
    ...(record.clientId ? { clientId: record.clientId } : {}),
    ...(record.identity ? { identity: { issuer: record.identity.issuer, subject: record.identity.subject } } : {}) };
}
function withLegacyRegistrationLocks<T>(directory: string, metadata: RegistrationRecoveryMetadata, signal: AbortSignal, action: () => Promise<T>, index = 0): Promise<T> {
  const entry = metadata.registrations[index]; if (!entry) return action();
  const selection = SelectionSchema.parse({ ownerId: entry.connection.ownerId, connectionId: entry.connection.id });
  return withStoreLock(directory, JSON.stringify(selection), signal, async (_check, nextSignal) => withLegacyRegistrationLocks(directory, metadata, nextSignal, action, index + 1), false);
}
function disconnected(record: Registration): Registration {
  const { credentials: _credentials, pending: _pending, transferPending: _transfer, ...registrationOnly } = record;
  return { ...registrationOnly, status: 'disconnected', refreshPending: false, remoteRevocation: 'not-requested' };
}
const stagedWrite = /^\.write-([a-f0-9]{64})-([0-9a-f-]{36})$/;
/** Never adopts an orphan. Removes only complete, exact receipt/redaction bytes for this accepted operation. */
async function recoverRetirementWrites(directory: string, metadata: RegistrationRecoveryMetadata, operationId: string, binding: RetirementBinding, schema: z.ZodType<RetirementReceipt>, check: () => void) {
  const expected = new Map<string, Registration>();
  for (const entry of metadata.registrations) {
    check(); const selected = { ownerId: entry.connection.ownerId, connectionId: entry.connection.id };
    const record = await readRegistration(directory, selected, metadata.source.hostId);
    if (!record || !equal(recoveryEntry(record), entry)) fail('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
    expected.set(hash(connectionPath(directory, selected)), disconnected(record));
  }
  const receiptKeys = [hash(join(directory, 'retirement-intent.json')), hash(join(directory, 'retired.json'))];
  const names = await readdir(directory); if (names.length > 512) fail('SUBSCRIPTION_RECOVERY_STORE_TOO_LARGE');
  for (const name of names) {
    check(); const match = stagedWrite.exec(name); if (!match) continue;
    const target = match[1]!; if (!expected.has(target) && !receiptKeys.includes(target)) continue;
    const path = join(directory, name), before = await lstat(path, { bigint: true }), text = await readPrivate(path);
    let value: unknown; try { value = JSON.parse(text); } catch { continue; }
    let recognized = false;
    if (expected.has(target)) {
      const parsed = RecordSchema.safeParse(value); recognized = parsed.success && equal(parsed.data, expected.get(target));
    } else {
      const parsed = schema.safeParse(value);
      recognized = parsed.success && parsed.data.operationId === operationId && parsed.data.metadataDigest === metadata.digest && equal(retirementBinding(parsed.data), binding) && equal(parsed.data.source, metadata.source);
    }
    if (!recognized) continue;
    const after = await lstat(path, { bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) fail('SUBSCRIPTION_FILE_CHANGED');
    check(); await unlink(path); await syncDirectory(directory);
  }
}
/** Only called with the store's exclusive authority lock held. No bearer-bearing bytes leave this function. */
async function capture(directory: string, check: () => void, receiptSchema: z.ZodType<RetirementReceipt> = SubscriptionRetirementReceiptSchema): Promise<RegistrationRecoveryMetadata> {
  const host = await readHost(directory), source = await storeIdentity(directory, host), entries: RecoveryRegistration[] = [];
  const names = await readdir(directory); if (names.length > 512) fail('SUBSCRIPTION_RECOVERY_STORE_TOO_LARGE');
  for (const name of names.sort()) {
    check();
    if (name === 'retired.json' || name === 'retirement-intent.json') { parse(receiptSchema, parsePrivateJson(await readPrivate(join(directory, name)))); continue; }
    if (name === 'recovery-origin.json') {
      const origin = parse(SubscriptionRestoreReceiptSchema, parsePrivateJson(await readPrivate(join(directory, name))));
      if (!equal(origin.destination, source)) fail('SUBSCRIPTION_RECOVERY_ORIGIN_CHANGED');
      continue;
    }
    if (name === 'host.json' || /^[a-f0-9]{64}\.lock$/.test(name)) { await readPrivate(join(directory, name)); continue; }
    if (!/^connection-[a-f0-9]{64}\.json$/.test(name)) fail('SUBSCRIPTION_RECOVERY_UNKNOWN_FILE');
    const record = parse(RecordSchema, parsePrivateJson(await readPrivate(join(directory, name))));
    if (record.hostId !== host || connectionPath(directory, { ownerId: record.ownerId, connectionId: record.connectionId }) !== join(directory, name)) fail('SUBSCRIPTION_RECORD_BINDING_INVALID');
    entries.push(recoveryEntry(record));
  }
  // Use code-unit ordering, independent of machine locale.
  entries.sort((a, b) => selectionKey(a) < selectionKey(b) ? -1 : selectionKey(a) > selectionKey(b) ? 1 : 0);
  const body: MetadataBody = { version: 1, app: 'Coform', purpose: 'registration-only', source, registrations: entries };
  check(); return parse(RegistrationRecoveryMetadataSchema, { ...body, digest: canonicalDigest(body) });
}
export function recoveryOperations(options: Options) {
  async function captureRecoveryMetadata(operation: Limits = {}): Promise<RegistrationRecoveryMetadata> {
    await readHost(options.directory);
    return withStoreLock(options.directory, AUTHORITY_LOCK, operation.signal, async (check, signal) => {
      await options.assertActive?.(); await assertStoreAvailable(options.directory); check();
      const observed = await capture(options.directory, check);
      return withLegacyRegistrationLocks(options.directory, observed, signal, async () => {
        const metadata = await capture(options.directory, check);
        if (!equal(metadata.registrations.map(selectionKey), observed.registrations.map(selectionKey))) fail('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
        return metadata;
      });
    }, false);
  }
  async function inspectRetirement<T extends RetirementReceipt>(schema: z.ZodType<T>, operation: Limits = {}): Promise<T | undefined> {
    await privateDirectory(options.directory);
    return withStoreLock(options.directory, AUTHORITY_LOCK, operation.signal, async (check) => {
      let raw: string;
      try { raw = await readPrivate(join(options.directory, 'retired.json')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
      const receipt = parse(schema, parsePrivateJson(raw));
      const intent = parse(schema, parsePrivateJson(await readPrivate(join(options.directory, 'retirement-intent.json'))));
      if (!equal(intent, receipt)) fail('SUBSCRIPTION_RECOVERY_RETIREMENT_MISMATCH');
      if (!equal(receipt.source, await storeIdentity(options.directory, await readHost(options.directory)))) fail('SUBSCRIPTION_RECOVERY_SOURCE_CHANGED');
      const metadata = await capture(options.directory, check, schema);
      if (metadata.digest !== receipt.metadataDigest) fail('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
      for (const entry of metadata.registrations) {
        const record = await readRegistration(options.directory, { ownerId: entry.connection.ownerId, connectionId: entry.connection.id }, receipt.source.hostId);
        if (!record || record.credentials || record.pending || record.transferPending || record.refreshPending || record.status !== 'disconnected') fail('SUBSCRIPTION_RECOVERY_REDACTION_INCOMPLETE');
      }
      check(); return receipt;
    }, false, 'shared');
  }
  async function retire<T extends RetirementReceipt>(schema: z.ZodType<T>, input: RetirementInput, binding: RetirementBinding, hooks: RetirementHooks): Promise<T> {
    const metadata = parse(RegistrationRecoveryMetadataSchema, input.metadata); parse(z.string().uuid(), input.operationId);
    if (input.acceptedMetadataDigest !== metadata.digest || metadata.source.directory !== options.directory) fail('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
    disjoint(options.directory, 'purpose' in binding ? binding.retentionDirectory : binding.destinationDirectory);
    return withStoreLock(options.directory, AUTHORITY_LOCK, input.signal, async (check, signal) => {
      const source = await storeIdentity(options.directory, await readHost(options.directory));
      if (!equal(source, metadata.source)) fail('SUBSCRIPTION_RECOVERY_SOURCE_CHANGED');
      const path = join(options.directory, 'retired.json');
      const matches = (prior: RetirementReceipt) => {
        if (prior.operationId !== input.operationId || prior.metadataDigest !== metadata.digest || !equal(retirementBinding(prior), binding) || !equal(prior.source, source)) fail('SUBSCRIPTION_RECOVERY_ALREADY_RETIRED');
      };
      const selections = metadata.registrations.map(entry => SelectionSchema.parse({ ownerId: entry.connection.ownerId, connectionId: entry.connection.id }));
      const redacted = async () => {
        for (const selected of selections) {
          check(); const actual = await readRegistration(options.directory, selected, source.hostId);
          if (!actual || actual.credentials || actual.pending || actual.transferPending || actual.refreshPending || actual.status !== 'disconnected') fail('SUBSCRIPTION_RECOVERY_REDACTION_INCOMPLETE');
        }
      };
      return withLegacyRegistrationLocks(options.directory, metadata, signal, async () => {
        const readReceipt = async (file: string) => {
          try { const receipt = parse(schema, parsePrivateJson(await readPrivate(file))); matches(receipt); return receipt; }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return undefined; }
        };
        const intentPath = join(options.directory, 'retirement-intent.json');
        const prior = await readReceipt(path), intent = await readReceipt(intentPath);
        if (!prior && !intent) await options.assertActive?.(); check();
        await recoverRetirementWrites(options.directory, metadata, input.operationId, binding, schema, check);
        if (prior) {
          await redacted();
          if ((await capture(options.directory, check, schema)).digest !== metadata.digest) fail('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
          check(); return prior;
        }
        if ((await capture(options.directory, check, schema)).digest !== metadata.digest) fail('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
        const body = { version: 1 as const, operationId: input.operationId, metadataDigest: metadata.digest, source, ...binding,
          retiredAt: new Date((options.now ?? Date.now)()).toISOString(), remoteRevocation: 'not-requested' as const };
        const receipt = intent ?? parse(schema, { ...body, digest: canonicalDigest(body) });
        if (!intent) await atomicPrivate(intentPath, receipt, check);
        await hooks.afterIntent?.(); check();
        for (const [index, selected] of selections.entries()) {
          const current = await readRegistration(options.directory, selected, source.hostId); if (!current) fail('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
          await atomicPrivate(connectionPath(options.directory, selected), disconnected(current), check);
          await hooks.afterRedaction?.(index); check();
        }
        await redacted();
        if ((await capture(options.directory, check, schema)).digest !== metadata.digest) fail('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
        await atomicPrivate(path, receipt, check); check(); return receipt;
      });
    }, false);
  }
  const inspectRecoveryRetirement = (operation: Limits = {}) => inspectRetirement(SubscriptionRetirementReceiptSchema, operation);
  const inspectDecommissionRetirement = (operation: Limits = {}) => inspectRetirement(SubscriptionDecommissionReceiptSchema, operation);
  const retireForRecovery = (input: RetirementInput & { destinationDirectory: string }, hooks: RetirementHooks = {}) =>
    retire(SubscriptionRetirementReceiptSchema, input, { destinationDirectory: input.destinationDirectory }, hooks);
  const retireForDecommission = (input: RetirementInput & { retentionDirectory: string; planDigest: string }, hooks: RetirementHooks = {}) => {
    parse(sha, input.planDigest);
    return retire(SubscriptionDecommissionReceiptSchema, input, { purpose: 'decommission', retentionDirectory: input.retentionDirectory, planDigest: input.planDigest }, hooks);
  };
  return { captureRecoveryMetadata, inspectRecoveryRetirement, retireForRecovery, inspectDecommissionRetirement, retireForDecommission };
}

/** Publishes a new disconnected store. This never reads or writes installed target credentials. */
export async function restoreSubscriptionRegistrationMetadata(input: {
  metadata: RegistrationRecoveryMetadata; acceptedMetadataDigest: string; retirement: SubscriptionRetirementReceipt; acceptedRetirementDigest: string; directory: string; operationId: string; signal?: AbortSignal;
}, hooks: { beforePublication?: () => Promise<void>; afterPublication?: () => Promise<void> } = {}): Promise<SubscriptionRestoreReceipt> {
  const metadata = parse(RegistrationRecoveryMetadataSchema, input.metadata); parse(z.string().uuid(), input.operationId);
  if (input.acceptedMetadataDigest !== metadata.digest) fail('SUBSCRIPTION_RECOVERY_AUTHORITY_CHANGED');
  const retirement = parse(SubscriptionRetirementReceiptSchema, input.retirement);
  if (retirement.digest !== input.acceptedRetirementDigest || retirement.metadataDigest !== metadata.digest || retirement.operationId !== input.operationId || retirement.destinationDirectory !== input.directory || !equal(retirement.source, metadata.source)) fail('SUBSCRIPTION_RECOVERY_RETIREMENT_MISMATCH');
  const verifyRetirement = async () => {
    const actual = await recoveryOperations({ directory: metadata.source.directory }).inspectRecoveryRetirement(input.signal ? { signal: input.signal } : {});
    if (!actual || actual.digest !== retirement.digest) fail('SUBSCRIPTION_RECOVERY_RETIREMENT_MISMATCH');
  };
  // This bounded profile requires the original source and its completed redaction evidence.
  // A metadata document or an interrupted intent alone is never retirement proof.
  await verifyRetirement();
  disjoint(metadata.source.directory, input.directory);
  const parent = dirname(input.directory); await privateDirectory(parent);
  return withStoreLock(parent, `restore:${input.directory}`, input.signal, async (check, signal) => {
    try {
      await lstat(input.directory); await privateDirectory(input.directory);
      return await withStoreLock(input.directory, AUTHORITY_LOCK, signal, async (targetCheck) => {
        await assertStoreAvailable(input.directory);
        const receipt = parse(SubscriptionRestoreReceiptSchema, parsePrivateJson(await readPrivate(join(input.directory, 'recovery-origin.json'))));
        if (receipt.operationId !== input.operationId || receipt.metadataDigest !== metadata.digest || receipt.destination.directory !== input.directory || !equal(receipt.source, metadata.source)) fail('SUBSCRIPTION_RECOVERY_DESTINATION_CHANGED');
        if (!equal(receipt.destination, await storeIdentity(input.directory, await readHost(input.directory)))) fail('SUBSCRIPTION_RECOVERY_DESTINATION_CHANGED');
        if (receipt.registrations.length !== metadata.registrations.length) fail('SUBSCRIPTION_RECOVERY_DESTINATION_CHANGED');
        for (const [index, restored] of receipt.registrations.entries()) {
          targetCheck(); const source = metadata.registrations[index]!;
          if (selectionKey(restored) !== selectionKey(source) || restored.connection.revision !== source.connection.revision + 1 || restored.bindingNonce === source.bindingNonce
            || restored.label !== source.label || restored.clientId !== source.clientId || !equal(restored.identity, source.identity)) fail('SUBSCRIPTION_RECOVERY_DESTINATION_CHANGED');
          const actual = await readRegistration(input.directory, { ownerId: restored.connection.ownerId, connectionId: restored.connection.id }, receipt.destination.hostId);
          if (!equal(actual, reconstructed(restored, receipt.destination.hostId))) fail('SUBSCRIPTION_RECOVERY_DESTINATION_CHANGED');
        }
        const current = await capture(input.directory, targetCheck);
        if (!equal(current.registrations, receipt.registrations)) fail('SUBSCRIPTION_RECOVERY_DESTINATION_CHANGED');
        check(); return receipt;
      }, false);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    // An existing but incomplete/unrelated destination must never be adopted.
    try { await lstat(input.directory); fail('SUBSCRIPTION_RECOVERY_DESTINATION_EXISTS'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const staging = await mkdtemp(join(parent, '.subscription-recovery-')); let published = false;
    try {
      const host = `urn:uuid:${randomUUID()}`, stat = await lstat(staging, { bigint: true });
      const registrations = metadata.registrations.map(source => {
        const record = reconstructed({ ...source, connection: { ...source.connection, revision: source.connection.revision + 1 }, bindingNonce: randomUUID() }, host);
        return recoveryEntry(record);
      });
      const body = { version: 1 as const, operationId: input.operationId, metadataDigest: metadata.digest, source: metadata.source,
        destination: { directory: input.directory, device: String(stat.dev), inode: String(stat.ino), hostId: host }, registrations,
        status: 'disconnected' as const, requiresOwnerSignIn: true as const };
      const receipt = parse(SubscriptionRestoreReceiptSchema, { ...body, digest: canonicalDigest(body) });
      await atomicPrivate(join(staging, 'host.json'), { version: 1, app: 'Coform', hostId: host }, check);
      for (const entry of registrations) { check(); await atomicPrivate(connectionPath(staging, { ownerId: entry.connection.ownerId, connectionId: entry.connection.id }), reconstructed(entry, host), check); }
      await atomicPrivate(join(staging, 'recovery-origin.json'), receipt, check); await syncDirectory(staging); check();
      await hooks.beforePublication?.(); check();
      try { await lstat(input.directory); fail('SUBSCRIPTION_RECOVERY_DESTINATION_EXISTS'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      await verifyRetirement(); check();
      await rename(staging, input.directory); published = true; await syncDirectory(parent); check();
      await hooks.afterPublication?.(); check(); return receipt;
    } finally { if (!published) await rm(staging, { recursive: true, force: true }); }
  }, false);
}
