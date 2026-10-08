import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { EngineeringConfigurationSchema, type ActorRef, type EngineeringPathPolicy, type Scope, type SubscriptionConnectionRef } from '../../packages/contracts/src/index.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { engineeringFixture } from '../../packages/domain/src/engineering-fixture.js';
import { providerEngineeringCapabilities } from '../../packages/runtime-engineering/src/provider.js';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { prepareSubscriptionWorker } from '../subscription-setup/prepare.js';
import { encodeInventoryEnvironment } from '../recovery/inventory-common.js';
import { ComposeInventorySelectionSchema, type ComposeInventorySelection } from '../recovery/inventory-profile.js';
import { subscriptionEngineeringHost } from './subscription-engineering-recovery-host.js';
import type { SubscriptionSourceExtensionContext } from './subscription-installation.js';

const execute = promisify(execFile), sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
/** Fixture-only shaped metadata; no account probe or publication is performed. */
export async function syntheticRecoveryEngineeringConfiguration(input: { owner: ActorRef; agentId: string; scope: Scope; connection: SubscriptionConnectionRef; model: string; repositoryId: string; runtimeId: string; baseCommit: string; pathPolicy: EngineeringPathPolicy }) {
  const protocol = await engineeringFixture(new Date().toISOString());
  const owner = { id: input.owner.id, kind: input.owner.kind };
  const provider = { provider: 'openai' as const, authentication: 'chatgpt-plan' as const, connection: input.connection, model: input.model, maxSteps: 4, maxResponseBytes: 100_000 };
  const runtime = { ...protocol.runtime, id: input.runtimeId, scope: input.scope, mode: 'provider' as const, adapterId: 'openai-chatgpt-plan-brokered-files', adapterVersion: 'openai-chatgpt-plan-brokered-files@1', capabilities: providerEngineeringCapabilities, provider };
  const evidence = protocol.conformanceEvidence.map(artifact => { const body = JSON.stringify({ ...JSON.parse(artifact.body), runtimeId: input.runtimeId, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', provider, executionSource: 'actual-provider-session', sessionRef: 'synthetic-retained-only-never-a-live-account' });
    return { ...artifact, scope: input.scope, body, digest: sha(body), createdBy: owner, audience: [owner.id, input.agentId] }; });
  const metadata = EngineeringConfigurationSchema.parse({ repositories: [{ id: input.repositoryId, scope: input.scope, name: 'Protected recovered application', revision: 1, baseCommit: input.baseCommit, pathPolicy: input.pathPolicy }], runtimes: [runtime], conformance: [{ record: { ...protocol.conformance, scope: input.scope, runtimeId: input.runtimeId, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', provider, testedCapabilities: runtime.capabilities, recordedBy: owner }, evidence }] });
  return { metadata, provider, runtime };
}
export function sourceEngineeringInventorySelection(input: { selection: ComposeInventorySelection; checkout: string; prepared: string; overlayFile: string; apiFile: string }) {
  // PREPARED already retains the complete scope/account/model/agent selection
  // and hashes every generated file. The source CLI input is not runtime
  // authority; retain all five prepared files plus the active overlay/API env.
  return ComposeInventorySelectionSchema.parse({ ...input.selection, sourceCheckoutDirectory: input.checkout,
    operatorConfigurationFiles: [...(input.selection.operatorConfigurationFiles ?? []), input.overlayFile, input.apiFile,
      ...['PREPARED.json', 'configuration.json', 'runner.env', 'engineering.env', 'compose.subscription.json'].map(name => join(input.prepared, name))] });
}
/** Adds only a declared, empty-queue host supervisor to the disposable source.
 * The account-bound capability shapes are fixture inputs, never a live probe. */
export async function prepareSubscriptionEngineeringRecoverySource(input: SubscriptionSourceExtensionContext, storeDirectory: string) {
  input.progress('prepare-source-subscription-engineering-host');
  assert.equal(input.selection.hostSupervisors.length, 0, 'This explicit first-engineering fixture cannot replace existing host supervisors');
  const directory = join(input.base, 'source-engineering'), checkout = join(input.base, 'engineering-application');
  await mkdir(directory, { mode: 0o700 }); await cp(join(input.packageDirectory, 'source'), checkout, { recursive: true });
  const safeEnvironment = { PATH: process.env['PATH'], LANG: 'C', COREPACK_ENABLE_NETWORK: '0', CI: 'true', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
  try { await execute('pnpm', ['install', '--offline', '--frozen-lockfile', '--ignore-scripts', '--store-dir', storeDirectory], { cwd: checkout, env: safeEnvironment, timeout: 120_000, maxBuffer: 2_000_000 }); }
  catch { throw new Error('Frozen offline engineering fixture dependency installation refused'); }
  assert.equal((await execute('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: checkout, env: safeEnvironment, timeout: 10_000 })).stdout, '');
  const repository = join(directory, 'repository'), state = join(directory, 'state'), journal = join(directory, 'journal'), configurationDirectory = join(directory, 'configuration');
  for (const path of [state, journal, configurationDirectory]) await mkdir(path, { mode: 0o700 });
  await cp(resolve('examples/issue-tracker'), repository, { recursive: true });
  const content = await readFile(join(repository, 'src/client.js'), 'utf8'), initial = '// Synthetic application awaiting recovered implementation.\n';
  await writeFile(join(repository, 'src/client.js'), initial, { mode: 0o600 });
  const git = async (...args: string[]) => (await execute('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', repository, ...args], { env: { ...safeEnvironment, GIT_NO_REPLACE_OBJECTS: '1', GIT_AUTHOR_NAME: 'Synthetic recovery operator', GIT_AUTHOR_EMAIL: 'operator@example.invalid', GIT_COMMITTER_NAME: 'Synthetic recovery operator', GIT_COMMITTER_EMAIL: 'operator@example.invalid' }, timeout: 10_000, maxBuffer: 2_000_000 })).stdout.trim();
  await git('init', '-q', '-b', 'main'); await git('add', '.'); await git('commit', '-qm', 'Protected source before synthetic subscription recovery');
  const baseCommit = await git('rev-parse', 'HEAD'), builderDigest = sha(await readFile(join(repository, 'build.mjs')));
  const model = 'synthetic-installation-model', repositoryId = `recovery-repository-${randomUUID()}`, runtimeId = `recovery-old-runtime-${randomUUID()}`;
  const pathPolicy = { version: 'subscription-recovery-files@1', allowedPaths: ['src/client.js'], protectedPaths: ['build.mjs', 'verification'] };
  const { metadata, provider, runtime } = await syntheticRecoveryEngineeringConfiguration({ owner: input.team.owner, agentId: input.team.agent.id, scope: input.team.scope, connection: input.source.connection, model, repositoryId, runtimeId, baseCommit, pathPolicy });
  const installationId = input.selection.installationId, effectLock = join(state, 'effect.lock'); await writeFile(effectLock, '', { mode: 0o600 });
  const worker = EngineeringWorkerConfigSchema.parse({ version: 1, installationId, dataRoot: state, candidateJournalRoot: journal, committer: { committerName: 'Synthetic recovery operator', committerEmail: 'operator@example.invalid' }, repositories: [{ id: repositoryId, scope: input.team.scope, rootPath: repository, ref: 'refs/heads/main', revision: 1, baseCommit, effectLockPath: effectLock }], fixtures: [], providers: [{ runtimeId, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion, repositoryId, provider }] });
  const selectionFile = join(input.base, 'source-engineering-selection.json'), prepared = join(input.base, 'source-engineering-prepared');
  await writeFile(selectionFile, JSON.stringify({ version: 1, ownerId: input.team.owner.id, scope: input.team.scope, agentIds: [input.team.agent.id] }), { mode: 0o600 });
  await prepareSubscriptionWorker({ auth: createSubscriptionAuth({ directory: input.source.credentialDirectory }), directory: input.source.credentialDirectory, connectionId: provider.connection.id, selectionFile, model, purposes: ['engineering'], output: prepared }, async () => [{ id: model, label: 'Synthetic recovery model' }]);
  const declaration = JSON.parse(await readFile(join(prepared, 'configuration.json'), 'utf8'));
  const token = `synthetic-engineering-${randomUUID()}`, workerFile = join(configurationDirectory, 'worker.json'), environmentFile = join(configurationDirectory, 'worker.env'), apiFile = join(configurationDirectory, 'api.env');
  await writeFile(workerFile, JSON.stringify(worker), { mode: 0o600 });
  const environment = { ...input.lifecycleEnvironment, NODE_ENV: 'production', COFORM_API_URL: input.origin, COFORM_ENGINEERING_SERVICE_TOKEN: token, COFORM_ENGINEERING_CONFIG: workerFile, COFORM_SUBSCRIPTION_CONFIG: JSON.stringify(declaration), COFORM_SUBSCRIPTION_DATA_DIR: input.source.credentialDirectory };
  await writeFile(environmentFile, encodeInventoryEnvironment(environment), { mode: 0o600 });
  await writeFile(apiFile, encodeInventoryEnvironment({ COFORM_ENGINEERING_CONFIG: JSON.stringify(metadata), COFORM_ENGINEERING_SERVICE_TOKEN: token }), { mode: 0o600 });
  const overlay = JSON.parse(await readFile(join(input.source.preparedDirectory, 'compose.subscription.json'), 'utf8')) as { services: Record<string, unknown> };
  overlay.services.api = { env_file: [apiFile] }; const overlayFile = join(input.base, 'source-engineering.compose.json'); await writeFile(overlayFile, JSON.stringify(overlay), { mode: 0o600 });
  const selectedInventory = sourceEngineeringInventorySelection({ selection: input.selection, checkout, prepared, overlayFile, apiFile });
  const ids = await input.installApiOverlay(overlayFile);
  const host = subscriptionEngineeringHost({ checkout, signal: input.signal, deadline: input.deadline }); input.registerCleanup(host.stop);
  const empty = await fetch(input.origin + '/api/internal/engineering/jobs?status=queued', { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.any([input.signal, AbortSignal.timeout(5000)]) }); assert.equal(empty.status, 200); assert.deepEqual(await empty.json(), { jobs: [] });
  const sourceProcess = await host.source(environment, environmentFile);
  const selection = ComposeInventorySelectionSchema.parse({ ...selectedInventory, containers: { ...selectedInventory.containers, api: ids.api! }, hostSupervisors: [sourceProcess.selection] });
  return { directory, checkout, selection, host, sourceProcess, worker, metadata, environmentFile, apiFile, token, repository, repositoryId, runtimeId, model, pathPolicy, baseCommit, initial, content, builderDigest, git,
    limitation: 'Synthetic shaped account conformance only; no source engineering invocation, real account probe or business acceptance.' };
}
