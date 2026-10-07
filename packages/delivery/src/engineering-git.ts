import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import type { RepositoryBinding, BuiltFile } from './contracts.js';
import { DeliveryError, digest, durableMkdir, manifest, requireCondition, safePath, scopeDigest, syncDirectory } from './shared.js';
import { assertNoUnactivatedRestore, assertTargetNotRetired, gitRestoreAuthorityPath, gitRetirementPath, readPrivateRecoveryRecord, readRestoreAuthority } from './restore-authority.js';

export type EngineeringGitBinding = RepositoryBinding & { effectLockPath?: string; executionDeadlineAt?: string; revision?: number };
export async function engineeringDirectory(path: string) {
  const absolute = resolve(path); let current = parse(absolute).root;
  for (const segment of absolute.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, segment);
    try { await mkdir(current, { mode: 0o700 }); await syncDirectory(dirname(current)); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error; }
    const info = await lstat(current);
    requireCondition(info.isDirectory() && !info.isSymbolicLink(), 'UNSAFE_PATH', 'Engineering storage cannot traverse symbolic links or non-directories');
  }
}
async function effectLock(binding: EngineeringGitBinding) {
  requireCondition(binding.effectLockPath && isAbsolute(binding.effectLockPath), 'INVALID_CONFIGURATION', 'Engineering plumbing requires a stable supervisor-owned effect lock');
  requireCondition(binding.effectLockPath !== resolve(binding.rootPath) && !binding.effectLockPath.startsWith(`${resolve(binding.rootPath)}/`), 'INVALID_CONFIGURATION', 'The supervisor effect lock must be outside the operator repository');
  await engineeringDirectory(dirname(binding.effectLockPath));
  const parent = await lstat(dirname(binding.effectLockPath));
  requireCondition(parent.uid === process.getuid?.() && (parent.mode & 0o077) === 0, 'UNSAFE_PATH', 'The effect lock requires a private supervisor-owned directory');
  const lock = await open(binding.effectLockPath, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try { const info = await lock.stat(); requireCondition(info.isFile() && info.nlink === 1 && info.uid === process.getuid?.() && (info.mode & 0o077) === 0, 'UNSAFE_PATH', 'The Git effect lock must be a private supervisor-owned regular file'); } finally { await lock.close(); }
  return binding.effectLockPath;
}
/** The independent timeout and inherited flock survive supervisor death, including an in-flight CAS. */
export async function engineeringGit(binding: EngineeringGitBinding, args: string[], input?: string, signal?: AbortSignal, identity?: Record<string, string>, deadlineAt?: number): Promise<string> {
  signal?.throwIfAborted();
  if (binding.executionDeadlineAt) {
    const executionDeadline = Date.parse(binding.executionDeadlineAt);
    requireCondition(Number.isFinite(executionDeadline) && executionDeadline > Date.now(), 'AUTHORITY_EXPIRED', 'The Git execution reservation expired');
    deadlineAt = Math.min(deadlineAt ?? Infinity, executionDeadline);
  }
  const lockPath = await effectLock(binding);
  await assertTargetNotRetired(gitRetirementPath(lockPath));
  const authorityPath = gitRestoreAuthorityPath(lockPath); const restored = await readRestoreAuthority(authorityPath);
  await assertNoUnactivatedRestore(binding.rootPath, Boolean(restored));
  let authorityDigest = '';
  if (restored) {
    requireCondition(restored.target.kind === 'git', 'INVALID_RECOVERY_AUTHORITY', 'The restored target requires Git authority');
    requireCondition(restored.targetId === binding.id && restored.scopeDigest === scopeDigest(binding.scope) && (binding.revision === undefined || restored.revision === binding.revision), 'STALE_CONFIGURATION', 'The restored Git target has a different registered identity');
    const target = restored.target.location;
    const root = await lstat(binding.rootPath), git = await lstat(target.gitDirectory), lock = await lstat(lockPath);
    requireCondition(target.rootPath === binding.rootPath && target.effectLockPath === lockPath && target.configuredRef === binding.ref && target.rootIdentity === `${root.dev}:${root.ino}` && target.gitIdentity === `${git.dev}:${git.ino}` && target.effectLockIdentity === `${lock.dev}:${lock.ino}`, 'STALE_CONFIGURATION', 'The restored Git target differs from its authorized physical binding');
    authorityDigest = digest((await readPrivateRecoveryRecord(authorityPath))!);
  }
  const options = { timeout: 12_000, maxBuffer: 5_100_000, encoding: 'buffer' as const, ...(signal ? { signal } : {}), env: {
    PATH: process.env['PATH'], LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', GIT_ATTR_NOSYSTEM: '1', ...identity,
  } };
  const output = await new Promise<Buffer>((resolveResult, reject) => {
    // This monitor is inside the inherited lock, so a queued command cannot start after its deadline.
    const monitor = "const{spawn}=require('node:child_process');const{readdirSync,readlinkSync,lstatSync,readFileSync}=require('node:fs');const{createHash}=require('node:crypto');const remaining=Number(process.argv[1])-Date.now();if(remaining<=0)process.exit(124);try{lstatSync(process.argv[3]);process.exit(126)}catch(e){if(e.code!=='ENOENT')process.exit(125)}if(process.argv[5]){try{for(const[p,h]of[[process.argv[4],process.argv[5]],[process.argv[6],process.argv[7]]]){const s=lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.mode&63||createHash('sha256').update(readFileSync(p)).digest('hex')!==h)process.exit(126)}}catch{process.exit(126)}}const lock=process.argv[2];const fd=readdirSync('/proc/self/fd').map(Number).find(fd=>{try{return fd>2&&readlinkSync('/proc/self/fd/'+fd)===lock}catch{return false}});if(fd===undefined)process.exit(125);const c=spawn('git',process.argv.slice(8),{stdio:['inherit','inherit','inherit',fd]});const timer=setTimeout(()=>c.kill('SIGKILL'),remaining);c.on('error',()=>{clearTimeout(timer);process.exit(125)});c.on('exit',(code,signal)=>{clearTimeout(timer);process.exit(signal?124:code??125)});";
    const child = execFile('timeout', ['--signal=KILL', '10s', 'flock', '--exclusive', '--timeout', '9', '--conflict-exit-code', '75', lockPath, process.execPath, '-e', monitor, String(Math.min(deadlineAt ?? Infinity, Date.now() + 10_000)), lockPath, gitRetirementPath(lockPath), authorityPath, authorityDigest, restored?.sourceFence.path ?? '', restored?.sourceFence.sha256 ?? '', '--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false', '-c', 'gc.auto=0', '-c', 'core.logAllRefUpdates=false', '-c', 'core.fsync=loose-object,reference', '-c', 'core.fsyncMethod=fsync', '-C', binding.rootPath, ...args], options, (error, stdout) => error ? reject(error) : resolveResult(stdout));
    child.stdin?.on('error', () => undefined); child.stdin?.end(input);
  });
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(output); }
  catch { throw new DeliveryError('UNSUPPORTED_BINARY', 'The engineering profile supports exact UTF-8 source objects only'); }
}
export async function gitRef(binding: EngineeringGitBinding, ref: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const oid = (await engineeringGit(binding, ['rev-parse', '--verify', '--quiet', ref], undefined, signal)).trim();
    requireCondition((await engineeringGit(binding, ['cat-file', '-t', oid], undefined, signal)).trim() === 'commit', 'UNSAFE_REPOSITORY', 'A tracked reference must name a commit object');
    return oid;
  } catch (error) { if (error instanceof Error && 'code' in error && error.code === 1) return null; throw error; }
}
export async function assertDirectRef(binding: EngineeringGitBinding, ref: string, signal?: AbortSignal) {
  let symbolic = false;
  try { await engineeringGit(binding, ['symbolic-ref', '-q', ref], undefined, signal); symbolic = true; }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 1)) throw error; }
  requireCondition(!symbolic, 'UNSAFE_REPOSITORY', 'Private candidate references must not be symbolic');
}
export async function readCommitFiles(binding: EngineeringGitBinding, commit: string, signal?: AbortSignal): Promise<{ files: BuiltFile[]; modes: Map<string, string> }> {
  const tree = (await engineeringGit(binding, ['ls-tree', '-rz', '--full-tree', commit], undefined, signal)).split('\0').filter(Boolean);
  requireCondition(tree.length > 0 && tree.length <= 256, 'INVALID_BUNDLE', 'Engineering trees require between 1 and 256 regular source files');
  const files: BuiltFile[] = []; const modes = new Map<string, string>(); let bytes = 0;
  for (const entry of tree) {
    const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/.exec(entry);
    requireCondition(match, 'UNSAFE_REPOSITORY', 'Links, submodules and nonregular Git source objects are unsupported');
    const path = safePath(match[3]!); const body = await engineeringGit(binding, ['cat-file', 'blob', match[2]!], undefined, signal);
    bytes += Buffer.byteLength(body); requireCondition(bytes <= 5_000_000, 'INVALID_BUNDLE', 'Engineering source exceeds the 5 MB bound');
    files.push({ path, body }); modes.set(path, match[1]!);
  }
  manifest(files); return { files, modes };
}
/** Operator-owned Git metadata only; a cooperative operator must not swap paths during a command. */
async function safeMetadataTree(path: string, count: { value: number }) {
  let info;
  try { info = await lstat(path); } catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return; throw error; }
  requireCondition(!info.isSymbolicLink() && (info.isDirectory() || (info.isFile() && info.nlink === 1)), 'UNSAFE_REPOSITORY', 'Git metadata cannot contain symbolic links or aliased files');
  requireCondition(++count.value <= 100_000, 'UNSAFE_REPOSITORY', 'The local Git metadata exceeds the supported inspection bound');
  if (info.isDirectory()) for (const name of await readdir(path)) await safeMetadataTree(join(path, name), count);
}
export async function physicalRepository(binding: EngineeringGitBinding, signal?: AbortSignal) {
  const rootPath = await realpath(binding.rootPath);
  requireCondition(rootPath === resolve(binding.rootPath), 'UNSAFE_REPOSITORY', 'Repository bindings must name a real path without symbolic aliases');
  const rawGit = (await engineeringGit(binding, ['rev-parse', '--git-common-dir'], undefined, signal)).trim();
  const configuredGit = isAbsolute(rawGit) ? rawGit : resolve(rootPath, rawGit);
  const gitDirectory = await realpath(configuredGit);
  requireCondition((gitDirectory === rootPath || gitDirectory === join(rootPath, '.git')) && gitDirectory === configuredGit && await realpath(join(gitDirectory, 'objects')) === join(gitDirectory, 'objects'), 'UNSAFE_REPOSITORY', 'Git metadata and objects cannot use symbolic directory aliases');
  const root = await lstat(rootPath); const git = await lstat(gitDirectory);
  requireCondition(root.isDirectory() && git.isDirectory() && !root.isSymbolicLink() && !git.isSymbolicLink(), 'UNSAFE_REPOSITORY', 'Repository storage must contain real directories');
  const count = { value: 0 };
  for (const namespace of ['objects', 'refs', 'logs', 'packed-refs']) await safeMetadataTree(join(gitDirectory, namespace), count);
  const integrationRef = binding.ref;
  requireCondition(/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(integrationRef) && !integrationRef.includes('..') && !integrationRef.endsWith('.lock'), 'UNSAFE_REPOSITORY', 'Engineering publication and integration require an explicit registered refs/heads branch, rather than symbolic HEAD');
  await assertDirectRef(binding, integrationRef, signal);
  const effectLockPath = await effectLock(binding); const lock = await lstat(effectLockPath);
  return { rootPath, rootIdentity: `${root.dev}:${root.ino}`, gitDirectory, gitIdentity: `${git.dev}:${git.ino}`, configuredRef: binding.ref, integrationRef, effectLockPath, effectLockIdentity: `${lock.dev}:${lock.ino}` };
}
export async function syncGitObjects(gitDirectory: string, objectIds: readonly string[]) {
  for (const oid of new Set(objectIds)) {
    const directory = join(gitDirectory, 'objects', oid.slice(0, 2));
    const path = join(directory, oid.slice(2));
    try { const handle = await open(path, 'r'); try { await handle.sync(); } finally { await handle.close(); } await syncDirectory(directory); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
  }
  await syncDirectory(join(gitDirectory, 'objects')); await syncDirectory(gitDirectory);
}
export async function syncGitReference(gitDirectory: string, ref: string) {
  // update-ref may create nested private namespaces. Flush all their parent entries.
  await durableMkdir(dirname(join(gitDirectory, ref)));
  await syncDirectory(gitDirectory);
}
