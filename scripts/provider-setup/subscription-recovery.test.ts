import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase, listEntities, putEntity, type Database } from '../../packages/persistence/src/index.js';
import { EngineeringConfigurationSchema, SubscriptionExecutionBindingSchema, engineeringSpecPayload, type Scope } from '../../packages/contracts/src/index.js';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { providerEngineeringCapabilities } from '../../packages/runtime-engineering/src/provider.js';
import { engineeringFixture } from '../../packages/domain/src/engineering-fixture.js';
import { assertEngineeringEligibility, engineeringDigest } from '../../packages/domain/src/engineering.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { createApp } from '../../apps/api/src/app.js';
import { prepareSubscriptionWorker } from '../subscription-setup/prepare.js';
import { freshDeliveryTeam } from '../delivery-setup/fixture.js';
import { activationDigest, captureActivationSnapshot } from '../recovery/activation-state.js';
import type { SubscriptionRecoveryContext } from '../recovery/subscription-recovery.js';
import { digest, hash } from './plan.js';
import { finalProbeText, initialProbeText } from './probe.js';
import { SubscriptionAccountReportSchema } from './subscription-probe.js';
import { prepareSubscriptionRecoveryEngineering, recheckSubscriptionRecoveryEngineeringPlan, readSubscriptionRecoveryAuthority } from './subscription-recovery-plan.js';
import { runSubscriptionRecoveryEngineeringProbe, runInjectedSubscriptionRecoveryEngineeringProbe, verifySubscriptionRecoveryEngineeringProtocol } from './subscription-recovery-probe.js';
import { assembleSubscriptionRecoveryEngineeringCertificate, publishSubscriptionRecoveryEngineering } from './subscription-recovery-publish.js';
import { applySubscriptionRecoveryEngineeringCertificate, SubscriptionRecoveryEngineeringRequestSchema, type SubscriptionRecoveryEngineeringPlan } from './subscription-recovery-schema.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const run = promisify(execFile), model = 'synthetic-recovery-engineering-model';
const options = () => ({ password: 'synthetic-context-no-database-credential', limits: { maxEntities: 100_000, maxBytes: 8_000_000, deadline: Date.now() + 180_000 } });
async function configurations(scope: Scope, ownerId: string, base: string) {
  const f = await engineeringFixture(new Date().toISOString());
  const connection = { id: 'synthetic-recovered-owner', ownerId, revision: 2, digest: 'a'.repeat(64) };
  const provider = { provider: 'openai' as const, authentication: 'chatgpt-plan' as const, connection, model, maxSteps: 4, maxResponseBytes: 100_000 };
  const runtime = { ...f.runtime, id: `old-runtime-${randomUUID()}`, scope, mode: 'provider', adapterId: 'openai-chatgpt-plan-brokered-files', adapterVersion: 'openai-chatgpt-plan-brokered-files@1', provider, capabilities: providerEngineeringCapabilities };
  const body = JSON.stringify({ ...JSON.parse(f.conformanceEvidence[0]!.body), runtimeId: runtime.id, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', provider, executionSource: 'actual-provider-session', sessionRef: 'synthetic-history-no-account-certification' });
  const configuration = EngineeringConfigurationSchema.parse({ repositories: [{ ...f.repository, name: 'Synthetic recovery repository', scope }], runtimes: [runtime, { ...f.runtime, id: 'unrelated-fixture', scope, conformanceId: 'unrelated-conformance' }], conformance: [
    { record: { ...f.conformance, scope, runtimeId: runtime.id, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', provider, testedCapabilities: runtime.capabilities }, evidence: [{ ...f.conformanceEvidence[0], scope, body, digest: hash(body) }] },
    { record: { ...f.conformance, id: 'unrelated-conformance', scope, runtimeId: 'unrelated-fixture' }, evidence: f.conformanceEvidence.map(value => ({ ...value, scope })) },
  ] });
  const worker = EngineeringWorkerConfigSchema.parse({ version: 1, installationId: randomUUID(), dataRoot: join(base, 'worker'), candidateJournalRoot: join(base, 'journal'), committer: { committerName: 'Synthetic operator', committerEmail: 'operator@example.invalid' },
    repositories: [{ id: f.repository.id, scope, rootPath: join(base, 'repository'), ref: 'refs/heads/main', revision: 1, baseCommit: f.repository.baseCommit, effectLockPath: join(base, 'effect.lock') }],
    fixtures: [{ runtimeId: 'unrelated-fixture', runtimeRevision: 1, adapterVersion: f.runtime.adapterVersion, repositoryId: f.repository.id, replacements: [{ path: 'src/client.js', content: 'synthetic fixture' }] }],
    providers: [{ runtimeId: runtime.id, runtimeRevision: 1, adapterVersion: runtime.adapterVersion, repositoryId: f.repository.id, provider }],
  });
  return { f, configuration, worker, provider };
}
function account(plan: SubscriptionRecoveryEngineeringPlan) {
  const ids = ['resp_synthetic_1', 'resp_synthetic_2', 'resp_synthetic_3'];
  const body = { version: 1, kind: 'injected-subscription-protocol-only', planDigest: plan.digest, protocolDigest: '2'.repeat(64), sourceFingerprint: plan.sourceFingerprint, localProbeId: `subscription-probe-${plan.operationId}`,
    observedAt: new Date().toISOString(), status: 'passed', connection: plan.provider.connection, requests: 3, providerResponseIds: ids, responseIdsDigest: digest(ids), steps: 3, inputTokens: 36, outputTokens: 24,
    costMinor: null, planAllowance: 'unreported', sourceDigest: hash(finalProbeText), observations: ['exact-memory-read-edit', 'namespaced-broker-tools-only', 'completed-stream-required', 'subscription-price-unmeasured'] };
  return SubscriptionAccountReportSchema.parse({ ...body, digest: digest(body) });
}
function transport(mode: 'complete' | 'partial' | 'unavailable' = 'complete') {
  let requests = 0, catalogs = 0;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    assert.equal(init?.redirect, 'manual'); assert.ok(init.signal); assert.equal(new Headers(init.headers).get('authorization'), 'Bearer synthetic-no-account');
    if (String(url) === 'https://api.openai.com/v1/models') { catalogs++; return Response.json({ models: mode === 'unavailable' ? [] : [{ slug: model, display_name: 'Synthetic model', visibility: 'list' }] }); }
    assert.equal(String(url), 'https://api.openai.com/v1/responses'); assert.equal(init.method, 'POST');
    const body = JSON.parse(String(init.body)); assert.equal(body.model, model); assert.equal(body.stream, true); assert.equal(body.store, false); assert.equal(body.max_output_tokens, undefined);
    const sequence = ++requests;
    if (mode === 'partial') return new Response(`data: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_interrupted', model } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    const output = sequence === 1 ? [{ type: 'function_call', namespace: 'coform', name: 'readFiles', call_id: 'read', arguments: JSON.stringify({ paths: ['conformance.txt'] }) }]
      : sequence === 2 ? [{ type: 'function_call', namespace: 'coform', name: 'applyChanges', call_id: 'edit', arguments: JSON.stringify({ edits: [{ path: 'conformance.txt', expectedDigest: hash(initialProbeText), content: finalProbeText }] }) }]
        : [{ type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'Synthetic memory probe complete.' }] }];
    assert.ok(sequence <= 3);
    return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { id: `resp_synthetic_${sequence}`, model, status: 'completed', output, usage: { input_tokens: 12, output_tokens: 8 } } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { fetch, counts: () => ({ requests, catalogs }) };
}

test('recovered subscription quota opt-in precedes credentials, files and network; paid authority cannot substitute', async () => {
  await assert.rejects(runSubscriptionRecoveryEngineeringProbe({ directory: '/does-not-exist', acceptedPlanDigest: '', allowSubscriptionUsage: false, ...options() }), /Explicit/);
  for (const extra of [[], ['--allow-paid-provider-conformance']]) {
    const failed = await run('node', ['--import', 'tsx', 'scripts/provider-setup/cli.ts', 'subscription-recovery-account', '--directory', '/does-not-exist', '--database-password-file', '/does-not-exist', ...extra], { env: { PATH: process.env['PATH'] } }).then(() => undefined, error => error as { code: number; stdout: string; stderr: string });
    assert.equal(failed?.code, 1); assert.equal(failed.stdout, ''); assert.match(failed.stderr, /^SUBSCRIPTION_SETUP_REFUSED:/);
  }
});

test('synthetic additive recovery certificate preserves history and reaches actual configuration, domain and API validation', async () => {
  const f = await engineeringFixture(new Date().toISOString());
  const source = await configurations(f.spec.scope, f.spec.work.accountableOwner.id, '/private/source');
  const request = SubscriptionRecoveryEngineeringRequestSchema.parse({ version: 1, recovery: { directory: '/private/prelude', acceptedPlanDigest: '1'.repeat(64) }, scope: f.spec.scope, ownerId: f.spec.work.accountableOwner.id, agentId: f.spec.work.assignee.id,
    repositoryId: f.repository.id, previousRuntimeId: source.configuration.runtimes[0]!.id, runtimeId: 'fresh-recovered-runtime', environmentFiles: { api: ['/private/source/api.env'], engineering: ['/private/source/engineering.env'] }, preparedSubscriptionDirectory: '/private/prepared',
    conformanceAllowance: { attempts: 1, deadlineSeconds: 60, acknowledgement: 'consume-selected-chatgpt-plan-allowance' } });
  const plan = { version: 1, kind: 'subscription-recovery-engineering', operationId: randomUUID(), createdAt: f.now, expiresAt: new Date(Date.now() + 60_000).toISOString(), request,
    authority: { contextDigest: '3'.repeat(64), sourceSnapshotDigest: '4'.repeat(64), owner: f.memberships[0], agent: f.memberships[1] }, prepared: { configurationDigest: '5'.repeat(64), manifestDigest: '6'.repeat(64), credentialDirectory: '/private/credentials' },
    provider: { ...source.provider, connection: { ...source.provider.connection, revision: 4, digest: 'b'.repeat(64) } }, sourceConfiguration: source.configuration, sourceWorker: source.worker,
    sourceEnvironmentDigest: '7'.repeat(64), repository: { sourceIdentityDigest: '8'.repeat(64), restoredIdentityDigest: '9'.repeat(64), configurationDigest: 'a'.repeat(64), pristineInventoryDigest: 'b'.repeat(64) }, sourceFingerprint: 'c'.repeat(64), authorityObservation: 'injected-recovery', digest: 'd'.repeat(64) } as SubscriptionRecoveryEngineeringPlan;
  const prior = structuredClone(source), receipt = account(plan), output = assembleSubscriptionRecoveryEngineeringCertificate(plan, receipt, { digest: receipt.protocolDigest });
  assert.deepEqual(source, prior); assert.equal(output.configuration.runtimes[0]!.enabled, false); assert.deepEqual(output.configuration.runtimes[1], source.configuration.runtimes[1]);
  assert.deepEqual(output.configuration.conformance.slice(0, 2), source.configuration.conformance); assert.deepEqual(output.configuration.repositories, source.configuration.repositories);
  assert.deepEqual(output.worker.fixtures, source.worker.fixtures); assert.deepEqual(output.worker.repositories, source.worker.repositories); assert.deepEqual(output.worker.providers![0]!.provider, plan.provider);
  assert.equal(output.certificate.ordinaryConsent, 'fresh-owner-consent-required'); assert.equal(output.certificate.costMinor, null); assert.equal(output.certificate.allowance, 'unreported');
  assert.throws(() => assembleSubscriptionRecoveryEngineeringCertificate({ ...plan, provider: source.provider }, receipt, { digest: receipt.protocolDigest }), /fresh account-bound runtime/);
  f.now = receipt.observedAt; f.runtime = output.certificate.runtime; f.conformance = output.certificate.conformance.record; f.conformanceEvidence = output.certificate.conformance.evidence;
  f.spec.runtimeId = f.runtime.id; f.spec.requiredCapabilities = f.runtime.capabilities; f.spec.digest = await engineeringDigest(engineeringSpecPayload(f.spec));
  f.reservation.subscription = SubscriptionExecutionBindingSchema.parse({ version: 1, provider: 'openai', authentication: 'chatgpt-plan', connection: plan.provider.connection, consentId: 'synthetic-fresh-consent', consentRevision: 1, consentDigest: 'e'.repeat(64), scope: f.spec.scope, agentId: f.spec.work.assignee.id, purpose: 'engineering', model, limits: { runtimeSeconds: 60, attempts: 1, concurrency: 1 }, expiresAt: new Date(Date.now() + 60_000).toISOString() });
  await assertEngineeringEligibility(f);
  await assert.rejects(assertEngineeringEligibility({ ...f, reservation: { ...f.reservation, subscription: { ...f.reservation.subscription, connection: source.provider.connection } } }));
  assert.throws(() => applySubscriptionRecoveryEngineeringCertificate({ ...source, certificate: output.certificate, configuration: { ...source.configuration, repositories: source.configuration.repositories.map(value => ({ ...value, revision: 2 })) } }));
  const database = await createDatabase();
  try { const app = await createApp({ database, seedSample: false, sessionTokens: {}, engineering: output.configuration, engineeringServiceToken: 'f'.repeat(64), webOrigin: 'https://synthetic-recovery.example' });
    assert.equal((await app.request('/api/internal/engineering/jobs', { headers: { Authorization: `Bearer ${'f'.repeat(64)}` } })).status, 200);
    for (const kind of ['work', 'engineering-job', 'budget-reservation', 'subscription-consent']) assert.equal((await listEntities(database, kind)).length, 0);
  } finally { await database.close(); }
});

test('actual fresh OIDC PostgreSQL authority fences recovered engineering probes without publishing injected account evidence', { timeout: 300_000, skip: !process.env['COFORM_SUBSCRIPTION_RECOVERY_ENGINEERING_TEST_DATABASE_URL'] }, async t => {
  const url = process.env['COFORM_SUBSCRIPTION_RECOVERY_ENGINEERING_TEST_DATABASE_URL']!; assert.equal(new URL(url).hostname, '127.0.0.1');
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-recovery-engineering-')), databaseName = `coform_restore_${randomUUID().replaceAll('-', '')}`;
  const admin = postgres(url, { max: 1, onnotice: () => {} }); let database: Database | undefined, oid: string | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${databaseName}"`); oid = (await admin<{ oid: string }[]>`SELECT oid::text FROM pg_database WHERE datname=${databaseName}`)[0]!.oid;
    const selectedUrl = new URL(url); selectedUrl.pathname = `/${databaseName}`; database = await createDatabase({ url: selectedUrl.toString() });
    const team = await freshDeliveryTeam(database), sourceRoot = join(base, 'source'), staged = join(base, 'staged'), prepared = join(base, 'prepared'), credentials = join(base, 'credentials');
    await mkdir(join(sourceRoot, 'repository', '.git'), { recursive: true, mode: 0o700 }); await writeFile(join(sourceRoot, 'effect.lock'), '', { mode: 0o600 });
    const source = await configurations(team.scope, team.owner.id, sourceRoot), connection = { ...source.provider.connection, revision: 4, digest: 'b'.repeat(64) };
    const workerPath = join(sourceRoot, 'worker.json'), apiEnv = join(sourceRoot, 'api.env'), engineeringEnv = join(sourceRoot, 'engineering.env');
    await writeFile(workerPath, JSON.stringify(source.worker), { mode: 0o600 });
    await writeFile(apiEnv, `COFORM_ENGINEERING_CONFIG='${JSON.stringify(source.configuration)}'\nCOFORM_OIDC_CONFIG='${JSON.stringify({ issuer: 'https://delivery-id.example', clientId: 'delivery-test', clientSecret: 'synthetic-only', redirectUri: `${team.origin}/api/auth/oidc/callback`, bootstrapEmail: 'delivery-owner@example.com' })}'\n`, { mode: 0o600 });
    await writeFile(engineeringEnv, `COFORM_ENGINEERING_CONFIG='${workerPath}'\n`, { mode: 0o600 });
    await mkdir(join(staged, 'roots'), { recursive: true, mode: 0o700 }); await cp(sourceRoot, join(staged, 'roots', 'source'), { recursive: true });
    let connected = true, credentialCalls = 0, contextDigest = '1'.repeat(64);
    const auth = createSubscriptionAuth({ directory: credentials });
    auth.observe = async () => ({ connection, status: connected ? 'ready' : 'disconnected', planUsageEnabled: connected, label: 'Synthetic restored registration' });
    auth.accessToken = async value => { assert.deepEqual(value.expectedConnection, connection); assert.ok(connected); credentialCalls++; return { accessToken: 'synthetic-no-account', connection, expiresAt: new Date(Date.now() + 60_000).toISOString() }; };
    const selectionFile = join(base, 'selection.json'); await writeFile(selectionFile, JSON.stringify({ version: 1, ownerId: team.owner.id, scope: team.scope, agentIds: [team.agent.agent.id] }), { mode: 0o600 });
    await prepareSubscriptionWorker({ auth, directory: credentials, connectionId: connection.id, selectionFile, model, purposes: ['engineering'], output: prepared }, async () => [{ id: model, label: 'Synthetic model' }]);
    // Only the recovery prelude/archive/lifecycle proof and account are injected.
    // Membership, identity, channel and complete source snapshot are read from
    // actual fresh OIDC PostgreSQL on every authority boundary, never renamed seeds.
    const inspectContext = async (): Promise<SubscriptionRecoveryContext> => {
      const snapshot = await captureActivationSnapshot(database!, options().limits);
      return { contextDigest, sourceSnapshot: snapshot, planDigest: '2'.repeat(64), plan: { sourceSnapshotDigest: activationDigest(snapshot),
        request: { archive: join(base, 'archive'), staged, directory: join(base, 'prelude'), targetCredentialDirectory: credentials, sourceApplicationDirectory: join(base, 'application'), sourceWebDistDirectory: join(base, 'web') },
        sourceConfiguration: { installationId: source.worker.installationId, mounts: [], roots: [{ id: 'source', path: sourceRoot }], configuration: { environment: [apiEnv, engineeringEnv], engineering: [workerPath] }, lifecycle: { binding: { controlDirectory: join(base, 'control') } } },
        pristine: { inventoryDigest: '3'.repeat(64) }, metadata: { source: { directory: join(base, 'old-credentials') } },
      } } as unknown as SubscriptionRecoveryContext;
    };
    const dependencies = { inspectContext, auth };
    const request = SubscriptionRecoveryEngineeringRequestSchema.parse({ version: 1, recovery: { directory: join(base, 'prelude'), acceptedPlanDigest: '2'.repeat(64) }, scope: team.scope, ownerId: team.owner.id, agentId: team.agent.agent.id,
      repositoryId: source.configuration.repositories[0]!.id, previousRuntimeId: source.configuration.runtimes[0]!.id, runtimeId: `recovered-runtime-${randomUUID()}`, environmentFiles: { api: [apiEnv], engineering: [engineeringEnv] }, preparedSubscriptionDirectory: prepared,
      conformanceAllowance: { attempts: 1, deadlineSeconds: 60, acknowledgement: 'consume-selected-chatgpt-plan-allowance' } });
    const directory = join(base, 'review'), plan = await prepareSubscriptionRecoveryEngineering({ request, directory, ...options() }, dependencies);
    assert.equal(plan.authorityObservation, 'injected-recovery'); assert.equal(credentialCalls, 0); assert.deepEqual(plan.provider.connection, connection);
    await t.test('current owner identity, agent revision, shared channel, context, prepared account and exact repository configuration are rechecked', async () => {
      await assert.rejects(readSubscriptionRecoveryAuthority({ ...request, ownerId: 'unknown-owner' }, options(), dependencies));
      await assert.rejects(readSubscriptionRecoveryAuthority({ ...request, scope: { ...request.scope, clientId: 'wrong-client' } }, options(), dependencies));
      await putEntity(database!, 'membership', { ...team.agent.membership, revision: team.agent.membership.revision + 1 }); await assert.rejects(recheckSubscriptionRecoveryEngineeringPlan(plan, options(), dependencies)); await putEntity(database!, 'membership', team.agent.membership);
      const identities = await database!.query<{ issuer: string; subject: string; actor_id: string; email: string; created_at: string }>('SELECT issuer,subject,actor_id,email,created_at::text FROM identities');
      await database!.query('DELETE FROM identities WHERE actor_id=$1', [team.owner.id]); await assert.rejects(readSubscriptionRecoveryAuthority(request, options(), dependencies));
      const id = identities[0]!; await database!.query('INSERT INTO identities(issuer,subject,actor_id,email,created_at) VALUES($1,$2,$3,$4,$5)', [id.issuer,id.subject,id.actor_id,id.email,id.created_at]);
      const channel = (await listEntities<{ id: string; memberIds: string[] }>(database!, 'channel'))[0]!;
      await putEntity(database!, 'channel', { ...channel, memberIds: channel.memberIds.filter(value => value !== team.agent.agent.id) }); await assert.rejects(readSubscriptionRecoveryAuthority(request, options(), dependencies)); await putEntity(database!, 'channel', channel);
      connected = false; await assert.rejects(recheckSubscriptionRecoveryEngineeringPlan(plan, options(), dependencies)); connected = true;
      contextDigest = '4'.repeat(64); await assert.rejects(recheckSubscriptionRecoveryEngineeringPlan(plan, options(), dependencies)); contextDigest = '1'.repeat(64);
      const bytes = await readFile(workerPath); await writeFile(workerPath, JSON.stringify({ ...source.worker, providers: source.worker.providers!.map(value => ({ ...value, provider: { ...value.provider, model: 'changed-model' } })) }));
      await assert.rejects(recheckSubscriptionRecoveryEngineeringPlan(plan, options(), dependencies)); await writeFile(workerPath, bytes);
    });
    // Mutating and restoring test rows changes retained SQL timestamps/receipts.
    // Start a new exact immutable plan after refusal testing, never weaken its hash.
    const measuredDirectory = join(base, 'measured'), measured = await prepareSubscriptionRecoveryEngineering({ request, directory: measuredDirectory, ...options() }, dependencies);
    const proof = await verifySubscriptionRecoveryEngineeringProtocol(measuredDirectory); assert.equal(proof.accountCalls, 0); assert.ok(proof.passedTests > 150);
    t.diagnostic(JSON.stringify({ evidence: 'recovered-subscription-source-bound-protocol', sourceFingerprint: proof.sourceFingerprint, passedTests: proof.passedTests, suites: proof.suites.length, accountCalls: 0 }));
    const another = async (name: string) => {
      const directory = join(base, name), plan = await prepareSubscriptionRecoveryEngineering({ request, directory, ...options() }, dependencies);
      await copyFile(join(measuredDirectory, 'protocol-tests.json'), join(directory, 'protocol-tests.json'));
      const { digest: _old, ...body } = proof, rebound = { ...body, planDigest: plan.digest }; await writeFile(join(directory, 'protocol.json'), JSON.stringify({ ...rebound, digest: digest(rebound) }), { mode: 0o600 }); return { directory, plan };
    };
    const probe = (entry: { directory: string; plan: SubscriptionRecoveryEngineeringPlan }, remote: ReturnType<typeof transport>) => ({ directory: entry.directory, acceptedPlanDigest: entry.plan.digest, allowSubscriptionUsage: true, ...options(), ...dependencies, fetch: remote.fetch });
    await t.test('intent loss, interrupted stream, lost final report and unavailable catalog never redispatch', async () => {
      const initial = { directory: measuredDirectory, plan: measured }, before = transport();
      await assert.rejects(runInjectedSubscriptionRecoveryEngineeringProbe({ ...probe(initial, before), afterIntent: async () => { throw new Error('injected-before-dispatch'); } }), /injected-before-dispatch/);
      await assert.rejects(runInjectedSubscriptionRecoveryEngineeringProbe(probe(initial, before))); assert.deepEqual(before.counts(), { requests: 0, catalogs: 0 });
      for (const mode of ['partial', 'unavailable'] as const) { const entry = await another(mode), remote = transport(mode);
        await assert.rejects(runInjectedSubscriptionRecoveryEngineeringProbe(probe(entry, remote)), mode === 'partial' ? /STREAM_INTERRUPTED/ : /MODEL_UNAVAILABLE/);
        await assert.rejects(runInjectedSubscriptionRecoveryEngineeringProbe(probe(entry, remote))); assert.deepEqual(remote.counts(), { catalogs: 1, requests: mode === 'partial' ? 1 : 0 });
        if (mode === 'partial') assert.equal(JSON.parse(await readFile(join(entry.directory, 'OBSERVATION-1-unknown.json'), 'utf8')).responseId, 'resp_interrupted');
      }
      const lost = await another('lost-result'), remote = transport(); await assert.rejects(runInjectedSubscriptionRecoveryEngineeringProbe({ ...probe(lost, remote), afterDispatch: async () => { throw new Error('injected-after-dispatch'); } }), /injected-after-dispatch/);
      await assert.rejects(runInjectedSubscriptionRecoveryEngineeringProbe(probe(lost, remote))); assert.equal(remote.counts().requests, 3); await assert.rejects(readFile(join(lost.directory, 'account-report.json')));
    });
    await t.test('completed synthetic recovery probe retains exact unknown-priced usage but cannot publish or authorize recovery', async () => {
      const entry = await another('completed'), remote = transport(), report = await runInjectedSubscriptionRecoveryEngineeringProbe(probe(entry, remote));
      assert.equal(report.kind, 'injected-subscription-protocol-only'); assert.equal(report.costMinor, null); assert.equal(report.planAllowance, 'unreported'); assert.equal(report.inputTokens, 36); assert.equal(report.outputTokens, 24);
      assert.deepEqual(remote.counts(), { requests: 3, catalogs: 1 }); assert.deepEqual(report.connection, connection);
      await assert.rejects(publishSubscriptionRecoveryEngineering({ directory: entry.directory, acceptedPlanDigest: entry.plan.digest, acceptedAccountDigest: report.digest, ...options() }), /actual recovered-account/);
      const output = assembleSubscriptionRecoveryEngineeringCertificate(entry.plan, report, { digest: report.protocolDigest });
      assert.equal(output.configuration.runtimes[0]!.enabled, false); assert.equal(output.configuration.runtimes.at(-1)!.id, request.runtimeId); assert.deepEqual(output.configuration.conformance.slice(0, 2), source.configuration.conformance);
      assert.equal(output.certificate.sourceSnapshotDigest, activationDigest(await captureActivationSnapshot(database!, options().limits)));
    });
    await t.test('fresh account loss during a completed response prevents broker work and cannot be retried after reauthorization', async () => {
      const entry = await another('revoked-during-response'), remote = transport();
      const fetch: typeof globalThis.fetch = async (url, init) => { const response = await remote.fetch(url, init); if (String(url).endsWith('/responses')) connected = false; return response; };
      await assert.rejects(runInjectedSubscriptionRecoveryEngineeringProbe({ ...probe(entry, remote), fetch }));
      connected = true; await assert.rejects(runInjectedSubscriptionRecoveryEngineeringProbe(probe(entry, remote)));
      assert.deepEqual(remote.counts(), { catalogs: 1, requests: 1 }); await assert.rejects(readFile(join(entry.directory, 'account-report.json')));
    });
    for (const kind of ['work', 'engineering-job', 'budget-reservation', 'subscription-consent']) assert.equal((await listEntities(database, kind)).length, 0);
    assert.deepEqual(JSON.parse(await readFile(workerPath, 'utf8')), source.worker);
  } finally {
    const errors: unknown[] = [];
    try { await database?.close(); } catch (error) { errors.push(error); }
    if (oid) { try { assert.equal((await admin<{ oid: string }[]>`SELECT oid::text FROM pg_database WHERE datname=${databaseName}`)[0]?.oid, oid); await admin.unsafe(`DROP DATABASE "${databaseName}"`); assert.equal((await admin`SELECT oid FROM pg_database WHERE datname=${databaseName}`).length, 0); } catch (error) { errors.push(error); } }
    try { await admin.end(); } catch (error) { errors.push(error); }
    try { await rm(base, { recursive: true, force: true }); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Owned recovered engineering test cleanup failed');
  }
});
