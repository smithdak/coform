import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { readPrivateRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { canonical, captureSourceInventory, verifyArchive, type RecoveryConfiguration } from './archive.js';
import { activationDigest, type ActivationLimits } from './activation-state.js';

const within = (parent: string, child: string) => child === parent || child.startsWith(`${parent}/`);

/** Resolve runtime mount paths to captured host paths, then to the quarantine. */
export function restoredPath(configuration: RecoveryConfiguration, staged: string, sourcePath: string): string {
  if (!isAbsolute(sourcePath) || resolve(sourcePath) !== sourcePath || !isAbsolute(staged) || resolve(staged) !== staged) throw new Error('Recovery requires absolute canonical path bindings');
  const mount = configuration.mounts.find(value => within(value.runtimePath, sourcePath));
  const mapped = mount ? join(mount.hostPath, relative(mount.runtimePath, sourcePath)) : sourcePath;
  const direct = configuration.roots.find(root => within(root.path, sourcePath));
  if (direct && mapped !== sourcePath) throw new Error('A path ambiguously names a captured host root and a different runtime mount');
  const root = configuration.roots.find(root => within(root.path, mapped));
  if (!root) throw new Error('A configured path is outside the captured recovery inventory');
  return join(staged, 'roots', root.id, relative(root.path, mapped));
}

/** Validate the quarantine before its first mutation. Later phases require their
 * own exact immutable receipts because the restored Temporal server changes files. */
export async function verifyPristineRestore(input: { archive: string; manifestSha256: string; staged: string; limits: ActivationLimits }): Promise<{ stagedIdentity: string; inventoryDigest: string }> {
  input.limits.signal?.throwIfAborted();
  if (Date.now() >= input.limits.deadline) throw new Error('Restore inspection deadline expired');
  const manifest = await verifyArchive(input.archive, input.manifestSha256, input.limits);
  await canonical(input.staged, true);
  const info = await lstat(input.staged);
  if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) throw new Error('Restored state must remain private to its operator');
  const marker = await readPrivateRecoveryRecord(join(input.staged, 'RESTORE-NOT-ACTIVATED.json'));
  if (!marker) throw new Error('Staged restore lacks its original quarantine marker');
  const parsed = JSON.parse(marker.toString('utf8')) as { archiveId?: string; manifestSha256?: string; sourceRevision?: string };
  if (parsed.archiveId !== manifest.archiveId || parsed.manifestSha256 !== input.manifestSha256 || parsed.sourceRevision !== manifest.sourceRevision) throw new Error('Staged restore is bound to another archive');
  const configuration = { ...manifest.configuration, ...(manifest.configuration.subscription ? { subscription: { ...manifest.configuration.subscription, metadataFile: restoredPath(manifest.configuration, input.staged, manifest.configuration.subscription.metadataFile) } } : {}), roots: manifest.configuration.roots.map(root => ({ ...root, path: restoredPath(manifest.configuration, input.staged, root.path) })) };
  const actual = await captureSourceInventory(configuration, input.limits);
  const expected = manifest.entries.filter(entry => entry.path !== 'postgres.dump');
  const bytes = (entry: (typeof actual)[number]) => ({ path: entry.path, type: entry.type, size: entry.size, sha256: entry.sha256, executable: Boolean(entry.mode & 0o111) });
  if (activationDigest(actual.map(bytes)) !== activationDigest(expected.map(bytes))) throw new Error('Restored bytes or execution modes differ from the trusted archive');
  for (const entry of actual) {
    input.limits.signal?.throwIfAborted();
    if (Date.now() >= input.limits.deadline) throw new Error('Restore inspection deadline expired');
    if ((entry.mode & 0o077) !== 0 || (await lstat(join(input.staged, entry.path))).uid !== process.getuid?.()) throw new Error('Restored payload ownership or private permissions changed');
  }
  const dumpEntry = manifest.entries.find(entry => entry.path === 'postgres.dump')!;
  const dumpPath = join(input.staged, 'postgres.dump'); await canonical(dumpPath, false);
  const dump = await open(dumpPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await dump.stat();
    if (before.size !== dumpEntry.size || before.uid !== process.getuid?.() || (before.mode & 0o077) !== 0) throw new Error('Staged database dump changed or is no longer private');
    const hash = createHash('sha256'); let bytes = 0;
    for await (const chunk of dump.createReadStream({ autoClose: false })) {
      input.limits.signal?.throwIfAborted();
      if (Date.now() >= input.limits.deadline || (bytes += (chunk as Buffer).length) > dumpEntry.size) throw new Error('Staged database dump inspection exceeded its bound');
      hash.update(chunk);
    }
    const after = await dump.stat();
    if (hash.digest('hex') !== dumpEntry.sha256 || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('Staged database dump differs from the trusted archive');
  } finally { await dump.close(); }
  return { stagedIdentity: `${info.dev}:${info.ino}`, inventoryDigest: activationDigest(actual) };
}
