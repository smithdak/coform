import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { RecoveryConfigurationSchema, validateBindings, type RecoveryConfiguration, type RecoveryInspectionLimits } from './archive.js';
import { withRecoveryLocks } from './authorize-targets.js';
import { composeContainerDigest, inspectComposeContainer, type InspectionLimits } from './inventory-compose.js';
import { HostProcessEvidenceSchema, HostSupervisorSelectionSchema, inspectHostSupervisor, validateHostProcessEvidence } from './inventory-host.js';
import { ComposeInventorySelectionSchema, prepareComposeInventory, type ComposeInventorySelection, type InventoryDependencies, type InspectedRecoveryConfiguration } from './inventory-profile.js';
import { inspectSubscriptionRecoverySource, selectedSubscriptionConnections, type SubscriptionRetirementInspection } from './subscription.js';
import { InventoryDigestSchema, InventoryPathSchema, inventoryBounded, inventoryDigest, inventoryObjectDigest, inventoryParse, parseInventoryEnvironment, privateInventoryDirectory, readInventoryFile, replaceInventoryFile, syncInventoryDirectory } from './inventory-common.js';

const file = z.strictObject({ path: InventoryPathSchema, digest: InventoryDigestSchema });
const service = z.enum(['api', 'runner', 'realtime', 'workflow', 'postgres', 'temporal']);
export const RecoveryInspectionManifestSchema = z.strictObject({
  version: z.literal(1), profile: z.literal('linux-compose-private-team@1'), inspectionId: z.string().uuid(), observedAt: z.iso.datetime(),
  selection: ComposeInventorySelectionSchema, configurationDigest: InventoryDigestSchema,
  snapshots: z.array(file).min(11).max(20), sourceFiles: z.array(file).max(50),
  containers: z.array(z.strictObject({ service, identity: z.string(), id: z.string().regex(/^[a-f0-9]{64}$/), authorityDigest: InventoryDigestSchema })).length(6),
  hosts: z.array(z.strictObject({ selection: HostSupervisorSelectionSchema, evidence: HostProcessEvidenceSchema })).max(2),
}).refine(value => new Set(value.snapshots.map(file => file.path)).size === value.snapshots.length && new Set(value.sourceFiles.map(file => file.path)).size === value.sourceFiles.length && new Set(value.containers.map(container => container.service)).size === 6, 'Inspection identities must be distinct');
export type RecoveryInspectionManifest = z.infer<typeof RecoveryInspectionManifestSchema>;
const manifestName = 'inspection.json', pendingName = 'refresh.pending.json';
function bounds(configuration: RecoveryConfiguration, limits: RecoveryInspectionLimits): InspectionLimits { return { deadline: Math.min(Date.now() + configuration.limits.timeoutMs, limits.deadline ?? Infinity), ...(limits.signal ? { signal: limits.signal } : {}) }; }
async function absent(path: string): Promise<boolean> { try { await lstat(path); return false; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true; throw error; } }
async function noPending(directory: string) { if (!await absent(join(directory, pendingName))) throw new Error('Recovery inventory refresh is incomplete; explicitly refresh its private inspection before capture or activation'); }
async function readManifest(directory: string, limits: InspectionLimits) {
  await privateInventoryDirectory(directory);
  const content = await readInventoryFile(join(directory, manifestName), limits, 10_000_000);
  let parsed: unknown; try { parsed = JSON.parse(content); } catch { throw new Error('Current recovery inspection manifest is invalid; private values are withheld'); }
  return inventoryParse(RecoveryInspectionManifestSchema, parsed, 'current recovery inspection manifest');
}
async function filesUnchanged(files: { path: string; digest: string }[], limits: InspectionLimits) { for (const file of files) if (inventoryDigest(await readInventoryFile(file.path, limits, 10_000_000)) !== file.digest) throw new Error('Inventory snapshots or current source authority changed; an explicit inspection refresh is required'); }

/** Always reads the current private manifest. Archive configuration deliberately
 * pins its path, so old captured credentials do not become current authority. */
export async function validateRecoveryInspection(configuration: RecoveryConfiguration, limits: RecoveryInspectionLimits = {}, options: { requireStopped?: boolean; sourceRevision?: string; dependencies?: InventoryDependencies; subscriptionRetirement?: SubscriptionRetirementInspection } = {}): Promise<void> {
  const pointer = (configuration as RecoveryConfiguration & { inspection?: { manifestFile: string } }).inspection;
  if (!pointer) return;
  const bounded = bounds(configuration, limits), directory = dirname(pointer.manifestFile); inventoryBounded(bounded);
  if (pointer.manifestFile !== join(directory, manifestName) || !configuration.roots.some(root => root.path === directory && root.components.length === 1 && root.components[0] === 'configuration')) throw new Error('Current inspection manifest must belong to its dedicated captured private configuration root');
  await noPending(directory);
  const profile: unknown = JSON.parse(await readInventoryFile(join(directory, manifestName), bounded, 20_000_000));
  if (profile && typeof profile === 'object' && 'profile' in profile && profile.profile === 'linux-recovery-containers@1') {
    const { validateSuccessorInspection } = await import('./inventory-successor.js');
    return validateSuccessorInspection(configuration, limits, options);
  }
  const manifest = await readManifest(directory, bounded);
  if (manifest.selection.directory !== directory || manifest.configurationDigest !== inventoryObjectDigest(configuration) || options.sourceRevision && options.sourceRevision !== manifest.selection.sourceRevision) throw new Error('Current inspection does not match the selected source inventory or release attestation');
  const expectedSnapshots = ['recovery.json', ...['api', 'runner', 'realtime', 'workflow'].map(name => `${name}.env`), ...manifest.containers.map(container => `container-${container.service}.json`), ...manifest.hosts.map(host => `${host.selection.service}.env`), ...(configuration.subscription ? ['subscription-registration.json'] : [])];
  if (inventoryObjectDigest(manifest.snapshots.map(file => file.path).sort()) !== inventoryObjectDigest(expectedSnapshots.map(name => join(directory, name)).sort()) || manifest.hosts.length !== manifest.selection.hostSupervisors.length) throw new Error('Current inspection has incomplete service snapshots');
  if ((manifest.selection.operatorConfigurationFiles ?? []).some(path => !manifest.sourceFiles.some(file => file.path === path) || !configuration.roots.some(root => root.components.includes('configuration') && (root.path === path || path.startsWith(root.path + '/'))))) throw new Error('Current inspection omitted selected operator configuration');
  for (const container of manifest.containers) {
    if (manifest.selection.containers[container.service] !== container.identity) throw new Error('Inspection container selection differs');
    const actual = await (options.dependencies?.inspectContainer ?? inspectComposeContainer)(container.identity, bounded);
    if (actual.Id !== container.id || composeContainerDigest(actual) !== container.authorityDigest) throw new Error('Current container authority, image, process settings or mounts differ from the inspected snapshot');
    if (options.requireStopped && container.service !== 'postgres' && !['created', 'exited', 'dead'].includes(actual.State.Status)) throw new Error('An inspected Compose writer is still active');
  }
  await filesUnchanged([...manifest.snapshots, ...manifest.sourceFiles], bounded);
  for (const host of manifest.hosts) {
    const selected = manifest.selection.hostSupervisors.find(value => value.service === host.selection.service);
    if (inventoryObjectDigest(selected) !== inventoryObjectDigest(host.selection) || host.selection.pid !== host.evidence.pid) throw new Error('Host supervisor observation differs from the selected identity');
    const status = await validateHostProcessEvidence(host.selection, host.evidence, bounded);
    if (options.requireStopped && status !== 'stopped') throw new Error('An explicitly observed host supervisor is still running');
  }
  if (configuration.subscription) {
    const environments = await Promise.all(configuration.configuration.environment.map(async path => parseInventoryEnvironment(await readInventoryFile(path, bounded))));
    const selected = selectedSubscriptionConnections(environments);
    if (!selected || selected.credentialDirectory !== configuration.subscription.credentialDirectory || configuration.subscription.metadataFile !== join(directory, 'subscription-registration.json')) throw new Error('Current subscription registration inventory differs from inspected service authority');
    await inspectSubscriptionRecoverySource({ source: configuration.subscription, roots: configuration.roots, connections: selected.connections, ...(options.subscriptionRetirement ? { retirement: options.subscriptionRetirement } : {}) }, bounded);
  }
  await noPending(directory);
  if (inventoryObjectDigest(await readManifest(directory, bounded)) !== inventoryObjectDigest(manifest)) throw new Error('Current inspection manifest changed during validation');
}

/** Only this function publishes generated configuration. Installed service/data
 * roots are read-only. The pending marker survives any failed partial refresh. */
export async function writeComposeInventory(raw: ComposeInventorySelection, mode: 'generate' | 'refresh', dependencies: InventoryDependencies & { afterSnapshot?: (name: string) => Promise<void> } = {}, operation: RecoveryInspectionLimits = {}): Promise<{ configuration: InspectedRecoveryConfiguration; inspectionId: string; snapshots: number; sourceFiles: number }> {
  const input = inventoryParse(ComposeInventorySelectionSchema, raw, 'Compose inventory selection');
  const limits: InspectionLimits = { deadline: Math.min(Date.now() + input.limits.timeoutMs, operation.deadline ?? Infinity), ...(operation.signal ? { signal: operation.signal } : {}) }; inventoryBounded(limits);
  await privateInventoryDirectory(dirname(input.directory));
  if (mode === 'generate') await mkdir(input.directory, { mode: 0o700 });
  await privateInventoryDirectory(input.directory);
  return withRecoveryLocks([join(input.directory, 'inventory.lock')], async assertHeld => {
    const prior = await absent(join(input.directory, manifestName)) ? undefined : await readManifest(input.directory, limits);
    if (mode === 'generate' && prior) throw new Error('Inventory already exists; use explicit refresh');
    const permitted = /^(?:inventory\.lock|refresh\.pending\.json|inspection\.json|recovery\.json|subscription-registration\.json|(?:api|runner|workflow|realtime|engineering|delivery)\.env|container-(?:api|runner|workflow|realtime|postgres|temporal)\.json)(?:\.pending-[a-f0-9-]{36})?$/;
    if ((await readdir(input.directory)).some(name => !permitted.test(name))) throw new Error('Inventory directory contains unrecognized data; use a dedicated private directory');
    const inspectionId = randomUUID(); await replaceInventoryFile(join(input.directory, pendingName), JSON.stringify({ version: 1, inspectionId }) + '\n');
    const inspectHost = async (selection: Parameters<typeof inspectHostSupervisor>[0], limits: InspectionLimits) => {
      try { return await (dependencies.inspectHost ?? inspectHostSupervisor)(selection, limits); }
      catch (error) {
        if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        const retained = prior?.hosts.find(host => inventoryObjectDigest(host.selection) === inventoryObjectDigest(selection));
        if (!retained || !prior) throw new Error('Stopped host supervisor has no prior exact process observation; do not infer effective credentials from files');
        await filesUnchanged(prior.sourceFiles, limits);
        const path = join(input.directory, `${selection.service}.env`), snapshot = prior.snapshots.find(file => file.path === path);
        if (!snapshot) throw new Error('Prior host environment snapshot is unavailable'); await filesUnchanged([snapshot], limits);
        const environment = parseInventoryEnvironment(await readInventoryFile(path, limits));
        if (inventoryObjectDigest(environment) !== retained.evidence.environmentDigest) throw new Error('Retained host environment differs from its actual process observation');
        return { evidence: retained.evidence, environment, sourceFiles: prior.sourceFiles.filter(file => selection.environmentFiles.includes(file.path)) };
      }
    };
    const prepared = await prepareComposeInventory(input, limits, { ...dependencies, inspectHost });
    if (prior && prior.configurationDigest !== inventoryObjectDigest(prepared.configuration)) throw new Error('Inventory topology changed; use a new private inventory directory and review its new recovery configuration');
    for (const [name, content] of Object.entries(prepared.files)) { assertHeld(); await replaceInventoryFile(join(input.directory, name), content); await dependencies.afterSnapshot?.(name); }
    // Reinspect authority after resolving files; normal container stop/start
    // state may differ, but credentials, process settings and mounts may not.
    for (const expected of prepared.containers) { const actual = await (dependencies.inspectContainer ?? inspectComposeContainer)(expected.identity, limits); if (composeContainerDigest(actual) !== expected.authorityDigest) throw new Error('Container authority changed during inventory refresh'); }
    await filesUnchanged(prepared.sourceFiles, limits);
    for (const host of prepared.hosts) { const observed = await inspectHost(host.selection, limits); if (inventoryObjectDigest(observed.evidence) !== inventoryObjectDigest(host.evidence)) throw new Error('Host supervisor changed during inventory refresh'); }
    const { inspection: _inspection, ...withoutInspection } = prepared.configuration;
    await validateBindings(RecoveryConfigurationSchema.parse(withoutInspection), limits);
    const manifest = inventoryParse(RecoveryInspectionManifestSchema, { version: 1, profile: 'linux-compose-private-team@1', inspectionId, observedAt: new Date().toISOString(), selection: input, configurationDigest: inventoryObjectDigest(prepared.configuration), snapshots: Object.entries(prepared.files).map(([name, content]) => ({ path: join(input.directory, name), digest: inventoryDigest(content) })), sourceFiles: prepared.sourceFiles, containers: prepared.containers, hosts: prepared.hosts }, 'effective inspection manifest');
    assertHeld(); await replaceInventoryFile(join(input.directory, manifestName), JSON.stringify(manifest, null, 2) + '\n');
    // Only generator-owned abandoned atomic-write temporaries are discarded.
    for (const name of await readdir(input.directory)) if (permitted.test(name) && /\.pending-[a-f0-9-]{36}$/.test(name)) await rm(join(input.directory, name));
    assertHeld(); await rm(join(input.directory, pendingName)); await syncInventoryDirectory(input.directory);
    return { configuration: prepared.configuration, inspectionId, snapshots: manifest.snapshots.length, sourceFiles: manifest.sourceFiles.length };
  }, limits);
}
