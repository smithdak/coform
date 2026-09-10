import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export class EngineeringStorageError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'EngineeringStorageError'; }
}
export function requireStorage(value: unknown, code: string, message: string): asserts value {
  if (!value) throw new EngineeringStorageError(code, message);
}
export const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
export async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}
/** The root belongs solely to the supervisor OS identity, never to an untrusted runtime process. */
export async function privateDirectory(path: string, create = true): Promise<void> {
  requireStorage(isAbsolute(path) && resolve(path) === path, 'UNSAFE_STORAGE', 'Engineering storage requires a canonical absolute root');
  // Inspect ancestors from / down before creating anything: an immediate real parent may itself lie behind a symlink.
  const parents: string[] = []; let parent = dirname(path);
  while (true) { parents.unshift(parent); if (dirname(parent) === parent) break; parent = dirname(parent); }
  for (const ancestorPath of parents) {
    try {
      const ancestor = await lstat(ancestorPath);
      requireStorage(ancestor.isDirectory() && !ancestor.isSymbolicLink(), 'UNSAFE_STORAGE', 'Engineering storage cannot traverse symbolic links');
    } catch (error) {
      if (!isMissing(error) || !create) throw error;
      await mkdir(ancestorPath, { mode: 0o700 }); await syncDirectory(dirname(ancestorPath));
    }
  }
  if (create) {
    try { await mkdir(path, { mode: 0o700 }); await syncDirectory(dirname(path)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const info = await lstat(path);
  requireStorage(info.isDirectory() && !info.isSymbolicLink() && (info.mode & 0o077) === 0 && info.uid === process.getuid?.(),
    'UNSAFE_STORAGE', 'Engineering storage must be a private supervisor-owned directory');
}
export async function readPrivate(path: string, limit = 40_000_000): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    requireStorage(info.isFile() && info.nlink === 1 && info.uid === process.getuid?.() && (info.mode & 0o077) === 0 && info.size <= limit,
      'UNSAFE_STORAGE', 'Engineering storage contains a linked, exposed, or oversized file');
    const bytes = await handle.readFile();
    requireStorage(bytes.byteLength <= limit, 'STORAGE_LIMIT', 'Engineering storage exceeded the read bound');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally { await handle.close(); }
}
export async function writePrivate(path: string, body: string): Promise<void> {
  const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(body); await handle.sync(); } finally { await handle.close(); }
  await syncDirectory(dirname(path));
}
export async function atomicPrivateJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.pending-${randomUUID()}`;
  try { await writePrivate(temporary, JSON.stringify(value)); await rename(temporary, path); await syncDirectory(dirname(path)); }
  finally { await rm(temporary, { force: true }); }
}
/** Includes abandoned generations and interrupted journal files; a crash cannot refill storage capacity. */
export async function storageBytes(path: string): Promise<number> {
  let bytes = 0; let entries = 0;
  async function walk(directory: string): Promise<void> {
    await privateDirectory(directory, false);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      requireStorage(++entries <= 40_000, 'STORAGE_LIMIT', 'Engineering storage contains too many entries');
      const target = join(directory, entry.name);
      if (entry.isDirectory()) await walk(target);
      else {
        const info = await lstat(target);
        requireStorage(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.uid === process.getuid?.() && (info.mode & 0o077) === 0,
          'UNSAFE_STORAGE', 'Engineering storage contains an unsupported filesystem entry');
        bytes += info.size;
        requireStorage(bytes <= 64_000_000, 'STORAGE_LIMIT', 'The engineering workspace storage allowance is exhausted');
      }
    }
  }
  await walk(path); return bytes;
}
