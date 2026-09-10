import { createHash, randomUUID } from 'node:crypto';
import { open, rename, rm, mkdir, lstat, readFile, readdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import type { Scope } from '@coform/contracts';
import type { BuiltFile, FileEntry } from './contracts.js';

export class DeliveryError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'DeliveryError'; }
}
export function requireCondition(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new DeliveryError(code, message);
}
export const digest = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
export const scopeDigest = (scope: Scope): string => digest(JSON.stringify([scope.organizationId, scope.workspaceId, scope.clientId, scope.clientSpaceId, scope.engagementId]));
export function assertScope(expected: Scope, actual: Scope): void {
  requireCondition(scopeDigest(expected) === scopeDigest(actual), 'SCOPE_MISMATCH', 'The delivery record belongs to another scope');
}
export function safePath(path: string): string {
  requireCondition(path.length <= 240 && /^[A-Za-z0-9._/-]+$/.test(path) && !path.startsWith('/') && path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..' && part !== '.git'), 'UNSAFE_PATH', 'A delivery path must be a plain relative file path');
  return path;
}
export function manifest(files: readonly BuiltFile[]): FileEntry[] {
  requireCondition(files.length > 0 && files.length <= 256, 'INVALID_BUNDLE', 'The profile requires between 1 and 256 files');
  requireCondition(new Set(files.map((file) => file.path)).size === files.length, 'INVALID_BUNDLE', 'Bundle paths must be unique');
  const entries = files.map((file) => ({ path: safePath(file.path), digest: digest(file.body), byteLength: Buffer.byteLength(file.body) })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  requireCondition(entries.reduce((total, file) => total + file.byteLength, 0) <= 5_000_000, 'INVALID_BUNDLE', 'The supported profile limits a bundle to 5 MB');
  return entries;
}
export const manifestDigest = (entries: readonly FileEntry[]): string => digest(JSON.stringify(entries));
export async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r'); try { await handle.sync(); } finally { await handle.close(); }
}
/** Publish every created ancestor durably, including intermediate nested directories. */
export async function durableMkdir(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o755 });
  let path = resolve(directory);
  // Another process may have created an ancestor without syncing it yet. Do not
  // infer durability from mkdir returning an existing directory.
  while (true) {
    await syncDirectory(path);
    if (path === dirname(path)) break;
    path = dirname(path);
  }
}
export async function atomicJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.pending-${randomUUID()}`;
  const handle = await open(temporary, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); } finally { await handle.close(); }
  try { await rename(temporary, path); await syncDirectory(dirname(path)); }
  finally { await rm(temporary, { force: true }); }
}
export async function writeBundle(directory: string, files: readonly BuiltFile[], signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  manifest(files);
  await durableMkdir(directory);
  for (const file of files) {
    signal?.throwIfAborted();
    const path = join(directory, safePath(file.path));
    await durableMkdir(dirname(path));
    const handle = await open(path, 'wx', 0o644);
    try { await handle.writeFile(file.body, signal ? { signal } : {}); await handle.sync(); } finally { await handle.close(); }
    await syncDirectory(dirname(path));
  }
  await syncDirectory(directory);
}
export async function readBundle(directory: string, expected?: readonly FileEntry[], signal?: AbortSignal): Promise<BuiltFile[]> {
  signal?.throwIfAborted();
  const entries: BuiltFile[] = [];
  const root = await lstat(directory);
  requireCondition(root.isDirectory() && !root.isSymbolicLink(), 'UNSAFE_PATH', 'Bundle storage must be a real directory');
  let bytes = 0;
  let entryCount = 0;
  async function walk(path: string, prefix = ''): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      signal?.throwIfAborted();
      entryCount += 1;
      requireCondition(entryCount <= 512, 'INVALID_BUNDLE', 'Delivery output has too many file or directory entries');
      const relative = safePath(prefix ? `${prefix}/${entry.name}` : entry.name);
      requireCondition(relative.split('/').length <= 20, 'INVALID_BUNDLE', 'Delivery paths exceed the supported depth');
      requireCondition(!entry.isSymbolicLink(), 'UNSAFE_PATH', 'Delivery bundles cannot contain symbolic links');
      if (entry.isDirectory()) await walk(join(path, entry.name), relative);
      else {
        requireCondition(entry.isFile(), 'UNSAFE_PATH', 'Delivery bundles contain only regular files');
        const information = await lstat(join(path, entry.name));
        requireCondition(information.nlink === 1 && information.size <= 5_000_000, 'UNSAFE_PATH', 'Linked or oversized delivery files are not supported');
        bytes += information.size;
        requireCondition(entries.length < 256 && bytes <= 5_000_000, 'INVALID_BUNDLE', 'Delivery output exceeds the file or byte limit');
        const contents = await readFile(join(path, entry.name), signal ? { signal } : {});
        let body: string;
        try { body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(contents); }
        catch { throw new DeliveryError('UNSUPPORTED_BINARY', 'This initial delivery profile supports UTF-8 text assets only'); }
        entries.push({ path: relative, body });
      }
    }
  }
  await walk(directory);
  const actual = manifest(entries);
  if (expected) requireCondition(manifestDigest(actual) === manifestDigest(expected), 'INTEGRITY_FAILURE', 'The delivery files no longer match their manifest');
  return entries;
}
