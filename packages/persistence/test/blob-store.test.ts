import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFileBlobStore, type FileBlobStore } from '../src/blob-store.js';

const scope = { organizationId: 'org-1', workspaceId: 'workspace-1', clientId: 'client-1' };
let root: string;
let store: FileBlobStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'coform-blobs-'));
  store = createFileBlobStore(root);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('immutable private artifact storage', () => {
  it('round-trips exact UTF-8 content with a byte-bound SHA-256 reference', async () => {
    const body = '# Campaign brief\nReview café accessibility ✅';
    const reference = await store.put(scope, body, 'text/markdown');
    expect(reference.digest).toBe(createHash('sha256').update(body).digest('hex'));
    expect(reference.byteLength).toBe(Buffer.byteLength(body, 'utf8'));
    expect(reference.bodyRef).not.toContain(scope.clientId);
    expect(await store.get(scope, reference)).toBe(body);
    expect(await createFileBlobStore(root).get(scope, reference.bodyRef)).toBe(body);
  });

  it('deduplicates simultaneous publications without replacing the durable body', async () => {
    const references = await Promise.all(Array.from({ length: 16 }, () => store.put(scope, 'One immutable candidate', 'text/plain')));
    expect(new Set(references.map((reference) => reference.bodyRef)).size).toBe(1);
    const reference = references[0]!;
    const original = await stat(join(root, reference.bodyRef));
    expect(await store.put(scope, 'One immutable candidate', 'text/markdown')).toEqual(reference);
    expect((await stat(join(root, reference.bodyRef))).ino).toBe(original.ino);
    expect((await readdir(join(root, reference.bodyRef, '..', '..'))).filter((name) => name.startsWith('.pending-'))).toEqual([]);
  });

  it('rejects another client, workspace, or organization before reading its reference', async () => {
    const reference = await store.put(scope, 'Private engagement', 'text/plain');
    for (const other of [
      { ...scope, clientId: 'other-client' },
      { ...scope, workspaceId: 'other-workspace' },
      { ...scope, organizationId: 'other-organization' },
    ]) {
      await expect(store.get(other, reference)).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' });
    }
    const other = await store.put({ ...scope, clientId: 'other-client' }, 'Private engagement', 'text/plain');
    expect(other.digest).toBe(reference.digest);
    expect(other.bodyRef).not.toBe(reference.bodyRef);
  });

  it('hashes malicious-looking scope identifiers and rejects reference traversal', async () => {
    const untrusted = { organizationId: '../outside', workspaceId: '/absolute', clientId: '..\\%2e%2e\\client' };
    const reference = await store.put(untrusted, 'Still scoped', 'text/plain');
    expect(reference.bodyRef).toMatch(/^v1\/(?:[a-f0-9]{64}\/){4}body$/);
    expect(await store.get(untrusted, reference)).toBe('Still scoped');
    for (const invalid of ['../outside', '/etc/passwd', reference.bodyRef.replace('v1/', 'v1/../'), `${reference.bodyRef}/../../escape`]) {
      await expect(store.get(untrusted, invalid)).rejects.toMatchObject({ code: 'INVALID_REFERENCE' });
    }
  });

  it('detects corrupted content on fetch and refuses to overwrite it on a duplicate put', async () => {
    const reference = await store.put(scope, 'Approved candidate', 'text/plain');
    await writeFile(join(root, reference.bodyRef), 'Tampered candidate');
    await expect(store.get(scope, reference)).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
    await expect(store.put(scope, 'Approved candidate', 'text/plain')).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
    expect(await readFile(join(root, reference.bodyRef), 'utf8')).toBe('Tampered candidate');
  });

  it('rejects metadata substitution and incomplete immutable bodies', async () => {
    const reference = await store.put(scope, 'Evidence', 'text/plain');
    await expect(store.get(scope, { ...reference, digest: 'b'.repeat(64) })).rejects.toMatchObject({ code: 'INVALID_REFERENCE' });
    await expect(store.get(scope, { ...reference, byteLength: 999 })).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
    await rm(join(root, reference.bodyRef));
    await expect(store.put(scope, 'Evidence', 'text/plain')).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
  });

  it('refuses a symbolic link substituted for the immutable body', async () => {
    const reference = await store.put(scope, 'Evidence', 'text/plain');
    const outside = join(root, 'outside');
    await writeFile(outside, 'Evidence');
    await rm(join(root, reference.bodyRef));
    await symlink(outside, join(root, reference.bodyRef));
    await expect(store.get(scope, reference)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  });
});
