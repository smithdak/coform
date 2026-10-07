import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { bounded, command, digest, privateDirectory, readRegular, writePrivate, writeReceipt, type Limits } from './common.js';
import { NODE_IMAGE, verifyReleasePackage, type ReleaseManifest } from './package.js';
import { inspectImageFilesystem, readBaseRuntime } from './verifier.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/), imageId = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const verificationSchema = z.strictObject({ sourceDigest: hash, revision: z.string(), sourceFiles: z.number().int().positive(), sourceBytes: z.number().int().nonnegative(), webFiles: z.number().int().positive(), webBytes: z.number().int().nonnegative(), webDigest: hash, runtime: z.strictObject({ path: z.string(), version: z.literal('24.20.0'), sha256: hash, bytes: z.number().int().positive() }), pnpmManifestVersion: z.literal('11.22.0'), pnpmManifestDigest: hash, verificationAuthority: z.literal('trusted-host-docker-archive') });
const receiptPayload = z.strictObject({ version: z.literal(1), operationId: z.uuid(), sourceDigest: hash, imageId, tag: z.string().regex(/^coform-release:[a-f0-9-]+$/), baseImage: z.literal(NODE_IMAGE), baseImageId: imageId, verification: verificationSchema, overlayDigest: hash, dependencyVerification: z.literal('clean-frozen-install; no independent dependency attestation') });
export const ReleaseImageReceiptSchema = receiptPayload.extend({ digest: hash }).superRefine((value, context) => { const { digest: expected, ...payload } = value; if (digest(payload) !== expected) context.addIssue({ code: 'custom', message: 'Release image receipt digest mismatch' }); });
export type ReleaseImageReceipt = z.infer<typeof ReleaseImageReceiptSchema>;

export function composeOverlay(id: string): string {
  imageId.parse(id);
  return '# Generated release selection; inspect with docker compose config before use.\nservices:\n' + ['api', 'realtime', 'runner', 'workflow-worker'].map(service => `  ${service}:\n    build: !reset null\n    image: ${id}\n    pull_policy: never\n    env_file: !override\n      - ` + '${COFORM_RELEASE_ENV_FILE:?Set the absolute reviewed private environment file}\n').join('');
}
async function docker(directory: string, args: string[], limits: Limits, options: { input?: string; maximum?: number } = {}) {
  // Deliberately ignore remote contexts/DOCKER_HOST and credential stores. The
  // supported packaging transport is this host's Unix Docker daemon only.
  const config = join(directory, 'docker-client'); await mkdir(config, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  await privateDirectory(config);
  if (await lstat(join(config, 'config.json')).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; })) throw new Error('Release Docker client cannot load a credential or context configuration');
  const operation = await mkdtemp(join(config, 'operation-'));
  try { return await command('docker', ['--host', 'unix:///var/run/docker.sock', ...args], limits, { ...options, env: { DOCKER_CONFIG: operation, DOCKER_BUILDKIT: '1' } }); }
  finally { await rm(operation, { recursive: true, force: true }); }
}
async function inspectImage(directory: string, reference: string, limits: Limits) {
  const parsed: unknown = JSON.parse((await docker(directory, ['image', 'inspect', reference], limits)).toString());
  const images = z.array(z.object({ Id: imageId, Os: z.literal('linux'), Architecture: z.literal('amd64'), Config: z.object({ User: z.string().default(''), WorkingDir: z.string().default(''), Entrypoint: z.array(z.string()).nullable().default(null), Cmd: z.array(z.string()).nullable().default(null), Env: z.array(z.string()).default([]), Healthcheck: z.record(z.string(), z.unknown()).nullable().optional(), OnBuild: z.array(z.string()).nullable().optional(), Shell: z.array(z.string()).nullable().optional(), StopSignal: z.string().optional() }) })).length(1).parse(parsed);
  assertNoImageHooks(images[0]!.Config);
  return images[0]!;
}
export function assertNoImageHooks(configuration: { Healthcheck?: Record<string, unknown> | null | undefined; OnBuild?: string[] | null | undefined; Shell?: string[] | null | undefined; StopSignal?: string | undefined }) {
  if ((configuration.Healthcheck && Object.keys(configuration.Healthcheck).length) || configuration.OnBuild?.length || configuration.Shell?.length || configuration.StopSignal) throw new Error('Image has an undeclared lifecycle hook or execution override');
}
export function expectedImageEnvironment(base: string[], candidate: string[]) {
  const parse = (values: string[]) => Object.fromEntries(values.map(value => { const index = value.indexOf('='); if (index < 1 || values.some(other => other !== value && other.slice(0, other.indexOf('=')) === value.slice(0, index)) || values.filter(other => other === value).length !== 1) throw new Error('Image environment has duplicate or invalid assignments'); return [value.slice(0, index), value.slice(index + 1)]; }));
  const original = parse(base);
  if (!original['PATH'] || original['NODE_VERSION'] !== '24.20.0') throw new Error('Pinned base has an unexpected runtime environment');
  const expected = { ...original, PNPM_HOME: '/pnpm', PATH: `/pnpm:${original['PATH']}`, DO_NOT_TRACK: '1', TURBO_TELEMETRY_DISABLED: '1' };
  if (digest(parse(candidate)) !== digest(expected)) throw new Error('Image environment differs from the reviewed base and recipe');
}
async function removeOwnedContainer(directory: string, name: string) {
  const cleanup = { deadline: Date.now() + 10_000 };
  const current = (await docker(directory, ['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.Names}}'], cleanup, { maximum: 1000 })).toString().trim();
  if (!current) return;
  if (current !== name) throw new Error('Owned image-inspection container cleanup identity is ambiguous');
  await docker(directory, ['rm', '--force', name], cleanup);
}
export async function verifyImage(directory: string, manifest: ReleaseManifest, id: string, limits: Limits) {
  imageId.parse(id); const inspection = await inspectImage(directory, id, limits);
  if (inspection.Id !== id || inspection.Config.User !== 'node' || inspection.Config.WorkingDir !== '/app' || inspection.Config.Entrypoint?.length || JSON.stringify(inspection.Config.Cmd) !== JSON.stringify(['pnpm', '--filter', '@coform/api', 'start'])) throw new Error('Release image startup configuration differs from reviewed recipe');
  const base = await inspectImage(directory, NODE_IMAGE, limits);
  expectedImageEnvironment(base.Config.Env, inspection.Config.Env);
  const expectedRuntime = await withImageContainer(directory, base.Id, limits, container => readBaseRuntime(container, limits));
  const baseName = `coform-release-runtime-${randomUUID()}`;
  let baseVersion: string;
  try { baseVersion = (await docker(directory, ['run', '--name', baseName, '--rm', '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--entrypoint', '/usr/local/bin/node', base.Id, '--version'], limits, { maximum: 1000 })).toString().trim(); }
  finally { await removeOwnedContainer(directory, baseName); }
  if (baseVersion !== 'v24.20.0') throw new Error('Pinned base runtime version differs from the reviewed builder');
  const evidence = verificationSchema.parse(await withImageContainer(directory, id, limits, container => inspectImageFilesystem(container, manifest, expectedRuntime, limits)));
  if (evidence.sourceDigest !== manifest.digest || evidence.revision !== manifest.revision || evidence.sourceFiles !== manifest.sourceFiles.length || evidence.sourceBytes !== manifest.sourceBytes) throw new Error('Release image evidence differs from source manifest');
  return evidence;
}
async function withImageContainer<T>(directory: string, id: string, limits: Limits, inspect: (container: string) => Promise<T>): Promise<T> {
  const name = `coform-release-files-${randomUUID()}`;
  try {
    const container = (await docker(directory, ['create', '--name', name, '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--entrypoint', '/bin/false', id], limits, { maximum: 1000 })).toString().trim();
    if (!/^[a-f0-9]{64}$/.test(container)) throw new Error('Docker did not return an exact verification container identity');
    const unchanged = async () => {
      const state = z.array(z.object({ Id: z.literal(container), Image: z.literal(id), State: z.object({ Status: z.literal('created') }), Mounts: z.array(z.unknown()).length(0) })).length(1).safeParse(JSON.parse((await docker(directory, ['inspect', '--type', 'container', container], limits)).toString()));
      if (!state.success) throw new Error('Image verification container was started, changed identity, or acquired a mount');
    };
    await unchanged(); const result = await inspect(container); await unchanged(); return result;
  } finally {
    // Never-started candidate containers have no installed mounts or authority.
    await removeOwnedContainer(directory, name);
  }
}
/** Stage and review separately. This builds a new image only; no service or data
 * volume is started, mounted, stopped, migrated, or replaced. */
export async function buildRelease(directory: string, limits: Limits): Promise<ReleaseImageReceipt> {
  const manifest = await verifyReleasePackage(directory, limits);
  const existing = await lstat(join(directory, 'IMAGE-RECEIPT.json')).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (existing) return verifyBuiltRelease(directory, limits);
  const identity = z.strictObject({ version: z.literal(1), operationId: z.uuid(), sourceDigest: hash }).parse(JSON.parse((await readRegular(join(directory, 'BUILD-IDENTITY.json'), 4096, limits)).toString()));
  if (identity.sourceDigest !== manifest.digest) throw new Error('Release build identity differs from manifest');
  const lock = join(directory, 'BUILDING'); await mkdir(lock, { mode: 0o700 });
  let complete = false;
  try {
    const base = await inspectImage(directory, NODE_IMAGE, limits);
    const iid = join(directory, 'BUILD-IMAGE-ID');
    if (await lstat(iid).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; })) throw new Error('An interrupted build image ID exists; inspect it before starting a new release package');
    // No --secret, --ssh, build arguments, host environment, private files, or
    // installed volumes enter the build. Dependency registry access is required.
    const output = (await docker(directory, ['build', '--quiet', '--pull=false', '--platform', 'linux/amd64', '--iidfile', iid, '--file', join(directory, 'Dockerfile'), directory], limits, { maximum: 1_000_000 })).toString().trim();
    const id = imageId.parse((await readRegular(iid, 1000, limits)).toString().trim());
    if (output !== id) throw new Error('Docker build output and immutable image ID disagree');
    await verifyReleasePackage(directory, limits);
    const verification = await verifyImage(directory, manifest, id, limits);
    const tag = `coform-release:${manifest.revision.slice(0, 12)}-${manifest.digest.slice(0, 12)}-${identity.operationId.replaceAll('-', '')}`;
    // Tags are convenience only. All receipts and deployment overlays use ID.
    const tags = (await docker(directory, ['image', 'ls', '--quiet', '--no-trunc', tag], limits)).toString().trim();
    if (tags) throw new Error('Release convenience tag already exists; preserve the existing image');
    await docker(directory, ['image', 'tag', id, tag], limits);
    const overlay = composeOverlay(id); await writePrivate(join(directory, 'compose.release.yaml'), overlay);
    const payload = receiptPayload.parse({ version: 1, operationId: identity.operationId, sourceDigest: manifest.digest, imageId: id, tag, baseImage: NODE_IMAGE, baseImageId: base.Id, verification, overlayDigest: digest(overlay), dependencyVerification: manifest.dependencyVerification });
    const receipt = ReleaseImageReceiptSchema.parse({ ...payload, digest: digest(payload) });
    bounded(limits); await writeReceipt(join(directory, 'IMAGE-RECEIPT.json'), receipt); complete = true; return receipt;
  } finally {
    // On interruption retain the marker and evidence. Never adopt a dangling
    // image or silently retry an unrecorded build as the reviewed release.
    if (complete) await rm(lock, { recursive: true });
  }
}
export async function verifyBuiltRelease(directory: string, limits: Limits): Promise<ReleaseImageReceipt> {
  const manifest = await verifyReleasePackage(directory, limits);
  const receipt = ReleaseImageReceiptSchema.parse(JSON.parse((await readRegular(join(directory, 'IMAGE-RECEIPT.json'), 100_000, limits)).toString()));
  const identity = z.strictObject({ version: z.literal(1), operationId: z.uuid(), sourceDigest: hash }).parse(JSON.parse((await readRegular(join(directory, 'BUILD-IDENTITY.json'), 4096, limits)).toString()));
  if (identity.operationId !== receipt.operationId || identity.sourceDigest !== receipt.sourceDigest || (await inspectImage(directory, NODE_IMAGE, limits)).Id !== receipt.baseImageId || (await readRegular(join(directory, 'BUILD-IMAGE-ID'), 1000, limits)).toString().trim() !== receipt.imageId) throw new Error('Release build or base image identity differs from retained evidence');
  if (receipt.sourceDigest !== manifest.digest || receipt.overlayDigest !== digest(composeOverlay(receipt.imageId)) || (await readRegular(join(directory, 'compose.release.yaml'), 100_000, limits)).toString() !== composeOverlay(receipt.imageId)) throw new Error('Release image receipt or deployment overlay changed');
  const current = await verifyImage(directory, manifest, receipt.imageId, limits);
  if (digest(current) !== digest(receipt.verification)) throw new Error('Release image bytes differ from retained verification');
  return receipt;
}
