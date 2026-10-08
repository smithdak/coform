import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import { EngineeringConfigurationSchema, type ArtifactVersion, type BudgetReservation, type EngineeringJob, type SharedDocument, type SubscriptionConsent, type WorkItem } from '../../packages/contracts/src/index.js';
import { createDatabase, getEntity, listEntities, type Database } from '../../packages/persistence/src/index.js';
import { engineeringFixture } from '../../packages/domain/src/engineering-fixture.js';
import { providerEngineeringCapabilities } from '../../packages/runtime-engineering/src/provider.js';
import { createSubscriptionRuntimes, type SubscriptionResponseObservation } from '../../packages/runtime-subscription/src/index.js';
import { assertSubscriptionWorkerBinding, type SubscriptionWorker, type SubscriptionWorkerConfiguration } from '../../packages/subscription-worker/src/index.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { createEngineeringApi } from '../../apps/engineering-worker/src/api.js';
import { createEngineeringWorker } from '../../apps/engineering-worker/src/worker.js';
import { selectAcceptedRequirement } from '../../apps/api/tests/fixtures/requirements.js';
import { freshDeliveryTeam } from '../delivery-setup/fixture.js';
import { syntheticSubscriptionAuth } from './subscription-fixture-auth.js';
import { prepareSubscriptionEngineeringDelivery } from './subscription-engineering-delivery.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const run = promisify(execFile), hash = (body: string) => createHash('sha256').update(body).digest('hex');

async function sourceSnapshot() {
  const paths = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json', 'scripts/tsconfig.release.json', 'scripts/delivery-setup/fixture.ts', 'apps/api/tests/fixtures/requirements.ts',
    'scripts/verification/subscription-engineering-delivery.ts', 'scripts/verification/subscription-fixture-auth.ts', 'scripts/verification/subscription-engineering-engagement.ts', 'scripts/verification/subscription-engineering-engagement.test.ts'];
  async function walk(path: string) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const selected = join(path, entry.name); assert.equal(entry.isSymbolicLink(), false);
      if (entry.isDirectory()) await walk(selected); else { assert.ok(entry.isFile()); paths.push(selected); }
    }
  }
  for (const app of ['api', 'engineering-worker', 'delivery-worker']) { await walk(`apps/${app}/src`); paths.push(`apps/${app}/package.json`); }
  for (const entry of await readdir('packages', { withFileTypes: true })) {
    assert.ok(entry.isDirectory()); await walk(join('packages', entry.name, 'src')); paths.push(join('packages', entry.name, 'package.json'));
  }
  await walk('examples/issue-tracker');
  const files = await Promise.all(paths.sort().map(async path => ({ path, sha256: createHash('sha256').update(await readFile(path)).digest('hex') })));
  return { digest: hash(JSON.stringify(files)), files };
}

/** Actual fresh-team API, protected broker and Git; account/OIDC transports and
 * account capability registration are explicitly synthetic. No Docker or live
 * provider request is allowed by this fixture's inference transport. */
export async function verifySubscriptionEngineeringEngagement(databaseUrl: string, options: { delivery?: boolean } = {}): Promise<Record<string, unknown>> {
  assert.equal(new URL(databaseUrl).hostname, '127.0.0.1', 'Use the explicit disposable loopback PostgreSQL database');
  const sources = await sourceSnapshot();
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-engagement-'));
  const schema = `subscription_engagement_${randomUUID().replaceAll('-', '')}`;
  const admin = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  let oid: string | undefined, database: Database | undefined, server: ReturnType<typeof serve> | undefined;
  let delivery: Awaited<ReturnType<typeof prepareSubscriptionEngineeringDelivery>> | undefined;
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(new Error('Synthetic engagement exceeded its three-minute bound')), 180_000);
  const requests: Array<{ path: string; method: string; status: number }> = [];
  const supervisorRequests: Array<{ path: string; method: string; status: number }> = [];
  const observations: Array<SubscriptionResponseObservation & { scenario: string }> = [];
  const dispatched: Array<{ scenario: string; jobId: string; deadlineAt: string; fencingGeneration: number; reservationId: string }> = [];
  let modelRequests = 0, catalogs = 0, paidFallbackCalls = 0;
  let report: Record<string, unknown> | undefined;
  const startedAt = performance.now();
  try {
    await admin.unsafe(`CREATE SCHEMA "${schema}"`);
    oid = (await admin<{ oid: string }[]>`SELECT oid::text FROM pg_namespace WHERE nspname=${schema}`)[0]!.oid;
    database = await createDatabase({ url: databaseUrl, schema });
    const team = await freshDeliveryTeam(database), scope = team.scope, owner = { id: team.owner.id, kind: 'human' as const };
    const selected = { ownerId: team.owner.id, connectionId: 'synthetic-owner-chatgpt' };
    const auth = syntheticSubscriptionAuth(join(base, 'credentials'), selected), connected = await auth.connect();
    const provider = { provider: 'openai' as const, authentication: 'chatgpt-plan' as const, connection: connected.connection, model: 'synthetic-engineering-model', maxSteps: 4, maxResponseBytes: 100_000 };
    const repositoryPath = join(base, 'repository'); await cp(resolve('examples/issue-tracker'), repositoryPath, { recursive: true });
    const usefulScript = await readFile(join(repositoryPath, 'src/client.js'), 'utf8');
    const initialScript = '// Synthetic starting application awaiting its reviewed implementation.\n';
    await writeFile(join(repositoryPath, 'src/client.js'), initialScript);
    const builderDigest = hash(await readFile(join(repositoryPath, 'build.mjs'), 'utf8'));
    const git = async (...args: string[]) => (await run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', repositoryPath, ...args], {
      timeout: 10_000, env: { PATH: process.env.PATH, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'Synthetic operator', GIT_AUTHOR_EMAIL: 'operator@example.invalid', GIT_COMMITTER_NAME: 'Synthetic operator', GIT_COMMITTER_EMAIL: 'operator@example.invalid' },
    })).stdout.trim();
    await git('init', '-q', '-b', 'main'); await git('add', '.'); await git('commit', '-qm', 'Synthetic protected application baseline'); const baseCommit = await git('rev-parse', 'HEAD');
    const protocol = await engineeringFixture(new Date().toISOString());
    const repositoryId = `repository-${randomUUID()}`, runtimeId = `runtime-${randomUUID()}`;
    const pathPolicy = { version: 'subscription-engagement-files@1', allowedPaths: ['src/client.js'], protectedPaths: ['build.mjs', 'verification'] };
    const runtime = { ...protocol.runtime, id: runtimeId, scope, mode: 'provider', adapterId: 'openai-chatgpt-plan-brokered-files', adapterVersion: 'openai-chatgpt-plan-brokered-files@1', capabilities: providerEngineeringCapabilities, provider };
    // Fixture-only capability evidence. No live publication helper is bypassed
    // in an installed service, and no claim of real account certification follows.
    const evidence = protocol.conformanceEvidence.map(artifact => {
      const body = JSON.stringify({ ...JSON.parse(artifact.body), runtimeId, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', provider, executionSource: 'actual-provider-session', sessionRef: 'synthetic-protocol-no-live-account' });
      return { ...artifact, scope, body, digest: hash(body), createdBy: owner, audience: [team.owner.id, team.agent.agent.id] };
    });
    const engineering = EngineeringConfigurationSchema.parse({ repositories: [{ id: repositoryId, name: 'Disposable application', scope, revision: 1, baseCommit, pathPolicy }], runtimes: [runtime], conformance: [{
      record: { ...protocol.conformance, scope, runtimeId, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', provider, testedCapabilities: runtime.capabilities, recordedBy: owner }, evidence,
    }] });
    if (options.delivery) delivery = await prepareSubscriptionEngineeringDelivery({ base, scope, repositoryId, repositoryPath, baseCommit });
    const token = randomUUID();
    await team.configure(engineering, delivery?.configuration, delivery?.token, { engineeringServiceToken: token,
      subscriptionObserver: async ref => { assert.deepEqual(ref, provider.connection); return auth.auth.observe(selected); },
      executionLimits: { limitMinor: 0, runtimeLimitSeconds: 600, generationLimit: options.delivery ? 5 : 4, concurrencyLimit: 1 },
    });
    server = serve({ fetch: async request => {
      const response = await team.fetch(request), path = new URL(request.url).pathname;
      if (path.startsWith('/api/internal/engineering/')) supervisorRequests.push({ path, method: request.method, status: response.status });
      return response;
    }, hostname: '127.0.0.1', port: 0 });
    await new Promise<void>((done, reject) => { if (server!.listening) done(); else { server!.once('listening', done); server!.once('error', reject); } });
    const address = server.address(); assert.ok(address && typeof address !== 'string'); const origin = `http://127.0.0.1:${address.port}`;
    async function request(path: string, method = 'GET', body?: unknown, key = randomUUID()) {
      const response = await fetch(`${origin}${path}`, { method, headers: { Cookie: team.cookie, Origin: team.origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
      requests.push({ path, method, status: response.status }); return response;
    }
    async function value<T>(path: string, method: string, body: unknown, status = 201): Promise<T> {
      const response = await request(path, method, body), parsed = await response.json(); assert.equal(response.status, status, JSON.stringify(parsed)); return parsed as T;
    }
    const engagement = `/api/engagements/${scope.engagementId}`;
    await value(`${engagement}/subscription-connections`, 'POST', { connection: provider.connection, label: 'Synthetic account only', models: [{ id: provider.model, label: 'Synthetic model' }], expectedRevision: 0 });
    let consent = (await value<{ consent: SubscriptionConsent }>(`${engagement}/subscription-consents`, 'POST', { connection: provider.connection, agentId: team.agent.agent.id, purpose: 'engineering', model: provider.model, limits: { runtimeSeconds: 60, attempts: 2, concurrency: 1 }, expiresAt: new Date(Date.now() + 3600_000).toISOString(), enabled: true, expectedRevision: 0 })).consent;
    const changeConsent = async (enabled: boolean) => { consent = (await value<{ consent: SubscriptionConsent }>(`${engagement}/subscription-consents`, 'POST', { connection: consent.connection, agentId: consent.agentId, purpose: consent.purpose, model: consent.model, limits: consent.limits, expiresAt: consent.expiresAt, enabled, expectedRevision: consent.revision })).consent; };
    const document = (await value<{ document: SharedDocument }>(`${engagement}/documents`, 'POST', { title: 'Synthetic issue tracker requirement source', content: '<p>Implement issue creation, editing, completion and filtering under protected build authority. A separate verifier and human must assess the result.</p>' })).document;
    const requirements = (await value<{ artifact: ArtifactVersion }>(`/api/documents/${document.id}/accept`, 'POST', { expectedRevision: document.revision }, 200)).artifact;
    const queue = async (label: string) => {
      let work = (await value<{ workItem: WorkItem }>(`${engagement}/work-items`, 'POST', { title: label, objective: 'Implement the reviewed issue tracker source through the broker. Independent build verification and human acceptance remain pending.', executionKind: 'engineering', assigneeId: team.agent.agent.id, inputArtifactIds: [requirements.id] })).workItem;
      work = (await selectAcceptedRequirement(request, work, { sourceArtifactId: requirements.id, condition: 'The issue tracker supports issue creation, editing, completion and filtering; verify independently before acceptance.' })).workItem;
      return (await value<{ job: EngineeringJob }>(`/api/work-items/${work.id}/engineering`, 'POST', { expectedRevision: work.revision, repositoryId, repositoryRevision: 1, baseCommit, pathPolicyVersion: pathPolicy.version, runtimeId, runtimeRevision: 1, requirementsArtifactId: requirements.id })).job;
    };
    const declaration: SubscriptionWorkerConfiguration = { version: 1, connections: [{ connection: provider.connection, bindings: [{ scope, agentIds: [team.agent.agent.id], purposes: ['engineering'], models: [provider.model] }] }] };
    let scenario = 'completed';
    const subscriptionWorker: SubscriptionWorker = {
      assertBinding(binding) { assertSubscriptionWorkerBinding(declaration, binding); },
      async observe(ref) { assert.deepEqual(ref, provider.connection); return auth.auth.observe(selected); },
      runtimes(input) {
        assertSubscriptionWorkerBinding(declaration, input.binding); let step = 0; const selectedScenario = scenario;
        const transport: typeof fetch = async (url, init) => {
          assert.equal(init?.redirect, 'manual'); assert.ok(init.signal); assert.ok(new Headers(init.headers).get('authorization')?.startsWith('Bearer '));
          if (String(url) === 'https://api.openai.com/v1/models') { assert.equal(init.method, 'GET'); catalogs++; return Response.json({ models: [{ slug: provider.model, display_name: 'Synthetic model', visibility: 'list' }] }); }
          assert.equal(String(url), 'https://api.openai.com/v1/responses'); assert.equal(init.method, 'POST'); modelRequests++; step++;
          if (step === 1) {
            const jobs = await listEntities<EngineeringJob>(database!, 'engineering-job', scope.engagementId);
            const active = jobs.filter(job => job.status === 'running'); assert.equal(active.length, 1);
            const job = active[0]!; assert.ok(job.executionDeadlineAt);
            dispatched.push({ scenario: selectedScenario, jobId: job.id, deadlineAt: job.executionDeadlineAt, fencingGeneration: job.fencingGeneration, reservationId: job.budgetReservationId });
          }
          const body = JSON.parse(String(init.body)); assert.equal(body.model, provider.model); assert.equal(body.stream, true); assert.equal(body.store, false); assert.equal(body.max_output_tokens, undefined);
          if (selectedScenario === 'revoked' && step === 2) await changeConsent(false);
          const output = step === 1 ? [{ type: 'function_call', namespace: 'coform', name: 'readFiles', call_id: `${selectedScenario}-read`, arguments: JSON.stringify({ paths: ['src/client.js'] }) }]
            : step === 2 ? [{ type: 'function_call', namespace: 'coform', name: 'applyChanges', call_id: `${selectedScenario}-edit`, arguments: JSON.stringify({ edits: [{ path: 'src/client.js', expectedDigest: hash(initialScript), content: usefulScript }] }) }]
              : [{ type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'Source prepared for independent verification; no delivery acceptance.' }] }];
          assert.ok(step <= 3);
          return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { id: `resp_${selectedScenario}_${step}`, model: provider.model, status: 'completed', output, usage: { input_tokens: 11, output_tokens: 7 } } })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
        };
        return createSubscriptionRuntimes({ model: input.binding.model, expectedConnection: input.binding.connection, deadlineAt: input.deadlineAt, ...(input.maxSteps === undefined ? {} : { maxSteps: input.maxSteps }), ...(input.maxResponseBytes === undefined ? {} : { maxResponseBytes: input.maxResponseBytes }),
          authorize: input.authorize, credential: signal => auth.auth.accessToken({ expectedConnection: input.binding.connection, signal }),
          onResponse: async observation => { observations.push({ ...observation, scenario: selectedScenario }); },
        }, { fetch: transport });
      },
    };
    const config = EngineeringWorkerConfigSchema.parse({ version: 1, installationId: randomUUID(), dataRoot: join(base, 'worker'), candidateJournalRoot: join(base, 'journal'), committer: { committerName: 'Synthetic supervisor', committerEmail: 'supervisor@example.invalid' },
      repositories: [{ id: repositoryId, scope, revision: 1, rootPath: repositoryPath, ref: 'refs/heads/main', baseCommit, effectLockPath: join(base, 'effect.lock') }], fixtures: [], providers: [{ repositoryId, runtimeId, runtimeRevision: 1, adapterVersion: runtime.adapterVersion, provider }] });
    const makeWorker = (workerId: string) => createEngineeringWorker(config, createEngineeringApi({ apiUrl: origin, token, workerId }), workerId, { subscriptionWorker,
      providerRuntime: { async generate() { paidFallbackCalls++; throw new Error('API-key fallback is forbidden'); } } });
    const worker = makeWorker(`synthetic-engineering-${randomUUID()}`);
    const first = await queue('Synthetic successful subscription implementation');
    const completed = await worker.run(first, controller.signal); assert.equal(completed.status, 'verifying'); assert.ok(completed.candidateCommit && completed.candidateReceiptId);
    assert.deepEqual(completed.subscription, first.subscription); assert.equal(completed.providerUsage?.inputTokens, 33); assert.equal(completed.providerUsage?.outputTokens, 21); assert.equal(completed.providerUsage?.costMinor, null);
    assert.equal(await git('show', `${completed.candidateCommit}:src/client.js`), usefulScript.trimEnd());
    assert.equal(hash(await git('show', `${completed.candidateCommit}:build.mjs`) + '\n'), builderDigest);
    assert.equal(await git('rev-parse', 'HEAD'), baseCommit); assert.equal(await readFile(join(repositoryPath, 'src/client.js'), 'utf8'), initialScript);
    const firstReservation = (await getEntity<BudgetReservation>(database, 'budget-reservation', first.budgetReservationId))!;
    assert.deepEqual(firstReservation.subscription, first.subscription); assert.equal(firstReservation.moneyStatus, 'not-applicable'); assert.equal(firstReservation.observedMinor, null);
    assert.equal((await getEntity<WorkItem>(database, 'work', first.workItemId))!.customerAcceptance, 'pending');

    scenario = 'revoked'; const second = await queue('Synthetic interruption after subscription read');
    await assert.rejects(worker.run(second, controller.signal));
    assert.equal(modelRequests, 5); assert.equal(catalogs, 2); assert.equal(paidFallbackCalls, 0);
    let stopped = (await getEntity<EngineeringJob>(database, 'engineering-job', second.id))!;
    const originalDeadline = dispatched.find(record => record.scenario === 'revoked')!.deadlineAt;
    assert.equal(stopped.executionDeadlineAt, originalDeadline); assert.equal(stopped.candidateReceiptId, undefined); assert.equal(stopped.checkpointId, undefined);
    assert.ok(observations.some(row => row.scenario === 'revoked' && row.requestIndex === 2 && row.status === 'unknown' && row.costMinor === null));
    assert.equal(observations.some(row => row.scenario === 'revoked' && row.requestIndex === 2 && row.status === 'completed'), false);
    // Revoked execution cannot publish its own completion receipt. The owner
    // explicitly stops it; original attempted usage/deadline remain retained.
    const currentWork = (await getEntity<WorkItem>(database, 'work', second.workItemId))!;
    await value(`/api/work-items/${currentWork.id}`, 'PATCH', { expectedRevision: currentWork.revision, status: 'blocked' }, 200);
    stopped = (await getEntity<EngineeringJob>(database, 'engineering-job', second.id))!; assert.equal(stopped.status, 'blocked'); assert.equal(stopped.executionDeadlineAt, originalDeadline);
    const retained = (await getEntity<BudgetReservation>(database, 'budget-reservation', second.budgetReservationId))!;
    assert.deepEqual(retained.subscription, second.subscription); assert.equal(retained.moneyStatus, 'not-applicable'); assert.equal(retained.observedMinor, null); assert.equal(retained.deadlineAt, originalDeadline);
    await changeConsent(true);
    await assert.rejects(makeWorker(`new-worker-${randomUUID()}`).run(second, controller.signal));
    assert.equal(modelRequests, 5); assert.deepEqual(await getEntity(database, 'budget-reservation', second.budgetReservationId), retained);
    assert.equal((await listEntities(database, 'engineering-candidate')).length, 1);
    assert.equal((await listEntities(database, 'engineering-checkpoint')).length, 1);
    for (const suffix of ['dispatch', 'checkpoint', 'candidate-intent', 'candidate-dispatch', 'candidate']) {
      assert.ok(supervisorRequests.some(row => row.method === 'POST' && row.path.endsWith(`/${suffix}`) && row.status === 200), `Actual HTTP supervisor ${suffix} must succeed`);
    }
    assert.ok(supervisorRequests.some(row => row.method === 'GET' && row.path.endsWith('/authority') && row.status === 200), 'Actual HTTP current authority must reach the protected local broker');
    assert.ok(supervisorRequests.some(row => row.status === 403 || row.status === 409), 'Revoked or fenced supervisor request must refuse');
    assert.equal(await git('rev-parse', 'HEAD'), baseCommit); assert.equal(hash(await readFile(join(repositoryPath, 'build.mjs'), 'utf8')), builderDigest);
    const deliveryResult = delivery ? await delivery.verify({ origin, request, database, candidate: completed, requirementsArtifactId: requirements.id, signal: controller.signal, git, initialScript, interruptedReservation: retained }) : undefined;
    assert.equal(modelRequests, 5); assert.equal(paidFallbackCalls, 0);
    report = { ...(deliveryResult ? { delivery: deliveryResult } : {}), version: 1, kind: 'synthetic-subscription-engineering-engagement', passed: true, elapsedMs: performance.now() - startedAt, scope, source: { baseCommit, candidateCommit: completed.candidateCommit, protectedBuilderDigest: builderDigest, sourceUnchanged: !deliveryResult, operatorWorkingTreeUnchanged: true, head: await git('rev-parse', 'HEAD') },
      execution: { jobs: 2, completedCandidates: 1, stoppedAfterRevocation: 1, modelRequests, catalogs, paidFallbackCalls, realAccountCalls: 0, completedUsage: completed.providerUsage, retainedInterruptedDeadline: originalDeadline, interruptedMoneyStatus: retained.moneyStatus, interruptedObservedMinor: retained.observedMinor, unknownPlanAllowance: true },
      observations, dispatched, requests, supervisorRequests, cleanup: { schema, schemaOid: oid, directory: base, apiPort: address.port, passed: false },
      limitations: ['Signed synthetic OIDC and account transports; no live account certification', 'Subscription runtime factory transport is injected; real API HTTP, credential store, broker and Git are exercised', deliveryResult ? 'Actual offline Docker build, independent protected browser checks, Git integration and private staging; human-role decisions are synthetic, no installed deployment or independent human acceptance' : 'No build, delivery, installed service change or independent human acceptance', 'Consent revocation prevents subsequent effects; an explicit human stop fences the failed execution, preserving its deadline and usage'] };
  } finally {
    clearTimeout(timer); controller.abort(); const errors: unknown[] = [];
    try { await delivery?.close(); } catch (error) { errors.push(error); }
    if (server) { try { const closed = new Promise<void>((done, reject) => server!.close(error => error ? reject(error) : done())); if ('closeAllConnections' in server) server.closeAllConnections(); await closed; } catch (error) { errors.push(error); } }
    try { await database?.close(); } catch (error) { errors.push(error); }
    if (oid) { try { const current = await admin<{ oid: string }[]>`SELECT oid::text FROM pg_namespace WHERE nspname=${schema}`; assert.equal(current[0]?.oid, oid); await admin.unsafe(`DROP SCHEMA "${schema}" CASCADE`); assert.equal((await admin`SELECT oid FROM pg_namespace WHERE nspname=${schema}`).length, 0); } catch (error) { errors.push(error); } }
    try { await admin.end(); } catch (error) { errors.push(error); }
    try { await rm(base, { recursive: true, force: true }); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Owned subscription engagement cleanup failed');
  }
  assert.ok(report); (report.cleanup as { passed: boolean }).passed = true;
  assert.deepEqual(await sourceSnapshot(), sources, 'Measured source closure changed during execution');
  return { ...report, runtime: { node: process.version, platform: process.platform, arch: process.arch }, sources, sourcesUnchanged: true };
}
