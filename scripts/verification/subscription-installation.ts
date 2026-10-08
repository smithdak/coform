import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv, promisify } from 'node:util';
import { OidcConfigurationSchema } from '../../apps/api/src/auth.js';

import { createDatabase, type Database } from '../../packages/persistence/src/index.js';
import { subscriptionSetupSourceFingerprint } from '../provider-setup/subscription-plan.js';
import { subscriptionInstallationWorkflow, type SubscriptionRecoveryFixtureSource, type SubscriptionSettledFixtureSource } from './subscription-installation-workflow.js';

import { writeComposeInventory, validateRecoveryInspection } from '../recovery/inventory.js';
import type { ComposeInventorySelection } from '../recovery/inventory-profile.js';
import { LOCAL_RECOVERY_DOCKER } from '../recovery/docker-transport.js';
import { verifyBuiltRelease } from '../release/image.js';
import { verifyReleasePackage } from '../release/package.js';
import { assertInstalledRuntimeSources } from './installed-runtime-source.js';
import { setupTeam } from '../setup-team.js';
import { assertTeamStorageOperator, TEAM_STORAGE_MANIFEST, TEAM_STORAGE_OVERLAY, TeamStorageManifestSchema } from '../team-storage.js';
import { bootstrapDocumentInstallationTeam } from './document-provider-installation-identity.js';
import { removeRecordedFixtureContainer } from './owned-container-cleanup.js';
import type { ReleaseManifest } from '../release/package.js';
import type { ReleaseImageReceiptSchema } from '../release/image.js';
import type { z } from 'zod';

const execute = promisify(execFile);
const temporalImage = 'temporalio/temporal:1.6.1@sha256:0936c35553b2d8d13c368e44f2628d4d12d4d53d45046f0673c4726499e9a3c0';
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export type SubscriptionSourceExtensionContext = {
  base: string; packageDirectory: string; selection: ComposeInventorySelection; team: Awaited<ReturnType<typeof bootstrapDocumentInstallationTeam>>;
  origin: string; signal: AbortSignal; deadline: number; progress: (phase: string) => void; lifecycleEnvironment: Record<string, string>;
  source: Pick<SubscriptionRecoveryFixtureSource, 'credentialDirectory' | 'connection' | 'preparedDirectory'>;
  installApiOverlay: (file: string) => Promise<Record<string, string>>;
  registerCleanup: (close: () => Promise<void>) => void;
};
type Container = { Id: string; Name: string; Image: string; Config: { Env: string[]; Labels: Record<string, string> }; State: { Running: boolean; Status: string; ExitCode: number; Pid: number; StartedAt: string }; NetworkSettings: { Ports: Record<string, { HostIp: string; HostPort: string }[] | null> } };
const environment = (value: Container) => Object.fromEntries(value.Config.Env.map(entry => { const index = entry.indexOf('='); assert.ok(index > 0); return [entry.slice(0, index), entry.slice(index + 1)]; }));
export type SubscriptionCoreService = 'api' | 'runner' | 'realtime' | 'workflow-worker';
export type SubscriptionInstallationRecoveryContext = {
  base: string; packageDirectory: string; manifest: ReleaseManifest; receipt: z.infer<typeof ReleaseImageReceiptSchema>;
  source: SubscriptionRecoveryFixtureSource; sourceDatabaseUrl: string;
  team: Awaited<ReturnType<typeof bootstrapDocumentInstallationTeam>>; origin: string; oidc: ReturnType<typeof OidcConfigurationSchema.parse>;
  signal: AbortSignal; deadline: number; progress: (phase: string) => void;
  docker: (args: string[], cleanup?: boolean, maximum?: number) => Promise<string>;
  replaceCoreServices: (input: { overlayFile: string; imageId: string; services: SubscriptionCoreService[] }) => Promise<Record<string, string>>;
  startSelectedServices: (services: SubscriptionCoreService[]) => Promise<void>;
  stopSelectedServices: (services: SubscriptionCoreService[]) => Promise<void>;
  stopSource: () => Promise<void>;
  retainForInspection: (reason: string) => void;
};

export type SubscriptionInstallationSettledContext = Omit<SubscriptionInstallationRecoveryContext, 'source'> & { source: SubscriptionSettledFixtureSource };

export async function subscriptionInstallationSourceFingerprint() {
  const hash = createHash('sha256').update(await subscriptionSetupSourceFingerprint());
  const files = ['scripts/setup-team.ts', 'scripts/team-storage.ts', 'scripts/local-dispatcher-config.ts', 'scripts/installation-setup.ts', 'deploy/compose.yaml', 'scripts/verification/installed-runtime-source.ts', 'scripts/verification/owned-container-cleanup.ts'];
  for (const entry of await readdir('scripts/verification')) if (entry.startsWith('subscription-installation') || entry.startsWith('subscription-engineering-recovery') || entry.startsWith('subscription-upgrade') || entry.startsWith('subscription-decommission') || entry === 'subscription-fixture-auth.ts' || entry === 'document-provider-installation-identity.ts') files.push(join('scripts/verification', entry));
  for (const entry of await readdir('scripts/release', { withFileTypes: true })) { assert.ok(entry.isFile()); files.push(join('scripts/release', entry.name)); }
  async function walk(path: string) { for (const entry of await readdir(path, { withFileTypes: true })) { assert.equal(entry.isSymbolicLink(), false); const child = join(path, entry.name); if (entry.isDirectory()) await walk(child); else { assert.ok(entry.isFile()); files.push(child); } } }
  await walk('examples/issue-tracker');
  for (const path of files.sort()) hash.update(path).update('\0').update(await readFile(path)).update('\0');
  return hash.digest('hex');
}

async function freePort() {
  const server = createServer(); await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); return address.port;
}

/** Actual disposable installation using a declared test-only Responses adapter.
 * Signed identities and review decisions are synthetic, not real acceptance. */
export async function rehearseSubscriptionInstallation(input: { packageDirectory: string; signal?: AbortSignal; recoveryTimeoutMs?: 1_200_000 | 1_800_000; onProgress?: (phase: string) => void; settledMaintenance?: (context: SubscriptionInstallationSettledContext) => Promise<Record<string, unknown>>; extendSource?: (context: SubscriptionSourceExtensionContext) => Promise<ComposeInventorySelection>; recovery?: (context: SubscriptionInstallationRecoveryContext) => Promise<Record<string, unknown>> }) {
  assertTeamStorageOperator();
  assert.ok(!input.settledMaintenance || !input.recovery && !input.extendSource && input.recoveryTimeoutMs === undefined, 'Settled decommission is a separate fixture profile');
  assert.ok(input.recoveryTimeoutMs === undefined || Boolean(input.recovery) && [1_200_000, 1_800_000].includes(input.recoveryTimeoutMs), 'Select only a declared recovery fixture timeout');
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-installation-')), packageDirectory = resolve(input.packageDirectory);
  const baseIdentity = await lstat(base);
  const installation = join(base, 'installation'), environmentFile = join(installation, '.env'), composeFile = join(base, 'compose.yaml'), fixtureFile = join(base, 'fixture.yaml');
  const project = `coform_subscription_${randomUUID().replaceAll('-', '')}`, startedAt = new Date().toISOString(), started = performance.now(), timeoutMs = input.recovery ? input.recoveryTimeoutMs ?? 1_200_000 : input.settledMaintenance ? 600_000 : 360_000, deadline = Date.now() + timeoutMs;
  let expectedApplicationImage: string | undefined;
  const expectedCoreImages = new Map<string, string>(), containerImages = new Map<string, string>();
  let phase = 'prepare', database: Database | undefined, result: Record<string, unknown> | undefined;
  const retentionReasons = new Set<string>(), extensionCleanup: Array<() => Promise<void>> = [];
  const interrupted = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, interrupted.signal]) : interrupted.signal;
  const stop = () => interrupted.abort(new Error('Disposable installation rehearsal interrupted'));
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  const check = () => { signal.throwIfAborted(); if (Date.now() >= deadline) throw new Error('Disposable installation deadline expired'); };
  const progress = (name: string) => { check(); phase = name; input.onProgress?.(name); };
  const dockerConfig = join(base, 'docker-client');
  const cliEnvironment = { PATH: process.env['PATH'], DOCKER_CONFIG: dockerConfig, COFORM_RELEASE_ENV_FILE: environmentFile };
  async function docker(args: string[], cleanup = false, maximum = 2_000_000) {
    if (!cleanup) check();
    try {
      const value = (await execute('docker', [...LOCAL_RECOVERY_DOCKER, ...args], { env: cliEnvironment, timeout: cleanup ? 30_000 : Math.min(40_000, Math.max(1, deadline - Date.now())), maxBuffer: maximum })).stdout;
      if (!cleanup) check(); return value;
    } catch (cause) { throw new Error(`Disposable Docker operation refused during ${phase}; private diagnostics withheld`, { cause }); }
  }
  const composeArgs = ['compose', '--project-name', project, '--env-file', environmentFile, '-f', composeFile, '-f', join(packageDirectory, 'compose.release.yaml'), '-f', join(installation, TEAM_STORAGE_OVERLAY), '-f', fixtureFile];
  let overlay: string | undefined, promotionOverlay: string | undefined;
  const compose = (...args: string[]) => docker([...composeArgs, ...(overlay ? ['-f', overlay] : []), ...(promotionOverlay ? ['-f', promotionOverlay] : []), '--profile', 'app', ...args]);
  const json = async <T>(origin: string, path: string, cookie?: string): Promise<T> => {
    check(); const response = await fetch(`${origin}${path}`, { headers: { ...(cookie ? { Cookie: cookie } : {}), Origin: origin }, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
    assert.equal(response.status, 200); const text = await response.text(); assert.ok(Buffer.byteLength(text) <= 1_000_000); return JSON.parse(text) as T;
  };
  async function waitFor(label: string, action: () => Promise<boolean>) {
    const until = Math.min(deadline, Date.now() + 30_000);
    while (Date.now() < until) { check(); if (await action().catch(() => false)) return; await new Promise(done => setTimeout(done, 100)); }
    throw new Error(`Disposable ${label} did not become ready`);
  }
  const ids = async () => {
    const selected: Record<string, string> = {};
    for (const service of ['api', 'runner', 'realtime', 'workflow-worker', 'postgres', 'temporal']) { selected[service] = (await compose('ps', '--all', '--quiet', service)).trim(); assert.match(selected[service]!, /^[a-f0-9]{64}$/); }
    return selected;
  };
  const inspect = async (selected: Record<string, string>) => {
    const values = JSON.parse(await docker(['inspect', ...Object.values(selected)])) as Container[];
    assert.equal(values.length, 6); for (const value of values) { assert.ok(Object.values(selected).includes(value.Id)); assert.equal(value.Config.Labels['com.docker.compose.project'], project); }
    const mapped = Object.fromEntries(Object.entries(selected).map(([name, id]) => [name, values.find(value => value.Id === id)!]));
    assert.ok(expectedApplicationImage);
    for (const service of ['api', 'runner', 'realtime', 'workflow-worker']) assert.equal(mapped[service]!.Image, expectedCoreImages.get(service) ?? expectedApplicationImage, `Actual ${service} image must equal the verified immutable selection`);
    for (const [service, value] of Object.entries(mapped)) assert.equal(value.Config.Labels['com.docker.compose.service'], service);
    return mapped;
  };
  const containers = new Map<string, string>(), latestNames = new Map<string, string>();
  const probes: { name: string; cid: string; image: string }[] = [];
  let volumes: { name: string; digest: string }[] = [], networkIdentity: { id: string; name: string } | undefined;
  async function retainContainers(selected: Record<string, string>) {
    const observed = await inspect(selected);
    for (const entry of Object.values(observed)) {
      const name = entry.Name.replace(/^\//, ''); assert.ok(name.startsWith(project + '-')); assert.equal(entry.Config.Labels['com.docker.compose.project'], project);
      if (containers.has(entry.Id)) assert.equal(containers.get(entry.Id), name);
      if (containerImages.has(entry.Id)) assert.equal(containerImages.get(entry.Id), entry.Image);
      containers.set(entry.Id, name); containerImages.set(entry.Id, entry.Image); latestNames.set(name, entry.Id);
    }
    await writeFile(join(base, 'container-identities.json'), JSON.stringify([...containers].map(([id, name]) => ({ id, name, imageId: containerImages.get(id)! }))), { mode: 0o600 });
    return observed;
  }
  function selectedServices(services: SubscriptionCoreService[]) {
    assert.ok(services.length > 0 && services.length <= 4 && new Set(services).size === services.length);
    assert.ok(services.every(service => ['api', 'runner', 'realtime', 'workflow-worker'].includes(service)));
    return services;
  }
  function assertRetainedTopology(observed: Record<string, Container>) {
    for (const value of Object.values(observed)) { const name = value.Name.replace(/^\//, ''); assert.equal(latestNames.get(name), value.Id, 'A replacement cannot adopt an unrecorded current container'); assert.equal(containers.get(value.Id), name); assert.equal(containerImages.get(value.Id), value.Image); }
  }
  async function selectedEffect(services: SubscriptionCoreService[], action: 'start' | 'stop') {
    selectedServices(services); const current = await ids(), observed = await inspect(current); assertRetainedTopology(observed);
    for (const service of services) { const value = observed[service]!; assert.equal(containers.get(value.Id), value.Name.replace(/^\//, '')); assert.equal(containerImages.get(value.Id), value.Image); }
    await docker([action, ...services.map(service => current[service]!)]);
    assert.deepEqual(await ids(), current);
    const after = await inspect(current);
    for (const service of services) assert.equal(after[service]!.State.Running, action === 'start');
  }
  async function replaceCoreServices(input: { overlayFile: string; imageId: string; services: SubscriptionCoreService[] }) {
    selectedServices(input.services); assert.match(input.imageId, /^sha256:[a-f0-9]{64}$/);
    assert.ok(resolve(input.overlayFile) === input.overlayFile && input.overlayFile.startsWith(base + '/'));
    const file = await lstat(input.overlayFile); assert.ok(file.isFile() && !file.isSymbolicLink() && file.uid === process.getuid?.() && !(file.mode & 0o077) && file.nlink === 1 && file.size <= 1_000_000);
    const prior = await ids(); assertRetainedTopology(await inspect(prior)); promotionOverlay = input.overlayFile;
    for (const service of input.services) expectedCoreImages.set(service, input.imageId);
    await compose('up', '--no-start', '--no-build', '--pull', 'never', '--force-recreate', '--no-deps', ...input.services);
    const current = await ids(), observed = await retainContainers(current);
    for (const [service, id] of Object.entries(prior)) if (!input.services.includes(service as SubscriptionCoreService)) assert.equal(current[service], id, 'Reviewed core replacement cannot replace another dependency');
    for (const service of input.services) { const value = observed[service]!; assert.notEqual(value.Id, prior[service]); assert.equal(value.State.Status, 'created'); assert.equal(value.State.Running, false); assert.equal(value.State.Pid, 0); assert.match(value.State.StartedAt, /^0001-01-01T00:00:00/); }
    return current;
  }
  async function retainInfrastructure() {
    volumes = [];
    for (const name of (await docker(['volume', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Name}}'])).trim().split('\n').filter(Boolean)) {
      assert.ok(name.startsWith(project + '_')); const [value] = JSON.parse(await docker(['volume', 'inspect', name])) as { Name: string; Labels: Record<string, string> }[];
      assert.equal(value!.Name, name); assert.equal(value!.Labels['com.docker.compose.project'], project); volumes.push({ name, digest: sha(JSON.stringify(value)) });
    }
    const [network] = JSON.parse(await docker(['network', 'inspect', project + '_default'])) as { Id: string; Name: string; Internal: boolean; Labels: Record<string, string> }[];
    assert.equal(network!.Name, project + '_default'); assert.equal(network!.Internal, false); assert.equal(network!.Labels['com.docker.compose.project'], project);
    networkIdentity = { id: network!.Id, name: network!.Name };
    await writeFile(join(base, 'infrastructure-identities.json'), JSON.stringify({ volumes, network: networkIdentity }), { mode: 0o600 });
  }
  async function removeProbe(probe: typeof probes[number]) {
    await removeRecordedFixtureContainer({ name: probe.name, docker: async (...args) => ({ stdout: await docker(args, true), stderr: '' }), recordedId: async () => {
      const id = await readFile(probe.cid, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error; });
      if (!id) return undefined; assert.match(id.trim(), /^[a-f0-9]{64}$/); return id.trim();
    }, validate: async id => {
      const [value] = JSON.parse(await docker(['inspect', id], true)) as Container[];
      assert.equal(value!.Image, probe.image); assert.equal(value!.Config.Labels['com.docker.compose.project'], project);
    } });
  }
  let failure = false;
  try {
    await mkdir(installation, { mode: 0o700 }); await mkdir(dockerConfig, { mode: 0o700 });
    const sourceFingerprint = await subscriptionInstallationSourceFingerprint();
    progress('verify-release-image');
    const receipt = await verifyBuiltRelease(packageDirectory, { deadline: Math.min(deadline, Date.now() + 90_000), signal });
    expectedApplicationImage = receipt.imageId;
    const manifest = await verifyReleasePackage(packageDirectory, { deadline: Math.min(deadline, Date.now() + 30_000), signal });
    const runtimeSource = { files: await assertInstalledRuntimeSources(manifest), authority: 'byte-equal-complete-core-runtime-manifest', imageSourceDigest: manifest.digest };
    for (const image of [receipt.imageId, temporalImage]) {
      const imageId = (await docker(['image', 'inspect', '--format', '{{.Id}}', image])).trim(); assert.match(imageId, /^sha256:[a-f0-9]{64}$/);
      const probe = { name: `${project}-uid-${randomUUID()}`, cid: join(base, `uid-${probes.length}.cid`), image: imageId }; probes.push(probe);
      const id = (await docker(['create', '--name', probe.name, '--cidfile', probe.cid, '--label', `com.docker.compose.project=${project}`, '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--entrypoint', '/usr/bin/id', image])).trim();
      assert.equal((await readFile(probe.cid, 'utf8')).trim(), id);
      const owner = await docker(['start', '--attach', id]);
      assert.match(owner, /^uid=1000\(.*\) gid=1000\(/);
      await removeProbe(probe);
    }
    progress('provision-private-team');
    const ports = await Promise.all(Array.from({ length: 5 }, () => freePort())); assert.equal(new Set(ports).size, ports.length);
    const origin = `http://127.0.0.1:${ports[3]}`, oidcFile = join(installation, 'team.json');
    await writeFile(oidcFile, JSON.stringify({ webOrigin: origin, oidc: { issuer: 'https://document-installation-identity.example', clientId: 'document-installation-fixture', clientSecret: 'synthetic-identity-only', bootstrapEmail: 'owner@example.com', label: 'Synthetic fixture identity' } }), { mode: 0o600 });
    await setupTeam({ repositoryRoot: installation, configurationFile: oidcFile, controlDirectory: join(base, 'control'), dataDirectory: join(base, 'stores') });
    const storage = TeamStorageManifestSchema.parse(JSON.parse(await readFile(join(installation, TEAM_STORAGE_MANIFEST), 'utf8')));
    await writeFile(composeFile, await readFile('deploy/compose.yaml'), { mode: 0o600 });
    await writeFile(fixtureFile, `services:\n  postgres:\n    ports: !override ["127.0.0.1:${ports[0]}:5432"]\n  temporal:\n    environment:\n      USER: coform-recovery\n    ports: !override ["127.0.0.1:${ports[1]}:7233", "127.0.0.1:${ports[2]}:8233"]\n  api:\n    ports: !override ["127.0.0.1:${ports[3]}:3001"]\n  realtime:\n    ports: !override ["127.0.0.1:${ports[4]}:3002"]\nnetworks:\n  default:\n    internal: false\n`, { mode: 0o600 });
    type Rendered = { services: Record<string, { image: string; environment: Record<string, string>; volumes: { type: string; source: string; target: string; bind?: { create_host_path: boolean } }[] }> };
    const rendered = JSON.parse(await compose('config', '--format', 'json')) as Rendered;
    for (const name of ['api', 'runner', 'realtime', 'workflow-worker']) assert.equal(rendered.services[name]!.image, receipt.imageId);
    for (const name of ['api', 'runner', 'temporal'] as const) {
      const mount = rendered.services[name]!.volumes.find(value => value.target === (name === 'temporal' ? '/home/temporal' : '/app/data'))!;
      assert.equal(mount.source, storage.roots[name].path); assert.equal(mount.type, 'bind'); assert.equal(mount.bind?.create_host_path, false);
    }
    await compose('create', '--pull', 'never', '--no-build');
    // Record exact identities before any service starts. A lost create response
    // without these records retains the unknown observations for inspection.
    const createdIds = await ids(); await retainContainers(createdIds); await retainInfrastructure();
    progress('start-owned-services');
    await compose('up', '-d', '--no-build', '--pull', 'never', 'postgres', 'temporal', 'api', 'runner');
    const beforeIds = await ids(), before = await inspect(beforeIds);
    await writeFile(join(base, 'startup-status.json'), JSON.stringify(Object.fromEntries(Object.entries(before).map(([name, value]) => [name, { running: value.State.Running, status: value.State.Status, exitCode: value.State.ExitCode, ports: value.NetworkSettings.Ports }]))), { mode: 0o600 });
    assert.deepEqual(beforeIds, createdIds, 'Starting the exact created topology must not replace container identities');
    for (const [name, innerPort, hostPort] of [['api', '3001/tcp', ports[3]], ['postgres', '5432/tcp', ports[0]]] as const) {
      const bindings = before[name]!.NetworkSettings.Ports[innerPort]; assert.equal(bindings?.length, 1); assert.equal(bindings![0]!.HostIp, '127.0.0.1'); assert.equal(bindings![0]!.HostPort, String(hostPort));
    }
    const network = JSON.parse(await docker(['network', 'inspect', project + '_default'])) as { Internal: boolean; Labels: Record<string, string> }[];
    assert.equal(network[0]!.Internal, false); assert.equal(network[0]!.Labels['com.docker.compose.project'], project);
    await waitFor('API', async () => (await json<{ status: string }>(origin, '/api/health')).status === 'healthy');
    await waitFor('runner', async () => (await docker(['exec', beforeIds['runner']!, 'node', '-e', "fetch('http://127.0.0.1:3003/ready').then(async r=>console.log(JSON.stringify({status:r.status,body:await r.json()})))"])).includes('"status":503'));
    assert.equal(before['realtime']!.State.Running, false); assert.equal(before['workflow-worker']!.State.Running, false);
    assert.equal((await json<{ localTokensEnabled: boolean }>(origin, '/api/auth/config')).localTokensEnabled, false);
    progress('synthetic-signed-oidc-bootstrap');
    const settings = parseEnv(await readFile(environmentFile, 'utf8'));
    const connection = new URL(rendered.services['api']!.environment['DATABASE_URL']!); assert.equal(connection.hostname, 'postgres'); assert.equal(connection.pathname, '/coform'); connection.hostname = '127.0.0.1'; connection.port = String(ports[0]);
    database = await createDatabase({ url: connection.href });
    const team = await bootstrapDocumentInstallationTeam({ database, origin, oidc: OidcConfigurationSchema.parse(JSON.parse(settings['COFORM_OIDC_CONFIG']!)) });
    const session = await json<{ actor: { id: string } }>(origin, '/api/session', team.cookie); assert.equal(session.actor.id, team.owner.id);
    const hostRevision = (await execute('git', ['rev-parse', '--verify', 'HEAD'], { timeout: 5000, maxBuffer: 1000, env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout.trim();
    const operatorFiles = [environmentFile, oidcFile, composeFile, fixtureFile, ...[TEAM_STORAGE_MANIFEST, TEAM_STORAGE_OVERLAY, '.coform-team-storage.intent.json'].map(name => join(installation, name))];
    const selection: ComposeInventorySelection = { version: 1, installationId: 'subscription-installation-fixture', project, directory: join(base, 'inventory'), sourceCheckoutDirectory: input.recovery || input.settledMaintenance ? join(packageDirectory, 'source') : process.cwd(), sourceRevision: input.recovery || input.settledMaintenance ? manifest.revision : hostRevision, sourceReleaseAttestation: 'operator-reviewed-image-correspondence', containers: { api: beforeIds['api']!, runner: beforeIds['runner']!, realtime: beforeIds['realtime']!, workflow: beforeIds['workflow-worker']!, postgres: beforeIds['postgres']!, temporal: beforeIds['temporal']! }, hostSupervisors: [], operatorConfigurationFiles: operatorFiles, databasePasswordEnvironment: 'COFORM_BACKUP_PASSWORD', limits: { maxBytes: 100_000_000, maxEntries: 10_000, timeoutMs: 60_000 } };
    progress('observe-unconfigured-inventory');
    const firstInventory = await writeComposeInventory(selection, 'generate'); await validateRecoveryInspection(firstInventory.configuration);
    const initialInventoryDigest = sha(await readFile(firstInventory.configuration.inspection!.manifestFile));
    const stopSource = async () => {
      const current = await ids(), before = await inspect(current); assertRetainedTopology(before);
      // Stop only the exact captured writers. In particular PostgreSQL is
      // retained and a same-name replacement cannot receive the effect.
      const writers = ['workflow-worker', 'runner', 'realtime', 'api', 'temporal'];
      await docker(['stop', ...writers.map(service => current[service]!)]);
      assert.deepEqual(await ids(), current);
      const after = await inspect(current); assertRetainedTopology(after);
      for (const service of writers) { assert.equal(after[service]!.State.Running, false); assert.ok(['created', 'exited'].includes(after[service]!.State.Status)); }
      assert.equal(after.postgres!.State.Running, before.postgres!.State.Running); assert.equal(after.postgres!.State.StartedAt, before.postgres!.State.StartedAt);
      await database?.close(); database = undefined;
    };
    const workflow = await subscriptionInstallationWorkflow({ base, origin, team, signal, deadline, progress, selection, database,
      docker: async args => docker(args),
      installOverlay: async (file, start = true) => {
        const prior = await ids(); overlay = file;
        await compose('up', ...(start ? ['-d'] : ['--no-start']), '--no-build', '--pull', 'never', '--force-recreate', '--no-deps', 'runner');
        const current = await ids(); await retainContainers(current);
        for (const [service, id] of Object.entries(prior)) if (service !== 'runner') assert.equal(current[service], id, 'Runner replacement cannot replace a dependency');
        return current;
      },
      startWorkflow: async () => { await compose('up', '-d', '--no-build', '--pull', 'never', '--no-deps', 'workflow-worker'); const current = await ids(); await retainContainers(current); },
      stopWriters: async () => { await compose('stop', 'workflow-worker', 'runner'); },
      ...(input.extendSource ? { beforeCleanInventory: async (selection: ComposeInventorySelection, source: Pick<SubscriptionRecoveryFixtureSource, 'credentialDirectory' | 'connection' | 'preparedDirectory'>) => input.extendSource!({ base, packageDirectory, selection, source, team, origin, signal, deadline, progress,
        lifecycleEnvironment: Object.fromEntries(Object.entries(settings).flatMap(([name, value]) => name.startsWith('COFORM_INSTALLATION_') && value !== undefined ? [[name, value]] : [])),
        registerCleanup: close => { extensionCleanup.push(close); },
        installApiOverlay: async file => {
          const prior = await ids(); assertRetainedTopology(await inspect(prior)); overlay = file;
          await compose('up', '--no-start', '--no-build', '--pull', 'never', '--force-recreate', '--no-deps', 'api');
          const current = await ids(), observed = await retainContainers(current);
          assert.equal(observed.api!.State.Status, 'created'); assert.equal(observed.api!.State.Pid, 0); assert.equal(observed.api!.State.Running, false); assert.match(observed.api!.State.StartedAt, /^0001-01-01T00:00:00/);
          for (const [service, id] of Object.entries(prior)) if (service !== 'api') assert.equal(current[service], id, 'API configuration must not replace a dependency');
          await compose('start', 'api'); assert.deepEqual(await ids(), current);
          await waitFor('reconfigured API', async () => (await json<{ status: string }>(origin, '/api/health')).status === 'healthy');
          return current;
        },
      }) } : {}),
      ...(input.settledMaintenance ? { settled: { capture: async (source: SubscriptionSettledFixtureSource) => input.settledMaintenance!({ base, packageDirectory, manifest, receipt, source, sourceDatabaseUrl: connection.href, team, origin, oidc: OidcConfigurationSchema.parse(JSON.parse(settings['COFORM_OIDC_CONFIG']!)), signal, deadline, progress, docker,
        replaceCoreServices, startSelectedServices: services => selectedEffect(services, 'start'), stopSelectedServices: services => selectedEffect(services, 'stop'), stopSource,
        retainForInspection: reason => { assert.match(reason, /^[a-z][a-z0-9-]{0,119}$/); retentionReasons.add(reason); },
      }) } } : {}),
      ...(input.recovery ? { recovery: { capture: async (source: SubscriptionRecoveryFixtureSource) => input.recovery!({ base, packageDirectory, manifest, receipt, source, sourceDatabaseUrl: connection.href, team, origin, oidc: OidcConfigurationSchema.parse(JSON.parse(settings['COFORM_OIDC_CONFIG']!)), signal, deadline, progress, docker,
        replaceCoreServices, startSelectedServices: services => selectedEffect(services, 'start'), stopSelectedServices: services => selectedEffect(services, 'stop'),
        stopSource,
        retainForInspection: reason => { assert.match(reason, /^[a-z][a-z0-9-]{0,119}$/); retentionReasons.add(reason); },
      }) } } : {}),
    });
    assert.equal(await subscriptionInstallationSourceFingerprint(), sourceFingerprint);
    assert.equal(await assertInstalledRuntimeSources(manifest), runtimeSource.files);
    result = { version: 1, passed: true, startedAt, timeoutMs, sourceFingerprint, sourcesUnchanged: true, toolingRevision: hostRevision, imageRevision: receipt.verification.revision, runtimeSourceCorrespondence: runtimeSource, imageId: receipt.imageId, imageReceiptFileSha256: sha(await readFile(join(packageDirectory, 'IMAGE-RECEIPT.json'))), imageReceiptDigest: receipt.digest,
      observation: 'actual-docker-original-compose-private-bind-stores-with-explicit-injected-Responses-adapter', initialInventoryDigest, ...workflow,
      ownedResources: { base, containers: [...containers].map(([id, name]) => ({ id, name, imageId: containerImages.get(id)! })), volumes, network: networkIdentity, privateStores: Object.values(storage.roots).map(value => value.path) },
      actualIdentityAccountCalls: 0, syntheticIdentityRequests: team.issuerRequests, installedResourcesTouched: false,
      operator: { uid: process.getuid!(), gid: process.getgid!() },
      limitations: ['The runner alone loads a declared read-only fixture preload. Application runtime bytes match the verified image, but Responses/catalog transport is injected; no live account or provider capability certification.', 'The ordinary bridge is not OS egress isolation. The preload refuses fetches outside the fixed synthetic provider URLs and the exact internal API; all credential bytes are synthetic.', 'Signed synthetic OIDC bootstrap runs in-process against actual disposable installed PostgreSQL; container issuer/TLS handshake and independent human acceptance remain unverified.', 'Review and acceptance commands are synthetic human-role protocol actions, never real stakeholder acceptance.', input.settledMaintenance ? 'Settled decommission is limited to two completed synthetic executions; it does not authorize deletion of unfinished journals or remote/account/retained copies.' : input.recovery ? 'Recovery evidence is limited to the explicitly reported operator phases; it cannot certify live account reauthorization or independent human acceptance.' : 'This slice exercises installed document/participation execution only. Complete coordinated subscription recovery is a separate follow-on.'] };

  } catch (error) {
    failure = true;
    const detail = (value: unknown, depth = 0): Record<string, unknown> => {
      if (!(value instanceof Error)) return { type: typeof value };
      const code = 'code' in value && typeof value.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(value.code) ? value.code : undefined;
      return { name: /^[A-Za-z]{1,80}$/.test(value.name) ? value.name : 'Error', ...(code ? { code } : {}), locations: value.stack?.split('\n').filter(line => /^\s+at /.test(line)).slice(0, 8), ...(value.cause && depth < 4 ? { cause: detail(value.cause, depth + 1) } : {}) };
    };
    // No process output, arguments, raw assertions, request bodies, cookies or
    // environment values enter diagnostics. Retain only coded types/locations.
    await writeFile(join(base, 'failure.json'), JSON.stringify({ version: 1, phase, error: detail(error) }, null, 2), { mode: 0o600 });
  }
  finally {
    const cleanupErrors: string[] = [];
    for (const close of [...extensionCleanup].reverse()) try { await close(); } catch { cleanupErrors.push('source-extension'); retentionReasons.add('source-extension-cleanup-unconfirmed'); }
    try { await database?.close(); } catch { cleanupErrors.push('database-pool'); }
    try {
      // A nested verified fixture may own a process/container outside Compose.
      // Never delete its database, credentials or mounts if identity/exit could
      // not be confirmed. The operator receives the exact private evidence path.
      assert.equal(retentionReasons.size, 0, 'Nested recovery resources require inspection');
      for (const probe of probes) await removeProbe(probe);
      const remaining = (await docker(['container', 'ls', '--all', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.ID}}'], true)).trim().split('\n').filter(Boolean);
      assert.ok(remaining.every(id => containers.has(id)), 'Unrecorded UUID project container must be retained');
      // Historical replaced IDs must be gone, including renamed or relabelled
      // containers that no longer appear under the original project filter.
      for (const [id, name] of containers) if (latestNames.get(name) !== id) assert.equal((await docker(['container', 'ls', '--all', '--no-trunc', '--filter', `id=${id}`, '--format', '{{.ID}}'], true)).trim(), '');
      for (const [name, id] of latestNames) {
        await removeRecordedFixtureContainer({ name, recordedId: async () => id, docker: async (...args) => ({ stdout: await docker(args, true), stderr: '' }), validate: async actual => {
          const [value] = JSON.parse(await docker(['inspect', actual], true)) as Container[];
          assert.equal(value!.Config.Labels['com.docker.compose.project'], project);
          assert.equal(value!.Image, containerImages.get(actual), 'Cleanup must retain the exact recorded image of every original or replacement container');
        } });
      }
      const remainingVolumes = (await docker(['volume', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Name}}'], true)).trim().split('\n').filter(Boolean);
      assert.ok(remainingVolumes.every(name => volumes.some(value => value.name === name)), 'Unrecorded UUID project volume must be retained');
      for (const volume of volumes) {
        const byName = async () => (await docker(['volume', 'ls', '--filter', `name=^${volume.name}$`, '--format', '{{.Name}}'], true)).trim();
        if (await byName()) {
          const [value] = JSON.parse(await docker(['volume', 'inspect', volume.name], true)) as unknown[]; assert.equal(sha(JSON.stringify(value)), volume.digest);
          await docker(['volume', 'rm', volume.name], true);
        }
        assert.equal(await byName(), '');
      }
      const network = (await docker(['network', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Name}}'], true)).trim();
      if (network) { assert.ok(networkIdentity); assert.equal(network, networkIdentity.name); }
      if (networkIdentity) {
        const byId = async () => (await docker(['network', 'ls', '--no-trunc', '--filter', `id=${networkIdentity!.id}`, '--format', '{{.ID}} {{.Name}}'], true)).trim();
        const byName = async () => (await docker(['network', 'ls', '--no-trunc', '--filter', `name=^${networkIdentity!.name}$`, '--format', '{{.ID}} {{.Name}}'], true)).trim();
        if (await byId()) {
          assert.equal(await byId(), `${networkIdentity.id} ${networkIdentity.name}`); assert.equal(await byName(), `${networkIdentity.id} ${networkIdentity.name}`);
          const [value] = JSON.parse(await docker(['network', 'inspect', networkIdentity.id], true)) as { Labels: Record<string, string> }[];
          assert.equal(value!.Labels['com.docker.compose.project'], project);
          await docker(['network', 'rm', networkIdentity.id], true);
        }
        assert.equal(await byId(), ''); assert.equal(await byName(), '');
      }
      assert.equal((await docker(['container', 'ls', '--all', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.ID}}'], true)).trim(), '');
    } catch { cleanupErrors.push(...(retentionReasons.size ? [...retentionReasons] : ['owned-docker-resources'])); }
    if (!cleanupErrors.length && !failure) try { const current = await lstat(base); assert.equal(current.dev, baseIdentity.dev); assert.equal(current.ino, baseIdentity.ino); assert.equal(current.uid, process.getuid!()); await rm(base, { recursive: true }); await assert.rejects(lstat(base), { code: 'ENOENT' }); } catch { cleanupErrors.push('fixture-files'); }
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
    if (cleanupErrors.length) throw new Error(`Subscription installation cleanup unconfirmed (${cleanupErrors.join(',')}); private fixture retained at ${base}`);
  }
  if (failure || !result) throw new Error(`SUBSCRIPTION_INSTALLATION_FAILED:${phase}; owned containers and volumes removed; private coded diagnostic retained at ${join(base, 'failure.json')}`);
  return { ...result, durationMs: Math.round(performance.now() - started), cleanup: { completed: true, fixtureContainersAndVolumesRemoved: true, privateFilesRemoved: true, sharedInstallationTouched: false } };
}
