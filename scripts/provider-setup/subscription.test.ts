import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify, parseEnv } from 'node:util';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase, listEntities, putEntity, type Database } from '../../packages/persistence/src/index.js';
import { EngineeringConfigurationSchema, SubscriptionExecutionBindingSchema, engineeringSpecPayload } from '../../packages/contracts/src/index.js';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { engineeringFixture } from '../../packages/domain/src/engineering-fixture.js';
import { assertEngineeringEligibility, engineeringDigest } from '../../packages/domain/src/engineering.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { createApp } from '../../apps/api/src/app.js';
import { prepareSubscriptionWorker } from '../subscription-setup/prepare.js';
import { freshDeliveryTeam } from '../delivery-setup/fixture.js';
import { inventoryFixture } from '../recovery/inventory-fixture.js';
import { writeComposeInventory } from '../recovery/inventory.js';
import { currentAuthority, digest, hash } from './plan.js';
import { initialProbeText, finalProbeText } from './probe.js';
import { prepareSubscriptionEngineering, readSubscriptionPlan, recheckSubscriptionPlan, SubscriptionEngineeringRequestSchema, type SubscriptionEngineeringPlan } from './subscription-plan.js';
import { runInjectedSubscriptionProbe, runSubscriptionAccountProbe, SubscriptionAccountReportSchema } from './subscription-probe.js';
import { readSubscriptionProtocol, verifySubscriptionProtocol } from './subscription-protocol.js';
import { assembleSubscriptionPublication, publishSubscriptionEngineering } from './subscription-publish.js';

const run = promisify(execFile);
function syntheticTransport(model: string, mode: 'complete' | 'interrupted' = 'complete') {
  let requests = 0, catalogs = 0;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    assert.equal(init?.redirect, 'manual'); assert.equal(new Headers(init.headers).get('authorization'), 'Bearer synthetic-no-account');
    if (String(url) === 'https://api.openai.com/v1/models') { catalogs++; return Response.json({ models: [{ slug: model, display_name: 'Synthetic model', visibility: 'list' }] }); }
    assert.equal(String(url), 'https://api.openai.com/v1/responses'); assert.equal(init.method, 'POST');
    const body = JSON.parse(String(init.body)); assert.equal(body.stream, true); assert.equal(body.store, false); assert.equal(body.max_output_tokens, undefined); assert.equal(body.model, model);
    const sequence = ++requests;
    if (mode === 'interrupted') return new Response(`data: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_interrupted', model } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    const output = sequence === 1 ? [{ type: 'function_call', namespace: 'coform', name: 'readFiles', call_id: 'read', arguments: JSON.stringify({ paths: ['conformance.txt'] }) }]
      : sequence === 2 ? [{ type: 'function_call', namespace: 'coform', name: 'applyChanges', call_id: 'edit', arguments: JSON.stringify({ edits: [{ path: 'conformance.txt', expectedDigest: hash(initialProbeText), content: finalProbeText }] }) }]
        : [{ type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'Synthetic capability task completed; no delivery acceptance.' }] }];
    assert.ok(sequence <= 3);
    return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { id: `resp_synthetic_${sequence}`, model, status: 'completed', output, usage: { input_tokens: 12, output_tokens: 8 } } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { fetch, counts: () => ({ requests, catalogs }) };
}

test('subscription probe opt-in precedes all file, credential and network access; paid authority cannot substitute', async () => {
  await assert.rejects(runSubscriptionAccountProbe({ directory: '/does-not-exist', cookie: '', acceptedPlanDigest: '', allowSubscriptionUsage: false }), /explicit|Explicit/);
  for (const args of [[], ['--allow-paid-provider-conformance']]) {
    const command = await run('node', ['--import', 'tsx', 'scripts/provider-setup/cli.ts', 'subscription-account', '--directory', '/does-not-exist', ...args], { env: { PATH: process.env['PATH'] } }).then(() => undefined, error => error as { code: number; stdout: string; stderr: string });
    assert.equal(command?.code, 1); assert.equal(command.stdout, ''); assert.match(command.stderr, /^SUBSCRIPTION_SETUP_REFUSED:/);
  }
});

test('pure synthetic subscription publication reaches real configuration/domain/API validation without certifying an account', async () => {
  const f = await engineeringFixture(new Date().toISOString()), operationId = randomUUID();
  const connection = { id: 'synthetic-connection', ownerId: f.spec.work.accountableOwner.id, revision: 2, digest: 'a'.repeat(64) };
  const request = SubscriptionEngineeringRequestSchema.parse({ version: 1, apiOrigin: 'https://subscription-assembly.example', scope: f.spec.scope, ownerId: connection.ownerId, agentId: f.spec.work.assignee.id, recoveryInventoryFile: '/private/recovery.json',
    repository: { id: f.repository.id, name: 'Synthetic repository', baseCommit: f.repository.baseCommit, pathPolicy: f.repository.pathPolicy, rootPath: '/private/repository', ref: 'refs/heads/main', effectLockPath: '/private/effect.lock' }, runtimeId: f.runtime.id,
    provider: { provider: 'openai', authentication: 'chatgpt-plan', model: 'synthetic-plan-model', connection, maxSteps: 4, maxResponseBytes: 100_000 },
    preparedSubscriptionDirectory: '/private/prepared', worker: { installationId: randomUUID(), dataRoot: '/private/worker', candidateJournalRoot: '/private/journal', committer: { committerName: 'Operator', committerEmail: 'operator@example.invalid' } },
    conformanceAllowance: { attempts: 1, deadlineSeconds: 60, acknowledgement: 'consume-selected-chatgpt-plan-allowance' } });
  const plan = { operationId, request, digest: 'b'.repeat(64), prepared: { configurationDigest: 'c'.repeat(64), manifestDigest: 'd'.repeat(64), credentialDirectory: '/private/credentials' },
    installation: { configurationDigest: 'e'.repeat(64), inspectionDigest: 'f'.repeat(64), binding: { version: 1 as const, installationId: request.worker.installationId, generationId: randomUUID(), controlDirectory: '/private/control', controlIdentity: '1:2', pollMs: 250, shutdownTimeoutMs: 5000 }, bindingFile: '/private/control/binding.json', apiContainerId: '1'.repeat(64), hostApiUrl: 'http://127.0.0.1:33001', observation: 'injected-containers' as const } };
  const providerResponseIds = ['resp_synthetic_1', 'resp_synthetic_2', 'resp_synthetic_3'];
  const body = { version: 1, kind: 'injected-subscription-protocol-only', planDigest: plan.digest, protocolDigest: '2'.repeat(64), sourceFingerprint: '3'.repeat(64), localProbeId: `subscription-probe-${operationId}`, observedAt: f.now, status: 'passed', connection,
    requests: 3, providerResponseIds, responseIdsDigest: digest(providerResponseIds), steps: 3, inputTokens: 36, outputTokens: 24, costMinor: null, planAllowance: 'unreported', sourceDigest: hash(finalProbeText), observations: ['exact-memory-read-edit', 'namespaced-broker-tools-only', 'completed-stream-required', 'subscription-price-unmeasured'] };
  const account = SubscriptionAccountReportSchema.parse({ ...body, digest: digest(body) });
  const assembled = assembleSubscriptionPublication({ plan, account, protocol: { digest: account.protocolDigest }, outputDirectory: '/private/published', token: '4'.repeat(64) });
  const configuration = EngineeringConfigurationSchema.parse(JSON.parse(assembled.files['api.json']!));
  const worker = EngineeringWorkerConfigSchema.parse(JSON.parse(assembled.files['worker.json']!));
  assert.deepEqual(worker.providers?.[0]?.provider, request.provider); assert.equal(assembled.publication.costMinor, null); assert.equal(assembled.publication.installed, false); assert.equal(assembled.publication.businessAcceptance, 'none');
  assert.equal(JSON.parse(assembled.files['account-report.json']!).kind, 'injected-subscription-protocol-only');
  for (const name of ['api.env', 'worker.env']) {
    const environment = parseEnv(assembled.files[name]!); assert.equal(environment['COFORM_ENGINEERING_OPENAI_API_KEY'], undefined); assert.equal(environment['COFORM_SUBSCRIPTION_DATA_DIR'], undefined);
    assert.equal(environment['COFORM_ENGINEERING_SERVICE_TOKEN'], '4'.repeat(64));
  }
  assert.equal(parseEnv(assembled.files['worker.env']!).COFORM_INSTALLATION_BINDING, plan.installation.bindingFile);
  const runtime = configuration.runtimes[0]!, conformance = configuration.conformance[0]!;
  f.runtime = runtime; f.conformance = conformance.record; f.conformanceEvidence = conformance.evidence;
  f.spec.requiredCapabilities = runtime.capabilities; f.spec.digest = await engineeringDigest(engineeringSpecPayload(f.spec));
  f.reservation.subscription = SubscriptionExecutionBindingSchema.parse({ version: 1, provider: 'openai', authentication: 'chatgpt-plan', connection, consentId: 'synthetic-consent', consentRevision: 1, consentDigest: '5'.repeat(64), scope: f.spec.scope, agentId: f.spec.work.assignee.id, purpose: 'engineering', model: request.provider.model, limits: { runtimeSeconds: 60, attempts: 1, concurrency: 1 }, expiresAt: new Date(Date.now() + 60_000).toISOString() });
  await assertEngineeringEligibility(f);
  await assert.rejects(assertEngineeringEligibility({ ...f, acceptedRequirements: [] }));
  await assert.rejects(assertEngineeringEligibility({ ...f, conformance: { ...f.conformance, provider: { ...request.provider, connection: { ...connection, revision: 3 } } } }));
  const database = await createDatabase();
  try { const app = await createApp({ database, seedSample: false, sessionTokens: {}, engineering: configuration, engineeringServiceToken: '4'.repeat(64), webOrigin: request.apiOrigin });
    assert.equal((await app.request('/api/internal/engineering/jobs', { headers: { Authorization: `Bearer ${'4'.repeat(64)}` } })).status, 200);
    assert.equal((await listEntities(database, 'work')).length, 0); assert.equal((await listEntities(database, 'budget-reservation')).length, 0);
  } finally { await database.close(); }
});

test('fresh signed-OIDC PostgreSQL subscription setup binds exact authority and fences interrupted/injected conformance', { timeout: 300_000, skip: !process.env['COFORM_SUBSCRIPTION_SETUP_TEST_DATABASE_URL'] }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-engineering-')), schema = `subscription_setup_${randomUUID().replaceAll('-', '')}`;
  let database: Database | undefined; const inventory = await inventoryFixture();
  try {
    database = await createDatabase({ url: process.env['COFORM_SUBSCRIPTION_SETUP_TEST_DATABASE_URL']!, schema });
    const team = await freshDeliveryTeam(database);
    inventory.environments['api']!['WEB_ORIGIN'] = team.origin;
    inventory.selection.sourceCheckoutDirectory = process.cwd(); inventory.selection.sourceRevision = (await run('git', ['rev-parse', 'HEAD'])).stdout.trim();
    await writeComposeInventory(inventory.selection, 'generate', inventory.dependencies);
    const connection = { id: 'synthetic-owner-plan', ownerId: team.owner.id, revision: 1, digest: hash('synthetic-account-ref') };
    let connected = true, credentialCalls = 0;
    const auth = createSubscriptionAuth({ directory: join(base, 'credentials') });
    auth.observe = async () => ({ connection, status: connected ? 'ready' : 'disconnected', planUsageEnabled: connected, label: 'Synthetic connection' });
    auth.accessToken = async value => { assert.deepEqual(value.expectedConnection, connection); assert.ok(connected); credentialCalls++; return { accessToken: 'synthetic-no-account', connection, expiresAt: new Date(Date.now() + 60_000).toISOString() }; };
    const selectionFile = join(base, 'selection.json'), prepared = join(base, 'prepared');
    await writeFile(selectionFile, JSON.stringify({ version: 1, ownerId: team.owner.id, scope: team.scope, agentIds: [team.agent.agent.id] }), { mode: 0o600 });
    const model = 'synthetic-plan-model';
    await prepareSubscriptionWorker({ auth, directory: join(base, 'credentials'), connectionId: connection.id, selectionFile, model, purposes: ['engineering'], output: prepared }, async () => [{ id: model, label: 'Synthetic model' }]);
    const repository = join(base, 'repository'); await mkdir(repository, { mode: 0o700 });
    const git = async (...args: string[]) => (await run('git', ['-C', repository, ...args], { env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Synthetic operator', GIT_AUTHOR_EMAIL: 'operator@example.invalid', GIT_COMMITTER_NAME: 'Synthetic operator', GIT_COMMITTER_EMAIL: 'operator@example.invalid' } })).stdout.trim();
    await git('init', '--initial-branch=main'); await writeFile(join(repository, 'app.txt'), 'Initial source\n'); await git('add', 'app.txt'); await git('commit', '-m', 'Initial source');
    const request = SubscriptionEngineeringRequestSchema.parse({ version: 1, apiOrigin: team.origin, scope: team.scope, ownerId: team.owner.id, agentId: team.agent.agent.id, recoveryInventoryFile: join(inventory.selection.directory, 'recovery.json'),
      repository: { id: `repository-${randomUUID()}`, name: 'Fresh repository', rootPath: repository, ref: 'refs/heads/main', baseCommit: await git('rev-parse', 'HEAD'), effectLockPath: join(base, 'effect.lock'), pathPolicy: { version: 'files@1', allowedPaths: ['app.txt'], protectedPaths: [] } },
      runtimeId: `runtime-${randomUUID()}`, provider: { provider: 'openai', authentication: 'chatgpt-plan', model, connection, maxSteps: 4, maxResponseBytes: 100_000 }, preparedSubscriptionDirectory: prepared,
      worker: { installationId: inventory.lifecycle.binding.installationId, dataRoot: join(base, 'worker'), candidateJournalRoot: join(base, 'journal'), committer: { committerName: 'Operator', committerEmail: 'operator@example.invalid' } },
      conformanceAllowance: { attempts: 1, deadlineSeconds: 60, acknowledgement: 'consume-selected-chatgpt-plan-allowance' } });
    const dependencies = { auth, transport: team.transport, inventoryDependencies: inventory.dependencies };
    const directory = join(base, 'review'); const plan = await prepareSubscriptionEngineering({ request, directory, cookie: team.cookie, ...dependencies });
    const pending = JSON.parse(await readFile(join(directory, 'pending-api.json'), 'utf8')); assert.equal(pending.runtimes[0].enabled, false); assert.deepEqual(pending.conformance, []);
    assert.equal(credentialCalls, 0); assert.equal((await listEntities(database, 'subscription-consent')).length, 0);
    await t.test('exact current owner, scoped agent, prepared model, connection and installation are rechecked', async () => {
      await assert.rejects(currentAuthority({ ...request, ownerId: 'another-owner' }, team.cookie, team.transport));
      await assert.rejects(currentAuthority({ ...request, scope: { ...team.scope, clientId: 'wrong-client' } }, team.cookie, team.transport));
      await assert.rejects(prepareSubscriptionEngineering({ request: { ...request, provider: { ...request.provider, model: 'undeclared-model' } }, directory: join(base, 'bad-model'), cookie: team.cookie, ...dependencies }));
      connected = false; await assert.rejects(recheckSubscriptionPlan(plan, team.cookie, dependencies)); connected = true;
      await putEntity(database!, 'membership', { ...team.agent.membership, revision: team.agent.membership.revision + 1 });
      await assert.rejects(recheckSubscriptionPlan(plan, team.cookie, dependencies), /authority changed/); await putEntity(database!, 'membership', team.agent.membership);
      inventory.environments['api']!['COFORM_ENGINEERING_CONFIG'] = '{}'; await assert.rejects(recheckSubscriptionPlan(plan, team.cookie, dependencies)); delete inventory.environments['api']!['COFORM_ENGINEERING_CONFIG'];
    });
    const proof = await verifySubscriptionProtocol(directory); assert.equal(proof.accountCalls, 0); assert.ok(proof.passedTests > 150); assert.equal((await readSubscriptionProtocol(directory)).digest, proof.digest);
    t.diagnostic(JSON.stringify({ evidence: 'subscription-source-bound-protocol', passedTests: proof.passedTests, suites: proof.suites.length, sourceFingerprint: proof.sourceFingerprint, accountCalls: 0 }));
    const another = async (name: string) => {
      const directory = join(base, name), plan = await prepareSubscriptionEngineering({ request, directory, cookie: team.cookie, ...dependencies });
      await copyFile(join(base, 'review', 'protocol-tests.json'), join(directory, 'protocol-tests.json'));
      const { digest: _old, ...body } = proof; const rebound = { ...body, planDigest: plan.digest };
      await writeFile(join(directory, 'protocol.json'), JSON.stringify({ ...rebound, digest: digest(rebound) }), { mode: 0o600 }); return { directory, plan };
    };
    const probeInput = (entry: { directory: string; plan: SubscriptionEngineeringPlan }, fetch: typeof globalThis.fetch) => ({ directory: entry.directory, cookie: team.cookie, acceptedPlanDigest: entry.plan.digest, allowSubscriptionUsage: true, fetch, ...dependencies });
    await t.test('current unavailable catalog model prevents inference and consumes the nonreplay probe identity', async () => {
      const entry = await another('unavailable-model'); let catalogs = 0, requests = 0;
      const fetch: typeof globalThis.fetch = async (url, init) => {
        assert.equal(init?.redirect, 'manual');
        if (String(url) === 'https://api.openai.com/v1/models') { catalogs++; return Response.json({ models: [] }); }
        requests++; throw new Error('No inference is allowed for an unavailable model');
      };
      await assert.rejects(runInjectedSubscriptionProbe(probeInput(entry, fetch)), /MODEL_UNAVAILABLE/);
      await assert.rejects(runInjectedSubscriptionProbe(probeInput(entry, fetch)));
      assert.equal(catalogs, 1); assert.equal(requests, 0);
    });
    await t.test('intent-before-dispatch, partial stream and lost-result attempts never replay or publish', async () => {
      const before = syntheticTransport(model), entry = { directory, plan };
      await assert.rejects(runInjectedSubscriptionProbe({ ...probeInput(entry, before.fetch), afterIntent: async () => { throw new Error('injected-before-dispatch'); } }), /injected-before-dispatch/);
      await assert.rejects(runInjectedSubscriptionProbe(probeInput(entry, before.fetch))); assert.deepEqual(before.counts(), { catalogs: 0, requests: 0 });
      const partial = await another('partial'), stream = syntheticTransport(model, 'interrupted');
      await assert.rejects(runInjectedSubscriptionProbe(probeInput(partial, stream.fetch)), /STREAM_INTERRUPTED/);
      assert.equal(JSON.parse(await readFile(join(partial.directory, 'OBSERVATION-1-unknown.json'), 'utf8')).responseId, 'resp_interrupted');
      await assert.rejects(runInjectedSubscriptionProbe(probeInput(partial, stream.fetch))); assert.equal(stream.counts().requests, 1);
      const lost = await another('lost-result'), completed = syntheticTransport(model);
      await assert.rejects(runInjectedSubscriptionProbe({ ...probeInput(lost, completed.fetch), afterDispatch: async () => { throw new Error('injected-after-dispatch'); } }), /injected-after-dispatch/);
      await assert.rejects(runInjectedSubscriptionProbe(probeInput(lost, completed.fetch))); assert.equal(completed.counts().requests, 3);
      for (const pending of [entry, partial, lost]) await assert.rejects(publishSubscriptionEngineering({ directory: pending.directory, outputDirectory: join(base, `forbidden-${randomUUID()}`), cookie: team.cookie, acceptedPlanDigest: pending.plan.digest, acceptedAccountDigest: 'a'.repeat(64) }));
    });
    await t.test('injected successful SSE retains exact requests and unknown money but cannot publish live conformance', async () => {
      const entry = await another('complete'), remote = syntheticTransport(model);
      const report = await runInjectedSubscriptionProbe(probeInput(entry, remote.fetch));
      assert.equal(report.kind, 'injected-subscription-protocol-only'); assert.equal(report.requests, 3); assert.equal(report.inputTokens, 36); assert.equal(report.outputTokens, 24); assert.equal(report.costMinor, null); assert.equal(report.planAllowance, 'unreported');
      assert.deepEqual(report.connection, connection); assert.deepEqual(remote.counts(), { catalogs: 1, requests: 3 });
      const publication = () => publishSubscriptionEngineering({ directory: entry.directory, outputDirectory: join(base, 'forbidden'), cookie: team.cookie, acceptedPlanDigest: entry.plan.digest, acceptedAccountDigest: report.digest });
      await assert.rejects(publication, /actual subscription account/);
      const original = await readFile(join(entry.directory, 'plan.json'));
      const { digest: _old, ...body } = entry.plan;
      for (const changed of [{ ...body, sourceFingerprint: 'f'.repeat(64) }, { ...body, request: { ...request, provider: { ...request.provider, connection: { ...connection, revision: 2 } } } }]) {
        await writeFile(join(entry.directory, 'plan.json'), JSON.stringify({ ...changed, digest: digest(changed) })); await assert.rejects(publication);
      }
      await writeFile(join(entry.directory, 'plan.json'), original); assert.equal((await readSubscriptionPlan(entry.directory)).digest, entry.plan.digest);
    });
    assert.equal(await git('rev-parse', 'HEAD'), request.repository.baseCommit); assert.equal(await readFile(join(repository, 'app.txt'), 'utf8'), 'Initial source\n');
    for (const kind of ['work', 'run', 'budget-reservation', 'subscription-consent']) assert.equal((await listEntities(database, kind)).length, 0);
  } finally {
    if (database) { await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); }
    await inventory.cleanup(); await rm(base, { recursive: true, force: true });
  }
});
