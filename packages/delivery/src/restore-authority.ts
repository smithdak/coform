import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { link, lstat, open, readdir, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { digest, requireCondition, syncDirectory } from './shared.js';

export const GitPhysicalLocationSchema = z.strictObject({
  rootPath: z.string().min(1), rootIdentity: z.string().min(1), gitDirectory: z.string().min(1), gitIdentity: z.string().min(1),
  configuredRef: z.string().min(1), integrationRef: z.string().min(1), effectLockPath: z.string().min(1), effectLockIdentity: z.string().min(1),
});
export type GitPhysicalLocation = z.infer<typeof GitPhysicalLocationSchema>;
const physicalStaging = z.strictObject({ rootPath: z.string().min(1), rootIdentity: z.string().min(1) });
const identity = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('git'), location: GitPhysicalLocationSchema }),
  z.strictObject({ kind: z.literal('staging'), location: physicalStaging }),
]);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const bindingPayload = z.strictObject({
  format: z.literal('coform-restore-binding@1'), archiveDigest: hash, scopeDigest: hash, targetId: z.string().min(1).max(128), revision: z.number().int().positive(),
  source: identity, target: identity,
  sourceFence: z.strictObject({ path: z.string().min(1), sha256: hash }),
  activationRecord: z.strictObject({ path: z.string().min(1), sha256: hash }),
  operations: z.array(z.strictObject({ operationId: z.string().min(1).max(128), intentFingerprint: hash })).max(100_000),
  authorizedAt: z.string().datetime(), operatorUid: z.number().int().nonnegative(),
});
export const RestoreBindingAuthoritySchema = bindingPayload.extend({ fingerprint: hash });
export type RestoreBindingAuthority = z.infer<typeof RestoreBindingAuthoritySchema>;
const fencePayload = z.strictObject({ format: z.literal('coform-retired-target@1'), archiveDigest: hash, source: identity, targetId: z.string().min(1), scopeDigest: hash, retiredAt: z.string().datetime(), operatorUid: z.number().int().nonnegative() });
export const RetiredTargetSchema = fencePayload.extend({ fingerprint: hash });
export type RetiredTarget = z.infer<typeof RetiredTargetSchema>;

export const gitRetirementPath = (effectLockPath: string): string => `${effectLockPath}.retired.json`;
export const gitRestoreAuthorityPath = (effectLockPath: string): string => `${effectLockPath}.restore-authority.json`;
export const stagingRetirementPath = (rootPath: string): string => join(rootPath, '.coform-retired.json');
export const stagingRestoreAuthorityPath = (rootPath: string): string => join(rootPath, '.coform-restore-authority.json');

async function safeAncestors(path: string) {
  requireCondition(isAbsolute(path) && resolve(path) === path, 'UNSAFE_RECOVERY_AUTHORITY', 'Recovery authority requires a canonical absolute path');
  let current = '/';
  for (const segment of dirname(path).slice(1).split('/').filter(Boolean)) {
    current = join(current, segment); const info = await lstat(current);
    requireCondition(info.isDirectory() && !info.isSymbolicLink(), 'UNSAFE_RECOVERY_AUTHORITY', 'Recovery authority cannot traverse links');
  }
  requireCondition(await realpath(dirname(path)) === dirname(path), 'UNSAFE_RECOVERY_AUTHORITY', 'Recovery authority ancestry changed');
  const parent = await lstat(dirname(path));
  requireCondition(parent.uid === process.getuid?.() && (parent.mode & 0o022) === 0, 'UNSAFE_RECOVERY_AUTHORITY', 'Recovery authority requires an operator-owned non-writable parent');
}
export async function readPrivateRecoveryRecord(path: string): Promise<Buffer | undefined> {
  await safeAncestors(path);
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  try {
    const info = await handle.stat();
    requireCondition(info.isFile() && info.nlink === 1 && info.uid === process.getuid?.() && (info.mode & 0o077) === 0 && info.size <= 16_000_000, 'UNSAFE_RECOVERY_AUTHORITY', 'Recovery authority must be a bounded private operator-owned regular file');
    return await handle.readFile();
  } finally { await handle.close(); }
}
/** Reserved temporary names are the only aliases an interrupted atomic publication can leave. */
export function isRecoveryPublicationTemporary(path: string, finalPath: string): boolean {
  return path.startsWith(`${finalPath}.pending-`) && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(path.slice(`${finalPath}.pending-`.length));
}
async function cleanPublicationTemporaries(path: string, published: boolean) {
  let finalInfo;
  try { finalInfo = await lstat(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  for (const name of await readdir(dirname(path))) {
    if (!name.startsWith(`${basename(path)}.pending-`)) continue;
    const temporary = join(dirname(path), name); if (!isRecoveryPublicationTemporary(temporary, path)) continue;
    let info;
    try { info = await lstat(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    requireCondition(info.isFile() && !info.isSymbolicLink() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0, 'UNSAFE_RECOVERY_AUTHORITY', 'An interrupted recovery publication has unsafe metadata');
    // Before reading the immutable winner, remove only its known temporary aliases.
    // Once a full winner is durable, losing/orphaned temporary files cannot authorize anything.
    if (published || (finalInfo && info.dev === finalInfo.dev && info.ino === finalInfo.ino)) {
      try { await unlink(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
  }
  await syncDirectory(dirname(path));
}
export async function recoverInterruptedRecoveryPublication(path: string): Promise<void> {
  await safeAncestors(path); await cleanPublicationTemporaries(path, false);
}
export async function writeImmutableRecoveryRecord(path: string, value: unknown, faults: { afterTemporaryOpen?: () => Promise<void>; afterTemporarySync?: () => Promise<void>; afterPublish?: () => Promise<void> } = {}): Promise<string> {
  await safeAncestors(path);
  const bytes = Buffer.from(JSON.stringify(value) + '\n');
  await cleanPublicationTemporaries(path, false);
  const prior = await readPrivateRecoveryRecord(path);
  if (prior) { requireCondition(prior.equals(bytes), 'IMMUTABLE_RECOVERY_AUTHORITY', 'An existing recovery decision cannot be replaced'); await cleanPublicationTemporaries(path, true); return digest(bytes); }
  const temporary = `${path}.pending-${randomUUID()}`;
  try {
    const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await faults.afterTemporaryOpen?.(); await handle.writeFile(bytes); await handle.sync(); await faults.afterTemporarySync?.(); } finally { await handle.close(); }
    // link(2) atomically installs complete bytes without replacing any existing winner.
    try { await link(temporary, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      await cleanPublicationTemporaries(path, false);
      const existing = await readPrivateRecoveryRecord(path);
      requireCondition(existing?.equals(bytes), 'IMMUTABLE_RECOVERY_AUTHORITY', 'A concurrent recovery decision differs from this immutable record');
    }
    await syncDirectory(dirname(path)); await faults.afterPublish?.();
    await cleanPublicationTemporaries(path, true);
    return digest(bytes);
  } finally {
    try { await unlink(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
export function createRetiredTarget(input: z.input<typeof fencePayload>): RetiredTarget { const payload = fencePayload.parse(input); return { ...payload, fingerprint: digest(JSON.stringify(payload)) }; }
export function createRestoreBindingAuthority(input: z.input<typeof bindingPayload>): RestoreBindingAuthority {
  const payload = bindingPayload.parse(input);
  requireCondition(payload.source.kind === payload.target.kind && JSON.stringify(payload.source) !== JSON.stringify(payload.target), 'INVALID_RECOVERY_AUTHORITY', 'A restore binding must name distinct source and target physical identities');
  requireCondition(new Set(payload.operations.map(operation => operation.operationId)).size === payload.operations.length, 'INVALID_RECOVERY_AUTHORITY', 'Recovery operation identities must be unique');
  return { ...payload, fingerprint: digest(JSON.stringify(payload)) };
}
export async function assertTargetNotRetired(path: string): Promise<void> {
  try { await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  requireCondition(false, 'INSTALLATION_RETIRED', 'This physical target was retired for restore and cannot execute or reconcile work');
}
export async function readRestoreAuthority(path: string): Promise<RestoreBindingAuthority | undefined> {
  const bytes = await readPrivateRecoveryRecord(path); if (!bytes) return undefined;
  const parsed = RestoreBindingAuthoritySchema.parse(JSON.parse(bytes.toString('utf8')));
  const { fingerprint, ...payload } = parsed;
  requireCondition(digest(JSON.stringify(bindingPayload.parse(payload))) === fingerprint && parsed.operatorUid === process.getuid?.(), 'INVALID_RECOVERY_AUTHORITY', 'The operator restore binding was altered');
  const activation = await readPrivateRecoveryRecord(parsed.activationRecord.path);
  requireCondition(activation && digest(activation) === parsed.activationRecord.sha256, 'RESTORE_NOT_COMMITTED', 'The offline target cutover has not committed; leave every service stopped and resume its immutable plan');
  const sourceBytes = await readPrivateRecoveryRecord(parsed.sourceFence.path);
  requireCondition(sourceBytes && digest(sourceBytes) === parsed.sourceFence.sha256, 'SOURCE_NOT_FENCED', 'The original installation retirement evidence is missing or changed');
  const source = RetiredTargetSchema.parse(JSON.parse(sourceBytes.toString('utf8'))); const { fingerprint: sourceFingerprint, ...sourcePayload } = source;
  requireCondition(digest(JSON.stringify(fencePayload.parse(sourcePayload))) === sourceFingerprint && source.archiveDigest === parsed.archiveDigest && source.targetId === parsed.targetId && source.scopeDigest === parsed.scopeDigest && source.operatorUid === parsed.operatorUid && JSON.stringify(source.source) === JSON.stringify(parsed.source), 'SOURCE_NOT_FENCED', 'The original installation retirement evidence does not authorize this restore');
  const expectedFence = source.source.kind === 'git' ? gitRetirementPath(source.source.location.effectLockPath) : stagingRetirementPath(source.source.location.rootPath);
  requireCondition(parsed.sourceFence.path === expectedFence, 'SOURCE_NOT_FENCED', 'Retirement evidence must remain at the original physical target');
  return parsed;
}
/** An archive staged by the recovery tool cannot use legacy compatibility to evade cutover. */
export async function assertNoUnactivatedRestore(rootPath: string, hasAuthority: boolean): Promise<void> {
  if (hasAuthority) return;
  let current = rootPath;
  while (true) {
    try { await lstat(join(current, 'RESTORE-NOT-ACTIVATED.json')); requireCondition(false, 'RESTORE_NOT_COMMITTED', 'A staged restore requires committed operator authority before target access'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (current === dirname(current)) break; current = dirname(current);
  }
}
export async function assertRestoredGitLocation(input: { current: GitPhysicalLocation; original: GitPhysicalLocation; scopeDigest: string; repositoryId: string; revision: number; operationId: string; intentFingerprint: string }): Promise<void> {
  const authority = await readRestoreAuthority(gitRestoreAuthorityPath(input.current.effectLockPath));
  requireCondition(authority && authority.source.kind === 'git' && authority.target.kind === 'git' && authority.targetId === input.repositoryId && authority.scopeDigest === input.scopeDigest && authority.revision === input.revision && JSON.stringify(authority.source.location) === JSON.stringify(input.original) && JSON.stringify(authority.target.location) === JSON.stringify(input.current) && authority.operations.some(operation => operation.operationId === input.operationId && operation.intentFingerprint === input.intentFingerprint), 'STALE_CONFIGURATION', 'The original Git identity requires an exact operator-authorized restore binding');
}

export async function stagingPhysicalLocation(rootPath: string): Promise<z.infer<typeof physicalStaging>> {
  await safeAncestors(join(rootPath, '.coform-identity'));
  const info = await lstat(rootPath);
  requireCondition(info.isDirectory() && !info.isSymbolicLink(), 'UNSAFE_RECOVERY_AUTHORITY', 'Staging target must be a real operator-owned directory');
  return { rootPath, rootIdentity: `${info.dev}:${info.ino}` };
}
export async function assertRestoredStagingLocation(input: { rootPath: string; original?: z.infer<typeof physicalStaging>; scopeDigest: string; environmentId: string; revision: number; operationId: string; intentFingerprint: string }): Promise<void> {
  await assertTargetNotRetired(stagingRetirementPath(input.rootPath));
  const current = await stagingPhysicalLocation(input.rootPath);
  const authority = await readRestoreAuthority(stagingRestoreAuthorityPath(input.rootPath));
  await assertNoUnactivatedRestore(input.rootPath, Boolean(authority));
  if (input.original && JSON.stringify(current) === JSON.stringify(input.original)) return;
  if (!authority && (!input.original || JSON.stringify(current) === JSON.stringify(input.original))) return;
  requireCondition(authority && authority.source.kind === 'staging' && authority.target.kind === 'staging' && authority.targetId === input.environmentId && authority.scopeDigest === input.scopeDigest && authority.revision === input.revision && (!input.original || JSON.stringify(authority.source.location) === JSON.stringify(input.original)) && JSON.stringify(authority.target.location) === JSON.stringify(current) && authority.operations.some(operation => operation.operationId === input.operationId && operation.intentFingerprint === input.intentFingerprint), 'STALE_CONFIGURATION', 'The original staging target requires an exact operator-authorized restore binding');
}
