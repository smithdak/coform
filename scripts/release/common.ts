import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, readdir, realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export type Limits = { deadline: number; signal?: AbortSignal };
export function bounded(limits: Limits) {
  limits.signal?.throwIfAborted();
  if (Date.now() >= limits.deadline) throw new Error('Release operation deadline expired');
}
export const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export function digest(value: unknown): string {
  const ordered = (input: unknown): unknown => Array.isArray(input) ? input.map(ordered) : input && typeof input === 'object'
    ? Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, ordered(item)])) : input;
  return sha256(JSON.stringify(ordered(value)));
}
export async function canonical(path: string) {
  if (!isAbsolute(path) || resolve(path) !== path || await realpath(path) !== path) throw new Error('Release paths must be absolute and canonical without symbolic links');
  for (let part = path; ; part = dirname(part)) {
    if ((await lstat(part)).isSymbolicLink()) throw new Error('Release paths cannot contain symbolic links');
    if (dirname(part) === part) break;
  }
}
export async function privateDirectory(path: string) {
  await canonical(path); const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077)) throw new Error('Release directory must be private and owned by the operator');
}
export async function readRegular(path: string, maximum: number, limits: Limits): Promise<Buffer> {
  bounded(limits); await canonical(path); const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1 || before.size > maximum || before.uid !== process.getuid?.() || (before.mode & 0o022)) throw new Error('Release file must be a bounded operator-owned regular file, without links or other writers');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const bytes = await handle.readFile(); bounded(limits); const after = await handle.stat(), named = await lstat(path);
    if ([after, named].some(info => ['dev', 'ino', 'mode', 'uid', 'size', 'mtimeMs', 'ctimeMs'].some(key => info[key as keyof typeof info] !== before[key as keyof typeof before])) || bytes.length !== before.size) throw new Error('Release file changed while reading');
    return bytes;
  } finally { await handle.close(); }
}
/** No shell, inherited Git/Docker options, credentials, or remote Docker contexts. */
export async function command(executable: string, args: string[], limits: Limits, options: { input?: Buffer | string; maximum?: number; cwd?: string; env?: NodeJS.ProcessEnv; diagnostic?: (bytes: Buffer) => void } = {}): Promise<Buffer> {
  bounded(limits);
  return await new Promise<Buffer>((resolveResult, reject) => {
    const child = spawn(executable, args, { cwd: options.cwd, env: { PATH: process.env['PATH'], LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...options.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const output: Buffer[] = []; let diagnostic = Buffer.alloc(0); let count = 0, settled = false;
    const fail = (error: Error) => { if (settled) return; settled = true; child.kill('SIGKILL'); clearTimeout(timer); limits.signal?.removeEventListener('abort', abort); reject(error); };
    const abort = () => fail(new Error('Release operation cancelled'));
    const timer = setTimeout(() => fail(new Error('Release command deadline expired')), Math.max(1, limits.deadline - Date.now()));
    limits.signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => { count += chunk.length; if (count > (options.maximum ?? 4_000_000)) fail(new Error('Release command output exceeds its bound')); else output.push(chunk); });
    // Build output can contain registry URLs. Do not copy it into public receipts/errors.
    child.stderr.on('data', (chunk: Buffer) => { if (options.diagnostic) diagnostic = Buffer.concat([diagnostic, chunk]).subarray(-65_536); }); child.stdin.on('error', () => {});
    child.on('error', fail); child.on('close', code => {
      if (settled) return; settled = true; clearTimeout(timer); limits.signal?.removeEventListener('abort', abort);
      if (code !== 0) { options.diagnostic?.(diagnostic); reject(new Error(`Release command ${executable} failed with exit ${code ?? 'signal'}`)); } else resolveResult(Buffer.concat(output));
    });
    child.stdin.end(options.input); if (limits.signal?.aborted) abort();
  });
}
export async function syncTree(directory: string) {
  for (const name of await readdir(directory)) { const path = join(directory, name); if ((await lstat(path)).isDirectory()) await syncTree(path); }
  await syncDirectory(directory);
}
export async function syncDirectory(directory: string) {
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY); try { await handle.sync(); } finally { await handle.close(); }
}
export async function writePrivate(path: string, bytes: string | Buffer, executable = false) {
  const handle = await open(path, 'wx', executable ? 0o700 : 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
}
export async function writeReceipt(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writePrivate(temporary, `${JSON.stringify(value, null, 2)}\n`); await link(temporary, path); await rm(temporary); await syncDirectory(dirname(path)); }
  finally { await rm(temporary, { force: true }); }
}
