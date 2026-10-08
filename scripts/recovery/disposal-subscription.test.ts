import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../apps/api/src/app.js';
import { createExecutionBudgets } from '../../apps/api/src/budgets.js';
import { BudgetReservationSchema, SubscriptionConsentSchema, SubscriptionExecutionBindingSchema, subscriptionConsentPayload, type BudgetReservation, type WorkItem } from '../../packages/contracts/src/index.js';
import { activateGeneration, createInstallationGuard, initializeInstallation, writeInstallationBinding } from '../../packages/installation/src/index.js';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '../../packages/persistence/src/index.js';
import { RecoveryConfigurationSchema, verifyArchive } from './archive.js';
import { activationDigest, ActivationSnapshotSchema } from './activation-state.js';
import { captureDisposalDatabase, disposalLimits, prepareDisposal, type DisposalPlan, type DisposalRequest } from './disposal-plan.js';
import { applyDisposal, type DisposalPhase } from './disposal.js';
import { assertDisposalSubscriptionLayout } from './disposal-subscription.js';
import { syntheticSubscriptionAuth } from '../verification/subscription-fixture-auth.js';
import { connectionPath } from '../../packages/subscription-auth/src/records.js';
import { createSubscriptionPolicy, subscriptionConsentId } from '../../apps/api/src/subscription.js';
import { classifyDisposalSnapshot } from './disposal-state.js';
import { rehearsePostgresRestore } from './postgres.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const url = process.env['COFORM_ACTIVATION_TEST_DATABASE_URL'], container = process.env['COFORM_RECOVERY_TEST_CONTAINER'];
const enabled = Boolean(url && container);

test('subscription disposal classification retains unmeasured charges and exact consent/admission history', () => {
  const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
  const now = '2026-10-08T12:00:00.000Z', connection = { id: 'account', ownerId: 'owner', revision: 1, digest: 'a'.repeat(64) };
  const consent = SubscriptionConsentSchema.parse({ id: 'consent', revision: 1, scope, connection, agentId: 'agent', purpose: 'document', model: 'synthetic', limits: { runtimeSeconds: 60, attempts: 2, concurrency: 1 }, enabled: true, createdAt: now, updatedAt: now, expiresAt: '2026-10-08T13:00:00.000Z', digest: '0'.repeat(64) });
  consent.digest = createHash('sha256').update(subscriptionConsentPayload(consent)).digest('hex');
  const subscription = SubscriptionExecutionBindingSchema.parse({ version: 1, provider: 'openai', authentication: 'chatgpt-plan', connection, consentId: consent.id, consentRevision: 1, consentDigest: consent.digest, scope, agentId: consent.agentId, purpose: consent.purpose, model: consent.model, limits: consent.limits, expiresAt: consent.expiresAt });
  const reservation = BudgetReservationSchema.parse({ id: 'reservation', budgetId: 'budget', revision: 2, scope, workItemId: 'work', executionKind: 'document', executionId: 'attempt', attemptId: 'attempt-id', fencingGeneration: 1, workerId: 'worker', costMinor: 0, runtimeSeconds: 60, generationUnits: 1, moneyStatus: 'not-applicable', status: 'reconciled', observedMinor: null, observedRuntimeSeconds: 1, createdAt: now, dispatchedAt: now, deadlineAt: '2026-10-08T12:01:00.000Z', subscription });
  const entities = [
    { kind: 'subscription-connection', body: { id: 'registration', revision: 1, scope, connection, label: 'Synthetic', models: [{ id: 'synthetic', label: 'Synthetic' }], createdAt: now, updatedAt: now } },
    { kind: 'subscription-consent', body: consent },
    { kind: 'subscription-consent-version', body: { id: 'consent:1', consentId: consent.id, scope, consent } },
    { kind: 'subscription-admission', body: { id: 'attempt', scope, binding: subscription, createdAt: now } },
    { kind: 'budget-reservation', body: reservation },
  ].map(entity => ({ ...entity, id: entity.body.id }));
  const snapshot = ActivationSnapshotSchema.parse({ version: 1, database: { systemIdentifier: '1', oid: '2', name: 'pure_fixture', schemaVersion: 4 }, entities, identities: [], relational: Array.from({ length: 11 }, (_, index) => ({ table: `fixture-${index}`, rows: 0, sha256: '0'.repeat(64) })), outboxFrontier: '0' });
  const original = activationDigest(snapshot), result = classifyDisposalSnapshot(snapshot);
  assert.equal(activationDigest(snapshot), original); assert.equal(reservation.observedMinor, null);
  assert.equal(result.accountingDigest, activationDigest(snapshot.entities.filter(entity => ['budget-reservation', 'subscription-admission'].includes(entity.kind))));
  const uncertain = structuredClone(snapshot); Object.assign(uncertain.entities.at(-1)!.body, { status: 'uncertain', observedRuntimeSeconds: null });
  assert.throws(() => classifyDisposalSnapshot(uncertain), /Unresolved/);
  const zero = structuredClone(snapshot); zero.entities.at(-1)!.body['observedMinor'] = 0;
  assert.throws(() => classifyDisposalSnapshot(zero), /reported|Subscription usage/);
  const missing = structuredClone(snapshot); missing.entities = missing.entities.filter(entity => entity.kind !== 'subscription-consent-version');
  assert.throws(() => classifyDisposalSnapshot(missing), /version|history/);
});

async function fixture() {
  const endpoint = new URL(url!); assert.equal(endpoint.hostname, '127.0.0.1'); const password = decodeURIComponent(endpoint.password);
  const name = `coform-disposal-${randomUUID().replaceAll('-', '')}`, sourceUrl = new URL(endpoint); sourceUrl.pathname = name;
  const admin = postgres(endpoint.href, { max: 1, onnotice: () => {} }); const ownedDatabases = new Map<string, string>();
  const rememberDatabase = async (name: string) => { const rows = await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [name]); assert.equal(rows.length, 1); ownedDatabases.set(name, rows[0]!.oid); };
  const base = await mkdtemp(join(tmpdir(), 'coform-disposal-fixture-')); await chmod(base, 0o700);
  const extraDatabases: string[] = []; let plan: DisposalPlan | undefined;
  let database: Database | undefined, db: Database | undefined;
  async function cleanup() {
    await database?.close(); await db?.close();
    for (const target of [name, plan?.quarantinedDatabase, ...extraDatabases].filter(Boolean)) {
      assert.match(target!, /^(coform-disposal-|coform_dispose_|coform_restore_)[a-f0-9]{32}$/); assert.notEqual(target, decodeURIComponent(endpoint.pathname.slice(1)), 'Never drop the shared fixture database');
      const rows = await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [target!]);
      if (rows.length) { assert.equal(rows[0]!.oid, ownedDatabases.get(target!), 'Only databases explicitly created by this test can be cleaned up'); await admin.unsafe(`DROP DATABASE "${target}" WITH (FORCE)`); }
      assert.equal((await admin.unsafe('SELECT oid FROM pg_database WHERE datname=$1', [target!])).length, 0);
    }
    await admin.end(); await rm(base, { recursive: true, force: true });
    await assert.rejects(lstat(base), { code: 'ENOENT' });
    console.log('DISPOSAL_FIXTURE_CLEANUP ' + JSON.stringify({ databases: [...ownedDatabases].map(([name, oid]) => ({ name, oid, absent: true })), directory: base, absent: true, containerLifecycleActions: 0 }));
  }
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`); await rememberDatabase(name);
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
  database = await createDatabase({ url: sourceUrl.href }); await createApp({ database, sessionTokens: {}, webOrigin: 'http://localhost:5173', executionLimits: { limitMinor: 1000, providerReservationMinor: 25 } });
  const work = (await getEntity<WorkItem>(database, 'work', 'work-discovery'))!;
  const budgets = createExecutionBudgets(database, { providersConfigured: true, limits: { providerReservationMinor: 25 } }); let reservation!: BudgetReservation;
  await database.transaction(async sql => { reservation = await budgets.admit(sql, { scope: work.scope, workItemId: work.id, executionId: 'fixture-closed-execution', executionKind: 'document', fencingGeneration: 1 }); reservation = await budgets.dispatch(sql, { id: reservation.executionId, scope: reservation.scope, budgetReservationId: reservation.id, attemptId: reservation.attemptId, fencingGeneration: 1 }, 'fixture-worker'); await budgets.stopped(sql, { id: reservation.executionId, scope: reservation.scope, budgetReservationId: reservation.id, attemptId: reservation.attemptId, fencingGeneration: 1 }, 13); });
  await putEntity(database, 'decision', { id: 'retained-human-decision', scope: work.scope, workItemId: work.id, workRevision: 1, artifactDigest: createHash('sha256').update('private retained artifact bytes').digest('hex'), requirementVersions: ['fixture-requirement'], planRevision: 1, policyVersion: 'fixture-v1', evidenceIds: ['fixture-evidence'], actor: work.accountableOwner, outcome: 'accepted', reason: 'Retain this explicit fixture human decision.', createdAt: new Date().toISOString() }, true);
  await database.close(); database = undefined;
  const watched: string[][] = [];
  const options = { password, quiesced: true, inspectProcesses: async (roots: string[]) => { watched.push(roots); } }; // Foreign /proc visibility only; PG/files/auth are real. No container lifecycle operations.
  const credentials = join(base, 'credentials'), selected = { ownerId: 'human-alex', connectionId: 'decommission-synthetic' };
  const synthetic = syntheticSubscriptionAuth(credentials, selected), ready = await synthetic.connect();
  const metadata = await synthetic.auth.captureRecoveryMetadata(), metadataFile = join(base, 'subscription-registration.json');
  await writeFile(metadataFile, JSON.stringify(metadata) + '\n', { mode: 0o600 });
  configuration.roots.push({ id: 'subscription-metadata', path: metadataFile, components: ['configuration'] });
  configuration.subscription = { version: 1, mode: 'registration-only', credentialDirectory: credentials, metadataFile };
  const declaration = { version: 1, connections: [{ connection: ready.connection, bindings: [{ scope: work.scope, agentIds: [work.assignee.id], purposes: ['document'], models: ['synthetic-model'] }] }] };
  await writeFile(envFile, await readFile(envFile, 'utf8') + `COFORM_SUBSCRIPTION_DATA_DIR='${credentials}'\nCOFORM_SUBSCRIPTION_CONFIG='${JSON.stringify(declaration)}'\n`, { mode: 0o600 });
  db = await createDatabase({ url: sourceUrl.href });
  const now = new Date().toISOString(), id = subscriptionConsentId(work.scope, work.assignee.id, 'document');
  const consent = SubscriptionConsentSchema.parse({ id, scope: work.scope, revision: 1, connection: ready.connection, agentId: work.assignee.id, purpose: 'document', model: 'synthetic-model', limits: { runtimeSeconds: 60, attempts: 5, concurrency: 1 }, expiresAt: new Date(Date.now() + 3600_000).toISOString(), enabled: true, createdAt: now, updatedAt: now, digest: '0'.repeat(64) });
  consent.digest = createHash('sha256').update(subscriptionConsentPayload(consent)).digest('hex');
  await putEntity(db, 'subscription-connection', { id: `subscription-connection-${createHash('sha256').update(JSON.stringify([[work.scope.organizationId, work.scope.workspaceId, work.scope.clientId, work.scope.clientSpaceId, work.scope.engagementId], ready.connection.ownerId, ready.connection.id])).digest('hex')}`, scope: work.scope, connection: ready.connection, revision: 1, label: 'Signed synthetic disposal fixture', models: [{ id: 'synthetic-model', label: 'Synthetic model' }], createdAt: now, updatedAt: now });
  await putEntity(db, 'subscription-consent', consent);
  await putEntity(db, 'subscription-consent-version', { id: `${id}:1`, scope: work.scope, consentId: id, consent }, true);
  const policy = createSubscriptionPolicy({ observeConnection: async () => ({ connection: ready.connection, status: 'ready', planUsageEnabled: true }), membership: async (_sql, actor) => ({ id: `synthetic-${actor.id}`, actorId: actor.id, scope: work.scope, role: actor.kind === 'human' ? 'admin' : 'agent', channelIds: [], revision: 1 }) });
  const subscriptionBudgets = createExecutionBudgets(db, { subscription: policy });
  let subscriptionReservation!: BudgetReservation;
  await db.transaction(async sql => {
    const binding = (await policy.binding(sql, work.scope, work.assignee, 'document'))!;
    const execution = { id: 'settled-subscription-attempt', scope: work.scope, subscription: binding };
    await policy.admit(sql, execution, work.assignee, 'document');
    const held = await subscriptionBudgets.admit(sql, { scope: work.scope, workItemId: work.id, executionId: execution.id, executionKind: 'document', fencingGeneration: 1, subscription: binding });
    const dispatch = { ...execution, budgetReservationId: held.id, attemptId: held.attemptId, fencingGeneration: 1 };
    await subscriptionBudgets.dispatch(sql, dispatch, 'subscription-fixture-worker'); await subscriptionBudgets.stopped(sql, dispatch, null);
    subscriptionReservation = (await getEntity<BudgetReservation>(sql, 'budget-reservation', held.id))!;
  });
  await db.close(); db = undefined;
  return { base, artifacts, runner, temporal, envFile, binding, sourceUrl, admin, configuration, request, options, password, scope: work.scope, rememberDatabase, extraDatabases, watched, credentials, selected, synthetic, ready, metadata, metadataFile, consent, subscriptionReservation,
    setPlan(value: DisposalPlan) { plan = value; assert.equal(value.database.oid, ownedDatabases.get(name)); ownedDatabases.set(value.quarantinedDatabase, value.database.oid); }, cleanup };
  } catch (error) { await cleanup(); throw error; }
}

test('actual PostgreSQL subscription disposal retains history and resumes lifecycle/auth/removal without restoring credentials', { skip: !enabled, timeout: 120_000 }, async () => {
  const f = await fixture(); let restored: Database | undefined;
  try {
    const plan = await prepareDisposal(f.request, f.options); f.setPlan(plan.plan);
    assert.deepEqual(plan.plan.subscription?.metadata, f.metadata);
    assert.equal(plan.plan.targets.some(target => target.path === f.credentials), false);
    assert.equal(f.subscriptionReservation.observedMinor, null);
    assert.equal(f.subscriptionReservation.moneyStatus, 'not-applicable');
    const rawCredential = await readFile(connectionPath(f.credentials, f.selected));
    const manifest = await verifyArchive(plan.plan.archive, plan.plan.archiveDigest);
    assert.ok(!manifest.entries.some(entry => /connection-[a-f0-9]+\.json$|retirement-intent|retired\.json$/.test(entry.path)));
    const metadataEntry = await readFile(join(plan.plan.archive, 'roots/subscription-metadata'), 'utf8');
    assert.deepEqual(JSON.parse(metadataEntry), f.metadata);
    assert.doesNotMatch(metadataEntry, /"(?:accessToken|refreshToken|idToken|credentials)":|synthetic-refresh/);
    const command = { directory: f.request.directory, acceptedPlanDigest: plan.digest, quiesced: true };
    // The accepted lifecycle fence is durable even before the first auth intent.
    await assert.rejects(applyDisposal(command, { ...f.options, afterPhase: async phase => { if (phase === 'retired') throw new Error('pause before auth'); } }), /pause before auth/);
    assert.deepEqual(await readFile(connectionPath(f.credentials, f.selected)), rawCredential);
    await assert.rejects(lstat(join(f.credentials, 'retirement-intent.json')), { code: 'ENOENT' });
    await assert.rejects(createInstallationGuard(f.binding).assertActive(), /unavailable/);
    for (const phase of ['subscription-intent', 'subscription-redacted-record', 'subscription-retired', 'database-quarantined', 'removed-file', 'removed-root', 'database-removed'] satisfies DisposalPhase[]) {
      await assert.rejects(applyDisposal(command, { ...f.options, afterPhase: async current => { if (current === phase) throw new Error(`pause ${phase}`); } }), new RegExp(`pause ${phase}`));
      await assert.rejects(f.synthetic.auth.accessToken({ expectedConnection: f.ready.connection }), /SUBSCRIPTION_STORE_RETIRED/);
    }
    const completed = await applyDisposal(command, f.options);
    const retired = await f.synthetic.auth.inspectDecommissionRetirement();
    assert.ok(retired); assert.equal(retired.planDigest, plan.digest); assert.equal(retired.digest, completed.subscriptionRetirementDigest);
    assert.equal(retired.remoteRevocation, 'not-requested');
    await assert.rejects(lstat(f.metadataFile), { code: 'ENOENT' });
    assert.deepEqual(await applyDisposal(command, f.options), completed); // Requires only embedded metadata now.
    assert.ok(f.watched.length > 5 && f.watched.every(roots => roots.includes(f.credentials)), 'Every quiescence/retry probe includes excluded credentials');
    assert.equal((await f.admin.unsafe('SELECT oid FROM pg_database WHERE datname IN ($1,$2)', [f.configuration.database.name, plan.plan.quarantinedDatabase])).length, 0);
    // A final receipt never hides root replacement, new records, or revived legacy credentials.
    const clean = await readFile(connectionPath(f.credentials, f.selected));
    await writeFile(connectionPath(f.credentials, f.selected), rawCredential, { mode: 0o600 });
    await assert.rejects(applyDisposal(command, f.options), /REDACTION_INCOMPLETE/);
    await writeFile(connectionPath(f.credentials, f.selected), clean, { mode: 0o600 });
    await writeFile(join(f.credentials, 'unexpected.json'), '{}', { mode: 0o600 });
    await assert.rejects(applyDisposal(command, f.options), /UNKNOWN_FILE/);
    await rm(join(f.credentials, 'unexpected.json'));
    const moved = `${f.credentials}-original`; await rename(f.credentials, moved);
    await cp(moved, f.credentials, { recursive: true }); await chmod(f.credentials, 0o700);
    await assert.rejects(applyDisposal(command, f.options), /root or parent was replaced/);
    await rm(f.credentials, { recursive: true }); await rename(moved, f.credentials);
    assert.deepEqual(await applyDisposal(command, f.options), completed);
    const restoredName = `coform_restore_${randomUUID().replaceAll('-', '')}`;
    f.extraDatabases.push(restoredName); await f.admin.unsafe(`CREATE DATABASE "${restoredName}"`); await f.rememberDatabase(restoredName);
    await rehearsePostgresRestore({ configuration: f.configuration, archiveDump: join(plan.plan.archive, 'postgres.dump'), targetDatabase: restoredName, password: f.password, container: container! });
    const endpoint = new URL(f.sourceUrl); endpoint.pathname = restoredName; restored = await createDatabase({ url: endpoint.href });
    assert.deepEqual(await getEntity(restored, 'subscription-consent', f.consent.id), f.consent);
    assert.equal((await listEntities(restored, 'subscription-consent-version')).length, 1);
    assert.equal((await listEntities(restored, 'subscription-admission')).length, 1);
    const held = (await getEntity<BudgetReservation>(restored, 'budget-reservation', f.subscriptionReservation.id))!;
    assert.deepEqual(held, f.subscriptionReservation); assert.equal(held.observedMinor, null);
    assert.ok(await getEntity(restored, 'decision', 'retained-human-decision'));
    await assert.rejects(createApp({ database: restored, seedSample: false, sessionTokens: {}, webOrigin: 'http://localhost:5173', serviceToken: 'fixture', installation: createInstallationGuard(f.binding) }), /unavailable/);
    assert.equal(f.synthetic.counts().realAccountCalls, 0);
  } finally { await restored?.close(); await f.cleanup(); }
});

test('subscription decommission refuses incomplete history, unknown holds, changed authority and overlapping tombstones', { skip: !enabled, timeout: 90_000 }, async () => {
  const f = await fixture();
  try {
    const snapshot = (await captureDisposalDatabase(f.configuration, f.password, disposalLimits(f.request), { operationId: randomUUID(), postgresContainer: container! })).snapshot;
    assert.doesNotThrow(() => classifyDisposalSnapshot(snapshot));
    const incomplete = structuredClone(snapshot); incomplete.entities = incomplete.entities.filter(entity => entity.kind !== 'subscription-consent-version');
    assert.throws(() => classifyDisposalSnapshot(incomplete), /history|version|consent/);
    const held = structuredClone(snapshot); Object.assign(held.entities.find(entity => entity.id === f.subscriptionReservation.id)!.body, { status: 'uncertain', observedMinor: null });
    assert.throws(() => classifyDisposalSnapshot(held), /Unresolved/);
    const changed = structuredClone(snapshot); const admission = changed.entities.find(entity => entity.kind === 'subscription-admission')!;
    (admission.body['binding'] as { consentDigest: string }).consentDigest = 'b'.repeat(64);
    assert.throws(() => classifyDisposalSnapshot(changed), /consent binding/);
    for (const directory of [f.credentials, join(f.credentials, 'retained'), f.base]) assert.throws(() => assertDisposalSubscriptionLayout(f.configuration, directory), /separate/);
    assert.throws(() => assertDisposalSubscriptionLayout(f.configuration, f.request.directory, [f.credentials]), /quarantine/);
    const plan = await prepareDisposal(f.request, f.options); f.setPlan(plan.plan);
    const command = { directory: f.request.directory, acceptedPlanDigest: plan.digest, quiesced: true };
    await f.synthetic.connect();
    await assert.rejects(applyDisposal(command, f.options), /registration changed|authority changed/i);
    await createInstallationGuard(f.binding).assertActive();
    await assert.rejects(lstat(join(f.credentials, 'retirement-intent.json')), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});
