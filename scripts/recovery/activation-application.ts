import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { canonical } from './archive.js';
import { activationDigest, type ActivationLimits } from './activation-state.js';

export const ApplicationEvidenceSchema = z.strictObject({
  directory: z.string(), directoryIdentity: z.string(), revision: z.string().regex(/^[a-f0-9]{40,64}$/),
  sourceInventoryDigest: z.string().regex(/^[a-f0-9]{64}$/), sourceFiles: z.number().int().positive(), sourceBytes: z.number().int().nonnegative(),
  lockfileDigest: z.string().regex(/^[a-f0-9]{64}$/), dependencyVerification: z.literal('lockfile-only'),
  runtime: z.strictObject({ path: z.string(), identity: z.string(), version: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().positive() }),
  webDistDirectory: z.string(), webDirectoryIdentity: z.string(), webInventoryDigest: z.string().regex(/^[a-f0-9]{64}$/), webFiles: z.number().int().positive(), webBytes: z.number().int().nonnegative(),
});
export type ApplicationEvidence = z.infer<typeof ApplicationEvidenceSchema>;

/** Pin actual checkout bytes against committed blobs, independently of Git index
 * stat caches/assume-unchanged/skip-worktree flags. The installed dependency tree
 * remains an explicit operator trust boundary; a lockfile is not its attestation. */
export async function inspectRecoveryApplication(input: { directory: string; webDistDirectory: string; limits: ActivationLimits }): Promise<ApplicationEvidence> {
  const bounded = () => { input.limits.signal?.throwIfAborted(); if (Date.now() >= input.limits.deadline) throw new Error('Application verification deadline expired'); };
  bounded(); await canonical(input.directory, true); await canonical(input.webDistDirectory, true); await canonical(join(input.webDistDirectory, 'index.html'), false);
  const owner = async (path: string, system = false) => {
    await canonical(path); const info = await lstat(path);
    if ((info.uid !== process.getuid?.() && !(system && info.uid === 0)) || (info.mode & 0o022) !== 0) throw new Error('Recovery application files must be operator-owned and not writable by others');
    return info;
  };
  const application = await owner(input.directory), web = await owner(input.webDistDirectory);
  const execute = promisify(execFile);
  const git = async (...args: string[]) => {
    bounded(); return (await execute('git', ['--no-replace-objects', '-C', input.directory, ...args], { timeout: Math.min(10_000, Math.max(1, input.limits.deadline - Date.now())), maxBuffer: 4_000_000, ...(input.limits.signal ? { signal: input.limits.signal } : {}), env: { PATH: process.env['PATH'], LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout;
  };
  if ((await git('rev-parse', '--show-toplevel')).trim() !== input.directory) throw new Error('Recovery requires the exact release checkout');
  const revision = (await git('rev-parse', 'HEAD')).trim();
  const objectFormat = (await git('rev-parse', '--show-object-format')).trim();
  if (!['sha1', 'sha256'].includes(objectFormat)) throw new Error('Unsupported Git object format');
  async function snapshot(path: string, maximum: number, system = false) {
    bounded(); const info = await owner(path, system);
    if (!info.isFile() || info.size > maximum) throw new Error('Recovery application file exceeds its supported byte bound or changed type');
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const hash = createHash('sha256'), blob = createHash(objectFormat).update(`blob ${info.size}\0`);
      const buffer = Buffer.alloc(Math.min(256 * 1024, Math.max(info.size, 1))); let offset = 0;
      for (;;) {
        bounded(); const chunk = await file.read(buffer, 0, buffer.length, offset); bounded(); if (!chunk.bytesRead) break;
        offset += chunk.bytesRead; if (offset > info.size) throw new Error('Recovery application changed during verification');
        hash.update(buffer.subarray(0, chunk.bytesRead)); blob.update(buffer.subarray(0, chunk.bytesRead));
      }
      const after = await file.stat(), named = await lstat(path);
      if ([after, named].some(value => value.dev !== info.dev || value.ino !== info.ino || value.mode !== info.mode || value.uid !== info.uid || value.size !== info.size || value.mtimeMs !== info.mtimeMs || value.ctimeMs !== info.ctimeMs) || offset !== info.size) throw new Error('Recovery application changed during verification');
      return { info, sha256: hash.digest('hex'), blob: blob.digest('hex') };
    } finally { await file.close(); }
  }
  const tracked = (await git('ls-tree', '-r', '-z', revision)).split('\0').filter(Boolean);
  if (!tracked.length || tracked.length > 10_000) throw new Error('Recovery release has an unsupported number of tracked files');
  const sourceEntries: { path: string; mode: number; size: number; sha256: string | null }[] = [];
  const directories = new Set<string>(); let sourceBytes = 0;
  for (const entry of tracked) {
    bounded(); const parsed = /^(100644|100755) blob ([a-f0-9]{40,64})\t(.+)$/s.exec(entry);
    if (!parsed || !parsed[3] || /[\x00-\x1f\\]/.test(parsed[3]) || parsed[3].split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Recovery release contains an unsupported tracked path, link or submodule');
    const path = join(input.directory, parsed[3]);
    for (let parent = dirname(path); parent !== input.directory && !directories.has(parent); parent = dirname(parent)) {
      const info = await owner(parent); if (!info.isDirectory()) throw new Error('Recovery source directory changed type');
      directories.add(parent); sourceEntries.push({ path: `${relative(input.directory, parent)}/`, mode: info.mode & 0o777, size: 0, sha256: null });
      if (directories.size > 10_000) throw new Error('Recovery release has too many source directories');
    }
    const actual = await snapshot(path, 100_000_000 - sourceBytes);
    if (actual.blob !== parsed[2] || Boolean(actual.info.mode & 0o111) !== (parsed[1] === '100755') || (parsed[1] === '100755' && !(actual.info.mode & 0o100))) throw new Error('Recovery tracked source differs from its reviewed Git release');
    sourceBytes += actual.info.size;
    sourceEntries.push({ path: parsed[3], mode: actual.info.mode & 0o777, size: actual.info.size, sha256: actual.sha256 });
  }
  const lockfileDigest = sourceEntries.find(entry => entry.path === 'pnpm-lock.yaml')?.sha256;
  if (!lockfileDigest || !sourceEntries.some(entry => entry.path === 'package.json')) throw new Error('Recovery release must track its package manifest and dependency lockfile');
  // tsx can resolve an extra .js beside a reviewed .ts import. Git's ignored-file
  // rules must not let generated or injected files shadow executable source.
  const sourcePaths = new Set(sourceEntries.filter(entry => entry.sha256 !== null).map(entry => entry.path));
  const executableRoots = new Set([...sourcePaths].flatMap(path => {
    const root = /^(apps\/[^/]+\/src|packages\/[^/]+\/src|scripts|src)\//.exec(path)?.[1];
    return root ? [root] : [];
  }));
  let inspected = 0;
  async function inspectSourceTree(path: string) {
    bounded(); if (++inspected > 20_000) throw new Error('Recovery executable source has too many entries');
    const info = await owner(path);
    if (info.isDirectory()) { for (const child of await readdir(path)) await inspectSourceTree(join(path, child)); }
    else if (!sourcePaths.has(relative(input.directory, path))) throw new Error('Recovery executable source contains an untracked file');
  }
  for (const root of executableRoots) await inspectSourceTree(join(input.directory, root));
  const entries: { path: string; type: 'file' | 'directory'; mode: number; size: number; sha256: string | null }[] = [];
  let bytes = 0, files = 0;
  async function walk(path: string) {
    bounded(); if (entries.length >= 10_000) throw new Error('Recovery web build has too many entries');
    const info = await owner(path); const name = relative(input.webDistDirectory, path) || '.';
    if (info.isDirectory()) {
      entries.push({ path: name, type: 'directory', mode: info.mode & 0o777, size: 0, sha256: null });
      for (const child of (await readdir(path)).sort()) await walk(join(path, child));
    } else {
      bytes += info.size; files++;
      if (bytes > 100_000_000) throw new Error('Recovery web build exceeds its supported byte bound');
      const actual = await snapshot(path, 100_000_000);
      entries.push({ path: name, type: 'file', mode: actual.info.mode & 0o777, size: actual.info.size, sha256: actual.sha256 });
    }
  }
  await walk(input.webDistDirectory);
  const runtimePath = await realpath(process.execPath), runtime = await snapshot(runtimePath, 256_000_000, true);
  bounded(); if ((await git('rev-parse', 'HEAD')).trim() !== revision) throw new Error('Recovery release changed during verification');
  return ApplicationEvidenceSchema.parse({ directory: input.directory, directoryIdentity: `${application.dev}:${application.ino}`, revision,
    sourceInventoryDigest: activationDigest(sourceEntries.sort((a, b) => a.path.localeCompare(b.path))), sourceFiles: tracked.length, sourceBytes,
    lockfileDigest, dependencyVerification: 'lockfile-only', runtime: { path: runtimePath, identity: `${runtime.info.dev}:${runtime.info.ino}`, version: process.versions.node, sha256: runtime.sha256, bytes: runtime.info.size },
    webDistDirectory: input.webDistDirectory, webDirectoryIdentity: `${web.dev}:${web.ino}`, webInventoryDigest: activationDigest(entries), webFiles: files, webBytes: bytes });
}
