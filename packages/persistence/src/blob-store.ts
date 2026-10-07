import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

export interface BlobScope {
  organizationId: string;
  workspaceId: string;
  clientId: string;
}

export interface BlobReference {
  /** Opaque relative reference; callers must not construct a filesystem path from it. */
  bodyRef: string;
  digest: string;
  byteLength: number;
}

export interface FileBlobStore {
  put(scope: BlobScope, body: string, mediaType: string): Promise<BlobReference>;
  get(scope: BlobScope, reference: BlobReference | string): Promise<string>;
}

export class BlobStoreError extends Error {
  constructor(
    readonly code: 'INVALID_SCOPE' | 'INVALID_BODY' | 'INVALID_REFERENCE' | 'SCOPE_MISMATCH' | 'INTEGRITY_FAILURE' | 'UNSAFE_PATH',
    message: string,
  ) {
    super(message);
    this.name = 'BlobStoreError';
  }
}

const sha256 = (body: string | Uint8Array): string => createHash('sha256').update(body).digest('hex');
const referencePattern = /^v1\/([a-f0-9]{64})\/([a-f0-9]{64})\/([a-f0-9]{64})\/([a-f0-9]{64})\/body$/;

function scopeSegments(scope: BlobScope): string[] {
  return [scope.organizationId, scope.workspaceId, scope.clientId].map((id) => {
    if (typeof id !== 'string' || id.length === 0 || id.length > 128) {
      throw new BlobStoreError('INVALID_SCOPE', 'Blob storage requires explicit bounded organization, workspace, and client identifiers');
    }
    // Hash each exact identifier; slashes, percent encodings, and Unicode never become path syntax.
    return sha256(id);
  });
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { await directory.sync(); }
  finally { await directory.close(); }
}

async function assertDirectory(path: string): Promise<void> {
  const information = await lstat(path);
  if (!information.isDirectory() || information.isSymbolicLink()) {
    throw new BlobStoreError('UNSAFE_PATH', 'A blob directory cannot be replaced by a file or symbolic link');
  }
}

async function ensureChildDirectory(parent: string, segment: string): Promise<string> {
  const path = join(parent, segment);
  try {
    await mkdir(path, { mode: 0o700 });
    await syncDirectory(parent);
  } catch (error) {
    if (!hasCode(error, 'EEXIST')) throw error;
  }
  await assertDirectory(path);
  return path;
}

/**
 * Immutable UTF-8 storage for the current text artifact contract.
 * This adapter enforces reference scope and integrity, not actor authorization.
 * API callers must authorize the artifact before invoking it. The storage root
 * is private installation infrastructure and must not be writable by runners.
 */
export function createFileBlobStore(root: string): FileBlobStore & { initialize(): Promise<void> } {
  if (typeof root !== 'string' || root.trim().length === 0) throw new BlobStoreError('UNSAFE_PATH', 'A private blob root is required');
  let rootPath: Promise<string> | undefined;
  const initialize = (): Promise<string> => {
    rootPath ??= (async () => {
      const configured = resolve(root);
      await mkdir(configured, { recursive: true, mode: 0o700 });
      const canonical = await realpath(configured);
      await assertDirectory(canonical);
      await syncDirectory(dirname(canonical));
      return canonical;
    })();
    return rootPath;
  };

  const parentDirectory = async (segments: string[], create: boolean): Promise<string> => {
    let path = await initialize();
    for (const segment of ['v1', ...segments]) {
      if (create) path = await ensureChildDirectory(path, segment);
      else { path = join(path, segment); await assertDirectory(path); }
    }
    return path;
  };

  const readVerified = async (directory: string, digest: string, expectedLength?: number): Promise<string> => {
    await assertDirectory(directory);
    const path = join(directory, 'body');
    const information = await lstat(path);
    if (!information.isFile() || information.isSymbolicLink()) {
      throw new BlobStoreError('UNSAFE_PATH', 'A blob body must be a regular immutable file');
    }
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const body = await file.readFile();
      if (sha256(body) !== digest || (expectedLength !== undefined && body.byteLength !== expectedLength)) {
        throw new BlobStoreError('INTEGRITY_FAILURE', 'Stored artifact content does not match its immutable digest or byte length');
      }
      return body.toString('utf8');
    } finally { await file.close(); }
  };

  return {
    async initialize() { await initialize(); },
    async put(scope, body, mediaType) {
      const segments = scopeSegments(scope);
      if (typeof body !== 'string' || typeof mediaType !== 'string' || !mediaType.trim() || mediaType.length > 256 || /[\r\n]/.test(mediaType)) {
        throw new BlobStoreError('INVALID_BODY', 'Blob content must be UTF-8 text with a valid media type');
      }
      const bytes = Buffer.from(body, 'utf8');
      if (bytes.toString('utf8') !== body) throw new BlobStoreError('INVALID_BODY', 'Blob text must not contain unpaired Unicode surrogates');
      const digest = sha256(bytes);
      const reference: BlobReference = { bodyRef: ['v1', ...segments, digest, 'body'].join('/'), digest, byteLength: bytes.byteLength };
      const parent = await parentDirectory(segments, true);
      const destination = join(parent, digest);
      let exists = false;
      try {
        await lstat(destination);
        exists = true;
      } catch (error) {
        if (!hasCode(error, 'ENOENT')) throw error;
      }
      if (exists) {
        // A missing body in an existing directory is corruption, not permission to overwrite it.
        try {
          await readVerified(destination, digest, bytes.byteLength);
        } catch (error) {
          if (hasCode(error, 'ENOENT')) throw new BlobStoreError('INTEGRITY_FAILURE', 'An existing immutable blob is incomplete');
          throw error;
        }
        // Another publisher may have renamed the directory immediately before
        // this read. A duplicate receipt must also confirm that directory entry.
        await syncDirectory(parent);
        return reference;
      }

      const staging = join(parent, `.pending-${randomUUID()}`);
      await mkdir(staging, { mode: 0o700 });
      try {
        const file = await open(join(staging, 'body'), 'wx', 0o600);
        try { await file.writeFile(bytes); await file.sync(); }
        finally { await file.close(); }
        await syncDirectory(staging);
        try {
          // Publishing a nonempty directory is atomic. Unlike a file rename,
          // it cannot replace another writer's existing nonempty destination.
          await rename(staging, destination);
          await syncDirectory(parent);
        } catch (error) {
          if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].some((code) => hasCode(error, code))) throw error;
          await readVerified(destination, digest, bytes.byteLength);
          await syncDirectory(parent);
        }
        return reference;
      } finally { await rm(staging, { recursive: true, force: true }); }
    },

    async get(scope, reference) {
      const segments = scopeSegments(scope);
      const bodyRef = typeof reference === 'string' ? reference : reference.bodyRef;
      const parsed = typeof bodyRef === 'string' ? referencePattern.exec(bodyRef) : null;
      if (!parsed) throw new BlobStoreError('INVALID_REFERENCE', 'The blob reference is not a valid immutable storage reference');
      if (parsed.slice(1, 4).some((segment, index) => segment !== segments[index])) {
        throw new BlobStoreError('SCOPE_MISMATCH', 'The blob reference belongs to a different organization, workspace, or client');
      }
      const digest = parsed[4]!;
      if (typeof reference !== 'string' && (reference.digest !== digest || !Number.isSafeInteger(reference.byteLength) || reference.byteLength < 0)) {
        throw new BlobStoreError('INVALID_REFERENCE', 'The blob metadata does not match its immutable reference');
      }
      const parent = await parentDirectory(segments, false);
      return readVerified(join(parent, digest), digest, typeof reference === 'string' ? undefined : reference.byteLength);
    },
  };
}
