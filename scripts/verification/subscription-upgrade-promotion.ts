import assert from 'node:assert/strict';
import { lstat, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BudgetSchema, BudgetReservationSchema, DispatcherBindingsSchema, ParticipationJobSchema } from '../../packages/contracts/src/index.js';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { openActivationDatabase } from '../recovery/activation-database.js';
import { captureActivationSnapshot, type ActivationSnapshot } from '../recovery/activation-state.js';
import { captureArchive, captureSourceInventory, stageRestore, verifyArchive } from '../recovery/archive.js';
import { containerEnvironment, inspectComposeContainer, type ComposeContainer } from '../recovery/inventory-compose.js';
import { validateRecoveryInspection, writeComposeInventory } from '../recovery/inventory.js';
import { postgresAdapter } from '../recovery/postgres.js';
import { digest } from '../release/common.js';
import { certifyOriginalReleaseRestore, inspectUpgradeCandidate, startUpgradeCandidate, UpgradeCandidateIntentSchema, verifyUpgradeCandidate } from '../release/upgrade-candidate.js';
import { captureUpgradeEntityContent, captureUpgradeSchema, captureUpgradeSourceDatabase, checkpointUpgrade, type UpgradeOperationOptions } from '../release/upgrade-checkpoint.js';
import { assertUpgradeForwardPreservation } from '../release/upgrade-compatibility.js';
import { prepareUpgradePlan } from '../release/upgrade-plan.js';
import { approveUpgradePromotion } from '../release/upgrade-promotion.js';
import { writeUpgradeRecord } from '../release/upgrade-record.js';
import { verifyReleasePackage } from '../release/package.js';
import { removeRecordedFixtureContainer } from './owned-container-cleanup.js';
import type { SubscriptionCoreService, SubscriptionInstallationRecoveryContext } from './subscription-installation.js';

const core = ['api', 'runner', 'realtime', 'workflow-worker'] as const;
const selectionRole = (role: SubscriptionCoreService) => role === 'workflow-worker' ? 'workflow' : role;
function authority(container: ComposeContainer) {
  const environment = containerEnvironment(container); delete environment['COFORM_INSTALLATION_MAINTENANCE'];
  return { name: container.Name, environment, command: container.Config.Cmd, entrypoint: container.Config.Entrypoint,
    user: container.Config.User, workingDirectory: container.Config.WorkingDir, executionPolicy: container.HostConfig,
    mounts: container.Mounts.map(mount => ({ type: mount.Type, source: mount.Source, destination: mount.Destination, writable: mount.RW })).sort((a, b) => a.destination.localeCompare(b.destination)),
    project: container.Config.Labels?.['com.docker.compose.project'], service: container.Config.Labels?.['com.docker.compose.service'] };
}
const rows = (snapshot: ActivationSnapshot, kinds: string[]) => snapshot.entities.filter(row => kinds.includes(row.kind)).map(row => ({ kind: row.kind, id: row.id, body: row.body })).sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`));
const securityKinds = ['subscription-connection', 'subscription-consent', 'subscription-consent-version', 'subscription-admission'];
async function freePort() {
  const server = createServer(); await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); return address.port;
}

/** Disposable execution of the separately reviewed manual promotion procedure.
 * This keeps the same credential host and consent authority. It does not infer
 * backward compatibility or authorize any new model work. */
export async function promoteInstalledSubscription(input: SubscriptionInstallationRecoveryContext, candidatePackage: string) {
  const began = Date.now(), phases: { name: string; elapsedMs: number }[] = [];
  const progress = (name: string) => { phases.push({ name, elapsedMs: Date.now() - began }); input.progress(name); };
  const limits = () => ({ deadline: Math.min(input.deadline, Date.now() + 120_000), signal: input.signal });
  const snapshotLimits = () => ({ ...limits(), maxEntities: 10_000, maxBytes: 8_000_000 });
  const inspectProcesses = async () => {}; // Foreign /proc visibility only; real container/PG checks remain.
  const password = decodeURIComponent(new URL(input.sourceDatabaseUrl).password);
  const auth = createSubscriptionAuth({ directory: input.source.credentialDirectory });
  const selection = { ownerId: input.source.connection.ownerId, connectionId: input.source.connection.id };
  const credentialIdentity = await lstat(input.source.credentialDirectory);
  const credentialMetadata = await auth.captureRecoveryMetadata({ signal: input.signal });
  async function authUnchanged() {
    const current = await lstat(input.source.credentialDirectory);
    assert.equal(current.dev, credentialIdentity.dev); assert.equal(current.ino, credentialIdentity.ino);
    assert.equal(digest(await auth.captureRecoveryMetadata({ signal: input.signal })), digest(credentialMetadata));
    const observed = await auth.observe(selection); assert.equal(observed.status, 'ready'); assert.deepEqual(observed.connection, input.source.connection);
  }
  async function snapshot() {
    const database = openActivationDatabase({ url: input.sourceDatabaseUrl, role: 'source', limits: snapshotLimits() });
    try { return await captureActivationSnapshot(database, snapshotLimits()); } finally { await database.close(); }
  }
  async function eventually(label: string, action: () => Promise<boolean>, maximum = 45_000) {
    const until = Math.min(input.deadline, Date.now() + maximum);
    while (Date.now() < until) { input.signal.throwIfAborted(); if (await action().catch(() => false)) return; await delay(100, undefined, { signal: input.signal }); }
    throw new Error(`Subscription promotion ${label} did not settle within its declared bound`);
  }
  async function request(path: string) {
    return fetch(input.origin + path, { signal: AbortSignal.any([input.signal, AbortSignal.timeout(3000)]), redirect: 'error' });
  }
  progress('stop-and-checkpoint-subscription-promotion');
  await input.stopSource();
  const inspection = await writeComposeInventory(input.source.selection, 'refresh', {}, limits());
  assert.ok(inspection.configuration.subscription); assert.equal(input.source.selection.hostSupervisors.length, 0);
  await authUnchanged();
  const before = await snapshot();
  assert.equal(rows(before, ['subscription-admission']).length, 4);
  assert.equal(rows(before, ['subscription-connection']).length, 1); assert.equal(rows(before, ['subscription-consent']).length, 2);
  assert.equal(rows(before, ['subscription-consent-version']).length, 3);
  assert.equal(rows(before, ['participation-job']).length, 2);
  assert.ok(before.entities.some(row => row.kind === 'subscription-consent' && row.body['purpose'] === 'document' && row.body['enabled'] === false));
  assert.ok(before.entities.some(row => row.kind === 'subscription-consent' && row.body['purpose'] === 'participation' && row.body['enabled'] === true));
  const heldBefore = BudgetReservationSchema.parse(before.entities.find(row => row.kind === 'budget-reservation' && row.id === input.source.interrupted.reservation.id)!.body);
  assert.deepEqual(heldBefore, input.source.interrupted.reservation);
  const budgetBefore = BudgetSchema.parse(before.entities.find(row => row.kind === 'execution-budget' && row.id === heldBefore.budgetId)!.body);
  assert.equal(heldBefore.status, 'dispatched'); assert.equal(heldBefore.observedMinor, null); assert.equal(heldBefore.observedRuntimeSeconds, null);
  assert.ok(before.entities.filter(row => row.kind === 'participation-job').every(row => row.body['status'] !== 'queued'));
  assert.ok(before.entities.some(row => row.kind === 'work')); assert.ok(before.entities.some(row => row.kind === 'artifact'));
  assert.ok(before.entities.filter(row => row.kind === 'work').every(row => !['ready', 'running'].includes(String(row.body['status']))), 'Promotion fixture must not introduce new executable work');
  const original = Object.fromEntries(await Promise.all(core.map(async role => [role, await inspectComposeContainer(input.source.selection.containers[selectionRole(role)], limits())]))) as Record<SubscriptionCoreService, ComposeContainer>;
  for (const actual of Object.values(original)) { assert.equal(actual.Image, input.receipt.imageId); assert.ok(['created', 'exited'].includes(actual.State.Status)); }
  const workflowEnvironment = containerEnvironment(original['workflow-worker']);
  const dispatcher = DispatcherBindingsSchema.parse(JSON.parse(workflowEnvironment['COFORM_DISPATCHER_BINDINGS']!)).find(binding => binding.consumerId === workflowEnvironment['COFORM_DISPATCHER_CONSUMER_ID']);
  assert.ok(dispatcher); assert.equal(dispatcher.namespace, workflowEnvironment['TEMPORAL_NAMESPACE']);
  const directory = join(input.base, 'subscription-successful-upgrade');
  const candidate = await verifyReleasePackage(candidatePackage, limits());
  const options = (): UpgradeOperationOptions => ({ limits: { ...limits(), maxRows: 100_000, maxBytes: 100_000_000 }, environment: { COFORM_SUBSCRIPTION_UPGRADE_DATABASE: input.sourceDatabaseUrl }, postgresContainer: input.source.selection.containers.postgres, inspectProcesses });
  const plan = await prepareUpgradePlan({ version: 1, directory, currentPackage: input.packageDirectory, candidatePackage,
    recoveryConfiguration: join(input.source.selection.directory, 'recovery.json'), candidateApiPort: await freePort(), databaseUrlEnvironment: 'COFORM_SUBSCRIPTION_UPGRADE_DATABASE',
    compatibility: { currentRevision: input.manifest.revision, candidateRevision: candidate.revision, reviewer: 'Synthetic disposable promotion operator', rationale: 'Exact schema4 pair, unchanged subscription identity/history/accounting and physical stores; maintenance and reopening verified separately before workers.', decision: 'reviewed-forward-only', entities: 'preserve-authority-accounting-and-recorded-operations', configuration: 'preserve-service-authority-and-physical-bindings' },
  }, options().limits, options().environment);
  const checkpoint = await checkpointUpgrade({ directory, acceptedPlanDigest: plan.digest, quiesced: true }, options());
  let candidateId: string | undefined, result: Record<string, unknown> | undefined, failure: unknown;
  try {
    progress('verify-subscription-maintenance-candidate');
    const started = await startUpgradeCandidate({ directory, acceptedCheckpointDigest: checkpoint.digest }, options()); candidateId = started.containerId;
    const intent = UpgradeCandidateIntentSchema.parse(JSON.parse(await readFile(join(directory, 'CANDIDATE-STARTED.json'), 'utf8')));
    assert.ok(Object.keys(intent.environment).every(key => !key.startsWith('COFORM_SUBSCRIPTION_')));
    const credentials = input.source.credentialDirectory;
    assert.ok(intent.mounts.every(mount => mount.source !== credentials && !mount.source.startsWith(credentials + '/') && !credentials.startsWith(mount.source + '/')));
    await eventually('candidate maintenance health', async () => {
      const response = await fetch(`http://127.0.0.1:${intent.port}/api/health`, { signal: AbortSignal.any([input.signal, AbortSignal.timeout(3000)]), redirect: 'error' });
      return response.status === 200 && (await response.json() as { maintenance?: boolean }).maintenance === true;
    });
    const verified = await verifyUpgradeCandidate(directory, options());
    await assert.rejects(approveUpgradePromotion({ directory, acceptedVerificationDigest: '0'.repeat(64), reviewer: 'Synthetic operator' }, options()), /approval/);
    const approved = await approveUpgradePromotion({ directory, acceptedVerificationDigest: verified.digest, reviewer: 'Synthetic disposable operator; no customer acceptance' }, options());
    await assert.rejects(certifyOriginalReleaseRestore(directory, options()), /permanently closes/);
    const maintenancePath = join(directory, 'promotion-maintenance.compose.json'), reopenPath = join(directory, 'reopen-api.compose.json');
    assert.equal(digest(JSON.parse(await readFile(maintenancePath, 'utf8'))), approved.maintenanceOverlayDigest);
    assert.equal(digest(JSON.parse(await readFile(reopenPath, 'utf8'))), approved.reopenOverlayDigest);
    const databaseBefore = await captureUpgradeSourceDatabase(plan, options()); assert.equal(databaseBefore.digest, approved.postStateDigest);
    const entitiesBefore = await captureUpgradeEntityContent(plan, options()), schemaBefore = await captureUpgradeSchema(plan, options()), filesBefore = await captureSourceInventory(plan.sourceConfiguration, limits());
    async function preserved() {
      assertUpgradeForwardPreservation(databaseBefore, await captureUpgradeSourceDatabase(plan, options()), entitiesBefore, await captureUpgradeEntityContent(plan, options()));
      assert.equal(digest(await captureUpgradeSchema(plan, options())), digest(schemaBefore));
      assert.equal(digest(await captureSourceInventory(plan.sourceConfiguration, limits())), digest(filesBefore));
      assert.deepEqual(rows(await snapshot(), securityKinds), rows(before, securityKinds)); await authUnchanged();
    }
    progress('replace-subscription-api-in-maintenance');
    let ids = await input.replaceCoreServices({ overlayFile: maintenancePath, imageId: approved.imageId, services: ['api'] });
    await input.startSelectedServices(['api']);
    await eventually('replacement maintenance health', async () => (await request('/api/health')).status === 200);
    const maintenance = await inspectComposeContainer(ids.api!, limits());
    assert.equal(digest(authority(maintenance)), digest(authority(original.api)));
    assert.deepEqual(await (await request('/api/health')).json(), { status: 'healthy', service: 'coform-api', maintenance: true, ready: false, maintenanceProtocol: 1 });
    for (const path of ['/api/auth/session', '/api/bootstrap', '/api/events']) { const response = await request(path); assert.equal(response.status, 503); assert.equal((await response.json() as { error: { code: string } }).error.code, 'INSTALLATION_MAINTENANCE'); }
    for (const role of core.filter(role => role !== 'api')) { assert.equal(ids[role], original[role].Id); assert.ok(['created', 'exited'].includes((await inspectComposeContainer(ids[role]!, limits())).State.Status)); }
    await assert.rejects(validateRecoveryInspection(inspection.configuration, limits()), /authority|image|settings|mounts/);
    await input.stopSelectedServices(['api']); await preserved();
    await writeUpgradeRecord(join(directory, 'FIXTURE-REOPENING-DECISION.json'), { version: 1, fixtureOnly: true, promotionDigest: approved.digest, containerId: maintenance.Id, imageId: approved.imageId, decision: 'explicit fixture API reopening after maintenance preservation; workers remain stopped' });
    progress('explicitly-reopen-subscription-api');
    ids = await input.replaceCoreServices({ overlayFile: reopenPath, imageId: approved.imageId, services: ['api'] });
    await input.startSelectedServices(['api']);
    await eventually('reopened API', async () => { const response = await request('/api/health'); return response.status === 200 && digest(await response.json()) === digest({ status: 'healthy', service: 'coform-api' }); });
    const reopened = await inspectComposeContainer(ids.api!, limits()); assert.notEqual(reopened.Id, maintenance.Id);
    assert.equal(digest(authority(reopened)), digest(authority(original.api))); assert.equal(containerEnvironment(reopened)['COFORM_INSTALLATION_MAINTENANCE'], undefined);
    const anonymous = await request('/api/bootstrap'); await anonymous.body?.cancel(); assert.equal(anonymous.status, 401);
    await input.stopSelectedServices(['api']); await preserved();
    progress('replace-and-start-subscription-core-workers');
    ids = await input.replaceCoreServices({ overlayFile: reopenPath, imageId: approved.imageId, services: ['runner', 'realtime', 'workflow-worker'] });
    for (const role of core) { const actual = await inspectComposeContainer(ids[role]!, limits()); assert.notEqual(actual.Id, original[role].Id); assert.equal(actual.Image, approved.imageId); assert.equal(digest(authority(actual)), digest(authority(original[role]))); }
    const temporal = await inspectComposeContainer(input.source.selection.containers.temporal, limits());
    assert.equal(ids.temporal, temporal.Id); assert.equal(temporal.State.Status, 'exited');
    await input.docker(['start', temporal.Id]);
    await eventually('retained Temporal', async () => (await input.docker(['exec', temporal.Id, 'temporal', 'operator', 'namespace', 'describe', '--namespace', dispatcher.namespace])).includes(dispatcher.namespace));
    await input.startSelectedServices(['api']); await eventually('API before workers', async () => (await request('/api/health')).status === 200);
    await input.startSelectedServices(['runner', 'realtime', 'workflow-worker']);
    for (const [role, event] of [['realtime', 'realtime.ready'], ['workflow-worker', 'workflow-worker.ready']] as const) await eventually(role + ' readiness', async () => (await input.docker(['logs', '--tail', '100', ids[role]!])).split('\n').some(line => { try { return JSON.parse(line).event === event; } catch { return false; } }));
    await eventually('runner readiness', async () => {
      const output = await input.docker(['exec', ids.runner!, 'node', '-e', "fetch('http://127.0.0.1:3003/ready').then(async r=>{if(r.status!==200)process.exit(1);console.log(await r.text())})"]);
      return digest(JSON.parse(output)) === digest({ status: 'configured', capabilities: ['prepare-document', 'suggest-document', 'shared-response'], model: null, reason: null });
    });
    let after: ActivationSnapshot | undefined;
    await eventually('original fixed-deadline reconciliation', async () => { after = await snapshot(); return after.entities.find(row => row.kind === 'budget-reservation' && row.id === heldBefore.id)?.body['status'] === 'reconciled'; });
    assert.ok(after); await authUnchanged();
    for (const role of core) assert.equal((await inspectComposeContainer(ids[role]!, limits())).State.Status, 'running');
    assert.deepEqual(rows(after, securityKinds), rows(before, securityKinds));
    assert.deepEqual(rows(after, ['artifact', 'message']), rows(before, ['artifact', 'message']));
    const heldAfter = BudgetReservationSchema.parse(after.entities.find(row => row.kind === 'budget-reservation' && row.id === heldBefore.id)!.body);
    for (const key of ['id', 'executionId', 'attemptId', 'fencingGeneration', 'workerId', 'createdAt', 'dispatchedAt', 'deadlineAt', 'runtimeSeconds', 'generationUnits', 'subscription'] as const) assert.deepEqual(heldAfter[key], heldBefore[key]);
    assert.equal(heldAfter.observedMinor, null); assert.equal(heldAfter.observedRuntimeSeconds, null); assert.equal(heldAfter.moneyStatus, 'not-applicable'); assert.ok(Date.now() >= Date.parse(heldBefore.deadlineAt!));
    const job = ParticipationJobSchema.parse(after.entities.find(row => row.kind === 'participation-job' && row.id === input.source.interrupted.job.id)!.body);
    assert.equal(job.status, 'blocked'); assert.equal(job.workerId, input.source.interrupted.job.workerId); assert.equal(job.responseMessageId, undefined);
    const budgetAfter = BudgetSchema.parse(after.entities.find(row => row.kind === 'execution-budget' && row.id === heldBefore.budgetId)!.body);
    assert.equal(budgetAfter.consumedRuntimeSeconds, budgetBefore.consumedRuntimeSeconds); assert.equal(budgetAfter.consumedGenerations, budgetBefore.consumedGenerations); assert.equal(budgetAfter.activeReservations, 0);
    progress('capture-promoted-subscription-inventory-and-archive');
    const currentSelection = { ...input.source.selection, directory: join(input.base, 'subscription-promoted-inventory'), sourceRevision: candidate.revision, sourceCheckoutDirectory: join(candidatePackage, 'source'), containers: { api: ids.api!, runner: ids.runner!, realtime: ids.realtime!, workflow: ids['workflow-worker']!, postgres: ids.postgres!, temporal: ids.temporal! },
      operatorConfigurationFiles: [...(input.source.selection.operatorConfigurationFiles ?? []), reopenPath] };
    const current = await writeComposeInventory(currentSelection, 'generate', {}, limits());
    await assert.rejects(validateRecoveryInspection(current.configuration, limits(), { requireStopped: true }), /still active/);
    await input.stopSource(); await writeComposeInventory(currentSelection, 'refresh', {}, limits());
    await validateRecoveryInspection(current.configuration, limits(), { requireStopped: true, sourceRevision: candidate.revision });
    const archive = join(input.base, 'subscription-promoted-archive');
    const captured = await captureArchive({ configuration: current.configuration, destination: archive, sourceRevision: candidate.revision, quiesced: true, limits: limits(), adapter: postgresAdapter({ configuration: current.configuration, password, container: ids.postgres!, limits: limits() }, { inspectProcesses }) });
    const archived = await verifyArchive(archive, captured.manifestSha256, limits()); assert.equal(archived.sourceRevision, candidate.revision); assert.ok(archived.configuration.subscription);
    assert.ok(!archived.configuration.roots.some(root => root.path === credentials || root.path.startsWith(credentials + '/') || credentials.startsWith(root.path + '/')));
    await stageRestore({ archive, destination: join(input.base, 'subscription-promoted-archive-staged'), manifestSha256: captured.manifestSha256 });
    await authUnchanged();
    result = { planDigest: plan.digest, checkpointDigest: checkpoint.digest, verificationDigest: verified.digest, promotionDigest: approved.digest, originalImageId: input.receipt.imageId, candidateImageId: approved.imageId,
      candidateId, maintenanceApiId: maintenance.Id, reopenedApiId: reopened.Id, promotedCoreIds: ids, phases, maintenanceRoutesClosed: true, fullPreservationBeforeWorkers: true, originalRestoreBridgePermanentlyClosed: true,
      sameCredentialHostAndReference: true, retainedTemporalNamespace: dispatcher.namespace, consentsAndAdmissionsUnchanged: true, originalAttemptNotReplayed: true, originalDeadline: heldBefore.deadlineAt, planUsageRemainsUnmeasured: true, consumedRuntimeAndGenerationsRetained: true,
      newInventoryDigest: digest(current.configuration), archiveDigest: captured.manifestSha256, archiveFiles: archived.entries.filter(entry => entry.type === 'file').length, archiveVerifiedAndStaged: true, credentialBytesExcluded: true,
      limitations: ['Synthetic sign-in, four pre-upgrade Responses and synthetic human reopening decisions; no live account/model calls or external operator acceptance.', 'Foreign /proc inspection only is injected; actual selected container identity, private stores, PostgreSQL, image and archive checks remain.', 'Runner-only subscription promotion; no optional engineering/delivery supervisors, new inference after promotion, backward schema compatibility or restored activation claimed.'] };
  } catch (error) { failure = error; }
  finally {
    try {
      await removeRecordedFixtureContainer({ name: `coform-upgrade-${plan.operationId}`, recordedId: async () => {
        if (candidateId) return candidateId;
        try { const value = JSON.parse(await readFile(join(directory, 'CANDIDATE-CREATED.json'), 'utf8')) as { containerId: string }; assert.match(value.containerId, /^[a-f0-9]{64}$/); return value.containerId; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
      }, docker: async (...args) => ({ stdout: await input.docker(args, true), stderr: '' }), validate: async id => { assert.equal((await inspectUpgradeCandidate(directory, { deadline: Date.now() + 60_000 })).containerId, id); } });
    } catch (cleanup) { input.retainForInspection('subscription-promotion-candidate-cleanup-unconfirmed'); throw new AggregateError([...(failure ? [failure] : []), cleanup], 'Promotion candidate cleanup is unconfirmed; retain exact private evidence'); }
  }
  if (failure) throw failure;
  assert.ok(result); return { ...result, candidateCleanupConfirmed: true };
}
