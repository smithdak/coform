import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase, listEntities, putEntity, type Database } from '../../packages/persistence/src/index.js';
import type { Actor, Channel, Membership, Scope } from '../../packages/contracts/src/index.js';
import { createApp } from '../../apps/api/src/app.js';
import type { OidcFetch } from '../../apps/api/src/auth.js';
import { currentAuthority, digest, hash, prepareProviderSetup, readPlan, recheckPlan, type ProviderSetupPlan, type ProviderSetupRequest } from './plan.js';
import { boundedProviderTransport, finalProbeText, initialProbeText, runAccountProbe, runInjectedAccountProbe } from './probe.js';
import { readProtocol, verifyProviderProtocol } from './protocol.js';
import { publishProviderSetup } from './publish.js';
import { inventoryFixture } from '../recovery/inventory-fixture.js';
import { writeComposeInventory } from '../recovery/inventory.js';
import { assertFreshTeamActors } from '../delivery-setup/fixture.js';

const require = createRequire(new URL('../../packages/runtime-api/package.json', import.meta.url));
const { MockLanguageModelV3 } = require('ai/test') as typeof import('../../packages/runtime-api/node_modules/ai/dist/test/index.js');
const run = promisify(execFile), origin = 'https://provider-setup.example', issuer = 'https://provider-setup-id.example';
const usage = { inputTokens: { total: 12, noCache: 12, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 8, text: 8, reasoning: undefined } };
const call = (toolName: string, input: unknown, toolCallId: string) => ({ content: [{ type: 'tool-call' as const, toolName, input: JSON.stringify(input), toolCallId }], finishReason: { unified: 'tool-calls' as const, raw: undefined }, usage, warnings: [] });
function model() { return new MockLanguageModelV3({ doGenerate: [call('readFiles', { paths: ['conformance.txt'] }, 'read'), call('applyChanges', { edits: [{ path: 'conformance.txt', expectedDigest: hash(initialProbeText), content: finalProbeText }] }, 'edit'), { content: [{ type: 'text', text: 'Synthetic capability task completed.' }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] }] }); }

test('account opt-in precedes credential, file and network access; transport refuses non-profile requests', async () => {
  let credentials = 0, network = 0;
  await assert.rejects(runAccountProbe({ directory: '/does-not-exist', cookie: '', acceptedPlanDigest: '', allowPaid: false, readApiKey: async () => { credentials++; return 'must-not-read'; } }));
  assert.equal(credentials, 0);
  const controller = new AbortController(), transport = boundedProviderTransport({ apiKey: 'synthetic', maxRequests: 1, signal: controller.signal, fetch: async (_url, init) => { network++; assert.equal(init?.redirect, 'manual'); return Response.json({ id: 'resp_synthetic' }); } });
  for (const url of ['https://api.openai.com.evil.example/v1/responses', 'https://api.openai.com/v1/chat/completions', 'http://api.openai.com/v1/responses']) await assert.rejects(transport.fetch(url, { method: 'POST', body: '{}', headers: { Authorization: 'Bearer synthetic' } }));
  await assert.rejects(transport.fetch('https://api.openai.com/v1/responses', { method: 'GET' }));
  assert.equal(network, 0);
  await transport.fetch('https://api.openai.com/v1/responses', { method: 'POST', body: '{}', headers: { Authorization: 'Bearer synthetic' } });
  await assert.rejects(transport.fetch('https://api.openai.com/v1/responses', { method: 'POST', body: '{}', headers: { Authorization: 'Bearer synthetic' } }));
  assert.equal(network, 1); assert.equal(transport.observation().requests, 1);
  assert.deepEqual(transport.observation().providerResponseIds, ['resp_synthetic']);
  const refusedIntent = boundedProviderTransport({ apiKey: 'synthetic', maxRequests: 1, signal: controller.signal, beforeRequest: async () => { throw new Error('durable request intent unavailable'); }, fetch: async () => { network++; return Response.json({ id: 'resp_must_not_run' }); } });
  await assert.rejects(refusedIntent.fetch('https://api.openai.com/v1/responses', { method: 'POST', body: '{}', headers: { Authorization: 'Bearer synthetic' } }), /intent unavailable/); assert.equal(network, 1);
  const redirect = boundedProviderTransport({ apiKey: 'synthetic', maxRequests: 1, signal: controller.signal, fetch: async (_url, init) => { assert.equal(init?.redirect, 'manual'); assert.equal(new Headers(init.headers).get('x-client-request-id'), 'coform-transport-probe-1'); return new Response('', { status: 302, headers: { Location: 'https://unapproved.example' } }); } });
  await assert.rejects(redirect.fetch('https://api.openai.com/v1/responses', { method: 'POST', body: '{}', headers: { Authorization: 'Bearer synthetic' } }), /successful response/);
  controller.abort(); await assert.rejects(refusedIntent.fetch('https://api.openai.com/v1/responses', { method: 'POST', body: '{}', headers: { Authorization: 'Bearer synthetic' } })); assert.equal(network, 1);
  const command = await run('node', ['--import', 'tsx', 'scripts/provider-setup/cli.ts', 'account', '--directory', '/does-not-exist'], { env: { PATH: process.env['PATH'] } }).then(() => undefined, error => error as { code: number; stdout: string; stderr: string });
  assert.equal(command?.code, 1); assert.equal(command?.stdout, ''); assert.match(command?.stderr ?? '', /^PROVIDER_SETUP_REFUSED:/);
});

test('fresh signed-OIDC PostgreSQL team prepares disabled config, verifies protocol, and fences interrupted/injected publication', { timeout: 300_000, skip: !process.env['COFORM_PROVIDER_SETUP_TEST_DATABASE_URL'] }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'coform-provider-setup-')), schema = `provider_setup_${randomUUID().replaceAll('-', '')}`;
  let database: Database | undefined; const inventory = await inventoryFixture();
  try {
    inventory.environments['api']!['WEB_ORIGIN'] = origin;
    inventory.selection.sourceCheckoutDirectory = process.cwd(); inventory.selection.sourceRevision = (await run('git', ['rev-parse', 'HEAD'])).stdout.trim();
    await writeComposeInventory(inventory.selection, 'generate', inventory.dependencies);
    database = await createDatabase({ url: process.env['COFORM_PROVIDER_SETUP_TEST_DATABASE_URL']!, schema });
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    let nonce = '', challenge = '', oidcCalls = 0;
    const oidcFetch: OidcFetch = async (url, init) => {
      oidcCalls++;
      if (url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
      if (url === `${issuer}/keys`) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'setup-test', use: 'sig', alg: 'RS256' }] });
      assert.equal(url, `${issuer}/token`);
      const body = new URLSearchParams(init.body as URLSearchParams); assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), challenge);
      const now = Math.floor(Date.now() / 1000), header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'setup-test' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({ iss: issuer, sub: `fresh-provider-owner-${schema}`, aud: 'provider-setup-test', iat: now, exp: now + 300, nonce, email: 'provider-owner@example.com', email_verified: true, name: 'Fresh provider operator' })).toString('base64url');
      const unsigned = `${header}.${payload}`;
      return Response.json({ token_type: 'Bearer', access_token: 'discarded-synthetic-oidc-access-token', id_token: `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`, expires_in: 300 });
    };
    const app = await createApp({ database, seedSample: false, sessionTokens: {}, webOrigin: origin, secureCookies: true, oidc: { issuer, clientId: 'provider-setup-test', clientSecret: 'synthetic-only', redirectUri: `${origin}/api/auth/oidc/callback`, bootstrapEmail: 'provider-owner@example.com', label: 'Synthetic identity fixture' }, oidcFetch });
    const request = async (path: string, body?: unknown, cookie = '') => app.request(path, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const login = await request('/api/auth/oidc/start', {}), authorization = new URL((await login.json() as { url: string }).url);
    nonce = authorization.searchParams.get('nonce')!; challenge = authorization.searchParams.get('code_challenge')!;
    const callback = await app.request(`/api/auth/oidc/callback?code=synthetic&state=${authorization.searchParams.get('state')}`, { headers: { Cookie: login.headers.getSetCookie().find(value => value.startsWith('coform_login='))!.split(';')[0]! } });
    const cookie = callback.headers.getSetCookie().find(value => value.startsWith('coform_session='))!.split(';')[0]!;
    const onboard = await request('/api/onboarding', { organizationName: 'Provider test organization', workspaceName: 'Private work', clientName: 'New customer', engagementName: 'First engagement' }, cookie); assert.equal(onboard.status, 201);
    const scope = (await onboard.json() as { scope: Scope }).scope;
    const session = await (await request('/api/session', undefined, cookie)).json() as { actor: Actor; memberships: Membership[] };
    const channels = await listEntities<Channel>(database, 'channel', scope.engagementId);
    const createdAgent = await request(`/api/engagements/${scope.engagementId}/agents`, { name: 'Implementation specialist', role: 'Engineering', channelIds: [channels[0]!.id] }, cookie); assert.equal(createdAgent.status, 201);
    const agent = await createdAgent.json() as { agent: Actor; membership: Membership };
    assert.ok(oidcCalls >= 3); await assertFreshTeamActors(database, scope, session.actor, agent.agent); assert.notEqual(scope.engagementId, 'eng-northstar'); assert.notEqual(session.actor.id, 'human-alex');
    const repository = join(root, 'repository'); await mkdir(repository, { mode: 0o700 });
    const git = async (...args: string[]) => (await run('git', ['-C', repository, ...args], { env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Isolated provider test', GIT_AUTHOR_EMAIL: 'provider-test@example.invalid', GIT_COMMITTER_NAME: 'Isolated provider test', GIT_COMMITTER_EMAIL: 'provider-test@example.invalid' } })).stdout.trim();
    await git('init', '--initial-branch=main'); await writeFile(join(repository, 'app.txt'), 'Initial source\n'); await git('add', 'app.txt'); await git('commit', '-m', 'Isolated initial source');
    const specification: ProviderSetupRequest = { version: 1, apiOrigin: origin, recoveryInventoryFile: join(inventory.selection.directory, 'recovery.json'), scope, ownerId: session.actor.id, agentId: agent.agent.id, repository: { id: `repository-${randomUUID()}`, name: 'Fresh approved repository', rootPath: repository, ref: 'refs/heads/main', baseCommit: await git('rev-parse', 'HEAD'), effectLockPath: join(root, 'effect.lock'), pathPolicy: { version: 'fresh-files@1', allowedPaths: ['app.txt'], protectedPaths: [] } }, runtimeId: `runtime-${randomUUID()}`, provider: { provider: 'openai', model: 'synthetic-model-never-live', maxSteps: 4, maxOutputTokens: 512, reservationMinor: 50 }, worker: { installationId: inventory.lifecycle.binding.installationId, dataRoot: join(root, 'worker'), candidateJournalRoot: join(root, 'journal'), committer: { committerName: 'Fresh operator', committerEmail: 'operator@example.invalid' } }, conformanceAllowance: { currency: 'USD', reservedMinor: 100, accountLimitAcknowledgement: 'separately-authorized-provider-account-limit-required', deadlineSeconds: 60 } };
    const transport = async (url: string, init: RequestInit) => { const target = new URL(url); assert.equal(target.origin, origin); assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error'); return app.request(target.pathname, init); };
    const directory = join(root, 'review'), plan = await prepareProviderSetup({ request: specification, directory, cookie, transport, inventoryDependencies: inventory.dependencies });
    const pending = JSON.parse(await readFile(join(directory, 'pending-api.json'), 'utf8')) as { runtimes: { enabled: boolean }[]; conformance: unknown[] };
    assert.equal(pending.runtimes[0]?.enabled, false); assert.deepEqual(pending.conformance, []);
    assert.equal((await listEntities(database, 'work')).length, 0); assert.equal((await listEntities(database, 'run')).length, 0);
    assert.equal((await listEntities(database, 'budget-reservation')).length, 0);
    assert.equal((await readFile(join(directory, 'plan.json'), 'utf8')).includes(cookie), false);

    await t.test('current complete scope, selected membership and repository identity are checked', async () => {
      await assert.rejects(currentAuthority({ ...specification, scope: { ...scope, clientId: 'wrong-client' } }, cookie, transport));
      await assert.rejects(currentAuthority({ ...specification, ownerId: 'other-owner' }, cookie, transport));
      await assert.rejects(currentAuthority({ ...specification, agentId: 'other-agent' }, cookie, transport));
      inventory.environments['api']!['COFORM_ENGINEERING_SERVICE_TOKEN'] = 'new-unobserved-worker-token';
      await assert.rejects(recheckPlan(plan, cookie, transport, inventory.dependencies), /Current container authority/); delete inventory.environments['api']!['COFORM_ENGINEERING_SERVICE_TOKEN'];
      const currentBinding = inventory.environments['api']!['COFORM_INSTALLATION_BINDING']; inventory.environments['api']!['COFORM_INSTALLATION_BINDING'] = '/changed-generation/binding.json';
      await assert.rejects(recheckPlan(plan, cookie, transport, inventory.dependencies), /Current container authority/); inventory.environments['api']!['COFORM_INSTALLATION_BINDING'] = currentBinding!;
      await putEntity(database!, 'membership', { ...agent.membership, revision: agent.membership.revision + 1 });
      await assert.rejects(recheckPlan(plan, cookie, transport, inventory.dependencies), /permissions changed/); await putEntity(database!, 'membership', agent.membership);
      const bad = { ...specification, repository: { ...specification.repository, baseCommit: 'a'.repeat(40) } };
      await assert.rejects(prepareProviderSetup({ request: bad, directory: join(root, 'bad-base'), cookie, transport, inventoryDependencies: inventory.dependencies }));
    });
    const proof = await verifyProviderProtocol(directory); assert.equal(proof.accountCalls, 0); assert.ok(proof.passedTests > 100); assert.equal((await readProtocol(directory)).digest, proof.digest);
    t.diagnostic(JSON.stringify({ evidence: 'source-bound-provider-protocol', passedTests: proof.passedTests, suites: proof.suites.length, sourceFingerprint: proof.sourceFingerprint, accountCalls: 0 }));
    // These additional plans reuse the same actually executed source-bound test
    // report in this isolated test only; no live-account evidence is invented.
    const another = async (name: string) => {
      const path = join(root, name), next = await prepareProviderSetup({ request: specification, directory: path, cookie, transport, inventoryDependencies: inventory.dependencies });
      await copyFile(join(directory, 'protocol-tests.json'), join(path, 'protocol-tests.json'));
      const { digest: _old, ...body } = proof; const rebound = { ...body, planDigest: next.digest };
      await writeFile(join(path, 'protocol.json'), JSON.stringify({ ...rebound, digest: digest(rebound) }), { mode: 0o600 }); return { path, plan: next };
    };
    const publish = (path: string, selected: ProviderSetupPlan, accountDigest = 'a'.repeat(64)) => publishProviderSetup({ directory: path, outputDirectory: join(root, `publication-${randomUUID()}`), cookie, acceptedPlanDigest: selected.digest, acceptedAccountDigest: accountDigest, settlement: { version: 1, accountReportDigest: accountDigest, currency: 'USD', costMinor: 1, providerReceiptSha256: 'b'.repeat(64), reviewedBy: specification.ownerId }, transport });
    await t.test('interruption after durable intent but before dispatch never replenishes its allowance', async () => {
      const probe = model();
      const input = { directory, cookie, acceptedPlanDigest: plan.digest, allowPaid: true, model: probe, transport, inventoryDependencies: inventory.dependencies, afterIntent: async () => { throw new Error('injected-before-dispatch'); } };
      await assert.rejects(runInjectedAccountProbe(input), /injected-before-dispatch/);
      await assert.rejects(runInjectedAccountProbe({ ...input, afterIntent: async () => {} })); assert.equal(probe.doGenerateCalls.length, 0);
      const intent = JSON.parse(await readFile(join(directory, 'ACCOUNT-INTENT.json'), 'utf8')) as { costMinor: null; reservedMinor: number };
      assert.equal(intent.costMinor, null); assert.equal(intent.reservedMinor, 100); await assert.rejects(publish(directory, plan));
    });
    await t.test('lost result after actual injected SDK dispatch cannot replay or publish', async () => {
      const next = await another('interrupted'), probe = model();
      const input = { directory: next.path, cookie, acceptedPlanDigest: next.plan.digest, allowPaid: true, model: probe, transport, inventoryDependencies: inventory.dependencies, afterDispatch: async () => { throw new Error('injected-after-dispatch'); } };
      await assert.rejects(runInjectedAccountProbe(input), /injected-after-dispatch/); assert.equal(probe.doGenerateCalls.length, 3);
      await assert.rejects(runInjectedAccountProbe({ ...input, afterDispatch: async () => {} })); assert.equal(probe.doGenerateCalls.length, 3); await assert.rejects(publish(next.path, next.plan));
    });
    await t.test('injected useful work remains non-live and cannot enable a runtime; drift fails closed', async () => {
      const next = await another('injected-success'), probe = model();
      const report = await runInjectedAccountProbe({ directory: next.path, cookie, acceptedPlanDigest: next.plan.digest, allowPaid: true, model: probe, transport, inventoryDependencies: inventory.dependencies });
      assert.equal(report.kind, 'injected-protocol-only'); assert.equal(report.costMinor, null); assert.equal(report.inputTokens, 36); assert.equal(report.outputTokens, 24); assert.equal(report.requests, 3);
      await assert.rejects(publish(next.path, next.plan, report.digest), /real account capability/);
      const original = await readFile(join(next.path, 'plan.json'));
      for (const request of [{ ...specification, provider: { ...specification.provider, model: 'changed-model' } }, { ...specification, scope: { ...scope, workspaceId: 'changed-workspace' } }]) {
        const { digest: _ignored, ...body } = next.plan; const changed = { ...body, request };
        await writeFile(join(next.path, 'plan.json'), JSON.stringify({ ...changed, digest: digest(changed) })); await assert.rejects(publish(next.path, next.plan, report.digest));
      }
      await writeFile(join(next.path, 'plan.json'), original);
      const { digest: _ignored, ...body } = next.plan; const changed = { ...body, sourceFingerprint: 'f'.repeat(64) };
      await writeFile(join(next.path, 'plan.json'), JSON.stringify({ ...changed, digest: digest(changed) })); await assert.rejects(readPlan(next.path), /source changed/);
      await writeFile(join(next.path, 'plan.json'), original);
      await writeFile(join(next.path, 'account-report.json'), JSON.stringify({ ...report, inputTokens: 0 })); await assert.rejects(publish(next.path, next.plan, report.digest));
    });
    assert.equal(await git('rev-parse', 'HEAD'), specification.repository.baseCommit); assert.equal((await listEntities(database, 'run')).length, 0);
  } finally {
    if (database) { await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); }
    await inventory.cleanup(); await rm(root, { recursive: true, force: true });
  }
});
