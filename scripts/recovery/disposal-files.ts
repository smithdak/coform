import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { readPrivateRecoveryRecord, recoverInterruptedRecoveryPublication, writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { syncDirectory } from '../../packages/delivery/src/shared.js';
import { canonical } from './archive.js';
import type { ActivationLimits } from './activation-state.js';
import { activationDigest } from './activation-state.js';
import { physicalIdentity, privateDisposalDirectory, type DisposalPlan } from './disposal-plan.js';
import { disposalBounded, disposalEnsure, inside } from './disposal-state.js';

const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
async function optionalStat(path: string) { try { return await lstat(path); } catch (error) { if (missing(error)) return undefined; throw error; } }
export type DisposalFilePhase = 'quarantined-root' | 'removed-file' | 'removed-root';

async function unchangedFile(path: string, entry: DisposalPlan['sourceInventory'][number], identity: string, limits: ActivationLimits): Promise<void> {
  disposalBounded(limits); await canonical(path, false); const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat(); disposalEnsure(physicalIdentity(before) === identity && before.size === entry.size && before.nlink === 1 && (before.mode & 0o777) === entry.mode, 'A removal target file was replaced or changed');
    const hash = createHash('sha256'); let bytes = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) { disposalBounded(limits); bytes += (chunk as Buffer).length; disposalEnsure(bytes <= entry.size, 'A removal target grew during inspection'); hash.update(chunk); }
    const after = await handle.stat(); disposalEnsure(bytes === entry.size && hash.digest('hex') === entry.sha256 && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'A removal target file changed during inspection');
  } finally { await handle.close(); }
}

/** Inspect every remaining entry against its original inode and bytes. Missing
 * entries are permitted only after this exact root has durable removal intent. */
export async function assertDisposalRoot(plan: DisposalPlan, target: DisposalPlan['targets'][number], actual: string, limits: ActivationLimits, partial: boolean): Promise<string[]> {
  disposalBounded(limits); const expected = new Map(plan.sourceInventory.filter(entry => inside(`roots/${target.id}`, entry.path)).map(entry => [relative(`roots/${target.id}`, entry.path), entry]));
  const identities = new Map(plan.entryIdentities.map(entry => [entry.path, entry.identity])); const seen = new Set<string>();
  async function walk(path: string): Promise<void> {
    disposalBounded(limits); await canonical(path); const key = relative(actual, path), entry = expected.get(key); disposalEnsure(entry, 'Unrecorded state appeared inside a removal target');
    const stat = await lstat(path); disposalEnsure(physicalIdentity(stat) === identities.get(entry.path) && (stat.mode & 0o777) === entry.mode && stat.isDirectory() === (entry.type === 'directory'), 'A removal target entry was replaced or changed permissions'); seen.add(key);
    if (entry.type === 'file') await unchangedFile(path, entry, identities.get(entry.path)!, limits);
    else for (const name of (await readdir(path)).sort()) await walk(join(path, name));
  }
  await walk(actual); if (!partial) disposalEnsure(seen.size === expected.size, 'A source entry disappeared before its reviewed removal');
  return [...seen].sort((left, right) => right.split('/').length - left.split('/').length || right.localeCompare(left));
}

export async function removeDisposalRoot(plan: DisposalPlan, target: DisposalPlan['targets'][number], limits: ActivationLimits, afterPhase?: (phase: DisposalFilePhase, id: string) => Promise<void>): Promise<void> {
  disposalEnsure(target.disposition === 'remove-operational-copy', 'Delivered targets and permanent effect authority cannot be removed');
  const digest = activationDigest(plan), payload = { version: 1, planDigest: digest, id: target.id, path: target.path, quarantine: target.quarantine, identity: target.identity };
  const record = (phase: string) => join(plan.request.directory, `root-${target.id}-${phase}.json`);
  const read = async (phase: string) => { const path = record(phase); await recoverInterruptedRecoveryPublication(path); const bytes = await readPrivateRecoveryRecord(path); if (!bytes) return false; disposalEnsure(bytes.toString('utf8') === JSON.stringify(payload) + '\n', 'Removal phase belongs to another immutable target'); return true; };
  const write = (phase: string) => writeImmutableRecoveryRecord(record(phase), payload);
  const parent = await privateDisposalDirectory(dirname(target.path)); disposalEnsure(physicalIdentity(parent) === target.parentIdentity, 'Removal target parent identity changed');
  let source = await optionalStat(target.path), quarantined = await optionalStat(target.quarantine);
  if (await read('removed')) { disposalEnsure(!source && !quarantined, 'A removed source path was recreated; this plan cannot remove its replacement'); return; }
  const intended = await read('quarantine-intent');
  if (!intended) {
    disposalEnsure(source && physicalIdentity(source) === target.identity && !quarantined, 'Original removal target is absent or replaced before quarantine');
    await assertDisposalRoot(plan, target, target.path, limits, false); await write('quarantine-intent');
  }
  source = await optionalStat(target.path); quarantined = await optionalStat(target.quarantine);
  if (!quarantined) {
    if (await read('removal-intent')) { disposalEnsure(!source, 'A source path was recreated during interrupted removal'); await write('removed'); return; }
    disposalEnsure(source && physicalIdentity(source) === target.identity, 'Original source was replaced after quarantine intent');
    await assertDisposalRoot(plan, target, target.path, limits, false); disposalBounded(limits);
    await rename(target.path, target.quarantine); await syncDirectory(dirname(target.path));
  } else disposalEnsure(!source && physicalIdentity(quarantined) === target.identity, 'Quarantine or original source path was replaced; refusing to adopt it');
  await write('quarantined'); await afterPhase?.('quarantined-root', target.id);
  const removing = await read('removal-intent'); const remaining = await assertDisposalRoot(plan, target, target.quarantine, limits, removing);
  await write('removal-intent');
  const expected = new Map(plan.sourceInventory.map(entry => [entry.path, entry])); const identities = new Map(plan.entryIdentities.map(entry => [entry.path, entry.identity]));
  for (const key of remaining) {
    disposalBounded(limits); const path = join(target.quarantine, key), id = key ? `roots/${target.id}/${key}` : `roots/${target.id}`, entry = expected.get(id)!;
    await canonical(path); const stat = await lstat(path); disposalEnsure(physicalIdentity(stat) === identities.get(id), 'A quarantined entry was replaced during removal');
    if (entry.type === 'file') { await unchangedFile(path, entry, identities.get(id)!, limits); await unlink(path); }
    else await rmdir(path); // Never recursive removal: unexpected entries cause refusal.
    await syncDirectory(dirname(path)); await afterPhase?.('removed-file', target.id);
  }
  disposalEnsure(!await optionalStat(target.path) && !await optionalStat(target.quarantine), 'Removal did not finish on the original target');
  await write('removed'); await afterPhase?.('removed-root', target.id);
}
