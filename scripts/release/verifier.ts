import { posix } from 'node:path';
import { digest, sha256, type Limits } from './common.js';
import { imagePath, type ArchiveEntry } from './filesystem.js';
import type { ReleaseManifest } from './package.js';

export type ImageReader = typeof imagePath;
async function directories(container: string, paths: Set<string>, limits: Limits, read: ImageReader) {
  for (const path of [...paths].sort()) {
    const value = await read(container, path, limits, { content: false, maximum: 1000 });
    if (!value || value.stat.linkTarget || !(value.stat.mode & 0x80000000)) throw new Error('Image path ancestor is missing, linked or changed type');
  }
}
async function regular(container: string, path: string, maximum: number, limits: Limits, read: ImageReader): Promise<ArchiveEntry> {
  const value = await read(container, path, limits, { content: true, maximum: maximum + 1_000_000 });
  if (!value || value.stat.linkTarget || value.stat.mode >= 0o1000 || value.entries.length !== 1 || value.entries[0]!.directory || value.entries[0]!.path !== posix.basename(path) || value.entries[0]!.bytes.length > maximum) throw new Error('Image regular file changed type, is linked, missing or exceeds its bound');
  return value.entries[0]!;
}
export async function verifyImageSource(container: string, manifest: ReleaseManifest, limits: Limits, read: ImageReader = imagePath) {
  if (await read(container, '/app/.git', limits, { content: false, maximum: 1000 })) throw new Error('Image must not contain Git authority or history');
  const expected = new Map(manifest.sourceFiles.map(file => [file.path, file])); const observed = new Map<string, ArchiveEntry>();
  const parents = new Set<string>(['/app']);
  for (const path of expected.keys()) for (let parent = posix.dirname(`/app/${path}`); parent !== '/'; parent = posix.dirname(parent)) parents.add(parent);
  await directories(container, parents, limits, read);
  const roots = new Set([...expected.keys()].flatMap(path => { const root = /^(apps\/[^/]+\/src|packages\/[^/]+\/src|scripts|src)\//.exec(path)?.[1]; return root ? [root] : []; }));
  let bytes = 0;
  for (const root of roots) {
    const value = await read(container, `/app/${root}`, limits, { content: true, maximum: 110_000_000 });
    if (!value || value.stat.linkTarget || !(value.stat.mode & 0x80000000)) throw new Error('Image source directory is missing, linked or changed type');
    const prefix = `${posix.basename(root)}/`;
    for (const entry of value.entries) {
      if (entry.directory) continue;
      if (!entry.path.startsWith(prefix)) throw new Error('Image archive escaped its selected source directory');
      const path = `${root}/${entry.path.slice(prefix.length)}`;
      if (!expected.has(path) || observed.has(path)) throw new Error('Image contains an undeclared executable source file');
      observed.set(path, entry); bytes += entry.bytes.length;
      if (bytes > 100_000_000) throw new Error('Image source exceeds byte bound');
    }
  }
  for (const file of manifest.sourceFiles) {
    const entry = observed.get(file.path) ?? await regular(container, `/app/${file.path}`, 100_000_000, limits, read);
    if (entry.bytes.length !== file.bytes || sha256(entry.bytes) !== file.sha256 || Boolean(entry.mode & 0o111) !== (file.mode === '100755')) throw new Error('Image source bytes or executable mode differ from selected Git release');
  }
  return { sourceDigest: manifest.digest, revision: manifest.revision, sourceFiles: manifest.sourceFiles.length, sourceBytes: manifest.sourceBytes };
}

/** Trusted host reads a never-started container through Docker's Unix API. No
 * candidate executable, dependency, shell, or self-reported digest is trusted. */
export async function inspectImageFilesystem(container: string, manifest: ReleaseManifest, expectedRuntime: { sha256: string; bytes: number; version: string }, limits: Limits) {
  const source = await verifyImageSource(container, manifest, limits);
  await directories(container, new Set(['/app/apps/web/dist', '/usr', '/usr/local', '/usr/local/bin', '/usr/local/lib', '/usr/local/lib/node_modules', '/usr/local/lib/node_modules/pnpm']), limits, imagePath);
  const web = await imagePath(container, '/app/apps/web/dist', limits, { content: true, maximum: 110_000_000 });
  if (!web || web.stat.linkTarget || !(web.stat.mode & 0x80000000)) throw new Error('Image web build directory is unavailable');
  const entries = web.entries.filter(entry => !entry.directory).map(entry => {
    if (!entry.path.startsWith('dist/')) throw new Error('Image web archive escaped its directory');
    return { path: entry.path.slice(5), bytes: entry.bytes.length, sha256: sha256(entry.bytes) };
  }).sort((a, b) => a.path.localeCompare(b.path));
  const webBytes = entries.reduce((total, entry) => total + entry.bytes, 0);
  if (!entries.some(entry => entry.path === 'index.html') || entries.length > 10_000 || webBytes > 100_000_000) throw new Error('Image web build is incomplete or exceeds its bounds');
  const node = await regular(container, '/usr/local/bin/node', 256_000_000, limits, imagePath);
  if (sha256(node.bytes) !== expectedRuntime.sha256 || node.bytes.length !== expectedRuntime.bytes || !(node.mode & 0o111)) throw new Error('Image Node runtime differs from independently inspected pinned base');
  for (const path of ['/pnpm/node', '/usr/local/sbin/node', '/pnpm/pnpm', '/usr/local/sbin/pnpm']) if (await imagePath(container, path, limits, { content: false, maximum: 1000 })) throw new Error('Image runtime has a shadowed Node or pnpm command');
  const pnpm = await regular(container, '/usr/local/lib/node_modules/pnpm/package.json', 1_000_000, limits, imagePath);
  const pkg = JSON.parse(pnpm.bytes.toString()) as { name?: string; version?: string };
  if (pkg.name !== 'pnpm' || pkg.version !== '11.22.0') throw new Error('Image package manager differs from selected frozen builder');
  return { ...source, webFiles: entries.length, webBytes, webDigest: digest(entries), runtime: { path: '/usr/local/bin/node', ...expectedRuntime }, pnpmManifestVersion: pkg.version, pnpmManifestDigest: sha256(pnpm.bytes), verificationAuthority: 'trusted-host-docker-archive' as const };
}
export async function readBaseRuntime(container: string, limits: Limits) {
  const node = await regular(container, '/usr/local/bin/node', 256_000_000, limits, imagePath);
  return { sha256: sha256(node.bytes), bytes: node.bytes.length, version: '24.20.0' };
}
