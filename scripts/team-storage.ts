import { lstat, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { InstallationBindingSchema, type InstallationBinding } from '../packages/installation/src/index.js';
import { readPrivateRecoveryRecord, recoverInterruptedRecoveryPublication, writeImmutableRecoveryRecord } from '../packages/delivery/src/restore-authority.js';
import { syncDirectory } from '../packages/delivery/src/shared.js';
import { canonical } from './recovery/archive.js';

export const TEAM_STORAGE_MANIFEST = '.coform-team-storage.json';
export const TEAM_STORAGE_OVERLAY = '.coform-team-storage.yaml';
const pendingName = '.coform-team-storage.intent.json';
const absolute = z.string().max(4096).refine(path => isAbsolute(path) && resolve(path) === path && path !== '/' && !/[\x00-\x1f$\\]/.test(path));
const identity = z.string().regex(/^\d+:\d+:\d+(?:\.\d+)?$/);
const entry = z.strictObject({ path: absolute, identity });
export const TeamStorageManifestSchema = z.strictObject({
  version: z.literal(1), profile: z.literal('linux-private-bind-stores@1'),
  installationDirectory: absolute, binding: InstallationBindingSchema,
  operatorUid: z.literal(1000), operatorGid: z.literal(1000), parent: entry, directory: entry,
  roots: z.strictObject({ api: entry, runner: entry, temporal: entry }),
});
export type TeamStorageManifest = z.infer<typeof TeamStorageManifestSchema>;
const inside = (parent: string, child: string) => parent === child || child.startsWith(`${parent}/`);
const fileIdentity = (info: { dev: number; ino: number; birthtimeMs: number }) => {
  if (!Number.isFinite(info.birthtimeMs) || info.birthtimeMs <= 0) throw new Error('Private storage requires filesystem creation-time identity');
  return `${info.dev}:${info.ino}:${info.birthtimeMs}`;
};
export function assertTeamStorageOperator(uid = process.getuid?.(), gid = process.getgid?.()) {
  if (process.platform !== 'linux' || uid !== 1000 || gid !== 1000) throw new Error('The private bind-store profile requires the Linux operator and supported images to use UID/GID 1000:1000');
}
async function privateDirectory(path: string) {
  await canonical(path, true); const info = await lstat(path);
  if (info.uid !== process.getuid?.() || info.gid !== process.getgid?.() || (info.mode & 0o077)) throw new Error('Private bind-store roots and parents must be owned by this operator with mode 0700');
  return { path, identity: fileIdentity(info) };
}
export function teamStorageOverlay(manifest: TeamStorageManifest) {
  return { services: Object.fromEntries((['api', 'runner', 'temporal'] as const).map(service => [service, {
    volumes: [{ type: 'bind', source: manifest.roots[service].path, target: service === 'temporal' ? '/home/temporal' : '/app/data', bind: { create_host_path: false } }],
  }])) };
}
async function record(path: string) {
  await recoverInterruptedRecoveryPublication(path); const bytes = await readPrivateRecoveryRecord(path);
  if (!bytes) return undefined;
  try { return JSON.parse(bytes.toString('utf8')) as unknown; } catch { throw new Error('Invalid private storage publication; preserve its files for inspection'); }
}

/** Explicit fresh-installation profile. Never migrates named volumes, creates
 * missing retained roots, changes ownership, or adopts an interrupted root. */
export async function configureTeamStorage(options: { installationDirectory: string; binding: InstallationBinding; dataDirectory?: string; fresh: boolean }): Promise<TeamStorageManifest | undefined> {
  const installationDirectory = resolve(options.installationDirectory), manifestFile = join(installationDirectory, TEAM_STORAGE_MANIFEST), overlayFile = join(installationDirectory, TEAM_STORAGE_OVERLAY);
  const retained = await record(manifestFile);
  if (!retained && !options.dataDirectory) {
    if (await record(join(installationDirectory, pendingName)) || await record(overlayFile)) throw new Error('Incomplete private storage publication requires its original explicit data directory');
    return undefined;
  }
  assertTeamStorageOperator(); await privateDirectory(installationDirectory);
  if (retained) {
    const parsed = TeamStorageManifestSchema.safeParse(retained); if (!parsed.success) throw new Error('Unsupported private storage manifest'); const value = parsed.data;
    if (value.installationDirectory !== installationDirectory || JSON.stringify(value.binding) !== JSON.stringify(options.binding) || options.dataDirectory && resolve(options.dataDirectory) !== value.directory.path) throw new Error('Requested storage differs from this installation’s retained physical profile');
    for (const expected of [value.parent, value.directory, ...Object.values(value.roots)]) {
      const observed = await privateDirectory(expected.path); if (observed.identity !== expected.identity) throw new Error('A private storage root or parent was replaced; setup cannot recreate or adopt it');
    }
    await writeImmutableRecoveryRecord(overlayFile, teamStorageOverlay(value));
    return value;
  }
  if (!options.fresh) throw new Error('Existing installations need a separately reviewed storage migration; setup does not replace named volumes');
  const dataDirectory = absolute.parse(resolve(options.dataDirectory!));
  if ([installationDirectory, options.binding.controlDirectory].some(path => inside(path, dataDirectory) || inside(dataDirectory, path))) throw new Error('Private data must be separate from installation configuration and lifecycle authority');
  const parent = await privateDirectory(dirname(dataDirectory));
  if (await record(join(installationDirectory, pendingName))) throw new Error('Interrupted storage provisioning is preserved; inspect it and use a separate fresh installation, never adopt replacement paths');
  if (await lstat(dataDirectory).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; })) throw new Error('Fresh private data directory must not exist');
  await writeImmutableRecoveryRecord(join(installationDirectory, pendingName), { version: 1, installationDirectory, binding: options.binding, dataDirectory, parent });
  await mkdir(dataDirectory, { mode: 0o700 }); await syncDirectory(parent.path);
  const roots = {} as TeamStorageManifest['roots'];
  for (const service of ['api', 'runner', 'temporal'] as const) { const path = join(dataDirectory, service); await mkdir(path, { mode: 0o700 }); roots[service] = await privateDirectory(path); }
  await syncDirectory(dataDirectory);
  const value = TeamStorageManifestSchema.parse({ version: 1, profile: 'linux-private-bind-stores@1', installationDirectory, binding: options.binding, operatorUid: 1000, operatorGid: 1000, parent, directory: await privateDirectory(dataDirectory), roots });
  await writeImmutableRecoveryRecord(manifestFile, value); await writeImmutableRecoveryRecord(overlayFile, teamStorageOverlay(value));
  return value;
}
