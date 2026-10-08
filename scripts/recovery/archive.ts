import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { HarnessConfigurationSchema } from '../../apps/harness/src/config.js';
import { EngineeringConfigurationSchema } from '../../packages/contracts/src/index.js';
import { DeliveryConfigurationSchema } from '../../packages/delivery/src/index.js';
import { InstallationBindingSchema, installationFromEnvironment } from '../../packages/installation/src/index.js';
import { SubscriptionRecoverySourceSchema, assertSubscriptionCaptureLayout, inspectSubscriptionRecoverySource, selectedSubscriptionConnections, type SubscriptionRetirementInspection } from './subscription.js';

const identifier = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const absolute = z.string().max(4096).refine(value => isAbsolute(value) && resolve(value) === value && value !== '/', 'Use a canonical, non-root absolute path');
const component = z.enum(['artifacts', 'runner', 'temporal', 'harness', 'engineering', 'delivery', 'repositories', 'configuration']);
const components = component.options;
const rootSchema = z.strictObject({ id: identifier, path: absolute, components: z.array(component).min(1) });
export const RecoveryConfigurationSchema = z.strictObject({
  version: z.literal(1), installationId: identifier,
  lifecycle: z.strictObject({ bindingFile: absolute, binding: InstallationBindingSchema }).optional(),
  inspection: z.strictObject({ manifestFile: absolute }).optional(),
  subscription: SubscriptionRecoverySourceSchema.optional(),
  database: z.strictObject({ host: z.literal('127.0.0.1'), port: z.number().int().min(1).max(65535), name: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/), user: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/), passwordEnvironment: z.string().regex(/^[A-Z][A-Z0-9_]+$/) }),
  roots: z.array(rootSchema).min(1).max(100),
  mounts: z.array(z.strictObject({ runtimePath: absolute, hostPath: absolute })).max(100),
  temporal: z.strictObject({ directory: absolute, address: z.string().min(1), namespace: z.string().min(1), databaseFile: z.literal('temporal.db') }),
  absent: z.array(z.strictObject({ component, reason: z.literal('not-installed') })).max(8),
  configuration: z.strictObject({ environment: z.array(absolute).min(1), harness: z.array(absolute), engineering: z.array(absolute), delivery: z.array(absolute) }),
  // Compose service identities must come from the actual installation, including stopped containers.
  stoppedContainers: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/)).max(100),
  limits: z.strictObject({ maxBytes: z.number().int().positive().max(1_000_000_000_000), maxEntries: z.number().int().positive().max(1_000_000), timeoutMs: z.number().int().min(1000).max(3_600_000) }),
}).superRefine((value, context) => {
  if (value.subscription) {
    try { assertSubscriptionCaptureLayout(value.subscription, value.roots); }
    catch { context.addIssue({ code: 'custom', message: 'Subscription registration metadata must be captured separately from every excluded credential path' }); }
  }
  const covered = new Set(value.roots.flatMap(root => root.components));
  const absent = value.absent.map(entry => entry.component);
  if (new Set(value.roots.map(root => root.id)).size !== value.roots.length || new Set(absent).size !== absent.length) context.addIssue({ code: 'custom', message: 'Root and absent component identities must be unique' });
  for (const kind of components) {
    if (covered.has(kind) === absent.includes(kind)) context.addIssue({ code: 'custom', message: `Component ${kind} must be captured or explicitly not installed` });
  }
  for (const required of ['artifacts', 'runner', 'temporal', 'configuration'] as const) if (!covered.has(required)) context.addIssue({ code: 'custom', message: `${required} is required in this PostgreSQL/Temporal profile` });
  for (const kind of ['harness', 'engineering', 'delivery'] as const) if (covered.has(kind) !== Boolean(value.configuration[kind].length)) context.addIssue({ code: 'custom', message: `${kind} requires its exact installed configuration files` });
  for (const [index, root] of value.roots.entries()) if (value.roots.some((other, i) => i !== index && within(other.path, root.path))) context.addIssue({ code: 'custom', message: 'Capture roots must be distinct and non-overlapping' });
  for (const [index, mount] of value.mounts.entries()) if (value.mounts.some((other, i) => i !== index && within(other.runtimePath, mount.runtimePath))) context.addIssue({ code: 'custom', message: 'Runtime mount mappings must be distinct and non-overlapping' });
});
export type RecoveryConfiguration = z.infer<typeof RecoveryConfigurationSchema>;

export const RecoveryInventoryEntrySchema = z.strictObject({
  path: z.string().min(1).max(8192).refine(value => !isAbsolute(value) && !value.split('/').some(part => !part || part === '.' || part === '..') && !value.includes('\\') && !/[\x00-\x1f]/.test(value)),
  type: z.enum(['file', 'directory']), mode: z.number().int().min(0).max(0o777), size: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
});
const entrySchema = RecoveryInventoryEntrySchema;
type Entry = z.infer<typeof entrySchema>;
const manifestSchema = z.strictObject({
  format: z.literal('coform-offline-archive@1'), archiveId: z.string().uuid(), createdAt: z.string().datetime(),
  sourceRevision: z.string().regex(/^[a-f0-9]{40,64}$/), configuration: RecoveryConfigurationSchema,
  entries: z.array(entrySchema).min(1).max(1_000_001),
  quiescence: z.literal('operator-confirmed-with-read-only-preflight'),
  activation: z.literal('not-authorized-physical-bindings-require-review'),
  authentication: z.literal('clear-sessions-and-login-transactions-before-activation'),
});
type Manifest = z.infer<typeof manifestSchema>;
export interface RecoveryAdapter {
  checkQuiescence(config: RecoveryConfiguration): Promise<void>;
  dumpDatabase(config: RecoveryConfiguration, destination: string): Promise<void>;
  verifyDatabaseDump(path: string): Promise<void>;
}
function within(parent: string, child: string): boolean { return child === parent || child.startsWith(parent + sep); }
function digest(bytes: Buffer | string): string { return createHash('sha256').update(bytes).digest('hex'); }
function failure(message: string): never { throw new Error(message); }
function checkTime(deadline: number, signal?: AbortSignal) { signal?.throwIfAborted(); if (Date.now() >= deadline) failure('Recovery operation exceeded its time limit'); }
export type RecoveryInspectionLimits = { deadline?: number; signal?: AbortSignal };

/** Never follow an ancestor symlink, including a symlink to an otherwise safe directory. */
export async function canonical(path: string, directory?: boolean): Promise<void> {
  absolute.parse(path);
  let current = '/';
  for (const segment of path.slice(1).split('/')) {
    current = join(current, segment);
    const info = await lstat(current);
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) failure('A recovery path contains a link or special file');
    if (info.nlink > 1 && info.isFile()) failure('Hard-linked files are unsupported by the recovery profile');
  }
  const info = await lstat(path);
  if (directory !== undefined && info.isDirectory() !== directory) failure('A recovery path has the wrong file type');
  if (await realpath(path) !== path) failure('A recovery path is not canonical');
}
async function privateDirectory(path: string): Promise<void> {
  await canonical(path, true);
  const info = await lstat(path);
  if ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) failure('Archive directories must be owned by this operator and mode 0700');
}
async function destinationAbsent(path: string): Promise<void> {
  absolute.parse(path);
  await privateDirectory(dirname(path));
  try { await lstat(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  failure('Recovery destination already exists; refusing to overwrite it');
}
async function readRegular(path: string, limit: number): Promise<Buffer> {
  await canonical(path, false);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size > limit) failure('Recovery file exceeds its limit or changed type');
    const bytes = await file.readFile(); const after = await file.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || bytes.length !== before.size) failure('A source file changed while being read');
    return bytes;
  } finally { await file.close(); }
}
async function writePrivate(path: string, bytes: Buffer | string, mode = 0o600): Promise<void> {
  const file = await open(path, 'wx', mode);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
}
async function fileSnapshot(path: string, limit: number, deadline: number, destination?: string, mode = 0o600, signal?: AbortSignal): Promise<{ size: number; sha256: string }> {
  checkTime(deadline, signal);
  await canonical(path, false);
  const source = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let output: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const before = await source.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size > limit) failure('Recovery file exceeds its limit or changed type');
    if (destination) output = await open(destination, 'wx', mode);
    const hash = createHash('sha256'); let size = 0;
    // Explicit bounded reads preserve the descriptor for the final identity
    // check and observe cancellation between every local filesystem operation.
    const buffer = Buffer.alloc(Math.min(256 * 1024, Math.max(before.size, 1)));
    for (;;) {
      checkTime(deadline, signal);
      const { bytesRead } = await source.read(buffer, 0, buffer.length, size);
      checkTime(deadline, signal);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > limit) failure('Recovery file exceeded its byte limit while reading');
      const bytes = buffer.subarray(0, bytesRead); hash.update(bytes);
      if (output) await output.writeFile(bytes);
    }
    const after = await source.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || size !== before.size) failure('A source file changed while being read');
    await output?.sync();
    return { size, sha256: hash.digest('hex') };
  } finally { await output?.close(); await source.close(); }
}
async function syncDirectory(path: string): Promise<void> { const handle = await open(path, 'r'); try { await handle.sync(); } finally { await handle.close(); } }

/** Capture every byte and empty directory; no filters silently omit journals, secrets or Git objects. */
async function inventory(config: RecoveryConfiguration, deadline: number, copyRoot?: string, signal?: AbortSignal, omitTemporalContents?: string): Promise<Entry[]> {
  const entries: Entry[] = []; let size = 0;
  async function walk(source: string, archivePath: string): Promise<void> {
    checkTime(deadline, signal);
    if (entries.length >= config.limits.maxEntries) failure('Recovery inventory exceeded its entry limit');
    await canonical(source);
    const info = await lstat(source);
    const mode = info.mode & 0o777;
    if (info.isDirectory()) {
      entries.push({ path: archivePath, type: 'directory', mode, size: 0, sha256: null });
      if (copyRoot) await mkdir(join(copyRoot, archivePath), { mode: 0o700 });
      const names = source === omitTemporalContents ? [] : (await readdir(source)).sort();
      for (const name of names) {
        entrySchema.shape.path.parse(name);
        await walk(join(source, name), `${archivePath}/${name}`);
      }
      if (copyRoot) await syncDirectory(join(copyRoot, archivePath));
    } else {
      // External Git stores would otherwise make apparently complete archives irrecoverable.
      if (archivePath.endsWith('/.git') || archivePath.endsWith('/objects/info/alternates')) failure('Git worktrees and alternate object stores need a dedicated recovery profile');
      const snapshot = await fileSnapshot(source, config.limits.maxBytes - size, deadline, copyRoot ? join(copyRoot, archivePath) : undefined, 0o600, signal); size += snapshot.size;
      entries.push({ path: archivePath, type: 'file', mode, ...snapshot });
    }
  }
  for (const root of [...config.roots].sort((a, b) => a.id.localeCompare(b.id))) await walk(root.path, `roots/${root.id}`);
  return entries;
}

/** Read-only complete inventory for a separately reviewed source-progression plan.
 * Call only after stopped-writer checks; lifecycle retirement is proved later. */
export async function captureSourceInventory(configuration: RecoveryConfiguration, limits: RecoveryInspectionLimits = {}): Promise<Entry[]> {
  const config = RecoveryConfigurationSchema.parse(configuration);
  return inventory(config, Math.min(Date.now() + config.limits.timeoutMs, limits.deadline ?? Infinity), undefined, limits.signal);
}

/** Activation retry only: the complete pristine restore must already be pinned.
 * Preserve the Temporal directory entry, but omit only its mutable contents;
 * archive capture and verification never call this selective inventory. */
export async function captureActivationFileInventory(configuration: RecoveryConfiguration, limits: RecoveryInspectionLimits): Promise<Entry[]> {
  const config = RecoveryConfigurationSchema.parse(configuration);
  const mount = config.mounts.find(value => within(value.runtimePath, config.temporal.directory));
  const path = mount ? join(mount.hostPath, relative(mount.runtimePath, config.temporal.directory)) : config.temporal.directory;
  if (mount && path !== config.temporal.directory && config.roots.some(root => within(root.path, config.temporal.directory))) failure('Temporal path has ambiguous host and runtime interpretations');
  if (!config.roots.some(root => within(root.path, path) && root.components.includes('temporal'))) failure('Mutable Temporal directory is outside its declared component root');
  if (Object.values(config.configuration).flat().some(file => within(path, file)) || config.roots.some(root => within(path, root.path) && root.path !== path) || config.roots.some(root => root.path === path && root.components.some(component => component !== 'temporal'))) failure('The mutable Temporal directory also contains another declared recovery component');
  await canonical(path, true);
  return inventory(config, Math.min(Date.now() + config.limits.timeoutMs, limits.deadline ?? Infinity), undefined, limits.signal, path);
}

/** Check actual worker configs so a repository or journal outside declared roots cannot disappear. */
export async function validateBindings(config: RecoveryConfiguration, limits: RecoveryInspectionLimits = {}, options: { subscriptionRetirement?: SubscriptionRetirementInspection } = {}): Promise<void> {
  const bounded = () => checkTime(limits.deadline ?? Infinity, limits.signal); bounded();
  if (config.inspection) await import('./inventory.js').then(module => module.validateRecoveryInspection(config, limits, options));
  const configured = new Set<string>();
  const requirePath = async (path: string, kind?: z.infer<typeof component>) => {
    bounded();
    absolute.parse(path);
    const mount = config.mounts.find(mount => within(mount.runtimePath, path));
    const hostPath = mount ? join(mount.hostPath, relative(mount.runtimePath, path)) : path;
    if (!config.roots.some(root => within(root.path, hostPath) && (!kind || root.components.includes(kind)))) failure('Configured durable path is missing from the component inventory');
    await canonical(hostPath); configured.add(path);
  };
  for (const root of config.roots) {
    bounded();
    const configurationOnly = root.components.length === 1 && root.components[0] === 'configuration';
    await canonical(root.path, configurationOnly ? undefined : true);
    const info = await lstat(root.path);
    // The installer's .env is beside checkout dependencies, not inside a data
    // directory. Capture that exact file without traversing unrelated siblings.
    if (info.isFile() && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())) failure('Standalone configuration files must be private and owned by this operator');
  }
  for (const mount of config.mounts) {
    bounded();
    if (!config.roots.some(root => within(root.path, mount.hostPath))) failure('Runtime mount mapping is outside the inventory');
    await canonical(mount.hostPath, true);
  }
  await requirePath(config.temporal.directory, 'temporal');
  await canonical(join(config.temporal.directory, config.temporal.databaseFile), false);
  for (const file of Object.values(config.configuration).flat()) await requirePath(file, 'configuration');
  const environment: Record<string, string> = {};
  const environments: Record<string, string | undefined>[] = [];
  for (const file of config.configuration.environment) {
    bounded();
    const parsed = parseEnv((await readRegular(file, 5_000_000)).toString('utf8'));
    environments.push(parsed); Object.assign(environment, parsed);
  }
  const subscription = selectedSubscriptionConnections(environments);
  if (Boolean(subscription) !== Boolean(config.subscription)) failure('Subscription workers require explicit registration-only recovery metadata');
  if (subscription && config.subscription) {
    if (subscription.credentialDirectory !== config.subscription.credentialDirectory) failure('Subscription credential directory differs from recovery metadata');
    await inspectSubscriptionRecoverySource({ source: config.subscription, roots: config.roots, connections: subscription.connections, ...(options.subscriptionRetirement ? { retirement: options.subscriptionRetirement } : {}) }, limits);
  }
  const guarded = environments.some(value => value['COFORM_INSTALLATION_PROFILE'] === 'private-team' || value['NODE_ENV'] === 'production' || value['COFORM_OIDC_CONFIG'] || value['COFORM_INSTALLATION_BINDING']);
  if (guarded && !config.lifecycle) failure('Private-team capture requires its explicit external installation lifecycle binding');
  if (config.lifecycle) {
    const { bindingFile, binding } = config.lifecycle;
    if (config.roots.some(root => within(root.path, binding.controlDirectory) || within(binding.controlDirectory, root.path) || within(root.path, bindingFile))) failure('Installation fencing authority must stay outside captured roots');
    if (environment['COFORM_INSTALLATION_BINDING'] !== bindingFile || environments.some(value => value['COFORM_INSTALLATION_BINDING'] && value['COFORM_INSTALLATION_BINDING'] !== bindingFile)) failure('Captured services do not share the declared installation lifecycle binding');
    const installed = await installationFromEnvironment({ COFORM_INSTALLATION_PROFILE: 'private-team', COFORM_INSTALLATION_BINDING: bindingFile });
    if (!installed || JSON.stringify(installed.binding) !== JSON.stringify(binding)) failure('Installation lifecycle manifest differs from the active installed binding');
  }
  if (!environment['DATABASE_URL']) failure('The source configuration must explicitly bind DATABASE_URL');
  let database: URL;
  try { database = new URL(environment['DATABASE_URL']); } catch { return failure('The configured database URL is invalid'); }
  if (!['postgres:', 'postgresql:'].includes(database.protocol) || decodeURIComponent(database.pathname.slice(1)) !== config.database.name || decodeURIComponent(database.username) !== config.database.user) failure('PostgreSQL capture identity differs from the installed database binding');
  // Compose's internal address is distinct from the operator's loopback port.
  if (!['postgres', '127.0.0.1', 'localhost'].includes(database.hostname)) failure('Remote PostgreSQL needs a separately certified recovery profile');
  if (database.hostname !== 'postgres' && Number(database.port || 5432) !== config.database.port) failure('PostgreSQL capture port differs from the installed database binding');
  for (const [key, kind] of [['COFORM_ARTIFACT_DIR', 'artifacts'], ['COFORM_RUNNER_DATA_DIR', 'runner']] as const) {
    if (!environment[key]) failure('Recovery requires explicit artifact and runner paths; resolve service defaults and container mount paths first');
    await requirePath(environment[key], kind);
  }
  if (!environment['TEMPORAL_ADDRESS'] || !environment['TEMPORAL_NAMESPACE']) failure('Recovery requires explicit Temporal target and namespace bindings');
  if (environment['TEMPORAL_ADDRESS'] !== config.temporal.address || environment['TEMPORAL_NAMESPACE'] !== config.temporal.namespace) failure('Temporal storage identity differs from the installed workflow binding');
  // Unknown durable-path variables must be made explicit before expanding this recovery profile.
  const known = new Set(['COFORM_SUBSCRIPTION_CONFIG', 'COFORM_SUBSCRIPTION_DATA_DIR', 'COFORM_DOCUMENT_PROVIDER_CONFIG', 'COFORM_ARTIFACT_DIR', 'COFORM_RUNNER_DATA_DIR', 'COFORM_HARNESS_CONFIG', 'COFORM_DELIVERY_CONFIG', 'COFORM_ENGINEERING_CONFIG', 'COFORM_OIDC_CONFIG']);
  for (const key of Object.keys(environment)) if ((/^COFORM_.*_(DIR|ROOT|PATH|CONFIG)$/.test(key) || key === 'PGLITE_DATA_DIR') && !known.has(key)) failure('An unrecognized durable-path setting requires an updated recovery profile');
  for (const file of config.configuration.harness) {
    const value = HarnessConfigurationSchema.parse(JSON.parse((await readRegular(file, 5_000_000)).toString('utf8')));
    await requirePath(value.directory, 'harness');
    for (const project of value.projects) await requirePath(project.rootPath, 'repositories');
  }
  const engineeringRepositories: { id: string; revision: number }[] = [];
  for (const file of config.configuration.engineering) {
    const value = EngineeringWorkerConfigSchema.parse(JSON.parse((await readRegular(file, 5_000_000)).toString('utf8')));
    engineeringRepositories.push(...value.repositories);
    await requirePath(value.dataRoot, 'engineering'); await requirePath(value.candidateJournalRoot, 'engineering');
    for (const repository of value.repositories) { await requirePath(repository.rootPath, 'repositories'); await requirePath(repository.effectLockPath, 'engineering'); }
  }
  const deliveryRepositories: { id: string; revision: number }[] = [];
  const deliveryEnvironments: { id: string; revision: number }[] = [];
  for (const file of config.configuration.delivery) {
    const value = DeliveryWorkerConfigSchema.parse(JSON.parse((await readRegular(file, 5_000_000)).toString('utf8')));
    deliveryRepositories.push(...value.repositories); deliveryEnvironments.push(...value.environments);
    await requirePath(value.dataRoot, 'delivery');
    if (value.engineeringJournalRoot) await requirePath(value.engineeringJournalRoot, 'engineering');
    for (const repository of value.repositories) { await requirePath(repository.rootPath, 'repositories'); if (repository.effectLockPath) await requirePath(repository.effectLockPath); }
    for (const environment of value.environments) await requirePath(environment.rootPath, 'delivery');
  }
  for (const environment of environments) {
    for (const key of Object.keys(environment)) if ((/^COFORM_.*_(DIR|ROOT|PATH|CONFIG)$/.test(key) || key === 'PGLITE_DATA_DIR') && !known.has(key)) failure('An unrecognized durable-path setting requires an updated recovery profile');
    for (const [key, kind] of [['COFORM_HARNESS_CONFIG', 'harness'], ['COFORM_DELIVERY_CONFIG', 'delivery'], ['COFORM_ENGINEERING_CONFIG', 'engineering']] as const) {
      const value = environment[key]; if (!value) continue;
      if (!config.configuration[kind].length) failure('An installed component cannot be declared absent');
      if (value.trim().startsWith('{')) {
        if (kind !== 'engineering') failure('Inline worker configuration is unsupported; supply its exact private configuration file');
        // API engineering metadata is inline; all registered repositories must have archived worker bindings.
        const metadata = EngineeringConfigurationSchema.parse(JSON.parse(value));
        if (metadata.repositories.some(repository => !engineeringRepositories.some(binding => binding.id === repository.id && binding.revision === repository.revision))) failure('Inline engineering metadata has a missing or mismatched worker binding');
      } else if (!config.configuration[kind].includes(value) || !configured.has(value)) failure('An installed worker configuration was omitted from recovery inventory');
    }
    if (environment['COFORM_HARNESS_URL'] && !config.configuration.harness.length) failure('An installed harness cannot be declared absent');
    if (environment['COFORM_DELIVERY_BINDINGS']) {
      if (!config.configuration.delivery.length) failure('An installed delivery component cannot be declared absent');
      const metadata = DeliveryConfigurationSchema.parse(JSON.parse(environment['COFORM_DELIVERY_BINDINGS']));
      if (metadata.repositories.some(repository => !deliveryRepositories.some(binding => binding.id === repository.id && binding.revision === repository.revision)) || metadata.environments.some(environment => !deliveryEnvironments.some(binding => binding.id === environment.id && binding.revision === environment.revision))) failure('Inline delivery metadata has a missing or mismatched worker binding');
    }
  }
}

export async function captureArchive(input: { configuration: unknown; destination: string; sourceRevision: string; quiesced: boolean; adapter: RecoveryAdapter; limits?: RecoveryInspectionLimits }): Promise<{ archiveId: string; manifestSha256: string; files: number; bytes: number }> {
  if (!input.quiesced) failure('Stop all writers and explicitly attest quiescence before capture');
  const config = RecoveryConfigurationSchema.parse(input.configuration);
  const deadline = Math.min(Date.now() + config.limits.timeoutMs, input.limits?.deadline ?? Infinity), signal = input.limits?.signal;
  const limits = { deadline, ...(signal ? { signal } : {}) }; checkTime(deadline, signal);
  if (!/^[a-f0-9]{40,64}$/.test(input.sourceRevision)) failure('Capture requires the exact installed source revision');
  await destinationAbsent(input.destination);
  if (config.roots.some(root => within(root.path, input.destination) || within(input.destination, root.path)) || config.subscription && (within(config.subscription.credentialDirectory, input.destination) || within(input.destination, config.subscription.credentialDirectory))) failure('Archive destination overlaps installed data');
  await validateBindings(config, limits);
  if (config.inspection) await import('./inventory.js').then(module => module.validateRecoveryInspection(config, limits, { sourceRevision: input.sourceRevision }));
  checkTime(deadline, signal);
  await input.adapter.checkQuiescence(config);
  const before = await inventory(config, deadline, undefined, signal);
  const temporary = join(dirname(input.destination), `.coform-backup-${randomUUID()}`);
  await mkdir(temporary, { mode: 0o700 });
  try {
    await mkdir(join(temporary, 'roots'), { mode: 0o700 });
    const copied = await inventory(config, deadline, temporary, signal);
    if (JSON.stringify(before) !== JSON.stringify(copied)) failure('Installed state changed during capture');
    const databasePath = join(temporary, 'postgres.dump');
    await input.adapter.dumpDatabase(config, databasePath);
    checkTime(deadline, signal);
    await chmod(databasePath, 0o600);
    const database = await fileSnapshot(databasePath, config.limits.maxBytes, deadline, undefined, undefined, signal);
    const dump = await open(databasePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { const header = Buffer.alloc(5); await dump.read(header, 0, 5, 0); if (!header.equals(Buffer.from('PGDMP'))) failure('PostgreSQL dump is not in custom archive format'); } finally { await dump.close(); }
    await input.adapter.verifyDatabaseDump(databasePath);
    checkTime(deadline, signal);
    await input.adapter.checkQuiescence(config);
    // The fencing authority deliberately is not copied. Recheck its external
    // binding so a concurrent retirement cannot silently produce an active archive.
    if (config.lifecycle || config.subscription) await validateBindings(config, limits);
    const after = await inventory(config, deadline, undefined, signal);
    if (JSON.stringify(before) !== JSON.stringify(after)) failure('Installed state changed during database capture');
    checkTime(deadline, signal);
    const entries = [...copied, { path: 'postgres.dump', type: 'file' as const, mode: 0o600, ...database }];
    const bytes = entries.reduce((total, entry) => total + entry.size, 0);
    if (bytes > config.limits.maxBytes) failure('Combined archive exceeded its byte limit');
    const manifest: Manifest = { format: 'coform-offline-archive@1', archiveId: randomUUID(), createdAt: new Date().toISOString(), sourceRevision: input.sourceRevision, configuration: config, entries, quiescence: 'operator-confirmed-with-read-only-preflight', activation: 'not-authorized-physical-bindings-require-review', authentication: 'clear-sessions-and-login-transactions-before-activation' };
    const encoded = JSON.stringify(manifest, null, 2) + '\n'; const manifestSha256 = digest(encoded);
    await writePrivate(join(temporary, 'manifest.json'), encoded);
    await writePrivate(join(temporary, 'manifest.sha256'), manifestSha256 + '\n');
    await syncDirectory(join(temporary, 'roots')); await syncDirectory(temporary);
    // The private parent must remain under sole operator control during capture.
    await destinationAbsent(input.destination);
    checkTime(deadline, signal);
    await rename(temporary, input.destination); await syncDirectory(dirname(input.destination));
    return { archiveId: manifest.archiveId, manifestSha256, files: entries.filter(entry => entry.type === 'file').length, bytes };
  } catch (error) { await rm(temporary, { recursive: true, force: true }); throw error; }
}

export async function verifyArchive(path: string, expectedManifestSha256: string, limits: RecoveryInspectionLimits = {}): Promise<Manifest> {
  checkTime(limits.deadline ?? Infinity, limits.signal);
  if (!/^[a-f0-9]{64}$/.test(expectedManifestSha256)) failure('Supply the manifest checksum retained separately from the archive');
  await privateDirectory(path);
  const bytes = await readRegular(join(path, 'manifest.json'), 64_000_000);
  if (digest(bytes) !== expectedManifestSha256 || (await readRegular(join(path, 'manifest.sha256'), 65)).toString('utf8').trim() !== expectedManifestSha256) failure('Archive manifest checksum differs');
  const manifest = manifestSchema.parse(JSON.parse(bytes.toString('utf8')));
  const deadline = Math.min(Date.now() + manifest.configuration.limits.timeoutMs, limits.deadline ?? Infinity);
  const seen = new Set(['manifest.json', 'manifest.sha256', 'roots']); let total = 0;
  for (const entry of manifest.entries) {
    checkTime(deadline, limits.signal);
    if (seen.has(entry.path)) failure('Duplicate archive entry');
    if (entry.path !== 'postgres.dump' && !manifest.configuration.roots.some(root => within(`roots/${root.id}`, entry.path))) failure('Archive entry has no registered root');
    seen.add(entry.path);
    const source = join(path, entry.path); await canonical(source, entry.type === 'directory');
    const permissions = await lstat(source);
    if ((permissions.mode & 0o077) !== 0 || permissions.uid !== process.getuid?.()) failure('Archived payload permissions must remain private to this operator');
    if (entry.type === 'file') {
      total += entry.size;
      if (total > manifest.configuration.limits.maxBytes || entry.sha256 === null) failure('Archive inventory exceeds its bound');
      const actual = await fileSnapshot(source, entry.size, deadline, undefined, 0o600, limits.signal);
      if (actual.size !== entry.size || actual.sha256 !== entry.sha256) failure('Archive data checksum differs');
    } else if (entry.size !== 0 || entry.sha256 !== null) failure('Malformed directory inventory');
  }
  if (!seen.has('postgres.dump') || manifest.configuration.roots.some(root => !seen.has(`roots/${root.id}`))) failure('Archive inventory omits mandatory state');
  let count = 0;
  async function extras(directory: string, prefix = ''): Promise<void> {
    for (const name of await readdir(directory)) {
      checkTime(deadline, limits.signal); if (++count > manifest.configuration.limits.maxEntries + 4) failure('Archive has too many entries');
      const entry = prefix ? `${prefix}/${name}` : name;
      if (!seen.has(entry)) failure('Archive contains unrecorded data');
      const full = join(directory, name); await canonical(full);
      const info = await lstat(full);
      if ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) failure('Archived payload permissions must remain private to this operator');
      if (info.isDirectory()) await extras(full, entry);
    }
  }
  await extras(path);
  return manifest;
}

/** Restore only into a new quarantine tree; never rewrite historical roots or effect identities. */
export async function stageRestore(input: { archive: string; destination: string; manifestSha256: string }): Promise<{ archiveId: string; files: number; activation: 'blocked' }> {
  const manifest = await verifyArchive(input.archive, input.manifestSha256);
  await destinationAbsent(input.destination);
  const subscriptionRoot = manifest.configuration.subscription?.credentialDirectory;
  if (subscriptionRoot && (within(subscriptionRoot, input.destination) || within(input.destination, subscriptionRoot))) failure('Restore destination overlaps excluded subscription credentials');
  if (within(input.archive, input.destination) || within(input.destination, input.archive) || manifest.configuration.roots.some(root => within(root.path, input.destination) || within(input.destination, root.path))) failure('Restore destination overlaps archive or installed data');
  const temporary = join(dirname(input.destination), `.coform-restore-${randomUUID()}`);
  const deadline = Date.now() + manifest.configuration.limits.timeoutMs;
  await mkdir(temporary, { mode: 0o700 });
  try {
    await mkdir(join(temporary, 'roots'), { mode: 0o700 });
    for (const entry of manifest.entries) {
      const destination = join(temporary, entry.path);
      if (entry.type === 'directory') await mkdir(destination, { mode: 0o700 });
      else {
        const actual = await fileSnapshot(join(input.archive, entry.path), entry.size, deadline, destination, entry.mode & 0o111 ? 0o700 : 0o600);
        if (actual.sha256 !== entry.sha256 || actual.size !== entry.size) failure('Archive changed during restore');
      }
    }
    // Verify copied bytes before exposing a ready directory, including all Git objects and journals.
    for (const entry of manifest.entries) if (entry.type === 'file' && (await fileSnapshot(join(temporary, entry.path), entry.size, deadline)).sha256 !== entry.sha256) failure('Restored bytes failed verification');
    await writePrivate(join(temporary, 'RESTORE-NOT-ACTIVATED.json'), JSON.stringify({ archiveId: manifest.archiveId, manifestSha256: input.manifestSha256, sourceRevision: manifest.sourceRevision, originalRoots: manifest.configuration.roots, originalDatabase: manifest.configuration.database, authentication: manifest.authentication, activation: 'blocked', reason: 'Review physical Git identities, exact historical bindings, external effects, PostgreSQL restore and credentials before any service starts.' }, null, 2) + '\n');
    for (const entry of [...manifest.entries].reverse()) if (entry.type === 'directory') await syncDirectory(join(temporary, entry.path));
    await syncDirectory(join(temporary, 'roots')); await syncDirectory(temporary); await destinationAbsent(input.destination);
    await rename(temporary, input.destination); await syncDirectory(dirname(input.destination));
    return { archiveId: manifest.archiveId, files: manifest.entries.filter(entry => entry.type === 'file').length, activation: 'blocked' };
  } catch (error) { await rm(temporary, { recursive: true, force: true }); throw error; }
}
