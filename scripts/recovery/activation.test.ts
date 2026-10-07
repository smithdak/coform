import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { OidcConfigurationSchema } from '../../apps/api/src/auth.js';
import { createApp } from '../../apps/api/src/app.js';
import { createExecutionBudgets } from '../../apps/api/src/budgets.js';
import { type Actor, type BudgetReservation, type DispatcherBinding, type Membership, type WorkItem } from '../../packages/contracts/src/index.js';
import { activateGeneration, createInstallationGuard, initializeInstallation, writeInstallationBinding } from '../../packages/installation/src/index.js';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '../../packages/persistence/src/index.js';
import { captureArchive, RecoveryConfigurationSchema, stageRestore } from './archive.js';
import { applyInstallationActivation } from './activation.js';
import { prepareInstallationActivation, type InstallationActivationRequest } from './activation-plan.js';
import { activatedService } from './activation-service.js';
import { RECOVERY_TEMPORAL_IMAGE } from './activation-temporal-container.js';
import { postgresAdapter } from './postgres.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const temporalRequire = createRequire(new URL('../../apps/workflow-worker/package.json', import.meta.url));
const { Connection, Client } = temporalRequire('@temporalio/client') as typeof import('../../apps/workflow-worker/node_modules/@temporalio/client');
const execute = promisify(execFile);
const docker = (...args: string[]) => execute('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { timeout: 30_000, maxBuffer: 1_000_000 });
const databaseUrl = process.env['COFORM_ACTIVATION_TEST_DATABASE_URL'], container = process.env['COFORM_RECOVERY_TEST_CONTAINER'];
async function port(): Promise<number> {
  const server = createServer(); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const address = server.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); return address.port;
}

/** Every filesystem/database/container here is a unique owned fixture. Only the
 * foreign-process /proc boundary is injected; PostgreSQL and Temporal are real. */
test('complete actual PostgreSQL/Temporal activation resumes each interrupted phase, retains current revocations and unknown holds, and never starts old work', { skip: !databaseUrl || !container || process.env['COFORM_TEMPORAL_RECOVERY_TEST'] !== '1', timeout: 180_000 }, async () => {
  const sourceUrl = new URL(databaseUrl!); assert.equal(sourceUrl.hostname, '127.0.0.1');
  const password = decodeURIComponent(sourceUrl.password), suffix = randomUUID().replaceAll('-', '');
  const sourceName = `coform-source-${suffix}`, targetName = `coform_restore_${suffix}`, interruptedTargetName = `coform_restore_old_${suffix}`;
  const base = await mkdtemp(join(tmpdir(), 'coform-installation-activation-')); await chmod(base, 0o700);
  const names: string[] = []; const connections: Awaited<ReturnType<typeof Connection.connect>>[] = [];
  const admin = postgres(databaseUrl!, { max: 1, onnotice: () => {} }); let source: Database | undefined, target: Database | undefined;
  const inspectProcesses = async () => {}; // Explicit fixture boundary only, never the production CLI.
  try {
    await admin.unsafe(`CREATE DATABASE "${sourceName}"`); await admin.unsafe(`CREATE DATABASE "${targetName}"`); await admin.unsafe(`CREATE DATABASE "${interruptedTargetName}"`); sourceUrl.pathname = sourceName;
    source = await createDatabase({ url: sourceUrl.href });
    await createApp({ database: source, sessionTokens: {}, webOrigin: 'http://localhost:5173', executionLimits: { limitMinor: 1000, providerReservationMinor: 25 } });
    for (const actor of (await listEntities<Actor>(source, 'actor')).filter(value => value.kind === 'human')) await source.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', ['https://fixture.invalid', actor.id, actor.id, `${actor.id}@fixture.invalid`]);
    const work = (await getEntity<WorkItem>(source, 'work', 'work-discovery'))!;
    await putEntity(source, 'work', { ...work, status: 'ready' });
    const oldSession = 'archive-session'; await source.query("INSERT INTO sessions(token_hash,actor_id,expires_at) VALUES ($1,'human-alex',clock_timestamp()+interval '1 day')", [createHash('sha256').update(oldSession).digest('hex')]);
    const budgets = createExecutionBudgets(source, { providersConfigured: true, limits: { providerReservationMinor: 25 } }); let before!: BudgetReservation;
    await source.transaction(async sql => { before = await budgets.admit(sql, { scope: work.scope, workItemId: work.id, executionId: 'once-before-capture', executionKind: 'document', fencingGeneration: 1 }); before = await budgets.dispatch(sql, { id: before.executionId, scope: before.scope, budgetReservationId: before.id, attemptId: before.attemptId, fencingGeneration: 1 }, 'original-worker'); });
    const artifacts = join(base, 'artifacts'), runner = join(base, 'runner'), temporal = join(base, 'temporal'), application = join(base, 'release'), web = join(base, 'web');
    for (const path of [artifacts, runner, temporal, application, web]) await mkdir(path, { mode: 0o700 });
    await writeFile(join(artifacts, 'retained.txt'), 'original private artifact', { mode: 0o600 }); await writeFile(join(runner, 'original-attempt.json'), JSON.stringify({ attemptId: before.attemptId, status: 'unknown' }), { mode: 0o600 });
    await writeFile(join(web, 'index.html'), '<!doctype html><title>Recovery fixture</title>', { mode: 0o600 });
    await writeFile(join(application, 'pnpm-lock.yaml'), 'lockfileVersion: \'9.0\'\n');
    await writeFile(join(application, 'package.json'), '{"name":"recovery-release-fixture","private":true}\n');
    const git = (...args: string[]) => execute('git', ['-C', application, ...args], { env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    await git('init', '--quiet'); await git('add', 'package.json', 'pnpm-lock.yaml'); await git('-c', 'user.name=Recovery', '-c', 'user.email=recovery@example.test', 'commit', '--quiet', '-m', 'Fixture release');
    const revision = (await git('rev-parse', 'HEAD')).stdout.trim();
    const old = await initializeInstallation({ controlDirectory: join(base, 'control'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 100, shutdownTimeoutMs: 1000 });
    const bindingFile = join(old.controlDirectory, 'source.binding.json'); await writeInstallationBinding(bindingFile, old); await activateGeneration(old, { version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
    const temporalName = `coform-activation-source-${randomUUID()}`; names.push(temporalName);
    await docker('run', '--detach', '--pull', 'never', '--name', temporalName, '--user', `${process.getuid!()}:${process.getgid!()}`, '--env', 'USER=coform-recovery', '--memory', '512m', '--cpus', '1', '--publish', '127.0.0.1::7233', '--mount', `type=bind,src=${temporal},dst=/recovery`, RECOVERY_TEMPORAL_IMAGE, '--disable-config-file', '--disable-config-env', 'server', 'start-dev', '--ip', '0.0.0.0', '--db-filename', '/recovery/temporal.db', '--headless');
    const originalAddress = (await docker('port', temporalName, '7233/tcp')).stdout.trim();
    const temporalConnection = await Connection.connect({ address: originalAddress, connectTimeout: 20_000 }); connections.push(temporalConnection);
    const originalWorkflow = await new Client({ connection: temporalConnection, namespace: 'default' }).workflow.start('prepareDeliverable', { workflowId: 'archived-uncertain-work', taskQueue: 'coform-delivery-v1', args: [] });
    const originalRun = (await originalWorkflow.describe()).runId;
    await temporalConnection.close(); connections.splice(connections.indexOf(temporalConnection), 1); await docker('stop', '--time', '10', temporalName);
    const dispatcher: DispatcherBinding = { schemaVersion: 1, consumerId: 'original-dispatcher', installationId: 'activation-fixture', logicalTemporalTargetId: 'original-temporal', namespace: 'default', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
    const envFile = join(base, 'installed.env');
    const environment = { DATABASE_URL: sourceUrl.href, WEB_ORIGIN: 'https://team.example.test', COFORM_SECURE_COOKIES: 'true', COFORM_OIDC_CONFIG: JSON.stringify({ issuer: 'https://fixture.invalid', clientId: 'private-fixture', clientSecret: 'current-oidc-secret', bootstrapEmail: 'human-alex@fixture.invalid', redirectUri: 'https://team.example.test/api/auth/oidc/callback' }), COFORM_INSTALLATION_PROFILE: 'private-team', COFORM_INSTALLATION_BINDING: bindingFile, COFORM_INSTALLATION_CONTROL_DIRECTORY: old.controlDirectory, COFORM_ARTIFACT_DIR: artifacts, COFORM_RUNNER_DATA_DIR: runner, COFORM_SERVICE_TOKEN: 'original-private-authority', TEMPORAL_ADDRESS: originalAddress, TEMPORAL_NAMESPACE: 'default', COFORM_DISPATCHER_BINDINGS: JSON.stringify([dispatcher]), COFORM_DISPATCHER_CONSUMER_ID: dispatcher.consumerId };
    await writeFile(envFile, Object.entries(environment).map(([key, value]) => `${key}='${value}'`).join('\n') + '\n', { mode: 0o600 });
    const config = RecoveryConfigurationSchema.parse({ version: 1, installationId: 'activation-fixture', lifecycle: { bindingFile, binding: old }, database: { host: '127.0.0.1', port: Number(sourceUrl.port), name: sourceName, user: decodeURIComponent(sourceUrl.username), passwordEnvironment: 'COFORM_RECOVERY_FIXTURE_PASSWORD' }, roots: [{ id: 'artifacts', path: artifacts, components: ['artifacts'] }, { id: 'runner', path: runner, components: ['runner'] }, { id: 'temporal', path: temporal, components: ['temporal'] }, { id: 'environment', path: envFile, components: ['configuration'] }], mounts: [], temporal: { directory: temporal, address: originalAddress, namespace: 'default', databaseFile: 'temporal.db' }, absent: ['harness', 'engineering', 'delivery', 'repositories'].map(component => ({ component, reason: 'not-installed' })), configuration: { environment: [envFile], harness: [], engineering: [], delivery: [] }, stoppedContainers: [temporalName], limits: { maxBytes: 200_000_000, maxEntries: 10_000, timeoutMs: 60_000 } });
    await source.close(); source = undefined;
    const archive = join(base, 'archive'), staged = join(base, 'replacement');
    const adapter = postgresAdapter({ configuration: config, password, container: container! }, { inspectProcesses });
    const captured = await captureArchive({ configuration: config, destination: archive, sourceRevision: revision, quiesced: true, adapter });
    await stageRestore({ archive, destination: staged, manifestSha256: captured.manifestSha256 });
    source = await createDatabase({ url: sourceUrl.href });
    const jordan = (await getEntity<Membership>(source, 'membership', 'membership-jordan'))!; await putEntity(source, 'membership', { ...jordan, revokedAt: new Date().toISOString(), revision: jordan.revision + 1 });
    const currentBudgets = createExecutionBudgets(source, { providersConfigured: true, limits: { providerReservationMinor: 25 } }); let after!: BudgetReservation;
    await source.transaction(async sql => { after = await currentBudgets.admit(sql, { scope: work.scope, workItemId: work.id, executionId: 'once-after-capture', executionKind: 'document', fencingGeneration: 1 }); after = await currentBudgets.dispatch(sql, { id: after.executionId, scope: after.scope, budgetReservationId: after.id, attemptId: after.attemptId, fencingGeneration: 1 }, 'later-worker'); });
    await source.close(); source = undefined;
    const request: InstallationActivationRequest = { version: 1, archive, checksum: captured.manifestSha256, staged, targetDatabase: targetName, postgresContainer: container!, applicationDirectory: application, webDistDirectory: web, sourceApplicationDirectory: application, sourceWebDistDirectory: web, temporalAddress: `127.0.0.1:${await port()}`, endpoints: { api: `http://127.0.0.1:${await port()}`, runner: `http://127.0.0.1:${await port()}`, realtime: `http://127.0.0.1:${await port()}` }, environmentFiles: { api: [envFile], runner: [envFile], workflow: [envFile], realtime: [envFile] }, timeoutMs: 60_000, maxDatabaseBytes: 8_000_000, maxDatabaseEntries: 10_000 };
    await assert.rejects(prepareInstallationActivation({ ...request, targetDatabase: interruptedTargetName }, { password, quiesced: true, inspectProcesses, afterDatabaseRestore: async () => { throw new Error('fixture post-restore interruption'); } }), /post-restore interruption/);
    await createInstallationGuard(old).assertActive();
    await assert.rejects(prepareInstallationActivation({ ...request, targetDatabase: interruptedTargetName }, { password, quiesced: true, inspectProcesses }), /not an empty exclusive/);
    const prepared = await prepareInstallationActivation(request, { password, quiesced: true, inspectProcesses }); names.push(`coform-recovery-${prepared.plan.replacement.generationId}`);
    assert.deepEqual(await prepareInstallationActivation(request, { password, quiesced: true, inspectProcesses }), prepared, 'Retry retains the same privately generated authorities');
    await createInstallationGuard(old).assertActive();
    await assert.rejects(applyInstallationActivation({ staged, acceptedPlanDigest: 'b'.repeat(64), quiesced: true }, { password, inspectProcesses }), /acceptance differs/);
    await assert.rejects(activatedService(staged, 'api'), /verification has not completed/);
    await writeFile(join(artifacts, 'retained.txt'), 'source changed after review');
    await assert.rejects(applyInstallationActivation({ staged, acceptedPlanDigest: prepared.planDigest, quiesced: true }, { password, inspectProcesses }), /source files changed/);
    await createInstallationGuard(old).assertActive(); await writeFile(join(artifacts, 'retained.txt'), 'original private artifact');
    const originalJournal = await readFile(join(staged, 'roots/runner/original-attempt.json'));
    await writeFile(join(staged, 'roots/runner/original-attempt.json'), 'changed restored intent');
    await assert.rejects(applyInstallationActivation({ staged, acceptedPlanDigest: prepared.planDigest, quiesced: true }, { password, inspectProcesses }), /Restored bytes/);
    await createInstallationGuard(old).assertActive(); await writeFile(join(staged, 'roots/runner/original-attempt.json'), originalJournal);
    const planBytes = await readFile(join(staged, 'ACTIVATION-PLAN.json'));
    for (const phase of ['retired', 'targets', 'database', 'dispatcher', 'temporal', 'verified'] as const) {
      await assert.rejects(applyInstallationActivation({ staged, acceptedPlanDigest: prepared.planDigest, quiesced: true }, { password, inspectProcesses, afterPhase: async current => { if (current === phase) throw new Error(`fixture interrupt ${phase}`); } }), new RegExp(`fixture interrupt ${phase}`));
      await assert.rejects(createInstallationGuard(old).assertActive(), /fenced|retired/i);
      await assert.rejects(createInstallationGuard(prepared.plan.replacement).assertActive(), /inactive|unavailable/i);
      assert.deepEqual(await readFile(join(staged, 'ACTIVATION-PLAN.json')), planBytes);
    }
    const completed = await applyInstallationActivation({ staged, acceptedPlanDigest: prepared.planDigest, quiesced: true }, { password, inspectProcesses });
    assert.equal(completed.status, 'active'); await createInstallationGuard(prepared.plan.replacement).assertActive();
    assert.deepEqual(await applyInstallationActivation({ staged, acceptedPlanDigest: prepared.planDigest, quiesced: true }, { password, inspectProcesses }), completed);
    target = await createDatabase({ url: prepared.plan.replacementDatabaseUrl });
    assert.equal((await getEntity<WorkItem>(target, 'work', work.id))!.status, 'blocked'); assert.ok((await getEntity<Membership>(target, 'membership', jordan.id))!.revokedAt);
    for (const reservation of [before, after]) { const retained: BudgetReservation = (await getEntity<BudgetReservation>(target, 'budget-reservation', reservation.id))!; assert.equal(retained.moneyStatus, 'unknown'); assert.equal(retained.attemptId, reservation.attemptId); assert.equal(retained.deadlineAt, reservation.deadlineAt); }
    assert.equal((await target.query('SELECT * FROM sessions')).length, 0); assert.equal((await target.query('SELECT * FROM dispatcher_pending_work')).length, 0);
    assert.equal((await target.query('SELECT id FROM dispatcher_consumers WHERE id=$1', [prepared.plan.configuration.dispatcher.consumerId])).length, 1);
    assert.equal(await readFile(join(staged, 'roots/runner/original-attempt.json'), 'utf8'), JSON.stringify({ attemptId: before.attemptId, status: 'unknown' }));
    const restoredConnection = await Connection.connect({ address: request.temporalAddress, connectTimeout: 10_000 }); connections.push(restoredConnection);
    const retainedWorkflow = new Client({ connection: restoredConnection, namespace: 'default' }).workflow.getHandle('archived-uncertain-work', originalRun);
    assert.equal((await retainedWorkflow.describe()).runId, originalRun); assert.equal((await retainedWorkflow.fetchHistory()).events?.filter((event: { activityTaskScheduledEventAttributes?: unknown }) => event.activityTaskScheduledEventAttributes).length, 0);
    assert.equal((await restoredConnection.workflowService.countWorkflowExecutions({ namespace: prepared.plan.configuration.dispatcher.namespace })).count?.toString(), '0');
    const apiEnvironment = prepared.plan.configuration.services.find(service => service.name === 'api')!.environment;
    const replacementApi = await createApp({ database: target, installation: createInstallationGuard(prepared.plan.replacement), sessionTokens: {}, seedSample: false, secureCookies: true, oidc: OidcConfigurationSchema.parse(JSON.parse(apiEnvironment['COFORM_OIDC_CONFIG']!)), webOrigin: apiEnvironment['WEB_ORIGIN']!, serviceToken: apiEnvironment['COFORM_SERVICE_TOKEN']!, dispatcherBindings: [prepared.plan.configuration.dispatcher] });
    assert.equal((await replacementApi.request('/api/health')).status, 200);
    assert.equal((await replacementApi.request('/api/bootstrap', { headers: { cookie: `coform_session=${oldSession}` } })).status, 401);
    const dispatcherPath = `/api/internal/dispatchers/${prepared.plan.configuration.dispatcher.consumerId}`;
    assert.equal((await replacementApi.request(dispatcherPath, { headers: { authorization: `Bearer ${environment.COFORM_SERVICE_TOKEN}` } })).status, 401);
    assert.equal((await replacementApi.request(dispatcherPath, { headers: { authorization: `Bearer ${apiEnvironment['COFORM_SERVICE_TOKEN']}` } })).status, 200);
    await assert.rejects(createApp({ database: target, installation: createInstallationGuard(old), sessionTokens: {}, seedSample: false, webOrigin: apiEnvironment['WEB_ORIGIN']! }), /unavailable/);
    assert.deepEqual(await applyInstallationActivation({ staged, acceptedPlanDigest: prepared.planDigest, quiesced: true }, { password, inspectProcesses }), completed, 'After activation, a status retry does not require an unused installation');
    assert.notEqual(prepared.plan.configuration.services.find(service => service.name === 'api')!.environment['COFORM_SERVICE_TOKEN'], environment.COFORM_SERVICE_TOKEN);
  } finally {
    await source?.close(); await target?.close(); for (const connection of connections) await connection.close();
    for (const name of names) await docker('rm', '--force', name).catch(() => {});
    await admin.unsafe(`DROP DATABASE IF EXISTS "${sourceName}" WITH (FORCE)`); await admin.unsafe(`DROP DATABASE IF EXISTS "${targetName}" WITH (FORCE)`); await admin.unsafe(`DROP DATABASE IF EXISTS "${interruptedTargetName}" WITH (FORCE)`); await admin.end();
    await rm(base, { recursive: true, force: true });
  }
});
