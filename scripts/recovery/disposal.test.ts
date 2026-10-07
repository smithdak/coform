import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createApp } from '../../apps/api/src/app.js';
import { createExecutionBudgets } from '../../apps/api/src/budgets.js';
import { type BudgetReservation, type WorkItem } from '../../packages/contracts/src/index.js';
import { activateGeneration, createInstallationGuard, initializeInstallation, writeInstallationBinding } from '../../packages/installation/src/index.js';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '../../packages/persistence/src/index.js';
import { RecoveryConfigurationSchema, verifyArchive } from './archive.js';
import { activationDigest } from './activation-state.js';
import { captureDisposalDatabase, disposalLimits, prepareDisposal, type DisposalPlan, type DisposalRequest } from './disposal-plan.js';
import { applyDisposal, type DisposalPhase } from './disposal.js';
import { classifyDisposalSnapshot } from './disposal-state.js';
import { rehearsePostgresRestore } from './postgres.js';
import { assertTargetNotRetired, gitRetirementPath } from '../../packages/delivery/src/restore-authority.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const url = process.env['COFORM_ACTIVATION_TEST_DATABASE_URL'], container = process.env['COFORM_RECOVERY_TEST_CONTAINER'];
const execute = promisify(execFile), enabled = Boolean(url && container);
const docker = (...args: string[]) => execute('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { timeout: 20_000, maxBuffer: 1_000_000, env: { PATH: process.env['PATH'] } });
const nodeImage = 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e';

async function fixture() {
  const endpoint = new URL(url!); assert.equal(endpoint.hostname, '127.0.0.1'); const password = decodeURIComponent(endpoint.password);
  const name = `coform-disposal-${randomUUID().replaceAll('-', '')}`, sourceUrl = new URL(endpoint); sourceUrl.pathname = name;
  const admin = postgres(endpoint.href, { max: 1, onnotice: () => {} }); const ownedDatabases = new Map<string, string>();
  const rememberDatabase = async (name: string) => { const rows = await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [name]); assert.equal(rows.length, 1); ownedDatabases.set(name, rows[0]!.oid); };
  await admin.unsafe(`CREATE DATABASE "${name}"`); await rememberDatabase(name);
  const base = await mkdtemp(join(tmpdir(), 'coform-disposal-fixture-')); await chmod(base, 0o700);
  const apiMount = join(base, 'api-data'), runnerMount = join(base, 'runner-data'), artifacts = join(apiMount, 'artifacts'), runner = join(runnerMount, 'runner'), temporal = join(base, 'temporal'), envFile = join(base, 'source.env');
  for (const path of [apiMount, runnerMount, artifacts, runner, temporal]) await mkdir(path, { mode: 0o700 });
  await writeFile(join(artifacts, 'private.txt'), 'private retained artifact bytes', { mode: 0o600 });
  await writeFile(join(runner, `${'f'.repeat(64)}.json`), JSON.stringify({ state: 'confirmed', result: { fixture: 'closed without provider calls' } }), { mode: 0o600 });
  await writeFile(join(temporal, 'temporal.db'), 'isolated opaque Temporal storage fixture', { mode: 0o600 });
  const binding = await initializeInstallation({ controlDirectory: join(base, 'control'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 100, shutdownTimeoutMs: 1000 });
  const bindingFile = join(binding.controlDirectory, 'source.binding.json'); await writeInstallationBinding(bindingFile, binding); await activateGeneration(binding, { version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
  const environment = { DATABASE_URL: sourceUrl.href, COFORM_INSTALLATION_PROFILE: 'private-team', COFORM_INSTALLATION_BINDING: bindingFile, COFORM_INSTALLATION_CONTROL_DIRECTORY: binding.controlDirectory, COFORM_ARTIFACT_DIR: artifacts, COFORM_RUNNER_DATA_DIR: runner, COFORM_SERVICE_TOKEN: 'private-fixture-service-credential', TEMPORAL_ADDRESS: '127.0.0.1:7233', TEMPORAL_NAMESPACE: 'default' };
  await writeFile(envFile, Object.entries(environment).map(([key, value]) => `${key}='${value}'`).join('\n') + '\n', { mode: 0o600 });
  const configuration = RecoveryConfigurationSchema.parse({ version: 1, installationId: 'disposal-fixture', lifecycle: { bindingFile, binding }, database: { host: '127.0.0.1', port: Number(endpoint.port), name, user: decodeURIComponent(endpoint.username), passwordEnvironment: 'COFORM_DISPOSAL_TEST_PASSWORD' }, roots: [{ id: 'artifacts', path: apiMount, components: ['artifacts'] }, { id: 'runner', path: runnerMount, components: ['runner'] }, { id: 'temporal', path: temporal, components: ['temporal'] }, { id: 'environment', path: envFile, components: ['configuration'] }], mounts: [], temporal: { directory: temporal, address: environment.TEMPORAL_ADDRESS, namespace: 'default', databaseFile: 'temporal.db' }, absent: ['harness', 'engineering', 'delivery', 'repositories'].map(component => ({ component, reason: 'not-installed' })), configuration: { environment: [envFile], harness: [], engineering: [], delivery: [] }, stoppedContainers: [], limits: { maxBytes: 20_000_000, maxEntries: 5000, timeoutMs: 30_000 } });
  const request: DisposalRequest = { version: 1, configuration, directory: join(base, 'retention'), sourceRevision: 'a'.repeat(40), postgresContainer: container!, retention: { reason: 'Explicitly retire this isolated test installation.', custodian: 'Fixture operator', reviewAfter: new Date(Date.now() + 365 * 86400_000).toISOString(), holds: 'none-confirmed-by-operator', archiveDisposition: 'retain-until-separately-reviewed' }, maxDatabaseBytes: 10_000_000, maxDatabaseEntries: 10_000, timeoutMs: 30_000 };
  const database = await createDatabase({ url: sourceUrl.href }); await createApp({ database, sessionTokens: {}, webOrigin: 'http://localhost:5173', executionLimits: { limitMinor: 1000, providerReservationMinor: 25 } });
  const work = (await getEntity<WorkItem>(database, 'work', 'work-discovery'))!;
  const budgets = createExecutionBudgets(database, { providersConfigured: true, limits: { providerReservationMinor: 25 } }); let reservation!: BudgetReservation;
  await database.transaction(async sql => { reservation = await budgets.admit(sql, { scope: work.scope, workItemId: work.id, executionId: 'fixture-closed-execution', executionKind: 'document', fencingGeneration: 1 }); reservation = await budgets.dispatch(sql, { id: reservation.executionId, scope: reservation.scope, budgetReservationId: reservation.id, attemptId: reservation.attemptId, fencingGeneration: 1 }, 'fixture-worker'); await budgets.stopped(sql, { id: reservation.executionId, scope: reservation.scope, budgetReservationId: reservation.id, attemptId: reservation.attemptId, fencingGeneration: 1 }, 13); });
  await putEntity(database, 'decision', { id: 'retained-human-decision', scope: work.scope, workItemId: work.id, workRevision: 1, artifactDigest: createHash('sha256').update('private retained artifact bytes').digest('hex'), requirementVersions: ['fixture-requirement'], planRevision: 1, policyVersion: 'fixture-v1', evidenceIds: ['fixture-evidence'], actor: work.accountableOwner, outcome: 'accepted', reason: 'Retain this explicit fixture human decision.', createdAt: new Date().toISOString() }, true);
  await database.close();
  const options = { password, quiesced: true, inspectProcesses: async () => {} }; // Only foreign /proc visibility is injected; PG/files/containers are real.
  const ownedContainers: { id: string; name: string; label: string }[] = [], extraDatabases: string[] = []; let plan: DisposalPlan | undefined;
  const createOwnedContainer = async () => { const label = randomUUID(), name = `coform-disposal-${label}`; assert.notEqual(name, container); const id = (await docker('create', '--name', name, '--label', `coform.disposal-fixture=${label}`, '--env', 'COFORM_SERVICE_TOKEN=private-container-fixture-credential', nodeImage, 'node', '-e', 'process.exit(0)')).stdout.trim(); assert.match(id, /^[a-f0-9]{64}$/); ownedContainers.push({ id, name, label }); return name; };
  return { base, artifacts, runner, temporal, envFile, binding, sourceUrl, admin, configuration, request, options, password, scope: work.scope, createOwnedContainer, rememberDatabase, extraDatabases, setPlan(value: DisposalPlan) { plan = value; assert.equal(value.database.oid, ownedDatabases.get(name)); ownedDatabases.set(value.quarantinedDatabase, value.database.oid); }, async cleanup() {
    for (const target of ownedContainers) {
      assert.match(target.name, /^coform-disposal-[a-f0-9-]{36}$/); assert.notEqual(target.name, container, 'Never remove the shared PostgreSQL client container');
      const remaining = (await docker('container', 'ls', '--all', '--no-trunc', '--filter', `id=${target.id}`, '--format', '{{.ID}}')).stdout.trim();
      if (remaining) { assert.equal(remaining, target.id); const inspected = JSON.parse((await docker('inspect', target.id)).stdout)[0] as { Id: string; Name: string; Config: { Labels: Record<string, string> } }; assert.equal(inspected.Id, target.id); assert.equal(inspected.Name, `/${target.name}`); assert.equal(inspected.Config.Labels['coform.disposal-fixture'], target.label); await docker('rm', '--force', target.id); }
    }
    for (const target of [name, plan?.quarantinedDatabase, ...extraDatabases].filter(Boolean)) {
      assert.match(target!, /^(coform-disposal-|coform_dispose_|coform_restore_)[a-f0-9]{32}$/); assert.notEqual(target, decodeURIComponent(endpoint.pathname.slice(1)), 'Never drop the shared fixture database');
      const rows = await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [target!]);
      if (rows.length) { assert.equal(rows[0]!.oid, ownedDatabases.get(target!), 'Only databases explicitly created by this test can be cleaned up'); await admin.unsafe(`DROP DATABASE "${target}" WITH (FORCE)`); }
    }
    await admin.end(); await rm(base, { recursive: true, force: true });
  } };
}

test('actual PostgreSQL decommission resumes each durable boundary, preserves archive provenance, and fences source credentials', { skip: !enabled, timeout: 90_000 }, async () => {
  const value = await fixture(); let restored: Database | undefined;
  try {
    const service = await value.createOwnedContainer(); value.configuration.stoppedContainers.push(service);
    const prepared = await prepareDisposal(value.request, value.options); value.setPlan(prepared.plan); const planBytes = await readFile(join(value.request.directory, 'DISPOSAL-PLAN.json'));
    assert.deepEqual(await prepareDisposal(value.request, value.options), prepared); await createInstallationGuard(value.binding).assertActive();
    assert.equal(prepared.plan.retentionEvidence.entities > 0, true); assert.equal(prepared.plan.containers.length, 1);
    await assert.rejects(applyDisposal({ directory: value.request.directory, acceptedPlanDigest: 'b'.repeat(64), quiesced: true }, value.options), /acceptance differs/);
    const abort = new AbortController(); abort.abort(new Error('fixture cancellation')); await assert.rejects(applyDisposal({ directory: value.request.directory, acceptedPlanDigest: prepared.digest, quiesced: true }, { ...value.options, signal: abort.signal }), /fixture cancellation/); await createInstallationGuard(value.binding).assertActive();
    const retainedArtifact = join(prepared.plan.archive, 'roots/artifacts/artifacts/private.txt'), archived = await readFile(retainedArtifact); await writeFile(retainedArtifact, 'corrupt retained archive'); await assert.rejects(applyDisposal({ directory: value.request.directory, acceptedPlanDigest: prepared.digest, quiesced: true }, value.options)); await createInstallationGuard(value.binding).assertActive(); await writeFile(retainedArtifact, archived);
    const original = await readFile(join(value.artifacts, 'private.txt')); await writeFile(join(value.artifacts, 'private.txt'), 'changed private source');
    await assert.rejects(applyDisposal({ directory: value.request.directory, acceptedPlanDigest: prepared.digest, quiesced: true }, value.options), /files changed/); await createInstallationGuard(value.binding).assertActive(); await writeFile(join(value.artifacts, 'private.txt'), original);
    const command = { directory: value.request.directory, acceptedPlanDigest: prepared.digest, quiesced: true };
    for (const phase of ['retired', 'effect-tombstones', 'database-quarantine-intent', 'database-quarantined', 'container-removed', 'quarantined-root', 'removed-file', 'removed-root', 'database-removed'] satisfies DisposalPhase[]) {
      await assert.rejects(applyDisposal(command, { ...value.options, afterPhase: async current => { if (current === phase) throw new Error(`fixture interrupted ${phase}`); } }), new RegExp(`fixture interrupted ${phase}`));
      await assert.rejects(createInstallationGuard(value.binding).assertActive(), /unavailable/); assert.deepEqual(await readFile(join(value.request.directory, 'DISPOSAL-PLAN.json')), planBytes);
    }
    const completed = await applyDisposal(command, value.options); assert.equal(completed.status, 'operational-copies-removed'); assert.deepEqual(await applyDisposal(command, value.options), completed);
    for (const root of value.configuration.roots) await assert.rejects(lstat(root.path), { code: 'ENOENT' });
    assert.equal((await value.admin.unsafe('SELECT datname FROM pg_database WHERE datname IN ($1,$2)', [value.configuration.database.name, prepared.plan.quarantinedDatabase])).length, 0);
    await assert.rejects(docker('inspect', service));
    const manifest = await verifyArchive(prepared.plan.archive, prepared.plan.archiveDigest); assert.equal(manifest.archiveId, prepared.plan.archiveId);
    assert.equal(await readFile(join(prepared.plan.archive, 'roots/artifacts/artifacts/private.txt'), 'utf8'), 'private retained artifact bytes'); assert.match(await readFile(join(prepared.plan.archive, 'roots/environment'), 'utf8'), /private-fixture-service-credential/);
    const restoredName = `coform_restore_${randomUUID().replaceAll('-', '')}`; value.extraDatabases.push(restoredName); await value.admin.unsafe(`CREATE DATABASE "${restoredName}"`); await value.rememberDatabase(restoredName);
    await rehearsePostgresRestore({ configuration: value.configuration, archiveDump: join(prepared.plan.archive, 'postgres.dump'), targetDatabase: restoredName, password: value.password, container: container! });
    const endpoint = new URL(value.sourceUrl); endpoint.pathname = restoredName; restored = await createDatabase({ url: endpoint.href });
    assert.equal((await getEntity<{ reason: string }>(restored, 'decision', 'retained-human-decision'))?.reason, 'Retain this explicit fixture human decision.');
    assert.equal((await listEntities<BudgetReservation>(restored, 'budget-reservation')).reduce((sum, reservation) => sum + (reservation.observedMinor ?? 0), 0), 13);
    await assert.rejects(createApp({ database: restored, seedSample: false, sessionTokens: {}, webOrigin: 'http://localhost:5173', serviceToken: 'private-fixture-service-credential', installation: createInstallationGuard(value.binding) }), /unavailable/);
  } finally { await restored?.close(); await value.cleanup(); }
});

test('review refuses unknown state, unresolved journals/charges, relational extensions, changed authority, and pending retention holds', { skip: !enabled, timeout: 60_000 }, async () => {
  const value = await fixture(); let database: Database | undefined;
  try {
    const before = await captureDisposalDatabase(value.configuration, value.password, disposalLimits(value.request), { operationId: randomUUID(), postgresContainer: container! });
    assert.throws(() => classifyDisposalSnapshot({ ...before.snapshot, entities: [...before.snapshot.entities, { kind: 'future-unknown-intent', id: 'unknown', body: { id: 'unknown' } }] }), /Unclassified/);
    const reservation = before.snapshot.entities.find(entity => entity.kind === 'budget-reservation')!;
    const unknown = structuredClone(before.snapshot); Object.assign(unknown.entities.find(entity => entity.id === reservation.id)!.body, { moneyStatus: 'unknown', observedMinor: null }); assert.throws(() => classifyDisposalSnapshot(unknown), /Unresolved/);
    await writeFile(join(value.runner, 'partial.next'), '{"state":"dispatched"}', { mode: 0o600 }); await assert.rejects(prepareDisposal(value.request, value.options), /Unclassified runner/); await rm(join(value.runner, 'partial.next'));
    const sibling = join(value.configuration.roots.find(root => root.id === 'runner')!.path, 'unknown-sibling.json'); await writeFile(sibling, '{}', { mode: 0o600 }); await assert.rejects(prepareDisposal(value.request, value.options), /Unclassified durable/); await rm(sibling);
    await assert.rejects(prepareDisposal({ ...value.request, retention: { ...value.request.retention, holds: 'active' as never } }, value.options), /Unsupported private/);
    database = await createDatabase({ url: value.sourceUrl.href }); await database.query('CREATE TABLE retained_unknown_extension (id int)'); await database.close(); database = undefined;
    await assert.rejects(prepareDisposal(value.request, value.options), /Unclassified database relations/);
    database = await createDatabase({ url: value.sourceUrl.href }); await database.query('DROP TABLE retained_unknown_extension'); await database.close(); database = undefined;
    database = await createDatabase({ url: value.sourceUrl.href }); await database.query('GRANT SELECT ON public.entities TO PUBLIC'); await database.close(); database = undefined;
    await assert.rejects(prepareDisposal(value.request, value.options), /Custom SQL relation/); await createInstallationGuard(value.binding).assertActive();
    database = await createDatabase({ url: value.sourceUrl.href }); await database.query('REVOKE SELECT ON public.entities FROM PUBLIC'); await database.close(); database = undefined;
    const prepared = await prepareDisposal(value.request, value.options); value.setPlan(prepared.plan);
    const command = { directory: value.request.directory, acceptedPlanDigest: prepared.digest, quiesced: true };
    for (const [mutation, cleanup, refusal] of [
      ['CREATE SEQUENCE public.unclassified_business_counter', 'DROP SEQUENCE public.unclassified_business_counter', /Unclassified database relations/],
      ['GRANT SELECT ON public.entities TO PUBLIC', 'REVOKE SELECT ON public.entities FROM PUBLIC', /Custom SQL relation/],
      ['CREATE INDEX unarchived_business_index ON public.entities(updated_at)', 'DROP INDEX public.unarchived_business_index', /authority, accounting/],
      ['ALTER TABLE public.entities ALTER COLUMN body SET STORAGE EXTERNAL', 'ALTER TABLE public.entities ALTER COLUMN body SET STORAGE EXTENDED', /authority, accounting/],
      ['ALTER TABLE public.entities REPLICA IDENTITY FULL', 'ALTER TABLE public.entities REPLICA IDENTITY DEFAULT', /authority, accounting/],
      ["COMMENT ON COLUMN public.entities.body IS 'Unarchived retention provenance'", 'COMMENT ON COLUMN public.entities.body IS NULL', /authority, accounting/],
      ['CREATE STATISTICS public.unclassified_business_statistics ON kind,id FROM public.entities', 'DROP STATISTICS public.unclassified_business_statistics', /unsupported custom objects in pg_statistic_ext/],
    ] as const) {
      database = await createDatabase({ url: value.sourceUrl.href }); await database.query(mutation); await database.close(); database = undefined;
      await assert.rejects(applyDisposal(command, value.options), refusal); await createInstallationGuard(value.binding).assertActive();
      database = await createDatabase({ url: value.sourceUrl.href }); await database.query(cleanup); await database.close(); database = undefined;
    }
    database = await createDatabase({ url: value.sourceUrl.href }); const member = await getEntity<{ id: string; revision: number; scope: WorkItem['scope'] }>(database, 'membership', 'membership-jordan'); await putEntity(database, 'membership', { ...member!, revision: member!.revision + 1, revokedAt: new Date().toISOString() }); await database.close(); database = undefined;
    await assert.rejects(applyDisposal({ directory: value.request.directory, acceptedPlanDigest: prepared.digest, quiesced: true }, value.options), /authority, accounting/); await createInstallationGuard(value.binding).assertActive();
  } finally { await database?.close(); await value.cleanup(); }
});

test('durable quarantine intent never waives complete state verification while the original database accepts connections', { skip: !enabled, timeout: 60_000 }, async () => {
  const value = await fixture(); let database: Database | undefined;
  try {
    const prepared = await prepareDisposal(value.request, value.options); value.setPlan(prepared.plan); const command = { directory: value.request.directory, acceptedPlanDigest: prepared.digest, quiesced: true };
    await assert.rejects(applyDisposal(command, { ...value.options, afterPhase: async phase => { if (phase === 'database-quarantine-intent') throw new Error('fixture intent interruption'); } }), /fixture intent interruption/);
    await assert.rejects(createInstallationGuard(value.binding).assertActive(), /unavailable/);
    database = await createDatabase({ url: value.sourceUrl.href }); await database.query('CREATE INDEX unarchived_retry_index ON public.entities(updated_at)'); await database.close(); database = undefined;
    await assert.rejects(applyDisposal(command, value.options), /Source database changed during permanent retirement/);
    const rows = await value.admin.unsafe<{ name: string; oid: string; connections: boolean }[]>('SELECT datname AS name,oid::text AS oid,datallowconn AS connections FROM pg_database WHERE datname IN ($1,$2)', [value.configuration.database.name, prepared.plan.quarantinedDatabase]);
    assert.deepEqual(rows.map(row => ({ ...row })), [{ name: value.configuration.database.name, oid: prepared.plan.database.oid, connections: true }]); assert.equal(await readFile(join(value.artifacts, 'private.txt'), 'utf8'), 'private retained artifact bytes');
    database = await createDatabase({ url: value.sourceUrl.href }); await database.query('DROP INDEX public.unarchived_retry_index'); await database.close(); database = undefined;
    assert.equal((await applyDisposal(command, value.options)).status, 'operational-copies-removed');
  } finally { await database?.close(); await value.cleanup(); }
});

test('interrupted removal never adopts a replacement original database or source path', { skip: !enabled, timeout: 60_000 }, async () => {
  const value = await fixture();
  try {
    const prepared = await prepareDisposal(value.request, value.options); value.setPlan(prepared.plan); const command = { directory: value.request.directory, acceptedPlanDigest: prepared.digest, quiesced: true };
    await assert.rejects(applyDisposal(command, { ...value.options, afterPhase: async phase => { if (phase === 'database-quarantined') throw new Error('fixture pause'); } }), /fixture pause/);
    await value.admin.unsafe(`CREATE DATABASE "${value.configuration.database.name}"`); await value.rememberDatabase(value.configuration.database.name); const replacement = (await value.admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [value.configuration.database.name]))[0]!.oid;
    assert.notEqual(replacement, prepared.plan.database.oid); await assert.rejects(applyDisposal(command, value.options), /different physical database/);
    assert.equal((await value.admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [value.configuration.database.name]))[0]!.oid, replacement);
    await value.admin.unsafe(`DROP DATABASE "${value.configuration.database.name}"`);
    await assert.rejects(applyDisposal(command, { ...value.options, afterPhase: async (phase, id) => { if (phase === 'quarantined-root' && id === 'artifacts') throw new Error('fixture file pause'); } }), /fixture file pause/);
    const target = prepared.plan.targets.find(target => target.id === 'artifacts')!; await mkdir(target.path, { mode: 0o700 }); await writeFile(join(target.path, 'replacement.txt'), 'never delete this replacement', { mode: 0o600 });
    await assert.rejects(applyDisposal(command, value.options), /replaced|recreated/); assert.equal(await readFile(join(target.path, 'replacement.txt'), 'utf8'), 'never delete this replacement');
    await rename(target.path, join(value.base, 'preserved-replacement'));
    assert.equal((await applyDisposal(command, value.options)).status, 'operational-copies-removed');
    assert.equal(await readFile(join(value.base, 'preserved-replacement/replacement.txt'), 'utf8'), 'never delete this replacement');
  } finally { await value.cleanup(); }
});

test('optional engineering disposal preserves the actual Git output and permanent effect tombstone', { skip: !enabled, timeout: 60_000 }, async () => {
  const value = await fixture();
  try {
    const repository = join(value.base, 'delivered-repository'), dataRoot = join(value.base, 'engineering-data'), candidateJournalRoot = join(value.base, 'candidate-journals'), locks = join(value.base, 'effect-authority'), effectLockPath = join(locks, 'repository.lock'), workerFile = join(value.base, 'engineering.json');
    for (const path of [repository, dataRoot, candidateJournalRoot, locks]) await mkdir(path, { mode: 0o700 }); await writeFile(effectLockPath, '', { mode: 0o600 });
    const git = (...args: string[]) => execute('git', ['-C', repository, ...args], { env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    await git('init', '--quiet', '-b', 'main'); await writeFile(join(repository, 'index.html'), '<h1>Keep this delivered application</h1>'); await git('add', 'index.html'); await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--quiet', '-m', 'Retained delivered output'); const baseCommit = (await git('rev-parse', 'HEAD')).stdout.trim();
    await writeFile(workerFile, JSON.stringify({ version: 1, installationId: 'disposal-engineering-fixture', dataRoot, candidateJournalRoot, committer: { committerName: 'Fixture', committerEmail: 'fixture@example.test' }, repositories: [{ id: 'retained-repository', scope: value.scope, rootPath: repository, ref: 'refs/heads/main', revision: 1, baseCommit, effectLockPath }], fixtures: [{ runtimeId: 'local-fixture', runtimeRevision: 1, adapterVersion: 'fixture@1', repositoryId: 'retained-repository', replacements: [{ path: 'index.html', content: '<h1>Never invoked</h1>' }] }] }), { mode: 0o600 });
    value.configuration.roots.push({ id: 'delivered-repository', path: repository, components: ['repositories'] }, { id: 'engineering-data', path: dataRoot, components: ['engineering'] }, { id: 'candidate-journals', path: candidateJournalRoot, components: ['engineering'] }, { id: 'effect-authority', path: locks, components: ['engineering'] }, { id: 'engineering-config', path: workerFile, components: ['configuration'] });
    value.configuration.absent = value.configuration.absent.filter(entry => !['engineering', 'repositories'].includes(entry.component)); value.configuration.configuration.engineering.push(workerFile);
    await writeFile(value.envFile, await readFile(value.envFile, 'utf8') + `COFORM_ENGINEERING_CONFIG='${workerFile}'\n`);
    const interrupted = join(candidateJournalRoot, 'unknown-operation.json'); await writeFile(interrupted, '{"status":"confirmed"}', { mode: 0o600 });
    await assert.rejects(prepareDisposal(value.request, value.options), /Unclassified Git effect journal/); await rm(interrupted);
    const prepared = await prepareDisposal(value.request, value.options); value.setPlan(prepared.plan);
    assert.deepEqual(prepared.plan.targets.filter(target => target.disposition === 'retain-delivered-target-or-effect-authority').map(target => target.id).sort(), ['delivered-repository', 'effect-authority']);
    const result = await applyDisposal({ directory: value.request.directory, acceptedPlanDigest: prepared.digest, quiesced: true }, value.options);
    assert.deepEqual(result.retainedTargets.sort(), ['delivered-repository', 'effect-authority']); assert.equal((await git('rev-parse', 'HEAD')).stdout.trim(), baseCommit); assert.match(await readFile(join(repository, 'index.html'), 'utf8'), /Keep this delivered application/);
    const tombstone = JSON.parse(await readFile(gitRetirementPath(effectLockPath), 'utf8')); assert.equal(tombstone.archiveDigest, prepared.plan.archiveDigest); assert.equal(tombstone.targetId, 'retained-repository');
    await assert.rejects(assertTargetNotRetired(gitRetirementPath(effectLockPath)), /retired/i);
    await assert.rejects(lstat(dataRoot), { code: 'ENOENT' }); await assert.rejects(lstat(candidateJournalRoot), { code: 'ENOENT' }); await assert.rejects(lstat(workerFile), { code: 'ENOENT' });
  } finally { await value.cleanup(); }
});
