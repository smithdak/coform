import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createDatabase, type Database } from '../../packages/persistence/src/index.js';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { applyInstallationActivation, temporalContainerBinding, VerifiedReceiptSchema } from '../recovery/activation.js';
import { prepareInstallationActivation } from '../recovery/activation-plan.js';
import { activationDigest } from '../recovery/activation-state.js';
import { validateRecoveryInspection } from '../recovery/inventory.js';
import { writeSuccessorInventory } from '../recovery/inventory-successor.js';
import { initializeTemporalJournal, applyTemporalOperation, prepareTemporalOperation } from '../recovery/temporal-operations.js';
import { inspectTemporalOperationContainer } from '../recovery/temporal-operation-container.js';
import { captureArchive, stageRestore, verifyArchive } from '../recovery/archive.js';
import { postgresAdapter } from '../recovery/postgres.js';
import { inspectRecordedContainerActivation, prepareContainerActivation, prepareContainerRestart, restartContainerActivation, startContainerActivation, stopContainerActivation, verifyContainerActivation, type ContainerActivationPlan } from '../release/activation-container.js';
import { removeRecordedFixtureContainer } from './owned-container-cleanup.js';
import { captureInstalledSubscriptionRecovery, prepareRestoredSubscriptionSelection } from './subscription-installation-recovery.js';
import { signInRestoredSubscriptionOwner } from './subscription-installation-recovery-identity.js';
import { prepareSyntheticRecoveredRunner } from './subscription-installation-recovery-runner.js';
import { verifyRestoredSubscriptionWork } from './subscription-installation-recovery-work.js';
import type { SubscriptionInstallationRecoveryContext } from './subscription-installation.js';

const postgres = createRequire(new URL('../../packages/persistence/package.json', import.meta.url))('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
async function freePort() {
  const server = createServer(); await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); return address.port;
}

/** Complete installed runner-only subscription recovery. Every real authority
 * gate runs; only signed account/Responses transports and foreign /proc visibility
 * are synthetic. There is no subscription-engineering recovery inference here. */
export async function recoverInstalledSubscription(input: SubscriptionInstallationRecoveryContext, options: { upgradeCandidatePackage?: string } = {}): Promise<Record<string, unknown>> {
  const captured = await captureInstalledSubscriptionRecovery(input, options);
  const fresh = await prepareRestoredSubscriptionSelection(captured);
  const { staged, inspectionLimits, inspectProcesses, password, webDirectory } = captured;
  const launchOptions = () => ({ limits: inspectionLimits(), inspectProcesses });
  const cleanupLimits = () => ({ deadline: Date.now() + 60_000 });
  const targetDatabase = `coform_restore_${randomUUID().replaceAll('-', '')}`;
  let database: Database | undefined, synthetic: Awaited<ReturnType<typeof prepareSyntheticRecoveredRunner>> | undefined;
  const launches: ContainerActivationPlan[] = [];
  const own = new Map<string, { id: () => Promise<string | undefined>; validate: (id: string) => Promise<void> }>();
  let targetOid: number | undefined;
  const admin = () => postgres(input.sourceDatabaseUrl, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {}, connection: { statement_timeout: 10_000, lock_timeout: 2000 } });
  async function recordId(file: string, key: 'containerId' | 'temporal') {
    try { const value = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>; const id = key === 'containerId' ? value[key] : (value[key] as { containerId?: string } | undefined)?.containerId; assert.match(String(id), /^[a-f0-9]{64}$/); return String(id); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  }
  async function eventually(label: string, action: () => Promise<boolean>) {
    const until = Math.min(input.deadline, Date.now() + 30_000); let last: unknown;
    while (Date.now() < until) { input.signal.throwIfAborted(); try { if (await action()) return; } catch (error) { last = error; } await new Promise(done => setTimeout(done, 100)); }
    throw new Error(`Recovered ${label} did not become ready`, { cause: last });
  }
  let result: Record<string, unknown> | undefined, failed: unknown;
  try {
    input.progress('prepare-subscription-installation-activation');
    const sql = admin();
    try { await sql.unsafe(`CREATE DATABASE "${targetDatabase}"`); const rows = await sql<{ oid: number }[]>`SELECT oid::int AS oid FROM pg_database WHERE datname=${targetDatabase}`; assert.equal(rows.length, 1); targetOid = rows[0]!.oid; }
    finally { await sql.end({ timeout: 2 }); }
    const endpoints = { api: `http://127.0.0.1:${await freePort()}`, runner: `http://127.0.0.1:${await freePort()}`, realtime: `http://127.0.0.1:${await freePort()}` };
    const request = { version: 1 as const, archive: captured.archive, checksum: captured.prepared.plan.request.checksum, staged, targetDatabase, postgresContainer: input.source.selection.containers.postgres,
      applicationDirectory: join(input.packageDirectory, 'source'), sourceApplicationDirectory: join(input.packageDirectory, 'source'), webDistDirectory: webDirectory, sourceWebDistDirectory: webDirectory,
      temporalAddress: `127.0.0.1:${await freePort()}`, endpoints,
      environmentFiles: { api: [join(input.source.selection.directory, 'api.env')], runner: [join(input.source.selection.directory, 'runner.env')], workflow: [join(input.source.selection.directory, 'workflow.env')], realtime: [join(input.source.selection.directory, 'realtime.env')] },
      subscription: { recovery: { directory: captured.request.directory, acceptedPlanDigest: captured.prepared.planDigest }, runnerPreparedDirectory: fresh.preparedDirectory }, timeoutMs: 120_000, maxDatabaseEntries: 10_000, maxDatabaseBytes: 8_000_000 };
    const options = { password, signal: input.signal, inspectProcesses };
    const prepared = await prepareInstallationActivation(request, { ...options, quiesced: true });
    assert.ok(prepared.plan.subscription); assert.deepEqual(prepared.plan.subscription.runner.configuration.connections[0]!.connection, fresh.ready.connection);
    const temporalName = `coform-recovery-${prepared.plan.replacement.generationId}`;
    own.set(temporalName, { id: () => recordId(join(staged, 'ACTIVATION-VERIFIED.json'), 'temporal'), validate: async id => {
      const evidence = VerifiedReceiptSchema.parse(JSON.parse(await readFile(join(staged, 'ACTIVATION-VERIFIED.json'), 'utf8')));
      assert.equal(evidence.temporal.containerId, id); await inspectTemporalOperationContainer(temporalContainerBinding(prepared.plan, prepared.planDigest), evidence.temporal, cleanupLimits());
    } });
    const activated = await applyInstallationActivation({ staged, acceptedPlanDigest: prepared.planDigest, quiesced: true }, options); assert.equal(activated.status, 'active');
    await assert.rejects(createInstallationGuard(prepared.plan.previous).assertActive(), /retired|fenced/i); await createInstallationGuard(prepared.plan.replacement).assertActive();
    input.progress('launch-clean-subscription-successor-services');
    const launchDirectories = { api: join(input.base, 'recovered-api-launch'), runner: join(input.base, 'recovered-runner-launch'), realtime: join(input.base, 'recovered-realtime-launch'), workflow: join(input.base, 'recovered-workflow-launch') };
    for (const service of ['api', 'runner', 'realtime', 'workflow'] as const) {
      const directory = launchDirectories[service];
      const plan = await prepareContainerActivation({ version: 1, service, staged, releasePackage: input.packageDirectory, directory, reviewer: 'Synthetic installed subscription recovery fixture' }, inspectionLimits());
      assert.equal(plan.release.imageId, input.receipt.imageId); launches.push(plan);
      own.set(plan.name, { id: () => recordId(join(directory, 'CONTAINER-CREATED.json'), 'containerId'), validate: async id => { assert.equal((await inspectRecordedContainerActivation(directory, cleanupLimits())).actual.Id, id); } });
      const started = await startContainerActivation({ directory, acceptedPlanDigest: plan.digest }, launchOptions());
      await eventually(`${service} readiness`, async () => { const receipt = await verifyContainerActivation(directory, inspectionLimits()); assert.equal(receipt.containerId, started.containerId); assert.equal(receipt.imageId, input.receipt.imageId); return true; });
    }
    const temporalRequest = { version: 1 as const, staged, directory: join(input.base, 'recovered-temporal-operator'), reviewer: 'Synthetic subscription recovery fixture' };
    await initializeTemporalJournal(temporalRequest, inspectionLimits(), { inspectProcesses });
    const inventorySelection = { version: 1 as const, profile: 'linux-recovery-containers@1' as const, staged, directory: join(input.base, 'subscription-successor-inventory'), launchDirectories,
      postgresContainer: input.source.selection.containers.postgres, hostSupervisors: [], databasePasswordEnvironment: 'COFORM_BACKUP_PASSWORD', limits: { maxBytes: 100_000_000, maxEntries: 10_000, timeoutMs: 120_000 } };
    input.progress('verify-clean-subscription-successor-inventory');
    const clean = await writeSuccessorInventory(inventorySelection, 'generate', {}, inspectionLimits()); await validateRecoveryInspection(clean.configuration, inspectionLimits());
    assert.equal(clean.configuration.subscription?.credentialDirectory, captured.request.targetCredentialDirectory);
    assert.ok(!clean.configuration.roots.some(root => captured.request.targetCredentialDirectory === root.path || captured.request.targetCredentialDirectory.startsWith(root.path + '/') || root.path.startsWith(captured.request.targetCredentialDirectory + '/')));
    assert.equal((await fetch(endpoints.api + '/api/session', { headers: { Cookie: input.team.cookie, Origin: input.origin }, signal: AbortSignal.any([input.signal, AbortSignal.timeout(5000)]) })).status, 401);
    database = await createDatabase({ url: prepared.plan.replacementDatabaseUrl });
    const login = await signInRestoredSubscriptionOwner({ database, origin: input.origin, oidc: input.oidc, actorId: input.team.owner.id });
    const runnerPlan = launches.find(plan => plan.service === 'runner')!;
    synthetic = await prepareSyntheticRecoveredRunner(input, runnerPlan);
    const work = await verifyRestoredSubscriptionWork({ installation: input, database, sourceSnapshot: captured.sourceSnapshot, apiOrigin: endpoints.api, cookie: login.cookie, connection: fresh.ready.connection,
      temporal: { address: request.temporalAddress, namespace: prepared.plan.configuration.dispatcher.namespace },
      switchToSyntheticRunner: async () => {
        await stopContainerActivation(launchDirectories.runner, inspectionLimits());
        assert.equal((await inspectRecordedContainerActivation(launchDirectories.runner, inspectionLimits())).actual.State.Status, 'exited');
        const id = await synthetic!.start();
        await eventually('synthetic runner readiness', async () => (await fetch(endpoints.runner + '/ready', { signal: AbortSignal.any([input.signal, AbortSignal.timeout(5000)]) })).status === 200);
        return id;
      } });
    const injectedEvidence = synthetic.record(); await synthetic.cleanup(); synthetic = undefined;
    input.progress('restore-clean-successor-runner');
    const restart = await prepareContainerRestart({ directory: launchDirectories.runner, reviewer: 'Remove fixture transport and resume exact clean runner' }, launchOptions());
    await restartContainerActivation({ directory: launchDirectories.runner, acceptedRestartDigest: restart.digest }, launchOptions());
    await eventually('clean runner readiness after fixture removal', async () => { await verifyContainerActivation(launchDirectories.runner, inspectionLimits()); return true; });
    await writeSuccessorInventory(inventorySelection, 'refresh', {}, inspectionLimits());
    input.progress('capture-second-clean-subscription-backup');
    await database.close(); database = undefined;
    for (const plan of [...launches].reverse()) await stopContainerActivation(plan.request.directory, inspectionLimits());
    const stop = await prepareTemporalOperation({ ...temporalRequest, action: 'stop' }, inspectionLimits(), { inspectProcesses });
    await applyTemporalOperation({ directory: temporalRequest.directory, acceptedPlanDigest: stop.digest, quiesced: true }, inspectionLimits(), { inspectProcesses });
    const stopped = await writeSuccessorInventory(inventorySelection, 'refresh', {}, inspectionLimits());
    await validateRecoveryInspection(stopped.configuration, inspectionLimits(), { requireStopped: true });
    const repeatArchive = join(input.base, 'second-subscription-archive');
    const second = await captureArchive({ configuration: stopped.configuration, destination: repeatArchive, sourceRevision: input.manifest.revision, quiesced: true, limits: inspectionLimits(),
      adapter: postgresAdapter({ configuration: stopped.configuration, password, container: input.source.selection.containers.postgres, limits: inspectionLimits() }, { inspectProcesses }) });
    const verified = await verifyArchive(repeatArchive, second.manifestSha256, inspectionLimits());
    assert.equal(verified.configuration.database.name, targetDatabase); assert.equal(verified.configuration.subscription?.credentialDirectory, captured.request.targetCredentialDirectory);
    await stageRestore({ archive: repeatArchive, destination: join(input.base, 'second-subscription-stage'), manifestSha256: second.manifestSha256 });
    const standaloneResources = await Promise.all([...own].map(async ([name, resource]) => { const id = await resource.id(); assert.ok(id); return { name, id }; }));
    result = { prelude: captured.evidence, freshSignIn: fresh.evidence, activation: { planDigest: prepared.planDigest, evidenceDigest: activated.evidenceDigest, generationId: prepared.plan.replacement.generationId, sourceGenerationRetired: true, targetDatabase, targetDatabaseOid: targetOid }, standaloneResources,
      cleanCoreLaunches: launches.map(plan => ({ service: plan.service, planDigest: plan.digest, imageId: plan.release.imageId, name: plan.name })), cleanInventory: { configurationDigest: activationDigest(clean.configuration), credentialBytesExcluded: true },
      syntheticRestoredWork: work, fixtureRunner: injectedEvidence, restoredOidc: { syntheticRequests: login.issuerRequests, realIssuerCalls: 0 },
      cleanRunnerRestored: true, repeatBackup: { manifestDigest: second.manifestSha256, files: second.files, bytes: second.bytes, verifiedAndStaged: true, credentialBytesExcluded: true },
      limitations: ['Synthetic account/catalog/Responses and human-role commands; no real account, spending, stakeholder or independent operator acceptance.', 'Foreign-process /proc inspection is explicitly injected; actual container authority, source stop state, PostgreSQL clients, lifecycle, immutable receipt and credential checks are production.', 'Runner-only subscription recovery; no subscription engineering certificate or second-generation activation claimed.'] };
  } catch (error) { failed = error; }
  finally {
    const failures: unknown[] = [];
    try { await database?.close(); } catch (error) { failures.push(error); }
    try { await synthetic?.cleanup(); } catch (error) { failures.push(error); }
    for (const [name, resource] of [...own].reverse()) try { await removeRecordedFixtureContainer({ name, recordedId: resource.id, validate: resource.validate, docker: async (...args) => ({ stdout: await input.docker(args, true), stderr: '' }) }); } catch (error) { failures.push(error); }
    if (targetOid !== undefined) { const sql = admin(); try { const rows = await sql<{ oid: number }[]>`SELECT oid::int AS oid FROM pg_database WHERE datname=${targetDatabase}`; assert.deepEqual(rows.map(row => row.oid), [targetOid]); } catch (error) { failures.push(error); } finally { await sql.end({ timeout: 2 }).catch(error => failures.push(error)); } }
    if (failures.length) { input.retainForInspection('subscription-successor-cleanup-unconfirmed'); throw new AggregateError([...(failed ? [failed] : []), ...failures], 'Retain exact successor resources for inspection'); }
  }
  if (failed) throw failed; assert.ok(result); return { ...result, standaloneCleanupConfirmed: true };
}
