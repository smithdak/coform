import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEnv, promisify } from 'node:util';
import { createApp } from '../../apps/api/src/app.js';
import { selectAcceptedRequirement } from '../../apps/api/tests/fixtures/requirements.js';
import { createPreparationExecutor, preparationStateSchema, type PreparationApi } from '../../apps/runner/src/execution.js';
import { createParticipationExecutor, type ParticipationApi } from '../../apps/runner/src/participation.js';
import { RunJournal } from '../../apps/runner/src/journal.js';
import { documentRunnerEnvironment } from '../../apps/runner/src/document-provider.js';
import { DocumentProviderConfigurationSchema, ParticipationJobSchema, type Budget, type BudgetReservation, type DocumentProviderConfiguration, type DocumentRun, type ParticipationJob, type WorkItem } from '../../packages/contracts/src/index.js';
import { createDatabase, getEntity, listEntities, putEntity, type Database, type Row } from '../../packages/persistence/src/index.js';
import { createParticipationRuntime, createPreparationRuntime } from '../../packages/runtime-api/src/index.js';
import { freshDeliveryTeam } from '../delivery-setup/fixture.js';
import { inventoryFixture } from '../recovery/inventory-fixture.js';
import { writeComposeInventory } from '../recovery/inventory.js';
import { documentSetupAuthority } from './authority.js';
import { documentCredentialDigest, documentSetupSourceFingerprint, prepareDocumentProviderSetup, recheckDocumentProviderPlan, separateDocumentSetupPaths } from './plan.js';
import { publishDocumentProviderSetup } from './publication.js';
import { type DocumentProviderSetupRequest } from './schema.js';

const runCommand = promisify(execFile);
test('CLI and setup paths refuse incomplete or overlapping inputs without model access', async () => {
  assert.throws(() => separateDocumentSetupPaths(['/tmp/setup'], ['/tmp/setup/current']));
  assert.throws(() => separateDocumentSetupPaths(['/tmp/setup', '/tmp/setup/key'], []));
  const failure = await runCommand('node', ['--import', 'tsx', 'scripts/document-provider-setup/cli.ts', 'publish'], { env: { PATH: process.env['PATH'] } }).then(() => undefined, error => error as { code: number; stdout: string; stderr: string });
  assert.equal(failure?.code, 1); assert.equal(failure?.stdout, ''); assert.match(failure?.stderr ?? '', /^DOCUMENT_PROVIDER_SETUP_REFUSED:/);
});

test('fresh signed-OIDC PostgreSQL team publishes scoped runner-only config and executes document/shared protocols', { timeout: 120_000, skip: !process.env['COFORM_DOCUMENT_PROVIDER_SETUP_TEST_DATABASE_URL'] }, async t => {
  const inventory = await inventoryFixture(), schema = `document_setup_${randomUUID().replaceAll('-', '')}`;
  let database: Database | undefined; const originalFetch = globalThis.fetch; let requests = 0;
  const startedAt = new Date().toISOString(), started = performance.now(); let evidence: Record<string, unknown> | undefined;
  try {
    database = await createDatabase({ url: process.env['COFORM_DOCUMENT_PROVIDER_SETUP_TEST_DATABASE_URL']!, schema });
    const team = await freshDeliveryTeam(database), serviceToken = 'synthetic-document-setup-service';
    let app = await createApp({ database, seedSample: false, sessionTokens: {}, webOrigin: team.origin, secureCookies: true, serviceToken });
    const select = async (documentProvider?: DocumentProviderConfiguration) => { app = await createApp({ database: database!, seedSample: false, sessionTokens: {}, webOrigin: team.origin, secureCookies: true, serviceToken, ...(documentProvider ? { documentProvider } : {}) }); };
    const request = (path: string, method = 'GET', body?: unknown, key: string = randomUUID()) => app.request(path, { method, headers: { Cookie: team.cookie, Origin: team.origin, 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(path.startsWith('/api/internal/') ? { Authorization: `Bearer ${serviceToken}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    async function json<T>(path: string, method = 'GET', body?: unknown, status = 200, key?: string): Promise<T> { const response = await request(path, method, body, key); const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value as T; }
    const transport = async (url: string, init: RequestInit) => { const parsed = new URL(url); assert.equal(parsed.origin, team.origin); assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error'); return app.request(parsed.pathname, init); };
    inventory.environments['api']!['WEB_ORIGIN'] = team.origin;
    inventory.selection.sourceCheckoutDirectory = process.cwd(); inventory.selection.sourceRevision = (await runCommand('git', ['rev-parse', 'HEAD'])).stdout.trim();
    await writeComposeInventory(inventory.selection, 'generate', inventory.dependencies);
    const credentialFile = join(inventory.base, 'document-key.env'), credential = "COFORM_DOCUMENT_OPENAI_API_KEY='synthetic-never-live-document-key'\n";
    await writeFile(credentialFile, credential, { mode: 0o600 });
    const selected: DocumentProviderSetupRequest = { version: 1, apiOrigin: team.origin, ownerId: team.owner.id, recoveryInventoryFile: join(inventory.selection.directory, 'recovery.json'), credentialFile, bindings: [{ scope: team.scope, agentIds: [team.agent.agent.id] }], provider: { provider: 'openai', model: 'coform-synthetic-document-model', reservationMinor: 50, currency: 'USD' } };
    const directory = join(inventory.base, 'document-review'), outputDirectory = join(inventory.base, 'document-publication'), cookie = team.cookie, inventoryDependencies = inventory.dependencies;
    const plan = await prepareDocumentProviderSetup({ request: selected, directory, cookie, transport, inventoryDependencies });
    assert.equal(plan.installation.observation, 'injected-containers'); assert.equal(plan.authority[0]!.readiness.eligibleForFirstRegistration, true);
    await t.test('eligibility stays bounded with large irrelevant history and rechecks session after its final read', async () => {
      await database!.query(`INSERT INTO entities(kind,id,client_id,engagement_id,revision,body)
        SELECT 'work','setup-pending-history-'||i,$1,$2,1,jsonb_build_object('id','setup-pending-history-'||i,'scope',$3::jsonb,'status','done','objective',repeat('Private irrelevant history ',200)) FROM generate_series(1,2000) i`, [team.scope.clientId, team.scope.engagementId, JSON.stringify(team.scope)]);
      let inspect = false, expire = false, aggregates = 0, fullReads = 0;
      const expiry = (await database!.query<{ expiry: string }>('SELECT expires_at::text AS expiry FROM sessions WHERE actor_id=$1', [team.owner.id]))[0]!.expiry;
      const observed: Database = { ...database!, transaction: action => database!.transaction(connection => action({
        async query<T extends Row = Row>(statement: string, parameters?: unknown[]) {
          const rows = await connection.query<T>(statement, parameters);
          if (inspect && statement.includes(' AS pending')) {
            aggregates++; assert.equal(rows.length, 1); assert.deepEqual(Object.keys(rows[0]!), ['pending']);
            if (expire) { expire = false; await database!.query("UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE actor_id=$1", [team.owner.id]); }
          }
          if (inspect && statement.startsWith('SELECT * FROM entities WHERE kind = $1') && ['work', 'run', 'participation-job'].includes(String(parameters?.[0]))) fullReads++;
          return rows;
        },
      })) };
      app = await createApp({ database: observed, seedSample: false, sessionTokens: {}, webOrigin: team.origin, secureCookies: true, serviceToken }); inspect = true;
      const path = `/api/engagements/${team.scope.engagementId}/document-provider-setup`;
      try {
        for (const entry of [
          { kind: 'work', status: 'ready', pending: true }, { kind: 'work', status: 'running', pending: true }, { kind: 'work', status: 'verifying', pending: false },
          { kind: 'work', status: 'ready', executionKind: 'engineering', pending: false }, { kind: 'run', status: 'running', pending: true }, { kind: 'run', status: 'verifying', pending: false },
          { kind: 'participation-job', status: 'queued', pending: true }, { kind: 'participation-job', status: 'running', pending: true }, { kind: 'participation-job', status: 'replied', pending: false },
          { kind: 'run', status: 'running', otherScope: true, pending: false },
        ]) {
          await putEntity(database!, entry.kind, { id: 'setup-pending-selected', scope: entry.otherScope ? { ...team.scope, engagementId: 'other-engagement' } : team.scope, status: entry.status, ...('executionKind' in entry ? { executionKind: entry.executionKind } : {}) });
          const response = await request(path); assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
          const value = await response.json() as { eligibleForFirstRegistration: boolean }; assert.equal(value.eligibleForFirstRegistration, !entry.pending);
          assert.equal(JSON.stringify(value).includes('Private irrelevant history'), false);
          await database!.query("DELETE FROM entities WHERE id='setup-pending-selected'");
        }
        assert.equal(aggregates, 10); assert.equal(fullReads, 0);
        expire = true; assert.equal((await request(path)).status, 401, 'A session that expires after eligibility is read must not receive its result');
      } finally {
        inspect = false; await database!.query('UPDATE sessions SET expires_at=$1::timestamptz WHERE actor_id=$2', [expiry, team.owner.id]);
        await database!.query("DELETE FROM entities WHERE id LIKE 'setup-pending-%'"); await select();
      }
    });
    await t.test('current identity, effective configuration, credential and explicit allowance changes refuse publication', async () => {
      for (const wrong of [{ ...selected, ownerId: 'other' }, { ...selected, bindings: [{ scope: { ...team.scope, clientId: 'wrong' }, agentIds: [team.agent.agent.id] }] }, { ...selected, bindings: [{ scope: team.scope, agentIds: ['wrong'] }] }]) await assert.rejects(documentSetupAuthority(wrong, cookie, transport));
      const membership = team.agent.membership; await putEntity(database!, 'membership', { ...membership, revision: membership.revision + 1 });
      await assert.rejects(recheckDocumentProviderPlan(plan, cookie, transport, inventoryDependencies), /authority.*changed|memberships/i); await putEntity(database!, 'membership', membership);
      inventory.environments['api']!['OPENAI_MODEL'] = 'unreviewed'; await assert.rejects(recheckDocumentProviderPlan(plan, cookie, transport, inventoryDependencies)); delete inventory.environments['api']!['OPENAI_MODEL'];
      await writeFile(credentialFile, credential.replace('never-live', 'changed-key')); await assert.rejects(recheckDocumentProviderPlan(plan, cookie, transport, inventoryDependencies), /credential file changed/); await writeFile(credentialFile, credential);
      await writeFile(credentialFile, credential + 'OPENAI_MODEL=unreviewed\n'); await assert.rejects(documentCredentialDigest(credentialFile)); await writeFile(credentialFile, credential);
      await assert.rejects(publishDocumentProviderSetup({ directory, outputDirectory, acceptedPlanDigest: 'f'.repeat(64), cookie, transport, inventoryDependencies }), /exact reviewed/);
    });
    const publication = await publishDocumentProviderSetup({ directory, outputDirectory, acceptedPlanDigest: plan.digest, cookie, transport, inventoryDependencies });
    assert.equal(publication.installed, false); assert.equal(publication.providerCalls, 0); assert.equal(publication.liveAccountConformance, 'not-established');
    const configuration = DocumentProviderConfigurationSchema.parse(JSON.parse(await readFile(join(outputDirectory, 'configuration.json'), 'utf8')));
    const apiEnv = parseEnv(await readFile(join(outputDirectory, 'api.env'), 'utf8')), runnerEnv = parseEnv(await readFile(join(outputDirectory, 'runner.env'), 'utf8'));
    assert.deepEqual(apiEnv, runnerEnv); assert.deepEqual(Object.keys(apiEnv), ['COFORM_DOCUMENT_PROVIDER_CONFIG']);
    const overlay = JSON.parse(await readFile(join(outputDirectory, 'document-provider.compose.json'), 'utf8'));
    assert.deepEqual(overlay.services.api.env_file, [join(outputDirectory, 'api.env')]); assert.deepEqual(overlay.services.runner.env_file, [join(outputDirectory, 'runner.env'), credentialFile]);
    for (const file of await readdir(outputDirectory)) { const value = await readFile(join(outputDirectory, file), 'utf8'); assert.equal(value.includes('synthetic-never-live-document-key'), false); assert.equal(value.includes(cookie), false); }
    for (const kind of ['work', 'run', 'participation-job', 'budget-reservation', 'artifact', 'requirement-decision']) assert.equal((await listEntities(database, kind)).length, 0);
    assert.equal((await listEntities<Budget>(database, 'execution-budget'))[0]!.limitMinor, 0);
    const resolved = documentRunnerEnvironment({ ...runnerEnv, ...parseEnv(credential) }); assert.deepEqual(resolved.configuration, configuration);
    await select(configuration);
    await assert.rejects(recheckDocumentProviderPlan(plan, cookie, transport, inventoryDependencies), /unconfigured/);
    const base = `/api/engagements/${team.scope.engagementId}`;
    const createWork = async () => {
      const created = await json<{ workItem: WorkItem }>(`${base}/work-items`, 'POST', { title: 'Prepare a bounded architecture discussion', objective: 'Explain assumptions and acceptance examples from the selected source.', assigneeId: team.agent.agent.id }, 201);
      const accepted = await selectAcceptedRequirement(request, created.workItem);
      return (await json<{ workItem: WorkItem }>(`/api/work-items/${created.workItem.id}`, 'PATCH', { expectedRevision: accepted.workItem.revision, status: 'ready' })).workItem;
    };
    const work = await createWork();
    assert.equal((await request('/api/internal/runs', 'POST', { workItemId: work.id, expectedRevision: work.revision })).status, 409, 'Registration itself never opens a monetary allowance');
    const { budget } = await json<{ budget: Budget }>(`${base}/budget`);
    await json(`${base}/budget/policy`, 'PUT', { expectedRevision: budget.revision, limitMinor: 1000, runtimeLimitSeconds: 600, generationLimit: 10, concurrencyLimit: 2 });
    const admitted = await json<{ run: DocumentRun }>('/api/internal/runs', 'POST', { workItemId: work.id, expectedRevision: work.revision }, 201);
    assert.equal(admitted.run.documentProvider?.configurationId, configuration.id);
    const channelId = team.agent.membership.channelIds[0]!;
    await json(`/api/channels/${channelId}/participation/${team.agent.agent.id}`, 'PUT', { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: false });
    await json(`/api/channels/${channelId}/messages`, 'POST', { body: 'Explain the review assumptions in this thread.', mentions: [team.agent.agent.id] }, 201);
    const job = (await listEntities<ParticipationJob>(database, 'participation-job'))[0]!; assert.equal(job.documentProvider?.configurationDigest, admitted.run.documentProvider?.configurationDigest);
    await t.test('current model, scope and immutable admission drift block dispatch without additional reservations or calls', async () => {
      for (const changed of [{ ...configuration, model: 'different' }, { ...configuration, reservationMinor: 51 }, { ...configuration, bindings: [{ scope: { ...team.scope, clientId: 'wrong' }, agentIds: [team.agent.agent.id] }] }]) {
        await select(changed);
        assert.ok((await request(`/api/internal/runs/${admitted.run.id}/dispatch`, 'POST', { fencingGeneration: admitted.run.fencingGeneration, workerId: 'denied' })).status >= 400);
        assert.ok((await request(`/api/internal/participation/${job.id}/dispatch`, 'POST', { workerId: 'denied' })).status >= 400);
      }
      await select(configuration);
      const receipt = await getEntity<{ id: string }>(database!, 'document-provider-admission', admitted.run.id); assert.ok(receipt);
      await putEntity(database!, 'document-provider-admission', { ...receipt, kind: 'participation' });
      assert.equal((await request(`/api/internal/runs/${admitted.run.id}`)).status, 403); await putEntity(database!, 'document-provider-admission', receipt);
      assert.equal(requests, 0); assert.equal((await listEntities(database!, 'budget-reservation')).length, 1);
    });
    // Real SDK/OpenAI adapter, with an in-memory exact-destination transport.
    // Both dispatched calls rendezvous before returning, so unknown charges
    // cannot authorize the second invocation after the first has completed.
    let release!: () => void; const bothRequests = new Promise<void>(resolve => { release = resolve; });
    globalThis.fetch = async (input, init) => {
      const incoming = new Request(input, init); assert.equal(incoming.url, 'https://api.openai.com/v1/responses'); assert.equal(incoming.method, 'POST'); assert.equal(incoming.headers.get('authorization'), `Bearer ${resolved.key}`);
      const body = await incoming.json() as { model: string }; assert.equal(body.model, configuration.model);
      requests++; if (requests === 2) release();
      await Promise.race([bothRequests, new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error('Synthetic model rendezvous expired')), 10_000); timer.unref(); })]);
      return Response.json({ id: `resp_synthetic_${requests}`, object: 'response', created_at: Math.floor(Date.now() / 1000), status: 'completed', model: body.model, output: [{ type: 'message', id: `msg_synthetic_${randomUUID()}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Synthetic bounded draft. Assumption: stakeholders must review the proposal. No delivery or business acceptance has occurred.', annotations: [] }] }], usage: { input_tokens: 123, output_tokens: 45, total_tokens: 168 } });
    };
    let retainedResult: { body: unknown; key: string } | undefined;
    const preparationApi: PreparationApi = {
      current: async id => preparationStateSchema.parse(await json(`/api/internal/runs/${id}`)),
      dispatch: async (id, body, key) => ({ run: preparationStateSchema.shape.run.parse((await json<{ run: unknown }>(`/api/internal/runs/${id}/dispatch`, 'POST', body, 200, key)).run) }),
      checkpoint: async (id, body, key) => {
        if ((body as { status: string }).status === 'verifying') {
          const { runtime: _runtime, ...withoutRuntime } = body as Record<string, unknown>;
          assert.equal((await request(`/api/internal/runs/${id}/checkpoint`, 'POST', withoutRuntime)).status, 409);
          assert.equal((await request(`/api/internal/runs/${id}/checkpoint`, 'POST', { ...withoutRuntime, runtime: 'openai:different' })).status, 409);
        }
        await json(`/api/internal/runs/${id}/checkpoint`, 'POST', body, 200, key);
        if ((body as { status: string }).status === 'verifying') retainedResult = { body, key };
      },
    };
    const participationApi: ParticipationApi = {
      poll: async () => [], current: async id => ParticipationJobSchema.parse((await json<{ job: unknown }>(`/api/internal/participation/${id}`)).job),
      dispatch: async (id, workerId) => ParticipationJobSchema.parse((await json<{ job: unknown }>(`/api/internal/participation/${id}/dispatch`, 'POST', { workerId })).job),
      authorize: async (id, workerId) => { await json(`/api/internal/participation/${id}/authority`, 'POST', { workerId }); },
      publish: async (id, workerId, contextDigest, result) => {
        assert.ok((await request(`/api/internal/participation/${id}/result`, 'POST', { workerId, contextDigest, result: { ...result, runtime: 'openai:different' } })).status >= 400);
        await json(`/api/internal/participation/${id}/result`, 'POST', { workerId, contextDigest, result });
      },
      stopped: async (id, workerId, reason) => { await json(`/api/internal/participation/${id}/stopped`, 'POST', { workerId, reason }); },
    };
    const journal = new RunJournal(join(inventory.base, 'scoped-runner-journal')); await journal.initialize();
    const model = { apiKey: resolved.key!, model: resolved.model! };
    const preparation = createPreparationExecutor({ api: preparationApi, journal, runtime: createPreparationRuntime(model), documentProvider: configuration, workerId: 'synthetic-document-worker' });
    const participation = createParticipationExecutor({ api: participationApi, journal, runtime: createParticipationRuntime(model), documentProvider: configuration, workerId: 'synthetic-shared-worker' });
    const outcomes = await Promise.allSettled([preparation.execute({ id: admitted.run.id, fencingGeneration: admitted.run.fencingGeneration }), participation.execute(job.id)]);
    for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
    assert.equal(requests, 2);
    assert.equal((await getEntity<DocumentRun>(database, 'run', admitted.run.id))!.status, 'verifying'); assert.equal((await getEntity<ParticipationJob>(database, 'participation-job', job.id))!.status, 'replied');
    const reservations = await listEntities<BudgetReservation>(database, 'budget-reservation'); assert.equal(reservations.length, 2);
    for (const value of reservations) { assert.equal(value.costMinor, 50); assert.equal(value.moneyStatus, 'unknown'); assert.equal(value.observedMinor, null); }
    const finalBudget = (await listEntities<Budget>(database, 'execution-budget'))[0]!; assert.equal(finalBudget.reservedMinor, 100); assert.equal(finalBudget.consumedGenerations, 2); assert.equal(finalBudget.activeReservations, 0);
    await preparation.execute({ id: admitted.run.id, fencingGeneration: admitted.run.fencingGeneration }); await participation.execute(job.id); assert.equal(requests, 2);
    await t.test('same-key publication replay rechecks the declaration and legacy attempts cannot acquire it', async () => {
      assert.ok(retainedResult);
      await select({ ...configuration, model: 'different' });
      assert.ok((await request(`/api/internal/runs/${admitted.run.id}/checkpoint`, 'POST', retainedResult.body, retainedResult.key)).status >= 400);
      await select(configuration);
      await json(`/api/internal/runs/${admitted.run.id}/checkpoint`, 'POST', retainedResult.body, 200, retainedResult.key);
      await select();
      const legacyWork = await createWork();
      const legacy = await json<{ run: DocumentRun }>('/api/internal/runs', 'POST', { workItemId: legacyWork.id, expectedRevision: legacyWork.revision }, 201);
      assert.equal(legacy.run.documentProvider, undefined);
      await json(`/api/channels/${channelId}/messages`, 'POST', { body: 'A separate legacy request must not acquire a new declaration.', mentions: [team.agent.agent.id] }, 201);
      const legacyReply = (await listEntities<ParticipationJob>(database!, 'participation-job')).find(value => value.id !== job.id)!;
      assert.equal(legacyReply.documentProvider, undefined);
      await select(configuration);
      assert.ok((await request(`/api/internal/runs/${legacy.run.id}/dispatch`, 'POST', { fencingGeneration: legacy.run.fencingGeneration, workerId: 'new-worker' })).status >= 400);
      assert.ok((await request(`/api/internal/participation/${legacyReply.id}/dispatch`, 'POST', { workerId: 'new-worker' })).status >= 400);
      assert.equal((await getEntity<DocumentRun>(database!, 'run', legacy.run.id))!.documentProvider, undefined);
      assert.equal(requests, 2);
    });
    assert.equal(await documentSetupSourceFingerprint(), plan.sourceFingerprint);
    evidence = { version: 1, evidence: 'fresh-document-provider-registration', startedAt, sourceFingerprint: plan.sourceFingerprint, sourcesUnchanged: true, configurationDigest: publication.configurationDigest, observation: plan.installation.observation, identity: 'synthetic-signed-oidc-fresh-team', transport: 'in-memory-exact-responses-url-no-network', syntheticProviderRequests: requests, actualProviderRequests: 0, installedChanges: 0, declarationCreatesDecisions: false, retainedUnknownMinor: finalBudget.reservedMinor, consumedGenerations: finalBudget.consumedGenerations, reproduction: 'COFORM_DOCUMENT_PROVIDER_SETUP_TEST_DATABASE_URL=DISPOSABLE_POSTGRES_URL node --import tsx --test scripts/document-provider-setup/boundaries.test.ts scripts/document-provider-setup/document-provider-setup.test.ts', limits: ['No live account conformance', 'Container observations are injected', 'No installed service mutation', 'Synthetic requirements and decisions do not establish human acceptance'] };
  } finally {
    globalThis.fetch = originalFetch;
    if (database) { try { await database.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await database.close(); } }
    await inventory.cleanup();
  }
  assert.ok(evidence); evidence['cleanup'] = 'passed'; evidence['passed'] = true; evidence['durationMs'] = Math.round(performance.now() - started);
  t.diagnostic(JSON.stringify(evidence));
  if (process.env['COFORM_DOCUMENT_PROVIDER_SETUP_REPORT']) await writeFile(process.env['COFORM_DOCUMENT_PROVIDER_SETUP_REPORT'], JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
});
