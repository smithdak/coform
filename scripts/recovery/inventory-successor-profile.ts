import { lstat, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { readContainerActivationVerification, inspectRecordedContainerActivation } from '../release/activation-container.js';
import { verifyBuiltRelease } from '../release/image.js';
import { validatedActivatedService } from './activation-service.js';
import { activationDigest } from './activation-state.js';
import { openActivationDatabase } from './activation-database.js';
import { restoredPath } from './activation-inventory.js';
import { temporalContainerBinding } from './activation.js';
import { inspectRecoveryTemporalContainer } from './activation-temporal-container.js';
import { canonical, RecoveryConfigurationSchema } from './archive.js';
import { composeContainerDigest, containerEnvironment, inspectComposeContainer, loopbackContainerPort, resolveContainerStore, type InspectionLimits } from './inventory-compose.js';
import { encodeInventoryEnvironment, InventoryDigestSchema, InventoryPathSchema, inventoryBounded, inventoryObjectDigest, inventoryParse, readInventoryFile } from './inventory-common.js';
import { HostProcessEvidenceSchema, HostSupervisorSelectionSchema, inspectCompiledHostSupervisor } from './inventory-host.js';
import type { InspectedRecoveryConfiguration } from './inventory-profile.js';
import { assertSuccessorPostgresContinuity } from './inventory-successor-postgres.js';
import { inspectSuccessorTargetConfigurations } from './inventory-successor-targets.js';
import { maximumSuccessorAuthorityFiles, successorAuthorityCollector } from './inventory-successor-bounds.js';
import { inspectTemporalOperationJournal } from './temporal-operations.js';
import { captureSubscriptionMetadata, selectedSubscriptionConnections } from './subscription.js';
import { assertSubscriptionRecoveryEngineeringCurrent } from '../provider-setup/subscription-recovery-publish.js';
import { readSubscriptionRecoveryPlan } from './subscription-recovery.js';
import { assertSubscriptionActivationCurrent } from './subscription-activation.js';

export const successorCore = ['api', 'runner', 'realtime', 'workflow'] as const;
export const RecoveryContainerInventorySelectionSchema = z.strictObject({
  version: z.literal(1), profile: z.literal('linux-recovery-containers@1'),
  staged: InventoryPathSchema, directory: InventoryPathSchema,
  launchDirectories: z.strictObject({ api: InventoryPathSchema, runner: InventoryPathSchema, realtime: InventoryPathSchema, workflow: InventoryPathSchema }),
  postgresContainer: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/),
  hostSupervisors: z.array(HostSupervisorSelectionSchema).max(2),
  databasePasswordEnvironment: z.string().regex(/^[A-Z][A-Z0-9_]+$/), limits: RecoveryConfigurationSchema.shape.limits,
}).refine(value => new Set(Object.values(value.launchDirectories)).size === 4 && new Set(value.hostSupervisors.map(host => host.service)).size === value.hostSupervisors.length, 'Select every successor service exactly once');
export type RecoveryContainerInventorySelection = z.infer<typeof RecoveryContainerInventorySelectionSchema>;
export const SuccessorHostEvidenceSchema = z.strictObject({ selection: HostSupervisorSelectionSchema, evidence: HostProcessEvidenceSchema, environment: z.record(z.string(), z.string()) });
export const SuccessorDatabaseIdentitySchema = z.strictObject({ systemIdentifier: z.string().regex(/^\d+$/), oid: z.string().regex(/^\d+$/), name: z.string(), schemaVersion: z.literal(4) });
export const SuccessorPhysicalRootSchema = z.strictObject({ path: InventoryPathSchema, identity: z.string(), mode: z.number().int(), uid: z.number().int() });
export type SuccessorHostEvidence = z.infer<typeof SuccessorHostEvidenceSchema>;
export type SuccessorInventoryDependencies = {
  inspectCompiledHost?: typeof inspectCompiledHostSupervisor;
};
const inside = (parent: string, path: string) => path === parent || path.startsWith(parent + '/');
const file = z.strictObject({ path: InventoryPathSchema, digest: InventoryDigestSchema });
export const SuccessorAuthoritySchema = z.strictObject({
  activationPlanDigest: InventoryDigestSchema, generationId: z.uuid(), sourceRevision: z.string().regex(/^[a-f0-9]{40,64}$/),
  database: SuccessorDatabaseIdentitySchema,
  containers: z.array(z.strictObject({ service: z.enum([...successorCore, 'postgres', 'temporal']), identity: z.string(), id: z.string().regex(/^[a-f0-9]{64}$/), authorityDigest: InventoryDigestSchema })).length(6),
  roots: z.array(SuccessorPhysicalRootSchema).min(1).max(100), sourceFiles: z.array(file).max(maximumSuccessorAuthorityFiles), hosts: z.array(SuccessorHostEvidenceSchema).max(2),
});
export type SuccessorAuthority = z.infer<typeof SuccessorAuthoritySchema>;

export async function successorPhysicalRoot(path: string) {
  await canonical(path); const info = await lstat(path);
  if (info.uid !== process.getuid?.() || info.mode & 0o022 || !Number.isFinite(info.birthtimeMs) || info.birthtimeMs <= 0) throw new Error('Successor store must retain operator ownership and physical creation identity');
  return { path, identity: `${info.dev}:${info.ino}:${info.birthtimeMs}`, mode: info.mode, uid: info.uid };
}

/** Bounded identity read, without migrations or a data scan. Ordinary running
 * service traffic is allowed during observation; capture separately quiesces it. */
export async function inspectSuccessorDatabase(url: string, limits: InspectionLimits) {
  const database = openActivationDatabase({ url, role: 'source', limits: { ...limits, maxBytes: 100_000, maxEntities: 10 } });
  try {
    const value = (await database.query<{ systemIdentifier: string; oid: string; name: string; schemaVersion: number; serverVersion: string }>(`SELECT (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier", (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid, current_database() AS name, (SELECT max(version)::int FROM public.schema_migrations) AS "schemaVersion", current_setting('server_version_num') AS "serverVersion"`))[0];
    if (!value || !/^18\d{4}$/.test(value.serverVersion)) throw new Error('Successor inventory requires the supported PostgreSQL 18 database');
    const { serverVersion: _version, ...identity } = value; return SuccessorDatabaseIdentitySchema.parse(identity);
  } finally { await database.close(); }
}

/** Explicit successor topology; never relaxes the ordinary bridge Compose
 * profile, invents omitted optional workers, or reuses archived credentials. */
export async function prepareSuccessorInventory(raw: RecoveryContainerInventorySelection, limits: InspectionLimits, dependencies: SuccessorInventoryDependencies = {}) {
  const input = inventoryParse(RecoveryContainerInventorySelectionSchema, raw, 'successor inventory selection'); inventoryBounded(limits);
  const { plan } = await validatedActivatedService(input.staged, 'api', limits), planDigest = activationDigest(plan);
  if (plan.subscription) await assertSubscriptionActivationCurrent(plan.subscription, { ...limits, maxBytes: input.limits.maxBytes, maxEntities: input.limits.maxEntries });
  if (inside(input.staged, input.directory) || inside(input.directory, input.staged) || inside(plan.replacement.controlDirectory, input.directory) || inside(input.directory, plan.replacement.controlDirectory) || plan.subscription && (inside(plan.subscription.restoration.destination.directory, input.directory) || inside(input.directory, plan.subscription.restoration.destination.directory))) throw new Error('Successor inspection needs a separate private configuration directory');
  if (plan.configuration.services.some(service => service.name === 'harness')) throw new Error('Native harness successor inventory requires a dedicated supported profile');
  const optional = plan.configuration.services.filter(service => service.name === 'engineering' || service.name === 'delivery');
  if (optional.length !== input.hostSupervisors.length || optional.some(service => !input.hostSupervisors.some(host => host.service === service.name))) throw new Error('Every installed successor supervisor requires its exact current process observation');
  const { sourceFiles, read: sourceFile, observe: observeSourceFiles } = successorAuthorityCollector(input.limits, limits);
  const files: Record<string, string> = {}, containers: SuccessorAuthority['containers'] = [], hosts: SuccessorHostEvidence[] = [];
  const roots: InspectedRecoveryConfiguration['roots'] = [];
  async function addRoot(path: string, components: InspectedRecoveryConfiguration['roots'][number]['components']) {
    await canonical(path);
    if (plan.subscription && [plan.subscription.retirement.source.directory, plan.subscription.restoration.destination.directory].some(credentials => inside(path, credentials) || inside(credentials, path))) throw new Error('Successor capture cannot include excluded subscription credentials');
    if (inside(path, plan.replacement.controlDirectory) || inside(plan.replacement.controlDirectory, path) || inside(path, plan.application.directory) || inside(plan.application.directory, path) || path.split('/').includes('node_modules')) throw new Error('Successor capture cannot include runtime source, dependencies or lifecycle authority');
    const existing = roots.find(root => inside(root.path, path));
    if (existing) { existing.components = [...new Set([...existing.components, ...components])]; return; }
    const children = roots.filter(root => inside(path, root.path)); for (const child of children) roots.splice(roots.indexOf(child), 1);
    roots.push({ id: 'temporary', path, components: [...new Set([...components, ...children.flatMap(child => child.components)])] });
  }
  await sourceFile(join(input.staged, 'ACTIVATION-PLAN.json')); await sourceFile(join(input.staged, 'ACTIVATION-VERIFIED.json'));
  if (plan.subscription) {
    const records = [
      { directory: plan.subscription.recovery.directory, names: ['SUBSCRIPTION-RECOVERY-PLAN.json', 'SUBSCRIPTION-RETIRED.json', 'SUBSCRIPTION-RESTORED.json'], locks: ['subscription-recovery.lock'] },
      { directory: plan.subscription.runner.directory, names: ['PREPARED.json', 'configuration.json', 'runner.env', 'engineering.env', 'compose.subscription.json'], locks: [] },
    ];
    if (plan.subscription.engineering) {
      const selected = plan.subscription.engineering, prelude = await readSubscriptionRecoveryPlan(plan.subscription.recovery);
      const current = await assertSubscriptionRecoveryEngineeringCurrent({ directory: selected.directory, acceptedCertificateDigest: selected.certificate.digest, expectedCertificate: selected.certificate, expectedPreparedConfiguration: selected.prepared.configuration, expectedCredentialDirectory: plan.subscription.restoration.destination.directory, expectedContextDigest: plan.subscription.contextDigest, expectedSourceSnapshotDigest: prelude.plan.sourceSnapshotDigest }, { limits: { ...limits, maxBytes: input.limits.maxBytes, maxEntities: input.limits.maxEntries } });
      if (current.evidenceFiles.some(path => ![selected.directory, selected.prepared.directory].includes(dirname(path)))) throw new Error('Engineering certificate evidence escaped its selected directories');
      records.push({ directory: selected.directory, names: current.evidenceFiles.filter(path => dirname(path) === selected.directory).map(path => basename(path)), locks: [] },
        { directory: selected.prepared.directory, names: ['PREPARED.json', 'configuration.json', 'runner.env', 'engineering.env', 'compose.subscription.json'], locks: [] });
    }
    for (const record of records) {
      if ((await readdir(record.directory)).some(name => !record.names.includes(name) && !record.locks.includes(name))) throw new Error('Subscription recovery evidence contains interrupted or unclassified files');
      await addRoot(record.directory, ['configuration']); for (const name of record.names) await sourceFile(join(record.directory, name));
    }
  }
  const temporalJournal = await inspectTemporalOperationJournal(input.staged, limits);
  if (temporalJournal) {
    await addRoot(temporalJournal.directory, ['configuration']);
    for (const path of temporalJournal.files) await sourceFile(path);
  }
  const targetConfigurations = await inspectSuccessorTargetConfigurations(plan, sourceFile);
  if (targetConfigurations) await addRoot(targetConfigurations, ['configuration']);
  for (const root of plan.sourceConfiguration.roots) await addRoot(restoredPath(plan.sourceConfiguration, input.staged, root.path), root.components);
  const rootNames = await readdir(join(input.staged, 'roots'));
  if (inventoryObjectDigest(rootNames.sort()) !== inventoryObjectDigest(plan.sourceConfiguration.roots.map(root => root.id).sort())) throw new Error('Successor restored store inventory has omitted or unclassified roots');
  await addRoot(join(input.staged, 'activation-configuration'), ['configuration']);
  for (const entry of await readdir(input.staged, { withFileTypes: true })) {
    if (['roots', 'activation-configuration'].includes(entry.name) || targetConfigurations && join(input.staged, entry.name) === targetConfigurations) continue;
    if (!entry.isFile() || entry.name.includes('.pending')) throw new Error('Successor staging metadata contains unsupported or interrupted state');
    await addRoot(join(input.staged, entry.name), ['configuration']);
  }
  for (const configured of plan.configuration.files) await sourceFile(join(input.staged, 'activation-configuration', configured.relativePath));
  let releasePackage: string | undefined;
  for (const service of successorCore) {
    const directory = input.launchDirectories[service];
    const observed = await inspectRecordedContainerActivation(directory, limits); await readContainerActivationVerification(directory, limits);
    const launch = observed.plan, actual = observed.actual, selected = plan.configuration.services.find(value => value.name === service)!;
    if (launch.service !== service || launch.request.service !== service || launch.request.staged !== input.staged || launch.activationPlanDigest !== planDigest || launch.configurationDigest !== plan.configuration.digest || launch.generationId !== plan.replacement.generationId || launch.release.verification.revision !== plan.application.revision) throw new Error('Core launch belongs to a different service, activation or release');
    if (releasePackage && releasePackage !== launch.request.releasePackage) throw new Error('Successor core services must use one exact reviewed release package'); releasePackage = launch.request.releasePackage;
    for (const [key, value] of Object.entries(selected.environment)) if (launch.environment[key] !== value) throw new Error('Core service differs from its current compiled authority');
    if (Object.keys(launch.environment).some(key => /^(?:COFORM_|OPENAI_|DATABASE_URL|PGLITE_DATA_DIR)/.test(key) && !(key in selected.environment))) throw new Error('Core service has authority outside its compiled environment');
    files[`${service}.env`] = encodeInventoryEnvironment(selected.environment); files[`container-${service}.json`] = JSON.stringify(actual, null, 2) + '\n';
    containers.push({ service, identity: actual.Id, id: actual.Id, authorityDigest: composeContainerDigest(actual) });
    await addRoot(directory, ['configuration']);
    for (const name of await readdir(directory)) {
      if (name === 'container.lock') continue;
      if (!/^CONTAINER-(?:PLAN|STARTED|CREATED|CONTINUED|OBSERVED|LAUNCHED|VERIFIED|STOPPED|GUARD-\d{4})\.json$/.test(name) && !/^CONTAINER-EPOCH-\d{4}-(?:PLAN|INTENT|CONTINUED|OBSERVED|LAUNCHED|VERIFIED|STOPPED|GUARD-\d{4})\.json$/.test(name)) throw new Error('Container launch has interrupted or unclassified private publication state');
      await sourceFile(join(directory, name));
    }
    await sourceFile(join(input.staged, `CONTAINER-SELECTED-${service}.json`));
  }
  const release = await verifyBuiltRelease(releasePackage!, limits);
  if (release.verification.revision !== plan.application.revision || containers.some(container => successorCore.includes(container.service as typeof successorCore[number]) && JSON.parse(files[`container-${container.service}.json`]!).Image !== release.imageId)) throw new Error('Successor image differs from its verified source release');
  const postgres = await inspectComposeContainer(input.postgresContainer, limits), pgEnvironment = containerEnvironment(postgres), databaseUrl = new URL(plan.replacementDatabaseUrl);
  await assertSuccessorPostgresContinuity(plan, postgres, limits);
  if (JSON.stringify(postgres.Config.Cmd) !== '["postgres"]' || JSON.stringify(postgres.Config.Entrypoint) !== '["docker-entrypoint.sh"]' || postgres.HostConfig.Privileged || postgres.Mounts.length !== 1 || pgEnvironment['PGDATA'] !== '/var/lib/postgresql/18/docker' || decodeURIComponent(databaseUrl.username) !== pgEnvironment['POSTGRES_USER'] || decodeURIComponent(databaseUrl.password) !== pgEnvironment['POSTGRES_PASSWORD'] || databaseUrl.hostname !== '127.0.0.1' || Number(databaseUrl.port || 5432) !== loopbackContainerPort(postgres, 5432)) throw new Error('Successor PostgreSQL transport differs from its exact private binding');
  const pgStore = resolveContainerStore(postgres, pgEnvironment['PGDATA']); if (pgStore.mount.Type === 'volume' && !pgStore.mount.Name) throw new Error('PostgreSQL requires an exact named local volume');
  const database = await inspectSuccessorDatabase(plan.replacementDatabaseUrl, limits);
  if (activationDigest(database) !== activationDigest(plan.database.targetDatabase)) throw new Error('Successor database physical identity differs from activated state');
  containers.push({ service: 'postgres', identity: input.postgresContainer, id: postgres.Id, authorityDigest: composeContainerDigest(postgres) }); files['container-postgres.json'] = JSON.stringify(postgres, null, 2) + '\n';
  const temporal = await inspectRecoveryTemporalContainer(temporalContainerBinding(plan, planDigest), { ...limits, maxBytes: input.limits.maxBytes, maxEntities: input.limits.maxEntries });
  const evidence = JSON.parse(await readInventoryFile(join(input.staged, 'ACTIVATION-VERIFIED.json'), limits)) as { temporal?: { containerId?: string } };
  if (!temporal || temporal.containerId !== evidence.temporal?.containerId) throw new Error('Successor Temporal identity differs from activation verification');
  const actualTemporal = await inspectComposeContainer(temporal.containerId, limits); containers.push({ service: 'temporal', identity: temporal.containerId, id: temporal.containerId, authorityDigest: composeContainerDigest(actualTemporal) }); files['container-temporal.json'] = JSON.stringify(actualTemporal, null, 2) + '\n';
  const configuration = { environment: successorCore.map(service => join(input.directory, `${service}.env`)), engineering: [] as string[], delivery: [] as string[], harness: [] as string[] };
  for (const selected of optional) {
    const host = input.hostSupervisors.find(host => host.service === selected.name)!, environmentFile = join(input.staged, 'activation-configuration', `${selected.name}.environment.json`);
    if (host.checkoutDirectory !== plan.application.directory || inventoryObjectDigest(host.environmentFiles) !== inventoryObjectDigest([environmentFile])) throw new Error('Restored host must select the exact reviewed runtime and compiled JSON environment');
    const observed = await (dependencies.inspectCompiledHost ?? inspectCompiledHostSupervisor)(host, selected.environment, limits);
    if (observed.evidence.executable.path !== plan.application.runtime.path || observed.evidence.executable.identity !== plan.application.runtime.identity || observed.evidence.executable.sha256 !== plan.application.runtime.sha256) throw new Error('Restored host runtime differs from the reviewed activation');
    await observeSourceFiles(observed.sourceFiles);
    hosts.push({ selection: host, evidence: observed.evidence, environment: selected.environment });
    files[`${selected.name}.env`] = encodeInventoryEnvironment(selected.environment); configuration.environment.push(join(input.directory, `${selected.name}.env`));
    const role = selected.name as 'engineering' | 'delivery', path = selected.environment[`COFORM_${role.toUpperCase()}_CONFIG`];
    if (path !== join(input.staged, 'activation-configuration', `${role}.configuration.json`)) throw new Error('Restored worker physical configuration differs from the compiled binding');
    configuration[role].push(path); await sourceFile(path);
  }
  await addRoot(input.directory, ['configuration']);
  const sorted = roots.sort((a, b) => a.path.localeCompare(b.path)).map((root, index) => ({ ...root, id: `root-${index + 1}`, components: [...root.components].sort() }));
  if (sorted.find(root => inside(root.path, plan.temporalDirectory))?.components.join(',') !== 'temporal' || sorted.find(root => inside(root.path, input.directory))?.path !== input.directory) throw new Error('Temporal and inspection require separate complete capture roots');
  const subscription = selectedSubscriptionConnections(plan.configuration.services.map(service => service.environment));
  if (Boolean(subscription) !== Boolean(plan.subscription) || subscription && subscription.credentialDirectory !== plan.subscription!.restoration.destination.directory) throw new Error('Successor subscription store differs from its exact activated authority');
  if (subscription) files['subscription-registration.json'] = (await captureSubscriptionMetadata({ ...subscription, assertActive: () => createInstallationGuard(plan.replacement).assertActive() }, limits)).bytes;
  const resolved = RecoveryConfigurationSchema.parse({ version: 1, installationId: plan.sourceConfiguration.installationId, lifecycle: { bindingFile: plan.bindingFile, binding: plan.replacement }, inspection: { manifestFile: join(input.directory, 'inspection.json') }, ...(subscription ? { subscription: { version: 1, mode: 'registration-only', credentialDirectory: subscription.credentialDirectory, metadataFile: join(input.directory, 'subscription-registration.json') } } : {}), roots: sorted, mounts: [], database: { host: '127.0.0.1', port: Number(databaseUrl.port || 5432), user: decodeURIComponent(databaseUrl.username), name: database.name, passwordEnvironment: input.databasePasswordEnvironment }, temporal: { directory: plan.temporalDirectory, address: plan.request.temporalAddress, namespace: plan.configuration.dispatcher.namespace, databaseFile: 'temporal.db' }, absent: plan.sourceConfiguration.absent, configuration, stoppedContainers: containers.filter(container => container.service !== 'postgres').map(container => container.id), limits: input.limits });
  files['recovery.json'] = JSON.stringify(resolved, null, 2) + '\n';
  await createInstallationGuard(plan.replacement).assertActive();
  const authority = SuccessorAuthoritySchema.parse({ activationPlanDigest: planDigest, generationId: plan.replacement.generationId, sourceRevision: plan.application.revision, database, containers, roots: await Promise.all(sorted.map(root => successorPhysicalRoot(root.path))), sourceFiles: [...new Map(sourceFiles.map(file => [file.path, file])).values()].sort((a, b) => a.path.localeCompare(b.path)), hosts });
  return { configuration: resolved as InspectedRecoveryConfiguration, files, authority };
}
