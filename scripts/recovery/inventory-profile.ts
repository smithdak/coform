import { dirname, join, posix } from 'node:path';
import { lstat } from 'node:fs/promises';
import { z } from 'zod';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { OidcConfigurationSchema } from '../../apps/api/src/auth.js';
import { DispatcherBindingsSchema, EngineeringConfigurationSchema } from '../../packages/contracts/src/index.js';
import { DeliveryConfigurationSchema } from '../../packages/delivery/src/index.js';
import { InstallationBindingSchema, installationFromEnvironment } from '../../packages/installation/src/index.js';
import { canonical, RecoveryConfigurationSchema, type RecoveryConfiguration } from './archive.js';
import { assertComposeService, composeContainerDigest, containerEnvironment, inspectComposeContainer, loopbackContainerPort, resolveContainerStore, type ComposeContainer, type InspectionLimits } from './inventory-compose.js';
import { HostSupervisorSelectionSchema, inspectHostSupervisor, type HostProcessEvidence } from './inventory-host.js';
import { InventoryPathSchema, encodeInventoryEnvironment, inventoryDigest, inventoryObjectDigest, inventoryParse, readInventoryFile } from './inventory-common.js';
import { validateDocumentProviderEnvironments } from './document-provider.js';
import { assertSubscriptionCaptureLayout, captureSubscriptionMetadata, selectedSubscriptionConnections } from './subscription.js';

const identity = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);
export const ComposeInventorySelectionSchema = z.strictObject({
  version: z.literal(1), installationId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), project: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/),
  directory: InventoryPathSchema, sourceCheckoutDirectory: InventoryPathSchema, sourceRevision: z.string().regex(/^[a-f0-9]{40,64}$/), sourceReleaseAttestation: z.literal('operator-reviewed-image-correspondence'),
  containers: z.strictObject({ api: identity, runner: identity, realtime: identity, workflow: identity, postgres: identity, temporal: identity }),
  hostSupervisors: z.array(HostSupervisorSelectionSchema).max(2), databasePasswordEnvironment: z.string().regex(/^[A-Z][A-Z0-9_]+$/), limits: RecoveryConfigurationSchema.shape.limits,
  operatorConfigurationFiles: z.array(InventoryPathSchema).max(20).refine(files => new Set(files).size === files.length, 'Select each operator configuration file once').optional(),
}).refine(value => new Set(Object.values(value.containers)).size === 6 && new Set(value.hostSupervisors.map(worker => worker.service)).size === value.hostSupervisors.length, 'Select each component identity once');
export type ComposeInventorySelection = z.infer<typeof ComposeInventorySelectionSchema>;
export type InspectedRecoveryConfiguration = RecoveryConfiguration & { inspection: { manifestFile: string } };
export type InventoryPreparation = { configuration: InspectedRecoveryConfiguration; files: Record<string, string>; containers: { service: keyof ComposeInventorySelection['containers']; identity: string; id: string; authorityDigest: string }[]; hosts: { selection: z.infer<typeof HostSupervisorSelectionSchema>; evidence: HostProcessEvidence }[]; sourceFiles: { path: string; digest: string }[] };
export type InventoryDependencies = { inspectContainer?: typeof inspectComposeContainer; inspectHost?: typeof inspectHostSupervisor };
const inside = (root: string, path: string) => root === path || path.startsWith(root + '/');
const core = ['api', 'runner', 'realtime', 'workflow'] as const;
const subscriptionKeys = ['COFORM_SUBSCRIPTION_CONFIG', 'COFORM_SUBSCRIPTION_DATA_DIR'];
const lifecycleKeys = ['COFORM_INSTALLATION_PROFILE', 'COFORM_INSTALLATION_BINDING', 'COFORM_INSTALLATION_CONTROL_DIRECTORY'];
const serviceKeys = {
  api: ['COFORM_DOCUMENT_PROVIDER_CONFIG', 'DATABASE_URL', 'WEB_ORIGIN', 'WEB_DIST_DIR', 'API_HOST', 'API_PORT', 'COFORM_SERVICE_TOKEN', 'COFORM_OIDC_CONFIG', 'COFORM_SECURE_COOKIES', 'COFORM_SESSION_TOKENS', 'COFORM_EXECUTION_LIMITS', 'COFORM_ARTIFACT_DIR', 'COFORM_RUNNER_URL', 'COFORM_HARNESS_URL', 'COFORM_HARNESS_TOKEN', 'COFORM_ENGINEERING_CONFIG', 'COFORM_ENGINEERING_SERVICE_TOKEN', 'COFORM_DELIVERY_BINDINGS', 'COFORM_DELIVERY_SERVICE_TOKEN', 'COFORM_GITHUB_SOURCES', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'TEMPORAL_ADDRESS', 'TEMPORAL_NAMESPACE', 'COFORM_DISPATCHER_BINDINGS'],
  runner: [...subscriptionKeys, 'COFORM_DOCUMENT_PROVIDER_CONFIG', 'COFORM_DOCUMENT_OPENAI_API_KEY', 'COFORM_API_URL', 'COFORM_SERVICE_TOKEN', 'COFORM_RUNNER_HOST', 'COFORM_RUNNER_PORT', 'COFORM_RUNNER_DATA_DIR', 'OPENAI_API_KEY', 'OPENAI_MODEL'],
  workflow: ['COFORM_API_URL', 'COFORM_RUNNER_URL', 'COFORM_SERVICE_TOKEN', 'TEMPORAL_ADDRESS', 'TEMPORAL_NAMESPACE', 'COFORM_DISPATCHER_BINDINGS', 'COFORM_DISPATCHER_CONSUMER_ID'],
  realtime: ['COFORM_API_URL', 'COFORM_SERVICE_TOKEN', 'WEB_ORIGIN', 'REALTIME_HOST', 'REALTIME_PORT'],
};
const knownCoform = new Set([...Object.values(serviceKeys).flat(), ...lifecycleKeys, 'COFORM_ENGINEERING_OPENAI_API_KEY', 'COFORM_DELIVERY_CONFIG']);
function supportedEnvironment(environment: Record<string, string>) {
  if (Object.keys(environment).some(key => (key.startsWith('COFORM_') && !knownCoform.has(key) && !key.startsWith('COFORM_GITHUB_TOKEN_')) || ['PGLITE_DATA_DIR', 'NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH'].includes(key))) throw new Error('An unsupported installation setting needs a separately reviewed inventory profile');
  if (environment['COFORM_SESSION_TOKENS'] && environment['COFORM_SESSION_TOKENS'] !== '{}') throw new Error('Private-team inventory cannot adopt seed session tokens');
}
function copy(environment: Record<string, string>, keys: string[]) { return Object.fromEntries(keys.filter(key => environment[key] !== undefined).map(key => [key, environment[key]!])); }
function parsedJson<T>(schema: z.ZodType<T>, value: string | undefined, label: string): T { try { return inventoryParse(schema, JSON.parse(value ?? ''), label); } catch { throw new Error(`Invalid ${label}; private settings are withheld`); } }

/** Read-only effective topology. Every file is returned for later private,
 * interruption-safe publication; no installed state or service is changed. */
export async function prepareComposeInventory(raw: ComposeInventorySelection, limits: InspectionLimits, dependencies: InventoryDependencies = {}): Promise<InventoryPreparation> {
  const input = inventoryParse(ComposeInventorySelectionSchema, raw, 'Compose inventory selection'); await canonical(input.sourceCheckoutDirectory, true);
  const inspect = dependencies.inspectContainer ?? inspectComposeContainer;
  const observed = {} as Record<keyof typeof input.containers, ComposeContainer>; const files: Record<string, string> = {};
  const containers: InventoryPreparation['containers'] = [];
  for (const service of [...core, 'postgres', 'temporal'] as const) {
    const container = await inspect(input.containers[service], limits); assertComposeService(container, { project: input.project, service: service === 'workflow' ? 'workflow-worker' : service });
    observed[service] = container; containers.push({ service, identity: input.containers[service], id: container.Id, authorityDigest: composeContainerDigest(container) });
    files[`container-${service}.json`] = JSON.stringify(container, null, 2) + '\n';
  }
  const environments = Object.fromEntries(core.map(service => [service, containerEnvironment(observed[service])])) as Record<typeof core[number], Record<string, string>>;
  for (const service of core) {
    const container = observed[service], expected = ['pnpm', '--filter', `@coform/${service === 'workflow' ? 'workflow-worker' : service}`, 'start'];
    const entrypoint = container.Config.Entrypoint;
    if (container.Config.WorkingDir !== '/app' || JSON.stringify(container.Config.Cmd) !== JSON.stringify(expected) || entrypoint?.length && JSON.stringify(entrypoint) !== JSON.stringify(['docker-entrypoint.sh']) || container.Config.User !== 'node') throw new Error('Compose application command, working directory, entrypoint or user differs from the supported image profile');
    supportedEnvironment(environments[service]);
    if (environments[service]['COFORM_INSTALLATION_PROFILE'] !== 'private-team') throw new Error('Compose service is not configured as a private team');
  }
  const api = environments.api, workflow = environments.workflow;
  if ([api, workflow, environments.realtime, containerEnvironment(observed.postgres), containerEnvironment(observed.temporal)].some(environment => subscriptionKeys.some(key => environment[key] !== undefined))) throw new Error('Subscription declarations and credentials belong only to the runner or engineering worker');
  const subscriptionEnvironments = [environments.runner];
  const runnerSubscription = selectedSubscriptionConnections(subscriptionEnvironments);
  const subscriptionMount = runnerSubscription ? observed.runner.Mounts.find(mount => mount.Destination === runnerSubscription.credentialDirectory) : undefined;
  if (runnerSubscription && (!subscriptionMount || subscriptionMount.Type !== 'bind' || subscriptionMount.Source !== runnerSubscription.credentialDirectory || !subscriptionMount.RW || observed.runner.Mounts.filter(mount => mount.Destination === runnerSubscription.credentialDirectory).length !== 1)) throw new Error('Subscription runner requires its exact separate writable credential bind');
  // Legacy capture retains effective bytes, including partial configurations;
  // the activation compiler still validates its exact legacy key/model pair.
  if (['COFORM_DOCUMENT_PROVIDER_CONFIG', 'COFORM_DOCUMENT_OPENAI_API_KEY'].some(key => api[key] || environments.runner[key])) validateDocumentProviderEnvironments(api, environments.runner);
  if ([environments.realtime, workflow].some(values => values['COFORM_DOCUMENT_PROVIDER_CONFIG'] || values['COFORM_DOCUMENT_OPENAI_API_KEY'])) throw new Error('Document provider settings cannot reach unrelated core services');
  if (Object.values(observed).some(container => container.HostConfig.NetworkMode !== `${input.project}_default` || Object.keys(container.NetworkSettings.Networks).join(',') !== `${input.project}_default`)) throw new Error('The supported Compose services must share only their dedicated default project network');
  const apiPort = Number(api['API_PORT'] ?? '3001'), runnerPort = Number(environments.runner['COFORM_RUNNER_PORT'] ?? '3003');
  if (![apiPort, runnerPort].every(port => Number.isInteger(port) && port > 0 && port <= 65535) || [environments.runner, environments.realtime, workflow].some(environment => environment['COFORM_API_URL'] !== `http://api:${apiPort}`) || workflow['COFORM_RUNNER_URL'] !== `http://runner:${runnerPort}` || api['COFORM_RUNNER_URL'] !== `http://runner:${runnerPort}`) throw new Error('Compose service endpoints do not select their inspected API and runner');
  parsedJson(OidcConfigurationSchema, api['COFORM_OIDC_CONFIG'], 'private-team identity configuration');
  const bindingFile = inventoryParse(InventoryPathSchema, api['COFORM_INSTALLATION_BINDING'], 'installation binding path');
  const binding = parsedJson(InstallationBindingSchema, await readInventoryFile(bindingFile, limits), 'installation binding');
  const installed = await installationFromEnvironment({ COFORM_INSTALLATION_PROFILE: 'private-team', COFORM_INSTALLATION_BINDING: bindingFile });
  if (!installed || inventoryObjectDigest(installed.binding) !== inventoryObjectDigest(binding)) throw new Error('Private-team lifecycle identity changed during inventory');
  const control = binding.controlDirectory;
  for (const service of core) {
    if (environments[service]['COFORM_INSTALLATION_BINDING'] !== bindingFile || environments[service]['COFORM_INSTALLATION_CONTROL_DIRECTORY'] !== control) throw new Error('Compose services do not share the exact external lifecycle authority');
    const mounts = observed[service].Mounts.filter(mount => mount.Destination === control);
    if (mounts.length !== 1 || mounts[0]!.Type !== 'bind' || mounts[0]!.Source !== control || mounts[0]!.RW) throw new Error('Lifecycle authority requires its exact external read-only bind mount');
    if (service !== 'api' && environments[service]['COFORM_SERVICE_TOKEN'] !== api['COFORM_SERVICE_TOKEN']) throw new Error('Compose service authority differs from its API');
  }
  const databaseEnvironment = containerEnvironment(observed.postgres);
  if (JSON.stringify(observed.postgres.Config.Cmd) !== JSON.stringify(['postgres']) || JSON.stringify(observed.postgres.Config.Entrypoint) !== JSON.stringify(['docker-entrypoint.sh'])) throw new Error('PostgreSQL process overrides require a separately reviewed inventory profile');
  const databasePort = loopbackContainerPort(observed.postgres, 5432); let databaseUrl: URL;
  try { databaseUrl = new URL(api['DATABASE_URL'] ?? ''); } catch { throw new Error('API database binding is unavailable'); }
  if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol) || databaseUrl.hostname !== 'postgres' || Number(databaseUrl.port || 5432) !== 5432 || databaseUrl.search || databaseUrl.hash || decodeURIComponent(databaseUrl.username) !== databaseEnvironment['POSTGRES_USER'] || decodeURIComponent(databaseUrl.password) !== databaseEnvironment['POSTGRES_PASSWORD'] || decodeURIComponent(databaseUrl.pathname.slice(1)) !== databaseEnvironment['POSTGRES_DB']) throw new Error('API authority does not identify the explicitly inspected PostgreSQL service');
  if (databaseEnvironment['PGDATA'] !== '/var/lib/postgresql/18/docker') throw new Error('The supported PostgreSQL 18 data directory must remain explicit and unchanged');
  const postgresStore = resolveContainerStore(observed.postgres, databaseEnvironment['PGDATA']);
  // PostgreSQL is captured through its logical transport, never by traversing
  // Docker's private volume directory. The actual mount/name/source and PGDATA
  // remain part of the current container authority digest on every check.
  if (postgresStore.mount.Type === 'volume') {
    if (!postgresStore.mount.Name || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(postgresStore.mount.Name)) throw new Error('PostgreSQL needs an explicit inspected local Docker volume identity');
  } else await canonical(postgresStore.mount.Source, true);
  if (observed.postgres.Mounts.length !== 1) throw new Error('PostgreSQL has unaccounted mounts');
  databaseUrl.hostname = '127.0.0.1'; databaseUrl.port = String(databasePort);
  const temporal = observed.temporal; const temporalCommand = ['server', 'start-dev', '--ip', '0.0.0.0', '--db-filename', '/home/temporal/temporal.db', '--ui-ip', '0.0.0.0'];
  if (JSON.stringify(temporal.Config.Cmd) !== JSON.stringify(temporalCommand) || JSON.stringify(temporal.Config.Entrypoint) !== JSON.stringify(['temporal']) || workflow['TEMPORAL_ADDRESS'] !== 'temporal:7233') throw new Error('Temporal must use the dedicated persisted development-server profile');
  const temporalStore = resolveContainerStore(temporal, '/home/temporal'); if (temporalStore.path !== temporalStore.mount.Source || temporal.Mounts.length !== 1) throw new Error('Temporal requires its whole dedicated mount root');
  const temporalAddress = `127.0.0.1:${loopbackContainerPort(temporal, 7233)}`, namespace = workflow['TEMPORAL_NAMESPACE'];
  const dispatchers = parsedJson(DispatcherBindingsSchema, workflow['COFORM_DISPATCHER_BINDINGS'], 'workflow dispatcher bindings');
  if (!namespace || !dispatchers.some(item => item.namespace === namespace && item.consumerId === workflow['COFORM_DISPATCHER_CONSUMER_ID']) || api['TEMPORAL_NAMESPACE'] !== namespace || inventoryObjectDigest(parsedJson(DispatcherBindingsSchema, api['COFORM_DISPATCHER_BINDINGS'], 'API dispatcher bindings')) !== inventoryObjectDigest(dispatchers)) throw new Error('API and workflow do not select the same retained Temporal namespace and dispatcher');
  const apiCwd = posix.join(observed.api.Config.WorkingDir, 'apps/api'), runnerCwd = posix.join(observed.runner.Config.WorkingDir, 'apps/runner');
  const artifactStore = resolveContainerStore(observed.api, posix.resolve(apiCwd, api['COFORM_ARTIFACT_DIR'] ?? '../../data/artifacts'));
  const runnerStore = resolveContainerStore(observed.runner, posix.resolve(runnerCwd, environments.runner['COFORM_RUNNER_DATA_DIR'] ?? '../../data/runner'));
  for (const service of core) if (observed[service].Mounts.some(mount => mount.Destination !== control && !(service === 'runner' && mount === subscriptionMount) && mount !== (service === 'api' ? artifactStore.mount : service === 'runner' ? runnerStore.mount : undefined))) throw new Error('Compose service has an unaccounted mount');
  const roots: RecoveryConfiguration['roots'] = [];
  const addRoot = async (path: string, components: RecoveryConfiguration['roots'][number]['components'], file = false) => {
    inventoryParse(InventoryPathSchema, path, 'capture path'); await canonical(path, !file);
    if (inside(path, input.sourceCheckoutDirectory) || path.split('/').includes('node_modules') || inside(path, control) || inside(control, path)) throw new Error('Capture cannot include the source checkout, dependencies or external lifecycle authority');
    if (file) { const info = await lstat(path); if (info.uid !== process.getuid?.() || (info.mode & 0o077)) throw new Error('Captured configuration files must be private to the operator'); }
    const existing = roots.find(root => inside(root.path, path));
    if (existing) { existing.components = [...new Set([...existing.components, ...components])]; return; }
    const children = roots.filter(root => inside(path, root.path));
    for (const child of children) roots.splice(roots.indexOf(child), 1);
    roots.push({ id: `root-${roots.length + 1}`, path, components: [...new Set([...components, ...children.flatMap(root => root.components)])] });
  };
  await canonical(artifactStore.path, true); await canonical(runnerStore.path, true);
  // Preserve the whole declared store mount, including unknown older files.
  // The exact effective subdirectory remains pinned in the service snapshot.
  await addRoot(artifactStore.mount.Source, ['artifacts']); await addRoot(runnerStore.mount.Source, ['runner']); await addRoot(temporalStore.path, ['temporal']); await addRoot(input.directory, ['configuration']);
  const sourceFiles: InventoryPreparation['sourceFiles'] = []; const hosts: InventoryPreparation['hosts'] = [];
  for (const path of input.operatorConfigurationFiles ?? []) {
    const content = await readInventoryFile(path, limits); sourceFiles.push({ path, digest: inventoryDigest(content) }); await addRoot(path, ['configuration'], true);
  }
  const configuration: RecoveryConfiguration['configuration'] = { environment: core.map(service => join(input.directory, `${service}.env`)), engineering: [], delivery: [], harness: [] };
  const engineeringRepositories: { id: string; revision: number }[] = [], deliveryRepositories: { id: string; revision: number }[] = [], deliveryEnvironments: { id: string; revision: number }[] = [];
  if (api['COFORM_HARNESS_URL'] || api['COFORM_HARNESS_TOKEN']) throw new Error('Native harness requires a separately reviewed effective inventory profile');
  for (const selection of input.hostSupervisors) {
    const actual = await (dependencies.inspectHost ?? inspectHostSupervisor)(selection, limits); supportedEnvironment(actual.environment);
    const allowed = new Set([...lifecycleKeys, 'NODE_ENV', 'COFORM_API_URL', `COFORM_${selection.service.toUpperCase()}_CONFIG`, `COFORM_${selection.service.toUpperCase()}_SERVICE_TOKEN`, ...(selection.service === 'engineering' ? ['COFORM_ENGINEERING_OPENAI_API_KEY', ...subscriptionKeys] : [])]);
    if (Object.keys(actual.environment).some(key => !allowed.has(key))) throw new Error('Host supervisor has settings outside its supported isolated service environment');
    if (actual.environment['COFORM_API_URL'] !== `http://127.0.0.1:${loopbackContainerPort(observed.api, apiPort)}`) throw new Error('Host supervisor does not select the inspected API loopback endpoint');
    if (actual.environment['COFORM_INSTALLATION_BINDING'] !== bindingFile || actual.environment['COFORM_INSTALLATION_CONTROL_DIRECTORY'] !== control) throw new Error('Host supervisor belongs to another installation authority');
    const key = `COFORM_${selection.service.toUpperCase()}`, path = inventoryParse(InventoryPathSchema, actual.environment[`${key}_CONFIG`], 'host worker configuration path');
    if (actual.environment[`${key}_SERVICE_TOKEN`] !== api[`${key}_SERVICE_TOKEN`]) throw new Error('Host supervisor service credential differs from the inspected API');
    const content = await readInventoryFile(path, limits); sourceFiles.push(...actual.sourceFiles, { path, digest: inventoryDigest(content) });
    for (const source of actual.sourceFiles) await addRoot(source.path, ['configuration'], true);
    await addRoot(path, ['configuration'], true); configuration[selection.service].push(path);
    if (selection.service === 'engineering') {
      subscriptionEnvironments.push(actual.environment);
      const worker = parsedJson(EngineeringWorkerConfigSchema, content, 'engineering worker configuration'); engineeringRepositories.push(...worker.repositories);
      await addRoot(worker.dataRoot, ['engineering']); await addRoot(worker.candidateJournalRoot, ['engineering']);
      for (const repository of worker.repositories) { await addRoot(repository.rootPath, ['repositories']); await canonical(repository.effectLockPath, false); await addRoot(dirname(repository.effectLockPath), ['engineering']); }
    } else {
      const worker = parsedJson(DeliveryWorkerConfigSchema, content, 'delivery worker configuration'); deliveryRepositories.push(...worker.repositories); deliveryEnvironments.push(...worker.environments);
      await addRoot(worker.dataRoot, ['delivery']); if (worker.engineeringJournalRoot) await addRoot(worker.engineeringJournalRoot, ['engineering']);
      for (const repository of worker.repositories) { await addRoot(repository.rootPath, ['repositories']); if (repository.effectLockPath) { await canonical(repository.effectLockPath, false); await addRoot(dirname(repository.effectLockPath), ['delivery']); } }
      for (const environment of worker.environments) await addRoot(environment.rootPath, ['delivery']);
    }
    hosts.push({ selection, evidence: actual.evidence }); configuration.environment.push(join(input.directory, `${selection.service}.env`)); files[`${selection.service}.env`] = encodeInventoryEnvironment(actual.environment);
  }
  if (Boolean(api['COFORM_ENGINEERING_CONFIG']) !== Boolean(configuration.engineering.length) || Boolean(api['COFORM_DELIVERY_BINDINGS']) !== Boolean(configuration.delivery.length)) throw new Error('Every API-configured host worker requires an exact observed supervisor and its durable inventory');
  if (api['COFORM_ENGINEERING_CONFIG']) { const metadata = parsedJson(EngineeringConfigurationSchema, api['COFORM_ENGINEERING_CONFIG'], 'API engineering metadata'); if (metadata.repositories.some(repository => !engineeringRepositories.some(worker => worker.id === repository.id && worker.revision === repository.revision))) throw new Error('Engineering metadata has an unaccounted worker repository'); }
  if (api['COFORM_DELIVERY_BINDINGS']) { const metadata = parsedJson(DeliveryConfigurationSchema, api['COFORM_DELIVERY_BINDINGS'], 'API delivery metadata'); if (metadata.repositories.some(repository => !deliveryRepositories.some(worker => worker.id === repository.id && worker.revision === repository.revision)) || metadata.environments.some(environment => !deliveryEnvironments.some(worker => worker.id === environment.id && worker.revision === environment.revision))) throw new Error('Delivery metadata has an unaccounted worker repository or staging target'); }
  for (const service of core) {
    const effective: Record<string, string> = { ...copy(environments[service], [...lifecycleKeys, ...serviceKeys[service]]), NODE_ENV: 'production' };
    if (service === 'api') { effective['DATABASE_URL'] = databaseUrl.href; effective['COFORM_ARTIFACT_DIR'] = artifactStore.path; effective['TEMPORAL_ADDRESS'] = temporalAddress; for (const [key, value] of Object.entries(api)) if (key.startsWith('COFORM_GITHUB_TOKEN_')) effective[key] = value; }
    if (service === 'runner') effective['COFORM_RUNNER_DATA_DIR'] = runnerStore.path;
    if (service === 'workflow') effective['TEMPORAL_ADDRESS'] = temporalAddress;
    files[`${service}.env`] = encodeInventoryEnvironment(effective);
  }
  const selectedSubscription = selectedSubscriptionConnections(subscriptionEnvironments);
  const subscription = selectedSubscription ? { version: 1 as const, mode: 'registration-only' as const, credentialDirectory: selectedSubscription.credentialDirectory, metadataFile: join(input.directory, 'subscription-registration.json') } : undefined;
  if (subscription && selectedSubscription) {
    assertSubscriptionCaptureLayout(subscription, roots);
    if (inside(subscription.credentialDirectory, control) || inside(control, subscription.credentialDirectory) || inside(subscription.credentialDirectory, input.sourceCheckoutDirectory) || inside(input.sourceCheckoutDirectory, subscription.credentialDirectory)) throw new Error('Subscription credential store must be separate from lifecycle authority and the source checkout');
    files['subscription-registration.json'] = (await captureSubscriptionMetadata({ ...selectedSubscription, assertActive: () => installed.assertActive() }, limits)).bytes;
  }
  const covered = new Set(roots.flatMap(root => root.components));
  const result = inventoryParse(RecoveryConfigurationSchema, { version: 1, installationId: input.installationId, ...(subscription ? { subscription } : {}), lifecycle: { bindingFile, binding }, database: { host: '127.0.0.1', port: databasePort, name: databaseEnvironment['POSTGRES_DB'], user: databaseEnvironment['POSTGRES_USER'], passwordEnvironment: input.databasePasswordEnvironment }, roots: roots.sort((a, b) => a.path.localeCompare(b.path)).map((root, index) => ({ ...root, id: `root-${index + 1}`, components: [...root.components].sort() })), mounts: [], temporal: { directory: temporalStore.path, address: temporalAddress, namespace, databaseFile: 'temporal.db' }, absent: ['harness', 'engineering', 'delivery', 'repositories'].filter(kind => !covered.has(kind as typeof roots[number]['components'][number])).map(component => ({ component, reason: 'not-installed' })), configuration, stoppedContainers: [...core, 'temporal'].map(service => input.containers[service as keyof typeof input.containers]), limits: input.limits }, 'resolved recovery inventory');
  if (result.roots.find(root => inside(root.path, temporalStore.path))?.components.join(',') !== 'temporal') throw new Error('Temporal state cannot share a capture root with another component');
  if (result.roots.find(root => inside(root.path, input.directory))?.path !== input.directory) throw new Error('Generated inspection configuration requires its own dedicated private root');
  const configured = { ...result, inspection: { manifestFile: join(input.directory, 'inspection.json') } };
  files['recovery.json'] = JSON.stringify(configured, null, 2) + '\n';
  return { configuration: configured, files, containers, hosts, sourceFiles: [...new Map(sourceFiles.map(file => [file.path, file])).values()].sort((a, b) => a.path.localeCompare(b.path)) };
}
