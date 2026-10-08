import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fail } from './types.js';

export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const uid = () => process.getuid?.() ?? fail('SUBSCRIPTION_LINUX_REQUIRED');
export async function privateDirectory(path: string, create = false): Promise<void> {
  if (process.platform !== 'linux' || !isAbsolute(path) || resolve(path) !== path) fail('SUBSCRIPTION_PRIVATE_PATH_REQUIRED');
  const parent = dirname(path);
  if (create) {
    if (await realpath(parent) !== parent) fail('SUBSCRIPTION_SYMLINK_REFUSED');
    await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  }
  let current = parse(path).root;
  for (const piece of path.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, piece);
    const stat = await lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('SUBSCRIPTION_SYMLINK_REFUSED');
    if (current === path) {
      if (stat.uid !== uid() || (stat.mode & 0o777) !== 0o700) fail('SUBSCRIPTION_PRIVATE_DIRECTORY_REQUIRED');
    } else if ((stat.mode & 0o022) !== 0 && !(stat.uid === 0 && (stat.mode & 0o1000))) fail('SUBSCRIPTION_UNSAFE_PARENT');
  }
}
export async function readPrivate(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== uid() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1 || stat.size > 256_000) fail('SUBSCRIPTION_PRIVATE_FILE_REQUIRED');
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (bytes.length !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) fail('SUBSCRIPTION_FILE_CHANGED');
    return bytes.toString('utf8');
  } finally { await handle.close(); }
}
export async function atomicPrivate(path: string, value: unknown, check: () => void = () => undefined): Promise<void> {
  await privateDirectory(dirname(path));
  const temp = join(dirname(path), `.write-${hash(path)}-${randomUUID()}`);
  const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try { await handle.writeFile(`${JSON.stringify(value)}\n`); await handle.sync(); } finally { await handle.close(); }
    check();
    try { await readPrivate(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    check(); await rename(temp, path);
    const parent = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await parent.sync(); } finally { await parent.close(); }
    check();
  } finally { await unlink(temp).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; }); }
}

/** Kernel lock, including across independent runner/CLI processes. Never delete a lock inode. */
export async function withStoreLock<T>(directory: string, key: string, signal: AbortSignal | undefined,
  action: (check: () => void, signal: AbortSignal) => Promise<T>, createDirectory = true, mode: 'exclusive' | 'shared' = 'exclusive'): Promise<T> {
  await privateDirectory(directory, createDirectory);
  signal?.throwIfAborted();
  const root = await lstat(directory);
  const lockPath = join(directory, `${hash(key)}.lock`);
  const fd = await open(lockPath, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  const stat = await fd.stat();
  if (!stat.isFile() || stat.uid !== uid() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1) { await fd.close(); fail('SUBSCRIPTION_PRIVATE_LOCK_REQUIRED'); }
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal, AbortSignal.timeout(30_000)]) : AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
  const child = spawn('/usr/bin/flock', [`--${mode}`, '--timeout', '10', '/proc/self/fd/3', process.execPath, '-e', "process.stdout.write('locked\\n');process.stdin.resume()"], {
    stdio: ['pipe', 'pipe', 'pipe', fd.fd], env: { PATH: '/usr/bin:/bin', LANG: 'C' },
  });
  child.stdin!.on('error', () => undefined); child.stderr!.resume();
  let alive = true;
  child.once('exit', () => { alive = false; controller.abort(); });
  const closed = new Promise<void>((done) => child.once('close', () => { alive = false; controller.abort(); done(); }));
  const check = () => { combined.throwIfAborted(); if (!alive) fail('SUBSCRIPTION_LOCK_LOST'); };
  try {
    await new Promise<void>((done, reject) => {
      let text = '';
      const abort = () => reject(new Error('SUBSCRIPTION_LOCK_UNAVAILABLE'));
      combined.addEventListener('abort', abort, { once: true });
      child.once('error', abort); child.once('exit', abort);
      child.stdout!.on('data', (chunk: Buffer) => { text += chunk.toString(); if (text === 'locked\n') { combined.removeEventListener('abort', abort); done(); } else if (text.length > 32) abort(); });
    });
    check();
    const currentRoot = await lstat(directory); const currentLock = await lstat(lockPath);
    if (currentRoot.ino !== root.ino || currentRoot.dev !== root.dev || currentLock.ino !== stat.ino || currentLock.dev !== stat.dev) fail('SUBSCRIPTION_STORE_CHANGED');
    const result = await action(check, combined); check();
    const finalRoot = await lstat(directory); const finalLock = await lstat(lockPath);
    if (finalRoot.ino !== root.ino || finalRoot.dev !== root.dev || finalLock.ino !== stat.ino || finalLock.dev !== stat.dev) fail('SUBSCRIPTION_STORE_CHANGED');
    return result;
  } finally {
    child.stdin!.end(); child.kill('SIGTERM');
    await Promise.race([closed, new Promise<void>((done) => setTimeout(() => { child.kill('SIGKILL'); done(); }, 1000).unref())]);
    await fd.close();
  }
}

export const AUTHORITY_LOCK = 'store-authority';
export async function assertStoreAvailable(directory: string): Promise<void> {
  for (const name of ['retirement-intent.json', 'retired.json']) {
    try { await readPrivate(join(directory, name)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    fail('SUBSCRIPTION_STORE_RETIRED');
  }
}
export async function withStoreAuthority<T>(directory: string, signal: AbortSignal | undefined,
  action: (check: () => void, signal: AbortSignal) => Promise<T>, createDirectory = false): Promise<T> {
  return withStoreLock(directory, AUTHORITY_LOCK, signal, async (check, lockedSignal) => {
    await assertStoreAvailable(directory); check();
    return action(check, lockedSignal);
  }, createDirectory, 'shared');
}
