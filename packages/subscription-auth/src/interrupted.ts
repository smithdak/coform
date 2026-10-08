import { constants } from 'node:fs';
import { lstat, open, readdir, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { AUTHORITY_LOCK, privateDirectory, withStoreLock } from './store.js';
import { connectionPath, HostSchema, parsePrivateJson, readHost } from './records.js';
import { RecordSchema, SelectionSchema, fail } from './types.js';

const absolute = z.string().refine(path => isAbsolute(path) && resolve(path) === path && path !== '/');
const temporaryName = z.string().regex(/^\.write-(?:[a-f0-9]{64}-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const fileIdentity = z.object({ name: temporaryName, sha256: z.string().regex(/^[a-f0-9]{64}$/), size: z.number().int().nonnegative().max(256_000), device: z.string().regex(/^\d+$/), inode: z.string().regex(/^\d+$/) }).strict();
export const SubscriptionInterruptedWritesSchema = z.object({ version: z.literal(1), store: z.object({ directory: absolute, device: z.string(), inode: z.string(), hostId: HostSchema.shape.hostId }).strict(), files: z.array(fileIdentity).max(128) }).strict();
export type SubscriptionInterruptedWrites = z.infer<typeof SubscriptionInterruptedWritesSchema>;
async function inspectFile(path: string, name: string, sync = false) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.uid !== BigInt(process.getuid!()) || (stat.mode & 0o777n) !== 0o600n || stat.nlink !== 1n || stat.size > 256_000n) fail('SUBSCRIPTION_PRIVATE_FILE_REQUIRED');
    const bytes = await handle.readFile(); if (sync) await handle.sync(); const after = await handle.stat({ bigint: true });
    if (BigInt(bytes.length) !== stat.size || after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs) fail('SUBSCRIPTION_FILE_CHANGED');
    return { identity: { name, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, device: String(stat.dev), inode: String(stat.ino) }, bytes };
  } finally { await handle.close(); }
}
async function identity(directory: string) {
  const hostId = await readHost(directory), stat = await lstat(directory, { bigint: true });
  return { directory, device: String(stat.dev), inode: String(stat.ino), hostId };
}
async function syncDirectory(directory: string) {
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}
/** Coordinates older binaries through their existing per-selection locks. */
async function legacyLocks<T>(directory: string, signal: AbortSignal, action: () => Promise<T>) {
  const names = await readdir(directory); if (names.length > 512) fail('SUBSCRIPTION_RECOVERY_STORE_TOO_LARGE');
  const selected: { ownerId: string; connectionId: string }[] = [], hostId = await readHost(directory);
  for (const name of names.filter(name => /^connection-[a-f0-9]{64}\.json$/.test(name))) {
    signal.throwIfAborted(); const { bytes } = await inspectFile(join(directory, name), '.write-00000000-0000-0000-0000-000000000000');
    const record = RecordSchema.parse(parsePrivateJson(bytes.toString('utf8'))), selection = SelectionSchema.parse({ ownerId: record.ownerId, connectionId: record.connectionId });
    if (record.hostId !== hostId || connectionPath(directory, selection) !== join(directory, name)) fail('SUBSCRIPTION_RECORD_BINDING_INVALID');
    selected.push(selection);
  }
  if (selected.length > 128) fail('SUBSCRIPTION_RECOVERY_STORE_TOO_LARGE');
  selected.sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
  const next = (index: number, current: AbortSignal): Promise<T> => index === selected.length ? action()
    : withStoreLock(directory, JSON.stringify(selected[index]), current, async (_check, lockedSignal) => next(index + 1, lockedSignal), false);
  return next(0, signal);
}
export async function inspectSubscriptionInterruptedWrites(input: { directory: string; signal?: AbortSignal }): Promise<SubscriptionInterruptedWrites> {
  await readHost(input.directory);
  return withStoreLock(input.directory, AUTHORITY_LOCK, input.signal, async (check, signal) => legacyLocks(input.directory, signal, async () => {
    const store = await identity(input.directory), files: z.infer<typeof fileIdentity>[] = []; let total = 0;
    for (const name of (await readdir(input.directory)).sort()) {
      check(); if (!temporaryName.safeParse(name).success) continue;
      const file = (await inspectFile(join(input.directory, name), name)).identity; total += file.size;
      if (files.length >= 128 || total > 20_000_000) fail('SUBSCRIPTION_RECOVERY_STORE_TOO_LARGE'); files.push(file);
    }
    check(); return SubscriptionInterruptedWritesSchema.parse({ version: 1, store, files });
  }), false);
}
/** Explicit local operator decision. Bytes are preserved, never adopted as state or deleted. */
export async function quarantineSubscriptionInterruptedWrite(input: {
  inspection: SubscriptionInterruptedWrites; name: string; destination: string; quiesced: boolean; signal?: AbortSignal;
}) {
  const parsed = SubscriptionInterruptedWritesSchema.safeParse(input.inspection); if (!parsed.success || !input.quiesced) fail('SUBSCRIPTION_QUARANTINE_REVIEW_REQUIRED');
  const inspection = parsed.data, expected = inspection.files.find(file => file.name === input.name);
  if (!expected || !absolute.safeParse(input.destination).success) fail('SUBSCRIPTION_QUARANTINE_REVIEW_REQUIRED');
  const directory = inspection.store.directory, parent = dirname(input.destination);
  if (parent === directory || parent.startsWith(`${directory}/`) || directory.startsWith(`${parent}/`)) fail('SUBSCRIPTION_QUARANTINE_SEPARATE_DIRECTORY_REQUIRED');
  await privateDirectory(parent);
  return withStoreLock(directory, AUTHORITY_LOCK, input.signal, async (check, signal) => legacyLocks(directory, signal, async () => {
    if (JSON.stringify(await identity(directory)) !== JSON.stringify(inspection.store)) fail('SUBSCRIPTION_QUARANTINE_STORE_CHANGED');
    return withStoreLock(parent, `quarantine:${input.destination}`, signal, async (destinationCheck) => {
      const source = join(directory, input.name), same = (actual: z.infer<typeof fileIdentity>) => JSON.stringify(actual) === JSON.stringify(expected);
      let absent = false;
      try { const actual = await inspectFile(source, input.name); if (!same(actual.identity)) fail('SUBSCRIPTION_QUARANTINE_FILE_CHANGED'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; absent = true; }
      if (absent) {
        if (!same((await inspectFile(input.destination, input.name, true)).identity)) fail('SUBSCRIPTION_QUARANTINE_FILE_CHANGED');
      } else {
        try { await lstat(input.destination); fail('SUBSCRIPTION_QUARANTINE_DESTINATION_EXISTS'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        const actual = await inspectFile(source, input.name, true); if (!same(actual.identity)) fail('SUBSCRIPTION_QUARANTINE_FILE_CHANGED');
        check(); destinationCheck(); await rename(source, input.destination);
        if (!same((await inspectFile(input.destination, input.name)).identity)) fail('SUBSCRIPTION_QUARANTINE_FILE_CHANGED');
      }
      await syncDirectory(directory); await syncDirectory(parent);
      check(); destinationCheck(); return { version: 1, store: inspection.store, file: expected, destination: input.destination, preserved: true, adopted: false } as const;
    }, false);
  }), false);
}
