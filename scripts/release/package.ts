import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { z } from 'zod';
import { bounded, canonical, command, digest, privateDirectory, readRegular, sha256, syncDirectory, syncTree, writePrivate, type Limits } from './common.js';

export const NODE_IMAGE = 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e';
export const PNPM_VERSION = '11.22.0';
export const MAX_SOURCE_BYTES = 100_000_000;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const fileSchema = z.strictObject({ path: z.string(), mode: z.enum(['100644', '100755']), blob: oid, bytes: z.number().int().nonnegative(), sha256: hash });
const payloadSchema = z.strictObject({ version: z.literal(1), revision: oid, tree: oid, objectFormat: z.enum(['sha1', 'sha256']), sourceFiles: z.array(fileSchema).min(1).max(10_000), sourceBytes: z.number().int().nonnegative().max(MAX_SOURCE_BYTES), lockfileDigest: hash, packageManager: z.literal(`pnpm@${PNPM_VERSION}`), nodeImage: z.literal(NODE_IMAGE), recipeDigest: hash, ignoreDigest: hash, dependencyVerification: z.literal('clean-frozen-install; no independent dependency attestation') });
export const ReleaseManifestSchema = payloadSchema.extend({ digest: hash }).superRefine((value, context) => {
  const { digest: expected, ...payload } = value; if (digest(payload) !== expected) context.addIssue({ code: 'custom', message: 'Release manifest digest mismatch' });
});
export type ReleaseManifest = z.infer<typeof ReleaseManifestSchema>;
export const dockerIgnore = '**\n!source/\n!source/**\nsource/.git\n';
export function recipe(revision: string) { return `FROM ${NODE_IMAGE}\nWORKDIR /app\nENV PNPM_HOME=/pnpm\nENV PATH=$PNPM_HOME:$PATH\nENV DO_NOT_TRACK=1\nENV TURBO_TELEMETRY_DISABLED=1\nRUN npm install --global pnpm@${PNPM_VERSION}\nCOPY --chown=node:node source/ /app/\nRUN pnpm install --frozen-lockfile && pnpm build\nRUN mkdir -p /app/data && chown node:node /app/data\nLABEL org.opencontainers.image.revision="${revision}"\nUSER node\nENTRYPOINT []\nEXPOSE 3001\nCMD ["pnpm", "--filter", "@coform/api", "start"]\n`; }

function safeSourcePath(path: string) {
  const parts = path.split('/');
  if (!path || /[\x00-\x1f\x7f\\]/.test(path) || parts.some(part => !part || part === '.' || part === '..')) throw new Error('Release contains an unsupported tracked path');
  if (parts.includes('.npmrc') && path !== '.npmrc') throw new Error('Nested npm credential or registry configuration is unsupported in release packages');
  if (parts.some(part => ['.git', '.aws', '.ssh', '.codex', '.agents', 'node_modules'].includes(part) || (part.startsWith('.env') && part !== '.env.example') || /^(id_rsa|id_ed25519|credentials|credentials\.json)$/.test(part) || /\.(pem|key|p12|pfx)$/i.test(part))) throw new Error('Release contains a private or generated tracked path');
}
async function git(repository: string, args: string[], limits: Limits, maximum = 4_000_000) {
  return command('git', ['--no-replace-objects', '-C', repository, ...args], limits, { maximum });
}
/** Materialize Git objects, never working files, export filters, ignored files, or history. */
export async function stageRelease(input: { repository: string; revision: string; destination: string; limits: Limits }): Promise<ReleaseManifest> {
  bounded(input.limits); await canonical(input.repository);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.revision)) throw new Error('Select an exact committed Git object ID');
  if (resolve(input.destination) !== input.destination || input.destination === input.repository || input.destination.startsWith(`${input.repository}/`)) throw new Error('Release destination must be an absolute new directory outside the source checkout');
  await privateDirectory(dirname(input.destination));
  if (await lstat(input.destination).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; })) throw new Error('Release destination already exists');
  if ((await git(input.repository, ['cat-file', '-t', input.revision], input.limits)).toString().trim() !== 'commit') throw new Error('Release revision must be a commit, not a tag or tree');
  const objectFormat = (await git(input.repository, ['rev-parse', '--show-object-format'], input.limits)).toString().trim();
  if (objectFormat !== 'sha1' && objectFormat !== 'sha256') throw new Error('Unsupported Git object format');
  const tree = (await git(input.repository, ['rev-parse', `${input.revision}^{tree}`], input.limits)).toString().trim();
  const records = (await git(input.repository, ['ls-tree', '-r', '-t', '-z', input.revision], input.limits)).toString().split('\0').filter(Boolean);
  if (!records.length || records.length > 20_000) throw new Error('Release tree has too many entries');
  const entries = records.map(record => {
    const match = /^(040000|100644|100755) (tree|blob) ([a-f0-9]{40,64})\t(.+)$/s.exec(record);
    if (!match) throw new Error('Release links and submodules are unsupported');
    safeSourcePath(match[4]!); return { mode: match[1]!, type: match[2]!, oid: match[3]!, path: match[4]! };
  });
  const temporary = join(dirname(input.destination), `.coform-release-${randomUUID()}`); await mkdir(temporary, { mode: 0o700 });
  try {
    const source = join(temporary, 'source'); await mkdir(source, { mode: 0o700 });
    await command('git', ['init', '--template=', `--object-format=${objectFormat}`, source], input.limits);
    const objectIds = new Map([[input.revision, 'commit'], [tree, 'tree'], ...entries.map(entry => [entry.oid, entry.type] as const)]);
    const objects = new Map<string, Buffer>(); let objectBytes = 0;
    for (const [id, type] of objectIds) {
      bounded(input.limits); const bytes = await git(input.repository, ['cat-file', type, id], input.limits, MAX_SOURCE_BYTES + 1);
      objectBytes += bytes.length; if (objectBytes > MAX_SOURCE_BYTES + 10_000_000) throw new Error('Release objects exceed the supported byte bound');
      const raw = Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]);
      if (createHash(objectFormat).update(raw).digest('hex') !== id) throw new Error('Git object integrity mismatch');
      const objectDirectory = join(source, '.git', 'objects', id.slice(0, 2)); await mkdir(objectDirectory, { recursive: true, mode: 0o700 });
      await writePrivate(join(objectDirectory, id.slice(2)), deflateSync(raw)); objects.set(id, bytes);
    }
    // A shallow repository retains the original commit ID without packaging its history.
    await writePrivate(join(source, '.git', 'shallow'), `${input.revision}\n`);
    await writePrivate(join(source, '.git', 'refs', 'heads', 'release'), `${input.revision}\n`);
    await rm(join(source, '.git', 'HEAD')); await writePrivate(join(source, '.git', 'HEAD'), 'ref: refs/heads/release\n');
    await git(source, ['read-tree', input.revision], input.limits);
    const sourceFiles: z.infer<typeof fileSchema>[] = []; let sourceBytes = 0;
    for (const entry of entries) {
      bounded(input.limits); const target = join(source, entry.path);
      if (entry.type === 'tree') { await mkdir(target, { recursive: true, mode: 0o700 }); continue; }
      const bytes = objects.get(entry.oid)!; sourceBytes += bytes.length;
      if (sourceBytes > MAX_SOURCE_BYTES || sourceFiles.length >= 10_000) throw new Error('Release source exceeds the supported byte or file bound');
      await mkdir(dirname(target), { recursive: true, mode: 0o700 }); await writePrivate(target, bytes, entry.mode === '100755');
      sourceFiles.push({ path: entry.path, mode: entry.mode as '100644' | '100755', blob: entry.oid, bytes: bytes.length, sha256: sha256(bytes) });
    }
    sourceFiles.sort((a, b) => a.path.localeCompare(b.path));
    const lockfileDigest = sourceFiles.find(file => file.path === 'pnpm-lock.yaml')?.sha256;
    if (!lockfileDigest || !sourceFiles.some(file => file.path === 'package.json')) throw new Error('Release must track package.json and pnpm-lock.yaml');
    const packageJson = JSON.parse((await readRegular(join(source, 'package.json'), 1_000_000, input.limits)).toString()) as { packageManager?: string };
    if (packageJson.packageManager !== `pnpm@${PNPM_VERSION}`) throw new Error('Release package manager differs from the reviewed builder');
    const npmrc = sourceFiles.find(file => file.path === '.npmrc');
    if (npmrc && !/^(?:\s*(?:save-exact=true|manage-package-manager-versions=false)\s*\n?)*$/.test(objects.get(npmrc.blob)!.toString())) throw new Error('Release .npmrc has unreviewed registry or credential configuration');
    const payload = payloadSchema.parse({ version: 1, revision: input.revision, tree, objectFormat, sourceFiles, sourceBytes, lockfileDigest, packageManager: packageJson.packageManager, nodeImage: NODE_IMAGE, recipeDigest: sha256(recipe(input.revision)), ignoreDigest: sha256(dockerIgnore), dependencyVerification: 'clean-frozen-install; no independent dependency attestation' });
    const manifest = ReleaseManifestSchema.parse({ ...payload, digest: digest(payload) });
    await writePrivate(join(temporary, 'SOURCE-MANIFEST.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    await writePrivate(join(temporary, 'Dockerfile'), recipe(input.revision)); await writePrivate(join(temporary, '.dockerignore'), dockerIgnore);
    await writePrivate(join(temporary, 'BUILD-IDENTITY.json'), `${JSON.stringify({ version: 1, operationId: randomUUID(), sourceDigest: manifest.digest })}\n`);
    await syncTree(temporary); bounded(input.limits);
    if (await lstat(input.destination).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; })) throw new Error('Release destination appeared during staging');
    await rename(temporary, input.destination); await syncDirectory(dirname(input.destination)); return manifest;
  } catch (error) { await rm(temporary, { recursive: true, force: true }); throw error; }
}

export async function verifyReleasePackage(directory: string, limits: Limits): Promise<ReleaseManifest> {
  await privateDirectory(directory);
  const allowed = new Set(['source', 'SOURCE-MANIFEST.json', 'Dockerfile', '.dockerignore', 'BUILD-IDENTITY.json', 'docker-client', 'BUILDING', 'BUILD-IMAGE-ID', 'compose.release.yaml', 'IMAGE-RECEIPT.json']);
  for (const name of await readdir(directory)) {
    if (!allowed.has(name)) throw new Error('Release package contains an unexpected build input or ignore override');
    await canonical(join(directory, name));
  }
  const manifest = ReleaseManifestSchema.parse(JSON.parse((await readRegular(join(directory, 'SOURCE-MANIFEST.json'), 8_000_000, limits)).toString()));
  if (sha256(await readRegular(join(directory, 'Dockerfile'), 100_000, limits)) !== manifest.recipeDigest || recipe(manifest.revision) !== (await readRegular(join(directory, 'Dockerfile'), 100_000, limits)).toString() || (await readRegular(join(directory, '.dockerignore'), 10_000, limits)).toString() !== dockerIgnore || manifest.ignoreDigest !== sha256(dockerIgnore)) throw new Error('Release build recipe changed');
  const expected = new Set(manifest.sourceFiles.map(file => file.path)); let total = 0;
  if (expected.size !== manifest.sourceFiles.length) throw new Error('Release manifest has duplicate paths');
  const source = join(directory, 'source'); await privateDirectory(source);
  const tree = (await git(source, ['rev-parse', `${manifest.revision}^{tree}`], limits)).toString().trim();
  const listed = (await git(source, ['ls-tree', '-r', '-z', manifest.revision], limits)).toString().split('\0').filter(Boolean).sort();
  const declared = manifest.sourceFiles.map(file => `${file.mode} blob ${file.blob}\t${file.path}`).sort();
  if (tree !== manifest.tree || JSON.stringify(listed) !== JSON.stringify(declared) || (await git(source, ['rev-parse', 'HEAD'], limits)).toString().trim() !== manifest.revision) throw new Error('Release Git authority differs from its source manifest');
  for (const file of manifest.sourceFiles) {
    bounded(limits); safeSourcePath(file.path); const path = join(source, file.path); const bytes = await readRegular(path, MAX_SOURCE_BYTES, limits); total += bytes.length;
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256 || createHash(manifest.objectFormat).update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== file.blob || Boolean((await lstat(path)).mode & 0o111) !== (file.mode === '100755')) throw new Error('Release source bytes or executable modes changed');
  }
  let scanned = 0;
  async function walk(path: string) {
    bounded(limits); if (++scanned > 25_000) throw new Error('Release package has too many source entries');
    for (const name of await readdir(path)) {
      if (path === source && name === '.git') continue;
      const child = join(path, name), info = await lstat(child); await canonical(child);
      if (info.isDirectory()) await walk(child); else if (!info.isFile() || !expected.has(relative(source, child))) throw new Error('Release source contains an undeclared file');
    }
  }
  await walk(source);
  if (total !== manifest.sourceBytes || manifest.sourceFiles.find(file => file.path === 'pnpm-lock.yaml')?.sha256 !== manifest.lockfileDigest) throw new Error('Release manifest totals changed');
  return manifest;
}
