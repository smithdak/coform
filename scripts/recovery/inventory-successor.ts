import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { inspectRecordedContainerActivation, readContainerActivationVerification } from '../release/activation-container.js';
import { RecoveryConfigurationSchema, validateBindings, type RecoveryConfiguration, type RecoveryInspectionLimits } from './archive.js';
import { withRecoveryLocks } from './authorize-targets.js';
import { composeContainerDigest, inspectComposeContainer, type InspectionLimits } from './inventory-compose.js';
import { InventoryDigestSchema, InventoryPathSchema, inventoryBounded, inventoryDigest, inventoryObjectDigest, inventoryParse, parseInventoryEnvironment, privateInventoryDirectory, readInventoryFile, replaceInventoryFile, syncInventoryDirectory } from './inventory-common.js';
import { inspectCompiledHostSupervisor, validateCompiledHostProcessEvidence } from './inventory-host.js';
import { prepareSuccessorInventory, RecoveryContainerInventorySelectionSchema, SuccessorAuthoritySchema, successorCore, successorPhysicalRoot, inspectSuccessorDatabase, type RecoveryContainerInventorySelection, type SuccessorInventoryDependencies } from './inventory-successor-profile.js';
import { assertSuccessorAuthorityCount } from './inventory-successor-bounds.js';
import { inspectTemporalOperationJournal } from './temporal-operations.js';
import { inspectSubscriptionRecoverySource, selectedSubscriptionConnections, type SubscriptionRetirementInspection } from './subscription.js';

const namedFile = z.strictObject({ path: InventoryPathSchema, digest: InventoryDigestSchema });
export const SuccessorInspectionManifestSchema = z.strictObject({
  version: z.literal(1), profile: z.literal('linux-recovery-containers@1'), inspectionId: z.uuid(), observedAt: z.iso.datetime(),
  selection: RecoveryContainerInventorySelectionSchema, configurationDigest: InventoryDigestSchema,
  snapshots: z.array(namedFile).min(11).max(14), authority: SuccessorAuthoritySchema,
}).refine(value => new Set(value.snapshots.map(file => file.path)).size === value.snapshots.length && new Set(value.authority.sourceFiles.map(file => file.path)).size === value.authority.sourceFiles.length && new Set(value.authority.containers.map(container => container.service)).size === 6, 'Successor inspection identities must be distinct');
type Manifest = z.infer<typeof SuccessorInspectionManifestSchema>;
const manifestName = 'inspection.json', pendingName = 'refresh.pending.json';
async function absent(path: string) { try { await lstat(path); return false; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true; throw error; } }
async function noPending(directory: string) { if (!await absent(join(directory, pendingName))) throw new Error('Successor inspection refresh is incomplete; explicitly refresh without deleting its pending marker'); }
async function readManifest(directory: string, limits: InspectionLimits, settings: RecoveryConfiguration['limits']): Promise<Manifest> {
  await privateInventoryDirectory(directory);
  const manifest = inventoryParse(SuccessorInspectionManifestSchema, JSON.parse(await readInventoryFile(join(directory, manifestName), limits, Math.min(settings.maxBytes, 20_000_000))), 'successor inspection manifest');
  assertSuccessorAuthorityCount(manifest.authority.sourceFiles.length, settings); return manifest;
}
async function filesUnchanged(files: { path: string; digest: string }[], limits: InspectionLimits, settings: RecoveryConfiguration['limits']) {
  let bytes = 0;
  const maximum = Math.min(settings.maxBytes, 100_000_000);
  for (const file of files) {
    const content = await readInventoryFile(file.path, limits, Math.min(20_000_000, maximum - bytes)); bytes += Buffer.byteLength(content);
    if (bytes > maximum || inventoryDigest(content) !== file.digest) throw new Error('Successor current authority or snapshot changed; explicitly refresh its complete inventory');
  }
}
async function currentAuthority(manifest: Manifest, limits: InspectionLimits, stopped: boolean) {
  const temporalJournal = await inspectTemporalOperationJournal(manifest.selection.staged, limits);
  if (temporalJournal) {
    const recorded = manifest.authority.sourceFiles.filter(file => file.path === join(manifest.selection.staged, 'TEMPORAL-SELECTED.json') || file.path.startsWith(temporalJournal.directory + '/')).map(file => file.path).sort();
    if (inventoryObjectDigest(recorded) !== inventoryObjectDigest([...temporalJournal.files].sort())) throw new Error('Temporal operation history changed; explicitly refresh the complete successor inventory');
  }
  for (const expected of manifest.authority.roots) if (inventoryObjectDigest(await successorPhysicalRoot(expected.path)) !== inventoryObjectDigest(expected)) throw new Error('Successor captured root identity, mode or owner changed');
  for (const expected of manifest.authority.containers) {
    const actual = await inspectComposeContainer(expected.identity, limits);
    if (actual.Id !== expected.id || composeContainerDigest(actual) !== expected.authorityDigest) throw new Error('Successor container identity or effective authority changed');
    if (stopped && expected.service !== 'postgres' && !['created', 'exited', 'dead'].includes(actual.State.Status)) throw new Error('An inspected successor writer is still active');
    if (successorCore.includes(expected.service as typeof successorCore[number])) {
      const role = expected.service as typeof successorCore[number], directory = manifest.selection.launchDirectories[role];
      const launch = await inspectRecordedContainerActivation(directory, limits); await readContainerActivationVerification(directory, limits);
      if (launch.actual.Id !== actual.Id || launch.plan.service !== role || launch.plan.activationPlanDigest !== manifest.authority.activationPlanDigest || launch.plan.generationId !== manifest.authority.generationId) throw new Error('Successor no longer matches its exact reviewed launch receipt');
    }
  }
  const api = parseInventoryEnvironment(await readInventoryFile(join(manifest.selection.directory, 'api.env'), limits));
  if (!api['DATABASE_URL'] || inventoryObjectDigest(await inspectSuccessorDatabase(api['DATABASE_URL'], limits)) !== inventoryObjectDigest(manifest.authority.database)) throw new Error('Successor PostgreSQL database was replaced or changed schema');
  for (const host of manifest.authority.hosts) {
    const selection = manifest.selection.hostSupervisors.find(selected => selected.service === host.selection.service);
    if (inventoryObjectDigest(selection) !== inventoryObjectDigest(host.selection)) throw new Error('Successor host selection changed');
    const state = await validateCompiledHostProcessEvidence(host.selection, host.evidence, host.environment, limits);
    if (stopped && state !== 'stopped') throw new Error('An inspected successor host supervisor is still active');
  }
}

/** Current source validation deliberately works after generation retirement.
 * Creation/refresh requires the active generation; unchanged records cannot grant
 * startup or turn a historical snapshot back into current service authority. */
export async function validateSuccessorInspection(configuration: RecoveryConfiguration, operation: RecoveryInspectionLimits = {}, options: { requireStopped?: boolean; sourceRevision?: string; subscriptionRetirement?: SubscriptionRetirementInspection } = {}) {
  const pointer = configuration.inspection;
  if (!pointer) throw new Error('Successor recovery configuration requires current inspection');
  const directory = dirname(pointer.manifestFile), limits: InspectionLimits = { deadline: Math.min(operation.deadline ?? Infinity, Date.now() + configuration.limits.timeoutMs), ...(operation.signal ? { signal: operation.signal } : {}) };
  inventoryBounded(limits); await noPending(directory);
  if (pointer.manifestFile !== join(directory, manifestName) || !configuration.roots.some(root => root.path === directory && root.components.join(',') === 'configuration')) throw new Error('Successor inspection must use its dedicated private captured root');
  const manifest = await readManifest(directory, limits, configuration.limits);
  if (manifest.selection.directory !== directory || manifest.configurationDigest !== inventoryObjectDigest(configuration) || options.sourceRevision && options.sourceRevision !== manifest.authority.sourceRevision) throw new Error('Successor inspection differs from its current configuration or source release');
  const names = ['recovery.json', ...successorCore.map(service => `${service}.env`), ...manifest.authority.hosts.map(host => `${host.selection.service}.env`), ...manifest.authority.containers.map(container => `container-${container.service}.json`), ...(configuration.subscription ? ['subscription-registration.json'] : [])];
  if (inventoryObjectDigest(names.map(name => join(directory, name)).sort()) !== inventoryObjectDigest(manifest.snapshots.map(file => file.path).sort()) || manifest.authority.hosts.length !== manifest.selection.hostSupervisors.length || inventoryObjectDigest(manifest.authority.roots.map(root => root.path).sort()) !== inventoryObjectDigest(configuration.roots.map(root => root.path).sort())) throw new Error('Successor inspection omits configured authority or durable roots');
  await filesUnchanged([...manifest.snapshots, ...manifest.authority.sourceFiles], limits, configuration.limits);
  await currentAuthority(manifest, limits, options.requireStopped === true);
  await currentSubscription(configuration, limits, options.subscriptionRetirement);
  await filesUnchanged([...manifest.snapshots, ...manifest.authority.sourceFiles], limits, configuration.limits);
  await noPending(directory);
  if (inventoryObjectDigest(await readManifest(directory, limits, configuration.limits)) !== inventoryObjectDigest(manifest)) throw new Error('Successor inspection changed during validation');
}

async function currentSubscription(configuration: RecoveryConfiguration, limits: InspectionLimits, retirement?: SubscriptionRetirementInspection) {
  if (!configuration.subscription) return;
  const environments = await Promise.all(configuration.configuration.environment.map(async path => parseInventoryEnvironment(await readInventoryFile(path, limits))));
  const selected = selectedSubscriptionConnections(environments);
  if (!selected || selected.credentialDirectory !== configuration.subscription.credentialDirectory || configuration.subscription.metadataFile !== join(dirname(configuration.inspection!.manifestFile), 'subscription-registration.json')) throw new Error('Successor subscription metadata differs from its selected service authority');
  await inspectSubscriptionRecoverySource({ source: configuration.subscription, roots: configuration.roots, connections: selected.connections, ...(retirement ? { retirement } : {}) }, limits);
}

export async function writeSuccessorInventory(raw: RecoveryContainerInventorySelection, mode: 'generate' | 'refresh', dependencies: SuccessorInventoryDependencies & { afterSnapshot?: (name: string) => Promise<void>; beforePublication?: () => Promise<void> } = {}, operation: RecoveryInspectionLimits = {}) {
  const input = inventoryParse(RecoveryContainerInventorySelectionSchema, raw, 'successor inventory selection');
  const limits: InspectionLimits = { deadline: Math.min(operation.deadline ?? Infinity, Date.now() + input.limits.timeoutMs), ...(operation.signal ? { signal: operation.signal } : {}) }; inventoryBounded(limits);
  await privateInventoryDirectory(dirname(input.directory)); if (mode === 'generate') await mkdir(input.directory, { mode: 0o700 }); await privateInventoryDirectory(input.directory);
  return withRecoveryLocks([join(input.directory, 'inventory.lock')], async held => {
    const prior = await absent(join(input.directory, manifestName)) ? undefined : await readManifest(input.directory, limits, input.limits);
    if (mode === 'generate' && prior) throw new Error('Successor inspection exists; use explicit refresh');
    const permitted = /^(?:inventory\.lock|refresh\.pending\.json|inspection\.json|recovery\.json|subscription-registration\.json|(?:api|runner|workflow|realtime|engineering|delivery)\.env|container-(?:api|runner|workflow|realtime|postgres|temporal)\.json)(?:\.pending-[a-f0-9-]{36})?$/;
    if ((await readdir(input.directory)).some(name => !permitted.test(name))) throw new Error('Successor inspection directory contains unrelated data');
    const inspectionId = randomUUID(); await replaceInventoryFile(join(input.directory, pendingName), JSON.stringify({ version: 1, inspectionId }) + '\n');
    const inspectCompiledHost: typeof inspectCompiledHostSupervisor = async (selection, environment, bounds) => {
      try { return await (dependencies.inspectCompiledHost ?? inspectCompiledHostSupervisor)(selection, environment, bounds); }
      catch (error) {
        if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        const retained = prior?.authority.hosts.find(host => inventoryObjectDigest(host.selection) === inventoryObjectDigest(selection) && inventoryObjectDigest(host.environment) === inventoryObjectDigest(environment));
        if (!retained || !prior) throw new Error('Stopped successor host has no prior exact process observation');
        await filesUnchanged(prior.authority.sourceFiles, bounds, input.limits);
        const snapshot = prior.snapshots.find(file => file.path === join(input.directory, `${selection.service}.env`)); if (!snapshot) throw new Error('Retained successor host snapshot is missing'); await filesUnchanged([snapshot], bounds, input.limits);
        const observed = parseInventoryEnvironment(await readInventoryFile(snapshot.path, bounds));
        if (inventoryObjectDigest(observed) !== inventoryObjectDigest(environment)) throw new Error('Stopped successor host environment differs from its actual prior observation');
        return { evidence: retained.evidence, environment: observed, sourceFiles: prior.authority.sourceFiles.filter(file => selection.environmentFiles.includes(file.path)) };
      }
    };
    const prepared = await prepareSuccessorInventory(input, limits, { ...dependencies, inspectCompiledHost });
    if (prior && prior.configurationDigest !== inventoryObjectDigest(prepared.configuration)) throw new Error('Successor topology changed; review a new inspection directory');
    for (const [name, content] of Object.entries(prepared.files)) { held(); await replaceInventoryFile(join(input.directory, name), content); await dependencies.afterSnapshot?.(name); }
    const { inspection: _pointer, ...withoutPointer } = prepared.configuration; await validateBindings(RecoveryConfigurationSchema.parse(withoutPointer), limits);
    const manifest = inventoryParse(SuccessorInspectionManifestSchema, { version: 1, profile: 'linux-recovery-containers@1', inspectionId, observedAt: new Date().toISOString(), selection: input, configurationDigest: inventoryObjectDigest(prepared.configuration), snapshots: Object.entries(prepared.files).map(([name, content]) => ({ path: join(input.directory, name), digest: inventoryDigest(content) })), authority: prepared.authority }, 'successor inspection publication');
    await filesUnchanged(manifest.authority.sourceFiles, limits, input.limits); await currentAuthority(manifest, limits, false);
    await dependencies.beforePublication?.(); // Deterministic fixture race boundary; never supplied by the CLI.
    await filesUnchanged([...manifest.snapshots, ...manifest.authority.sourceFiles], limits, input.limits);
    await currentSubscription(prepared.configuration, limits);
    await createInstallationGuard(prepared.configuration.lifecycle!.binding).assertActive();
    const publication = JSON.stringify(manifest, null, 2) + '\n';
    if (Buffer.byteLength(publication) > Math.min(input.limits.maxBytes, 20_000_000)) throw new Error('Successor inspection manifest exceeds its bounded publication limit');
    held(); await replaceInventoryFile(join(input.directory, manifestName), publication);
    for (const name of await readdir(input.directory)) if (permitted.test(name) && /\.pending-[a-f0-9-]{36}$/.test(name)) await rm(join(input.directory, name));
    held(); await rm(join(input.directory, pendingName)); await syncInventoryDirectory(input.directory);
    return { configuration: prepared.configuration, inspectionId, snapshots: manifest.snapshots.length, sourceFiles: manifest.authority.sourceFiles.length };
  }, limits);
}
