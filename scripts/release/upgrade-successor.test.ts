import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createApp } from '../../apps/api/src/app.js';
import { northstarScope } from '../../apps/api/src/seed.js';
import { createExecutionBudgets } from '../../apps/api/src/budgets.js';
import type { Actor, BudgetReservation, Membership, WorkItem } from '../../packages/contracts/src/index.js';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '../../packages/persistence/src/index.js';
import { applyInstallationActivation } from '../recovery/activation.js';
import { prepareInstallationActivation } from '../recovery/activation-plan.js';
import { RECOVERY_TEMPORAL_IMAGE } from '../recovery/activation-temporal-container.js';
import { captureArchive, stageRestore, verifyArchive } from '../recovery/archive.js';
import { encodeInventoryEnvironment } from '../recovery/inventory-common.js';
import { inventoryFixture } from '../recovery/inventory-fixture.js';
import { validateRecoveryInspection, writeComposeInventory } from '../recovery/inventory.js';
import { writeSuccessorInventory } from '../recovery/inventory-successor.js';
import { applyTemporalOperation, initializeTemporalJournal, inspectTemporalOperationJournal, prepareTemporalOperation } from '../recovery/temporal-operations.js';
import { postgresAdapter } from '../recovery/postgres.js';
import { digest } from './common.js';
import { inspectContainerActivation, observeContainerStart, prepareContainerActivation, readContainerActivationVerification, startContainerActivation, stopContainerActivation, verifyContainerActivation } from './activation-container.js';
import { verifyContainerRestartFixture } from './activation-container-restart-fixture.js';
import { imagePath } from './filesystem.js';
import { ReleaseImageReceiptSchema } from './image.js';
import { checkpointUpgrade, type UpgradeOperationOptions } from './upgrade-checkpoint.js';
import { certifyOriginalReleaseRestore, startUpgradeCandidate, stopUpgradeCandidate } from './upgrade-candidate.js';
import { prepareUpgradePlan } from './upgrade-plan.js';
import { ReleaseManifestSchema } from './package.js';
import { assertInstalledRuntimeSources } from '../verification/installed-runtime-source.js';
import { optionalRecoveryWorkers } from '../verification/optional-recovery-workers.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const temporalRequire = createRequire(new URL('../../apps/workflow-worker/package.json', import.meta.url));
const { Connection, Client } = temporalRequire('@temporalio/client') as typeof import('../../apps/workflow-worker/node_modules/@temporalio/client');
const execute = promisify(execFile);
const originalPackage = process.env['COFORM_UPGRADE_CURRENT_PACKAGE'], candidatePackage = process.env['COFORM_UPGRADE_CANDIDATE_PACKAGE'];
const includeOptionalWorkers = process.env['COFORM_OPTIONAL_RECOVERY_WORKERS'] === '1';
const includeContainerRestarts = process.env['COFORM_CONTAINER_RESTART_TEST'] === '1';
const includeWorkerRestarts = process.env['COFORM_WORKER_CONTAINER_RESTART_TEST'] === '1';
async function freePort() { const server = createServer(); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const value = server.address(); assert.ok(value && typeof value !== 'string'); await new Promise<void>(resolve => server.close(() => resolve())); return value.port; }
async function eventually(action: () => Promise<boolean>, milliseconds = 30_000) { const deadline = Date.now() + milliseconds; while (Date.now() < deadline) { if (await action().catch(() => false)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw new Error('Disposable successor fixture readiness deadline expired'); }

/** This fixture uses actual original/candidate images and a normal successor
 * activation. Only foreign-host /proc visibility is injected. Host networking
 * preserves the compiler's exact loopback endpoints; no authority is rewritten
 * to make a Docker deployment appear equivalent to its reviewed host config. */
test(includeOptionalWorkers ? 'actual engineering and delivery supervisors survive reviewed successor activation and a second complete archive without dispatch' : 'an interrupted image upgrade restores the original release into verified successor services and a fresh backup without replay', { skip: !originalPackage || !candidatePackage || process.getuid?.() !== 1000 || process.getgid?.() !== 1000, timeout: includeWorkerRestarts ? 1_800_000 : includeContainerRestarts ? 1_500_000 : 900_000 }, async () => {
  const originalManifest = ReleaseManifestSchema.parse(JSON.parse(await readFile(join(originalPackage!, 'SOURCE-MANIFEST.json'), 'utf8')));
  if (includeWorkerRestarts) {
    assert.ok(includeContainerRestarts, 'Worker and realtime journeys extend the container restart fixture');
    await assertInstalledRuntimeSources(originalManifest);
  }
  const originalReceipt = ReleaseImageReceiptSchema.parse(JSON.parse(await readFile(join(originalPackage!, 'IMAGE-RECEIPT.json'), 'utf8')));
  const nextManifest = JSON.parse(await readFile(join(candidatePackage!, 'SOURCE-MANIFEST.json'), 'utf8')) as { revision: string };
  const fixture = await inventoryFixture(), project = 'coform_successor_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const composeFile = join(fixture.base, 'compose.json'), ownedContainers: string[] = [];
  const sourceIds = new Map<string, string>(), ownedIds = new Map<string, () => Promise<string>>();
  let composeCreated = false, failure: unknown;
  const docker = (...args: string[]) => execute('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { timeout: 30_000, maxBuffer: 1_000_000, env: { PATH: process.env['PATH'], HOME: fixture.base } });
  const compose = (...args: string[]) => docker('compose', '--project-name', project, '--file', composeFile, ...args);
  let sql: ReturnType<typeof postgres> | undefined, database: Database | undefined;
  let optionalWorkers: Awaited<ReturnType<typeof optionalRecoveryWorkers>> | undefined;
  const progress = (phase: string) => { if (includeOptionalWorkers) console.log(JSON.stringify({ event: 'optional-recovery.phase', phase })); };
  const connections: Awaited<ReturnType<typeof Connection.connect>>[] = [];
  try {
    fixture.selection.project = project; fixture.selection.sourceRevision = originalManifest.revision; fixture.selection.sourceCheckoutDirectory = join(originalPackage!, 'source');
    fixture.selection.limits = { maxBytes: 200_000_000, maxEntries: 10_000, timeoutMs: 60_000 };
    await chmod(join(fixture.base, 'postgres-volume'), 0o755);
    for (const name of ['temporal.db', 'temporal.db-wal']) await rm(join(fixture.state, 'temporal', name));
    const ports = { api: await freePort(), postgres: await freePort(), temporal: await freePort() };
    Object.assign(fixture.environments['api']!, { API_HOST: '0.0.0.0', API_PORT: '3001', WEB_ORIGIN: `http://127.0.0.1:${ports.api}`, COFORM_OIDC_CONFIG: JSON.stringify({ issuer: 'https://identity.example.test', clientId: 'successor-fixture', clientSecret: 'PRIVATE_CLIENT_SECRET', redirectUri: `http://127.0.0.1:${ports.api}/api/auth/oidc/callback`, bootstrapEmail: 'human-alex@fixture.invalid' }) });
    if (includeOptionalWorkers) {
      const store = process.env['COFORM_OPTIONAL_RECOVERY_PNPM_STORE']; assert.ok(store, 'Select the exact local package store for the isolated host checkout');
      optionalWorkers = await optionalRecoveryWorkers({ base: fixture.base, releasePackage: originalPackage!, pnpmStoreDirectory: store, installationId: fixture.selection.installationId, lifecycleEnvironment: Object.fromEntries(Object.entries(fixture.environments['api']!).filter(([key]) => key.startsWith('COFORM_INSTALLATION_'))), apiOrigin: `http://127.0.0.1:${ports.api}`, scope: northstarScope, buildImage: 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e' });
      Object.assign(fixture.environments['api']!, optionalWorkers.apiEnvironment); fixture.selection.sourceCheckoutDirectory = optionalWorkers.checkout;
    }
    fixture.environments['temporal'] = { USER: 'coform-recovery' };
    const services: Record<string, unknown> = {};
    for (const [service, identity] of Object.entries(fixture.selection.containers)) {
      const label = service === 'workflow' ? 'workflow-worker' : service, descriptor = fixture.containers[identity]!;
      fixture.selection.containers[service as keyof typeof fixture.selection.containers] = project + '-' + label;
      const environmentFile = join(fixture.base, service + '.env'); await writeFile(environmentFile, encodeInventoryEnvironment(fixture.environments[service]!), { mode: 0o600 });
      const image = service === 'postgres' ? 'postgres:18.3-alpine@sha256:54451ecb8ab38c24c3ec123f2fd501303a3a1856a5c66e98cecf2460d5e1e9d7' : service === 'temporal' ? RECOVERY_TEMPORAL_IMAGE : originalReceipt.imageId;
      services[label] = { image, container_name: project + '-' + label, env_file: [environmentFile], command: descriptor.Config.Cmd, ...(!['postgres', 'temporal'].includes(service) ? { working_dir: '/app', user: 'node' } : service === 'temporal' ? { user: '1000:1000' } : {}), volumes: descriptor.Mounts.map(mount => ({ type: 'bind', source: mount.Source, target: mount.Destination, read_only: !mount.RW, bind: { create_host_path: false } })), ports: service in ports ? [`127.0.0.1:${ports[service as keyof typeof ports]}:${service === 'api' ? 3001 : service === 'postgres' ? 5432 : 7233}`] : [] };
    }
    await writeFile(composeFile, JSON.stringify({ services }), { mode: 0o600 });
    await compose('create', '--pull', 'never', '--no-build'); composeCreated = true;
    for (const name of Object.values(fixture.selection.containers)) {
      const actual = JSON.parse((await docker('inspect', '--format', '{{json .}}', name)).stdout) as { Id: string; Config: { Labels: Record<string, string> } };
      assert.equal(actual.Config.Labels['com.docker.compose.project'], project); sourceIds.set(name, actual.Id);
    }
    await compose('start', 'postgres', 'temporal');
    const url = `postgres://coform:PRIVATE_PASSWORD@127.0.0.1:${ports.postgres}/coform`;
    sql = postgres(url, { max: 1, onnotice: () => {} }); await eventually(async () => { await sql!.unsafe('SELECT 1'); return true; }); await sql.end(); sql = undefined;
    await eventually(async () => (await docker('exec', fixture.selection.containers.temporal, 'temporal', 'operator', 'namespace', 'describe', '--namespace', 'default')).stdout.includes('default'));
    const oldTemporal = await Connection.connect({ address: `127.0.0.1:${ports.temporal}`, connectTimeout: 10_000 }); connections.push(oldTemporal);
    const retainedWorkflow = await new Client({ connection: oldTemporal, namespace: 'default' }).workflow.start('prepareDeliverable', { workflowId: 'original-uncertain-work', taskQueue: 'coform-delivery-v1', args: [] });
    const retainedRunId = (await retainedWorkflow.describe()).runId;
    await oldTemporal.close(); connections.splice(connections.indexOf(oldTemporal), 1);
    await compose('start', 'api'); await eventually(async () => (await fetch(`http://127.0.0.1:${ports.api}/api/health`)).status === 200);
    await compose('stop', '--timeout', '10', 'api', 'temporal');
    // Hermetic domain fixtures are created by current test helpers. Both the
    // original and restored production servers are the exact reviewed image.
    database = await createDatabase({ url });
    await createApp({ database, sessionTokens: {}, webOrigin: fixture.environments['api']!['WEB_ORIGIN']!, executionLimits: { limitMinor: 1000, providerReservationMinor: 25 } });
    for (const actor of (await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'human')) await database.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', ['https://identity.example.test', actor.id, actor.id, `${actor.id}@fixture.invalid`]);
    const work = (await getEntity<WorkItem>(database, 'work', 'work-discovery'))!;
    await putEntity(database, 'work', { ...work, status: 'ready' });
    const member = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!;
    await putEntity(database, 'membership', { ...member, revokedAt: new Date().toISOString(), revision: member.revision + 1 });
    const oldSession = 'successor-original-session'; await database.query("INSERT INTO sessions(token_hash,actor_id,expires_at) VALUES ($1,'human-alex',clock_timestamp()+interval '1 day')", [createHash('sha256').update(oldSession).digest('hex')]);
    const budgets = createExecutionBudgets(database, { providersConfigured: true, limits: { providerReservationMinor: 25 } }); let reservation!: BudgetReservation;
    await database.transaction(async sql => { reservation = await budgets.admit(sql, { scope: work.scope, workItemId: work.id, executionId: 'original-dispatched-once', executionKind: 'document', fencingGeneration: 1 }); reservation = await budgets.dispatch(sql, { id: reservation.executionId, scope: reservation.scope, budgetReservationId: reservation.id, attemptId: reservation.attemptId, fencingGeneration: 1 }, 'original-worker'); });
    await database.close(); database = undefined;
    if (optionalWorkers) {
      await compose('start', 'api'); await eventually(async () => (await fetch(`http://127.0.0.1:${ports.api}/api/health`)).status === 200);
      fixture.selection.hostSupervisors = await optionalWorkers.startSource();
    }
    const inspection = await writeComposeInventory(fixture.selection, 'generate');
    progress('source-services-observed');
    if (optionalWorkers) { await optionalWorkers.stop(); await compose('stop', '--timeout', '10', 'api'); }
    const artifactRoot = inspection.configuration.roots.find(root => root.components.includes('artifacts'))!;
    await writeFile(join(artifactRoot.path, 'retained.txt'), 'original private artifact', { mode: 0o600 });
    const runnerRoot = inspection.configuration.roots.find(root => root.components.includes('runner'))!;
    await writeFile(join(runnerRoot.path, 'original-attempt.json'), JSON.stringify({ attemptId: reservation.attemptId, status: 'unknown' }), { mode: 0o600 });
    // Copy built web bytes through the trusted host archive parser from a never
    // started container, and compare them to the retained image receipt.
    const webDirectory = join(fixture.base, 'original-web'); await mkdir(webDirectory, { mode: 0o700 });
    const webContainer = `coform-successor-web-${randomUUID()}`; ownedContainers.push(webContainer);
    const webId = (await docker('create', '--name', webContainer, '--pull', 'never', '--network', 'none', '--entrypoint', '/bin/false', originalReceipt.imageId)).stdout.trim();
    ownedIds.set(webContainer, async () => webId);
    const web = await imagePath(webId, '/app/apps/web/dist', { deadline: Date.now() + 15_000 }, { content: true, maximum: 110_000_000 }); assert.ok(web);
    const webFiles = web.entries.filter(entry => !entry.directory).map(entry => { assert.ok(entry.path.startsWith('dist/')); return { path: entry.path.slice(5), bytes: entry.bytes.length, sha256: createHash('sha256').update(entry.bytes).digest('hex') }; }).sort((a, b) => a.path.localeCompare(b.path));
    assert.equal(digest(webFiles), originalReceipt.verification.webDigest);
    for (const entry of web.entries) { if (!entry.directory) { const path = join(webDirectory, entry.path.slice(5)); await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(path, entry.bytes, { mode: 0o600 }); } }
    await docker('rm', webContainer); ownedContainers.splice(ownedContainers.indexOf(webContainer), 1);
    const options = (): UpgradeOperationOptions => ({ limits: { deadline: Date.now() + 120_000, maxRows: 100_000, maxBytes: 100_000_000 }, environment: { COFORM_UPGRADE_DATABASE: url }, postgresContainer: fixture.selection.containers.postgres, inspectProcesses: async () => {} });
    const plan = await prepareUpgradePlan({ version: 1, directory: join(fixture.base, 'interrupted-upgrade'), currentPackage: originalPackage!, candidatePackage: candidatePackage!, recoveryConfiguration: join(fixture.selection.directory, 'recovery.json'), candidateApiPort: await freePort(), ...(optionalWorkers ? { sourceWebDistDirectory: webDirectory } : {}), databaseUrlEnvironment: 'COFORM_UPGRADE_DATABASE', compatibility: { currentRevision: originalManifest.revision, candidateRevision: nextManifest.revision, reviewer: 'isolated successor rehearsal', rationale: 'Exact schema4 pair; early unchanged-state recovery requires original release and new generation.', decision: 'reviewed-forward-only', entities: 'preserve-authority-accounting-and-recorded-operations', configuration: 'preserve-service-authority-and-physical-bindings' } }, options().limits, options().environment);
    const checkpoint = await checkpointUpgrade({ directory: plan.request.directory, acceptedPlanDigest: plan.digest, quiesced: true }, options());
    ownedContainers.push(`coform-upgrade-${plan.operationId}`);
    ownedIds.set(`coform-upgrade-${plan.operationId}`, async () => JSON.parse(await readFile(join(plan.request.directory, 'CANDIDATE-CREATED.json'), 'utf8')).containerId as string);
    await startUpgradeCandidate({ directory: plan.request.directory, acceptedCheckpointDigest: checkpoint.digest }, { ...options(), afterCandidateCreated: async () => { sql = postgres(url, { max: 1, onnotice: () => {} }); await sql.unsafe('SELECT pg_advisory_lock(782813)'); } });
    await eventually(async () => (await sql!.unsafe("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event='advisory'")).length === 1);
    await stopUpgradeCandidate(plan.request.directory, options().limits); await sql!.unsafe('SELECT pg_advisory_unlock(782813)'); await sql!.end(); sql = undefined;
    const bridge = await certifyOriginalReleaseRestore(plan.request.directory, options());
    progress('original-release-restore-certified');
    assert.equal(bridge.compatibility, 'complete-original-state-unchanged-before-reopening'); assert.equal(bridge.originalImageId, originalReceipt.imageId);
    const staged = join(fixture.base, 'replacement'), targetDatabase = `coform_restore_${randomUUID().replaceAll('-', '')}`;
    const hostApplication = optionalWorkers?.checkout ?? join(fixture.base, 'host-application'); if (!optionalWorkers) await cp(join(originalPackage!, 'source'), hostApplication, { recursive: true });
    await stageRestore({ archive: checkpoint.archive, destination: staged, manifestSha256: checkpoint.archiveDigest });
    sql = postgres(url, { max: 1, onnotice: () => {} }); await sql.unsafe(`CREATE DATABASE "${targetDatabase}"`); await sql.end(); sql = undefined;
    const endpoints = { api: `http://127.0.0.1:${await freePort()}`, runner: `http://127.0.0.1:${await freePort()}`, realtime: `http://127.0.0.1:${await freePort()}` };
    const request = { version: 1 as const, archive: checkpoint.archive, checksum: checkpoint.archiveDigest, staged, targetDatabase, postgresContainer: fixture.selection.containers.postgres, applicationDirectory: hostApplication, sourceApplicationDirectory: optionalWorkers?.checkout ?? join(originalPackage!, 'source'), webDistDirectory: webDirectory, sourceWebDistDirectory: webDirectory, temporalAddress: `127.0.0.1:${await freePort()}`, endpoints, environmentFiles: { api: [join(fixture.selection.directory, 'api.env')], runner: [join(fixture.selection.directory, 'runner.env')], workflow: [join(fixture.selection.directory, 'workflow.env')], realtime: [join(fixture.selection.directory, 'realtime.env')], ...(optionalWorkers ? { engineering: [join(fixture.selection.directory, 'engineering.env')], delivery: [join(fixture.selection.directory, 'delivery.env')] } : {}) }, timeoutMs: 120_000, maxDatabaseBytes: 8_000_000, maxDatabaseEntries: 10_000 };
    const activationOptions = { password: 'PRIVATE_PASSWORD', inspectProcesses: async () => {} };
    const prepared = await prepareInstallationActivation(request, { ...activationOptions, quiesced: true });
    assert.equal(prepared.plan.application.revision, originalManifest.revision); assert.equal(prepared.plan.sourceApplication.revision, originalManifest.revision);
    ownedContainers.push(`coform-recovery-${prepared.plan.replacement.generationId}`);
    ownedIds.set(`coform-recovery-${prepared.plan.replacement.generationId}`, async () => JSON.parse(await readFile(join(staged, 'ACTIVATION-VERIFIED.json'), 'utf8')).temporal.containerId as string);
    const activated = await applyInstallationActivation({ staged, acceptedPlanDigest: prepared.planDigest, quiesced: true }, activationOptions); assert.equal(activated.status, 'active');
    progress('replacement-generation-active');
    await assert.rejects(createInstallationGuard(fixture.lifecycle.binding).assertActive(), /retired|fenced/i); await createInstallationGuard(prepared.plan.replacement).assertActive();
    assert.notEqual(prepared.plan.replacement.generationId, fixture.lifecycle.binding.generationId);
    const api = prepared.plan.configuration.services.find(service => service.name === 'api')!.environment;
    const launchOptions = () => ({ limits: { deadline: Date.now() + 120_000 }, inspectProcesses: async () => {} });
    const launchRequest = { version: 1 as const, service: 'api' as const, staged, releasePackage: originalPackage!, directory: join(fixture.base, 'api-launch'), reviewer: 'isolated exact-image successor rehearsal' };
    const launch = await prepareContainerActivation(launchRequest, launchOptions().limits); ownedContainers.push(launch.name);
    ownedIds.set(launch.name, async () => JSON.parse(await readFile(join(launchRequest.directory, 'CONTAINER-CREATED.json'), 'utf8')).containerId as string);
    await assert.rejects(startContainerActivation({ directory: launchRequest.directory, acceptedPlanDigest: '0'.repeat(64) }, launchOptions()), /acceptance/);
    const artifactDirectory = api['COFORM_ARTIFACT_DIR']!, displacedArtifact = artifactDirectory + '.held';
    await rename(artifactDirectory, displacedArtifact); await mkdir(artifactDirectory, { mode: 0o700 });
    await assert.rejects(startContainerActivation({ directory: launchRequest.directory, acceptedPlanDigest: launch.digest }, launchOptions()), /physical mounts changed/);
    await rm(artifactDirectory, { recursive: true }); await rename(displacedArtifact, artifactDirectory);
    await assert.rejects(startContainerActivation({ directory: launchRequest.directory, acceptedPlanDigest: launch.digest }, { ...launchOptions(), afterCreated: async () => { throw new Error('fixture interruption after exact container creation'); } }), /fixture interruption/);
    assert.equal((await inspectContainerActivation(launchRequest.directory, launchOptions().limits)).state, 'created');
    await assert.rejects(startContainerActivation({ directory: launchRequest.directory, acceptedPlanDigest: launch.digest }, launchOptions()), /without replaying/);
    let started: { containerId: string };
    if (includeContainerRestarts) {
      await assert.rejects(startContainerActivation({ directory: launchRequest.directory, acceptedPlanDigest: launch.digest, continueCreated: true }, { ...launchOptions(), afterStarted: async () => { throw new Error('fixture lost first-start response'); } }), /fixture lost first-start response/);
      const observed = await observeContainerStart({ directory: launchRequest.directory, acceptedDigest: launch.digest }, launchOptions().limits);
      assert.equal(observed.effect, 'observed-without-starting'); started = observed;
    } else started = await startContainerActivation({ directory: launchRequest.directory, acceptedPlanDigest: launch.digest, continueCreated: true }, launchOptions());
    await eventually(async () => (await fetch(endpoints.api + '/api/health')).status === 200);
    const verified = await verifyContainerActivation(launchRequest.directory, launchOptions().limits); assert.equal(verified.imageId, originalReceipt.imageId); assert.equal(verified.containerId, started.containerId);
    assert.equal((await readContainerActivationVerification(launchRequest.directory, launchOptions().limits)).containerId, started.containerId);
    const createdPath = join(launchRequest.directory, 'CONTAINER-CREATED.json'), createdBytes = await readFile(createdPath);
    await writeFile(createdPath, JSON.stringify({ ...JSON.parse(createdBytes.toString()), containerId: '0'.repeat(64) }));
    await assert.rejects(inspectContainerActivation(launchRequest.directory, launchOptions().limits), /was replaced/); await writeFile(createdPath, createdBytes);
    const childLaunches: { directory: string; digest: string }[] = [];
    const launchDirectories = { api: launchRequest.directory, runner: join(fixture.base, 'runner-launch'), realtime: join(fixture.base, 'realtime-launch'), workflow: join(fixture.base, 'workflow-launch') };
    for (const service of ['runner', 'realtime', 'workflow'] as const) {
      const directory = join(fixture.base, service + '-launch');
      const childPlan = await prepareContainerActivation({ ...launchRequest, service, directory }, launchOptions().limits); ownedContainers.push(childPlan.name);
      ownedIds.set(childPlan.name, async () => JSON.parse(await readFile(join(directory, 'CONTAINER-CREATED.json'), 'utf8')).containerId as string);
      await startContainerActivation({ directory, acceptedPlanDigest: childPlan.digest }, launchOptions());
      await eventually(async () => { await verifyContainerActivation(directory, launchOptions().limits); return true; });
      childLaunches.push({ directory, digest: childPlan.digest });
    }
    if (includeContainerRestarts) {
      if (includeWorkerRestarts) {
        database = await createDatabase({ url: prepared.plan.replacementDatabaseUrl });
        assert.equal((await database.query('SELECT * FROM sessions')).length, 0, 'Activation revoked every original session before new fixture sessions are issued');
        const authorized = randomUUID(), revoked = randomUUID(), tokens = [authorized, revoked].map(value => createHash('sha256').update(value).digest('hex'));
        try {
          for (const [index, actor] of ['human-alex', 'human-jordan'].entries()) await database.query("INSERT INTO sessions(token_hash,actor_id,expires_at) VALUES ($1,$2,clock_timestamp()+interval '1 hour')", [tokens[index], actor]);
          const origin = fixture.environments['api']!['WEB_ORIGIN']!;
          const created = await fetch(`${endpoints.api}/api/engagements/${work.scope.engagementId}/documents`, { method: 'POST', headers: { Cookie: `coform_session=${authorized}`, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ title: 'Installed restart evidence', content: '<p>Retained before reviewed restart.</p>' }), signal: AbortSignal.timeout(5000) });
          assert.equal(created.status, 201); const documentId = (await created.json() as { document: { id: string } }).document.id;
          await verifyContainerRestartFixture({ launchDirectories, inspectProcesses: async () => {}, includeWorkers: true, realtime: { apiUrl: endpoints.api, websocketUrl: endpoints.realtime.replace(/^http:/, 'ws:') + '/collaboration', origin, documentId, authorizedCookie: `coform_session=${authorized}`, revokedCookie: `coform_session=${revoked}` } });
        } finally {
          for (const hash of tokens) await database.query('DELETE FROM sessions WHERE token_hash=$1', [hash]);
          await database.close(); database = undefined;
        }
        progress('all-core-restarts-and-realtime-reconnect-verified');
      } else await verifyContainerRestartFixture({ launchDirectories, inspectProcesses: async () => {} });
    }
    assert.equal((await fetch(endpoints.api + '/')).status, 200);
    assert.equal((await fetch(endpoints.api + '/api/bootstrap', { headers: { cookie: `coform_session=${oldSession}` } })).status, 401);
    const dispatcherPath = `/api/internal/dispatchers/${prepared.plan.configuration.dispatcher.consumerId}`;
    assert.equal((await fetch(endpoints.api + dispatcherPath, { headers: { authorization: `Bearer ${fixture.environments['api']!['COFORM_SERVICE_TOKEN']}` } })).status, 401);
    assert.equal((await fetch(endpoints.api + dispatcherPath, { headers: { authorization: `Bearer ${api['COFORM_SERVICE_TOKEN']}` } })).status, 200);
    database = await createDatabase({ url: prepared.plan.replacementDatabaseUrl });
    const retained = (await getEntity<BudgetReservation>(database, 'budget-reservation', reservation.id))!;
    assert.equal(retained.moneyStatus, 'unknown'); assert.equal(retained.attemptId, reservation.attemptId); assert.equal(retained.deadlineAt, reservation.deadlineAt); assert.equal(retained.costMinor, reservation.costMinor);
    assert.equal((await getEntity<WorkItem>(database, 'work', work.id))!.status, 'blocked'); assert.ok((await getEntity<Membership>(database, 'membership', member.id))!.revokedAt);
    assert.equal((await database.query('SELECT * FROM sessions')).length, 0); assert.equal((await database.query('SELECT * FROM login_transactions')).length, 0); assert.equal((await database.query('SELECT * FROM dispatcher_pending_work')).length, 0);
    await database.close(); database = undefined;
    assert.equal(await readFile(join(staged, 'roots', runnerRoot.id, 'original-attempt.json'), 'utf8'), JSON.stringify({ attemptId: reservation.attemptId, status: 'unknown' }));
    const recoveredTemporal = await Connection.connect({ address: request.temporalAddress, connectTimeout: 10_000 }); connections.push(recoveredTemporal);
    const recoveredWorkflow = new Client({ connection: recoveredTemporal, namespace: 'default' }).workflow.getHandle('original-uncertain-work', retainedRunId);
    assert.equal((await recoveredWorkflow.describe()).runId, retainedRunId); assert.equal((await recoveredWorkflow.fetchHistory()).events?.filter((event: { activityTaskScheduledEventAttributes?: unknown }) => event.activityTaskScheduledEventAttributes).length, 0);
    assert.equal((await recoveredTemporal.workflowService.countWorkflowExecutions({ namespace: prepared.plan.configuration.dispatcher.namespace })).count?.toString(), '0');
    // Starting the original image with its original retired binding fails; the
    // rollback succeeded through successor activation, never same-generation reuse.
    await compose('start', 'api'); await eventually(async () => JSON.parse((await docker('inspect', '--format', '{{json .State}}', fixture.selection.containers.api)).stdout).Status === 'exited');
    const retiredState = JSON.parse((await docker('inspect', '--format', '{{json .State}}', fixture.selection.containers.api)).stdout); assert.notEqual(retiredState.ExitCode, 0);
    assert.equal((await fetch(endpoints.api + '/api/health')).status, 200);
    const retiredLogs = await docker('logs', '--tail', '30', fixture.selection.containers.api); assert.match(retiredLogs.stdout + retiredLogs.stderr, /Installation is unavailable|retired|fenced/i);
    const successorHosts = optionalWorkers ? await optionalWorkers.startActivated(staged) : [];
    progress('all-successor-services-ready');
    if (optionalWorkers) {
      assert.equal(successorHosts.length, 2);
      for (const role of ['engineering', 'delivery'] as const) {
        const key = `COFORM_${role.toUpperCase()}_SERVICE_TOKEN` as keyof typeof optionalWorkers.apiEnvironment;
        assert.equal((await fetch(`${endpoints.api}/api/internal/${role}/jobs?status=queued`, { headers: { authorization: `Bearer ${optionalWorkers.apiEnvironment[key]}` } })).status, 401);
      }
    }
    // Select the journal while every optional supervisor remains observable so
    // the first inventory captures its topology without inventing stopped PIDs.
    const temporalRequest = { version: 1 as const, staged, directory: join(fixture.base, 'temporal-operator'), reviewer: 'Disposable successor operator rehearsal' };
    const temporalDependencies = { inspectProcesses: async () => {} };
    const temporalBinding = await initializeTemporalJournal(temporalRequest, launchOptions().limits, temporalDependencies);
    await assert.rejects(prepareTemporalOperation({ ...temporalRequest, action: 'stop' }, launchOptions().limits, temporalDependencies), /Stop every recovered core service/);
    const inventorySelection = { version: 1 as const, profile: 'linux-recovery-containers@1' as const, staged, directory: join(fixture.base, 'successor-inventory'), launchDirectories, postgresContainer: fixture.selection.containers.postgres, hostSupervisors: successorHosts, databasePasswordEnvironment: 'COFORM_BACKUP_PASSWORD', limits: { maxBytes: 200_000_000, maxEntries: 10_000, timeoutMs: 120_000 } };
    if (optionalWorkers) await assert.rejects(writeSuccessorInventory({ ...inventorySelection, directory: join(fixture.base, 'omitted-worker-inventory'), hostSupervisors: [] }, 'generate', {}, launchOptions().limits), /Every installed successor supervisor/);
    const successorInventory = await writeSuccessorInventory(inventorySelection, 'generate', {}, launchOptions().limits);
    assert.ok(successorInventory.configuration.roots.some(root => root.path === temporalRequest.directory));
    progress('complete-successor-inventory');
    await validateRecoveryInspection(successorInventory.configuration, launchOptions().limits);
    await assert.rejects(validateRecoveryInspection(successorInventory.configuration, launchOptions().limits, { requireStopped: true }), /writer is still active/);
    await assert.rejects(writeSuccessorInventory(inventorySelection, 'refresh', { afterSnapshot: async () => { throw new Error('fixture interrupted successor inventory refresh'); } }, launchOptions().limits), /fixture interrupted successor inventory/);
    await assert.rejects(validateRecoveryInspection(successorInventory.configuration, launchOptions().limits), /refresh is incomplete/);
    await writeSuccessorInventory(inventorySelection, 'refresh', {}, launchOptions().limits);
    if (optionalWorkers) {
      const snapshot = join(inventorySelection.directory, 'api.env');
      await assert.rejects(writeSuccessorInventory(inventorySelection, 'refresh', { beforePublication: async () => { await writeFile(snapshot, await readFile(snapshot, 'utf8') + '\n# changed after current authority observation\n'); } }, launchOptions().limits), /current authority or snapshot changed/);
      await assert.rejects(validateRecoveryInspection(successorInventory.configuration, launchOptions().limits), /refresh is incomplete/);
      await writeSuccessorInventory(inventorySelection, 'refresh', {}, launchOptions().limits);
    }
    progress('successor-inventory-rehearsed');
    await optionalWorkers?.stop();
    for (const child of childLaunches.reverse()) await stopContainerActivation(child.directory, launchOptions().limits);
    await stopContainerActivation(launchRequest.directory, launchOptions().limits);
    await recoveredTemporal.close(); connections.splice(connections.indexOf(recoveredTemporal), 1);
    const temporalStop = await prepareTemporalOperation({ ...temporalRequest, action: 'stop' }, launchOptions().limits, temporalDependencies);
    await assert.rejects(writeSuccessorInventory(inventorySelection, 'refresh', {}, launchOptions().limits), /pending reviewed operation/);
    const temporalStopped = await applyTemporalOperation({ directory: temporalRequest.directory, acceptedPlanDigest: temporalStop.digest, quiesced: true }, launchOptions().limits, temporalDependencies);
    assert.equal(temporalStopped.execution.containerId, temporalBinding.containerId);
    assert.equal(temporalStopped.execution.state.Status, 'exited');
    progress('all-writers-stopped');
    const refreshed = await writeSuccessorInventory(inventorySelection, 'refresh', {}, launchOptions().limits);
    await validateRecoveryInspection(refreshed.configuration, launchOptions().limits, { requireStopped: true });
    progress('stopped-inventory-refreshed');
    const repeatArchive = join(fixture.base, 'successor-backup');
    const repeated = await captureArchive({ configuration: refreshed.configuration, destination: repeatArchive, sourceRevision: originalManifest.revision, quiesced: true, limits: launchOptions().limits, adapter: postgresAdapter({ configuration: refreshed.configuration, password: 'PRIVATE_PASSWORD', container: fixture.selection.containers.postgres, limits: launchOptions().limits }, { inspectProcesses: async () => {} }) });
    const verifiedArchive = await verifyArchive(repeatArchive, repeated.manifestSha256, launchOptions().limits);
    progress('second-archive-verified');
    assert.equal(verifiedArchive.configuration.database.name, targetDatabase); assert.equal(verifiedArchive.configuration.lifecycle?.binding.generationId, prepared.plan.replacement.generationId);
    assert.ok(verifiedArchive.configuration.roots.some(root => root.path === temporalRequest.directory));
    if (optionalWorkers) {
      assert.equal(verifiedArchive.configuration.configuration.engineering.length, 1); assert.equal(verifiedArchive.configuration.configuration.delivery.length, 1);
      assert.ok(verifiedArchive.configuration.roots.some(root => root.components.includes('repositories')));
      assert.ok(verifiedArchive.configuration.roots.some(root => root.path === join(staged, 'restored-configuration')));
    }
    await stageRestore({ archive: repeatArchive, destination: join(fixture.base, 'successor-backup-rehearsal'), manifestSha256: repeated.manifestSha256 });
    await assert.rejects(startContainerActivation({ directory: launchRequest.directory, acceptedPlanDigest: launch.digest, continueCreated: true }, launchOptions()), /never-started|cannot replay|pending or stopped/);
    const temporalReopen = await prepareTemporalOperation({ ...temporalRequest, action: 'reopen' }, launchOptions().limits, temporalDependencies);
    const reopened = await applyTemporalOperation({ directory: temporalRequest.directory, acceptedPlanDigest: temporalReopen.digest, quiesced: true }, launchOptions().limits, temporalDependencies);
    assert.equal(reopened.execution.containerId, temporalBinding.containerId);
    assert.equal(reopened.execution.state.Status, 'running');
    assert.equal(reopened.namespace?.namespaceId, temporalBinding.namespace.namespaceId);
    assert.equal((await inspectTemporalOperationJournal(staged, launchOptions().limits))?.receiptDigest, reopened.digest);
    database = await createDatabase({ url: prepared.plan.replacementDatabaseUrl });
    const afterReopen = (await getEntity<BudgetReservation>(database, 'budget-reservation', reservation.id))!;
    assert.equal(afterReopen.moneyStatus, 'unknown'); assert.equal(afterReopen.attemptId, reservation.attemptId); assert.equal(afterReopen.deadlineAt, reservation.deadlineAt); assert.equal(afterReopen.costMinor, reservation.costMinor);
    assert.equal((await getEntity<WorkItem>(database, 'work', work.id))!.status, 'blocked'); assert.ok((await getEntity<Membership>(database, 'membership', member.id))!.revokedAt);
    assert.equal((await database.query('SELECT * FROM sessions')).length, 0); assert.equal((await database.query('SELECT * FROM dispatcher_pending_work')).length, 0);
    await database.close(); database = undefined;
    const afterBackupTemporal = await Connection.connect({ address: request.temporalAddress, connectTimeout: 10_000 }); connections.push(afterBackupTemporal);
    const afterBackupWorkflow = new Client({ connection: afterBackupTemporal, namespace: 'default' }).workflow.getHandle('original-uncertain-work', retainedRunId);
    assert.equal((await afterBackupWorkflow.describe()).runId, retainedRunId);
    assert.equal((await afterBackupWorkflow.fetchHistory()).events?.filter((event: { activityTaskScheduledEventAttributes?: unknown }) => event.activityTaskScheduledEventAttributes).length, 0);
    assert.equal((await afterBackupTemporal.workflowService.countWorkflowExecutions({ namespace: prepared.plan.configuration.dispatcher.namespace })).count?.toString(), '0');
    await afterBackupTemporal.close(); connections.splice(connections.indexOf(afterBackupTemporal), 1);
    const reopenedInventory = await writeSuccessorInventory(inventorySelection, 'refresh', {}, launchOptions().limits);
    await assert.rejects(validateRecoveryInspection(reopenedInventory.configuration, launchOptions().limits, { requireStopped: true }), /writer is still active/);
    progress('temporal-reopened-after-second-archive');
    await docker('start', started.containerId); await eventually(async () => (await fetch(endpoints.api + '/api/health')).status === 200);
    await assert.rejects(inspectContainerActivation(launchRequest.directory, launchOptions().limits), /restarted outside/);
    await assert.rejects(validateRecoveryInspection(reopenedInventory.configuration, launchOptions().limits), /restarted outside/);

  } catch (error) {
    failure = error;
    for (const identity of [...Object.values(fixture.selection.containers), ...ownedContainers]) {
      const state = await docker('inspect', '--format', '{{json .State}}', identity).catch(() => undefined); if (state) console.error(identity + ': ' + state.stdout.trim());
      const logs = await docker('logs', '--tail', '30', identity).catch(() => undefined); const errors = (logs?.stdout + '\n' + logs?.stderr).match(/(?:Error:|EACCES:|ENOENT:|EROFS:|ERR_PNPM_)[^\n]*/g); if (errors) console.error(errors.join('\n'));
    }
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    for (const close of [() => optionalWorkers?.stop(), () => sql?.end(), () => database?.close(), ...connections.map(connection => () => connection.close())]) {
      try { await close(); } catch (error) { cleanupErrors.push(error); }
    }
    for (const name of ownedContainers) {
      try {
        let recorded: string | undefined;
        try { recorded = await ownedIds.get(name)?.(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        const selected = (await docker('ps', '--all', '--no-trunc', '--filter', `name=^/${name}$`, '--format', '{{.ID}}')).stdout.trim();
        if (recorded) {
          assert.match(recorded, /^[a-f0-9]{64}$/, 'Recorded fixture identity is malformed');
          const byId = (await docker('ps', '--all', '--no-trunc', '--filter', `id=${recorded}`, '--format', '{{.ID}} {{.Names}}')).stdout.trim();
          if (byId) assert.equal(byId, `${recorded} ${name}`, 'Fixture cleanup cannot overlook a renamed recorded container');
          if (selected) {
            assert.equal(selected, recorded, 'Fixture cleanup cannot adopt a replaced recovery container');
            await docker('rm', '--force', recorded);
          }
          assert.equal((await docker('ps', '--all', '--no-trunc', '--filter', `id=${recorded}`, '--format', '{{.ID}}')).stdout.trim(), '', 'Recorded recovery ID must be absent before deleting fixture files');
        } else {
          assert.equal(selected, '', 'Owned fixture cleanup requires a durable or directly returned creation identity');
        }
        assert.equal((await docker('ps', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}')).stdout.trim(), '', 'Owned recovery containers must be absent before deleting fixture files');
      } catch (error) { cleanupErrors.push(error); }
    }
    try {
      const current = (await docker('ps', '--all', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Names}} {{.ID}}')).stdout.trim();
      for (const line of current ? current.split('\n') : []) { const [name, id] = line.split(' '); assert.equal(sourceIds.get(name!), id, 'Fixture cleanup cannot adopt an unrecorded or replaced source container'); }
      if (composeCreated) await compose('down', '--remove-orphans', '--timeout', '1');
      assert.equal((await docker('ps', '--all', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.ID}}')).stdout.trim(), '', 'Owned source containers must be absent before deleting fixture files');
    } catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length) throw new AggregateError([...(failure ? [failure] : []), ...cleanupErrors], `Successor fixture cleanup was not confirmed; private evidence retained at ${fixture.base}`);
    await docker('run', '--rm', '--pull', 'never', '--network', 'none', '--user', '0', '--mount', `type=bind,src=${join(fixture.base, 'postgres-volume')},dst=/owned-fixture`, '--entrypoint', 'chown', 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e', '-R', `${process.getuid!()}:${process.getgid!()}`, '/owned-fixture');
    await fixture.cleanup();
  }
});
