import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { resolve } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { serve } from '@hono/node-server';
import { createApp } from '../apps/api/src/app.js';
import type { Channel, GitHubSourceConfiguration, Membership, MessageRevision, SubscriptionConnectionObservation, WorkItem } from '../packages/contracts/src/index.js';
import { githubFixture, sourceBinding } from '../apps/api/tests/fixtures/github-source.js';
import type { OidcFetch } from '../apps/api/src/auth.js';
import { createDatabase, getEntity, listEntities, putEntity } from '../packages/persistence/src/index.js';
import { createParticipationApi, createParticipationExecutor, runParticipationLoop } from '../apps/runner/src/participation.js';
import { RunJournal } from '../apps/runner/src/journal.js';
import { createRealtimeService } from '../apps/realtime/src/application.js';

// No environment file or installed configuration is read. Optional explicit test
// PostgreSQL uses a fresh throwaway schema; the default remains embedded memory.
// Human identity, GitHub and provider responses are synthetic in either mode.
const port = Number(process.env['COFORM_ONBOARDING_FIXTURE_PORT'] ?? 3112);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid onboarding fixture port.');
const apiOrigin = `http://127.0.0.1:${port}`;
const origin = process.env['COFORM_ONBOARDING_HTTPS_ORIGIN'] ?? apiOrigin;
if (origin !== apiOrigin) {
  const target = new URL(origin);
  if (target.protocol !== 'https:' || target.hostname !== '127.0.0.1' || target.origin !== origin || !target.port || Number(target.port) < 1024 || target.username || target.password) throw new Error('The HTTPS fixture requires an exact unprivileged loopback origin.');
}
const realtimePort = process.env['COFORM_ONBOARDING_REALTIME_PORT'] ? Number(process.env['COFORM_ONBOARDING_REALTIME_PORT']) : undefined;
if (realtimePort !== undefined && (!Number.isInteger(realtimePort) || realtimePort < 1024 || realtimePort > 65535 || realtimePort === port)) throw new Error('Invalid isolated realtime port.');
const issuer = 'https://coform-browser-identity.example';
const config = { issuer, clientId: 'coform-browser-test', clientSecret: 'isolated-browser-fixture', redirectUri: `${origin}/api/auth/oidc/callback`, bootstrapEmail: 'owner@example.com', label: 'Test team account' };
const profiles = {
  owner: { sub: 'owner-subject', email: 'owner@example.com', name: 'Avery Owner' },
  member: { sub: 'member-subject', email: 'member@example.com', name: 'Morgan Member' },
  stranger: { sub: 'stranger-subject', email: 'stranger@example.com', name: 'Uninvited Person' },
};
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const codes = new Map<string, { nonce: string; challenge: string; profile: keyof typeof profiles }>();
let exchanges = 0;
const transport: OidcFetch = async (url, init) => {
  const target = new URL(url);
  if (target.href === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
  if (target.href === `${issuer}/keys`) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'browser-fixture', use: 'sig', alg: 'RS256' }] });
  assert.equal(target.href, `${issuer}/token`, 'No external identity requests are permitted.');
  const body = new URLSearchParams(init.body as URLSearchParams);
  const code = body.get('code') ?? '';
  const entry = codes.get(code);
  if (!entry) return Response.json({ error: 'invalid_grant' }, { status: 400 });
  codes.delete(code);
  assert.equal(body.get('client_id'), config.clientId);
  assert.equal(body.get('client_secret'), config.clientSecret);
  assert.equal(body.get('redirect_uri'), config.redirectUri);
  assert.equal(createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url'), entry.challenge);
  exchanges++;
  const time = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'browser-fixture' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss: issuer, aud: config.clientId, iat: time, exp: time + 300, nonce: entry.nonce, email_verified: true, ...profiles[entry.profile] })).toString('base64url');
  const unsigned = `${header}.${payload}`;
  const signature = sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url');
  return Response.json({ token_type: 'Bearer', access_token: 'discarded-fixture-access-token', id_token: `${unsigned}.${signature}`, expires_in: 300 });
};
const testDatabaseUrl = process.env['COFORM_ONBOARDING_TEST_DATABASE_URL'];
let testSchema: string | undefined;
if (testDatabaseUrl) {
  let target: URL;
  try { target = new URL(testDatabaseUrl); } catch { throw new Error('Invalid onboarding test database URL; connection details are withheld.'); }
  if (!['postgres:', 'postgresql:'].includes(target.protocol) || target.hostname !== '127.0.0.1' || target.search || target.hash || !target.username || !target.password || target.pathname === '/') throw new Error('Onboarding PostgreSQL requires an explicit isolated loopback test database URL.');
  testSchema = `coform_browser_${randomUUID().replaceAll('-', '')}`;
}
const database = await createDatabase(testDatabaseUrl ? { url: testDatabaseUrl, schema: testSchema! } : {});
let databaseClosing: Promise<void> | undefined;
const closeDatabase = () => databaseClosing ??= (async () => {
  try { if (testSchema) await database.transaction(async sql => { await sql.query("SET LOCAL lock_timeout='5s'"); await sql.query("SET LOCAL statement_timeout='10s'"); await sql.query(`DROP SCHEMA "${testSchema}" CASCADE`); }); }
  finally { await database.close(); }
})();
const sharedReplies = process.env['COFORM_ONBOARDING_WITH_PARTICIPATION'] === 'true';
const serviceToken = 'isolated-onboarding-participation-service';
let providerInvocations = 0;
const subscriptionConnections = new Map<string, SubscriptionConnectionObservation>();
let directory: string | undefined;
const shutdown = new AbortController();
let server: ReturnType<typeof serve> | undefined;
let realtime: ReturnType<typeof createRealtimeService> | undefined;
let participationLoop: Promise<void> | undefined;
let closing: Promise<void> | undefined;
function close() {
  return closing ??= (async () => {
    shutdown.abort(new Error('Isolated fixture closing'));
    const failures: unknown[] = [];
    try { await participationLoop; } catch (error) { failures.push(error); }
    try { await realtime?.stop(); } catch (error) { failures.push(error); }
    try {
      if (server) {
        const stopped = new Promise<void>((resolveClose, reject) => server!.close(error => error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolveClose()));
        if ('closeAllConnections' in server) server.closeAllConnections();
        await stopped;
      }
    } catch (error) { failures.push(error); }
    try { await closeDatabase(); } catch (error) { failures.push(error); }
    try { if (directory) await rm(directory, { recursive: true, force: true }); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, 'Isolated onboarding fixture cleanup failed.');
    console.log('Isolated onboarding fixture cleanup complete.');
  })();
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void close().then(() => process.exit(0), error => { console.error(error); process.exit(1); }); });
try {
directory = sharedReplies ? await mkdtemp(`${tmpdir()}/coform-onboarding-participation-`) : undefined;
shutdown.signal.throwIfAborted();
let githubSources: GitHubSourceConfiguration | undefined;
let githubAccess = true; const github = githubFixture('# Imported team reference\n\nThe private project requires keyboard-accessible issue tracking.\n\n<script>window.sourceExecuted = true</script>\n');
const buildApp = () => createApp({ database, sessionTokens: {}, webOrigin: origin, secureCookies: origin.startsWith('https:'), oidc: config, oidcFetch: transport, webDistDir: resolve('apps/web/dist'), subscriptionObserver: async connection => {
  const observation = subscriptionConnections.get(connection.id);
  if (!observation || JSON.stringify(observation.connection) !== JSON.stringify(connection)) throw new Error('Synthetic subscription connection unavailable.');
  return structuredClone(observation);
}, ...(sharedReplies || realtimePort ? { serviceToken } : {}), ...(sharedReplies ? { providersConfigured: true, executionLimits: { limitMinor: 1000, providerReservationMinor: 50 } } : {}), ...(githubSources ? { githubSources, githubCredentials: () => 'synthetic-browser-github-token-no-account', githubFetch: async (url, init) => githubAccess ? github.fetch(url, init) : Response.json({}, { status: 403 }) } : {}) });
let app = await buildApp();
// These controls live only in this executable's loopback server, outside the
// product router. A Playwright request supplies the selected synthetic identity.
shutdown.signal.throwIfAborted();
server = serve({ hostname: '127.0.0.1', port, fetch: async request => {
  const path = new URL(request.url).pathname;
  if (!path.startsWith('/__fixture__/')) return app.fetch(request);
  if (request.headers.get('x-coform-onboarding-fixture') !== 'isolated-browser-check') return new Response('Fixture control required', { status: 403 });
  if (path === '/__fixture__/reset' && request.method === 'POST') {
    await database.query('TRUNCATE entities,sessions,outbox,command_receipts,identities,invitations,login_transactions RESTART IDENTITY');
    codes.clear(); exchanges = 0; providerInvocations = 0; subscriptionConnections.clear(); githubSources = undefined; githubAccess = true; github.requests.length = 0; app = await buildApp();
    // The internal service identity is installation infrastructure, not a seed user.
    if (sharedReplies) await import('../packages/persistence/src/index.js').then(({ putEntity }) => putEntity(database, 'actor', { id: 'service-worker', kind: 'service', name: 'Synthetic reply worker', role: 'Isolated browser fixture service', availability: 'active' }));
    return Response.json({ reset: true });
  }
  if (path === '/__fixture__/subscription-connection' && request.method === 'POST') {
    const owner = (await listEntities<Membership>(database, 'membership')).find(member => member.role === 'admin' && !member.revokedAt);
    assert.ok(owner, 'Bootstrap a fresh team before declaring a synthetic subscription connection.');
    const connection = { id: `browser-connection-${randomUUID()}`, ownerId: owner.actorId, revision: 1, digest: createHash('sha256').update(randomUUID()).digest('hex') };
    subscriptionConnections.set(connection.id, { connection, status: 'ready', planUsageEnabled: true });
    // Nonsecret metadata only. No token, live account, inference or user consent is created by this control.
    return Response.json({ version: 1, connection, label: 'Synthetic owner ChatGPT plan', models: [{ id: 'browser-plan-model', label: 'Synthetic plan model' }] });
  }
  if (path === '/__fixture__/subscription-disconnect' && request.method === 'POST') {
    const { connectionId } = await request.json() as { connectionId: string };
    const previous = subscriptionConnections.get(connectionId); assert.ok(previous);
    subscriptionConnections.set(connectionId, { ...previous, status: 'disconnected', planUsageEnabled: false });
    return Response.json({ disconnected: true });
  }
  if (path === '/__fixture__/sources' && request.method === 'POST') {
    const memberships = await listEntities<Membership>(database, 'membership');
    const owner = memberships.find(member => member.role === 'admin');
    assert.ok(owner, 'Bootstrap a fresh team before configuring its source fixture.');
    githubSources = { bindings: [{ ...sourceBinding, scope: owner.scope, audience: memberships.filter(member => !member.revokedAt && member.role !== 'guest').map(member => member.actorId) }] };
    app = await buildApp(); return Response.json({ configured: true });
  }
  if (path === '/__fixture__/sources/revoke-remote' && request.method === 'POST') { githubAccess = false; return Response.json({ remoteAccess: false }); }
  if (path === '/__fixture__/receipt-channel-access' && request.method === 'POST') {
    const { channelId, enabled } = await request.json() as { channelId: string; enabled: boolean };
    assert.equal(typeof enabled, 'boolean');
    const owner = (await listEntities<Membership>(database, 'membership')).find(member => member.role === 'admin' && !member.revokedAt);
    const room = await getEntity<Channel>(database, 'channel', channelId);
    assert.ok(owner && room && room.scope.engagementId === owner.scope.engagementId);
    // Synthetic source revocation leaves engagement administration intact so
    // the real read route must filter the attempt and the open form must hide it.
    await putEntity(database, 'channel', { ...room, revision: (room.revision ?? 1) + 1, memberIds: enabled ? [...new Set([...room.memberIds, owner.actorId])] : room.memberIds.filter(id => id !== owner.actorId) });
    return Response.json({ enabled });
  }
  if (path === '/__fixture__/history' && request.method === 'POST') {
    const memberships = await listEntities<Membership>(database, 'membership');
    const owner = memberships.find(member => member.role === 'admin' && !member.revokedAt);
    assert.ok(owner, 'Bootstrap a fresh team before adding synthetic history.');
    const { templateId } = await request.json() as { templateId: string };
    const template = await getEntity<WorkItem>(database, 'work', templateId);
    assert.ok(template && template.scope.engagementId === owner.scope.engagementId && template.status === 'proposed' && template.accountableOwner.id === owner.actorId);
    const channel = (await listEntities<Channel>(database, 'channel', owner.scope.engagementId)).find(channel => channel.name === 'general');
    assert.ok(channel);
    const messages = 1_000; const workItems = 200; const base = Date.now() - messages * 60_000;
    // These rows represent retained history only. No execution, acceptance,
    // provider receipt or human identity is fabricated by this test control.
    await database.transaction(async sql => {
      for (let index = 0; index < messages; index++) {
        const id = `history-message-${index}`;
        const message: MessageRevision = { id, scope: owner.scope, channelId: channel.id, threadId: id, revision: 1,
          author: { id: owner.actorId, kind: 'human' }, body: `Project update ${index + 1}: reviewed requirements, keyboard navigation, narrow-screen behavior, and the next independent review. ${index === messages - 1 ? 'Reference: ' + 'continuous-project-reference-'.repeat(8) : ''}`,
          mentions: [], createdAt: new Date(base + index * 60_000).toISOString(), causalDepth: 0 };
        await putEntity(sql, 'message', message, true); await putEntity(sql, 'message-revision', { ...message, id: `${id}:1`, messageId: id }, true);
      }
      for (let index = 1; index < workItems; index++) await putEntity(sql, 'work', { ...template, id: `history-work-${index}`,
        title: `Project task ${String(index + 1).padStart(3, '0')} — Review the complete requirements, implementation evidence and accessible delivery for the client team`,
        objective: 'Keep exact evidence, current access and a clear next human decision visible throughout a longer engagement.',
        createdAt: new Date(base + index * 60_000).toISOString(), updatedAt: new Date(base + index * 60_000).toISOString() } satisfies WorkItem, true);
    });
    return Response.json({ messages, workItems, channelId: channel.id });
  }
  if (path === '/__fixture__/identity' && request.method === 'POST') {
    const { url, profile } = await request.json() as { url: string; profile: keyof typeof profiles };
    const authorization = new URL(url);
    assert.equal(authorization.origin, issuer); assert.equal(authorization.pathname, '/authorize');
    assert.equal(authorization.searchParams.get('client_id'), config.clientId);
    assert.equal(authorization.searchParams.get('redirect_uri'), config.redirectUri);
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorization.searchParams.get('scope'), 'openid email profile');
    assert.ok(Object.hasOwn(profiles, profile));
    const nonce = authorization.searchParams.get('nonce'); const challenge = authorization.searchParams.get('code_challenge'); const state = authorization.searchParams.get('state');
    assert.ok(nonce && challenge && state);
    const code = randomUUID(); codes.set(code, { nonce, challenge, profile });
    const callback = new URL(config.redirectUri); callback.search = new URLSearchParams({ code, state }).toString();
    return Response.json({ callback: callback.href });
  }
  if (path === '/__fixture__/state' && request.method === 'GET') return Response.json({ database: database.kind, actors: (await listEntities<{ kind: string }>(database, 'actor')).filter(actor => actor.kind !== 'service').length, engagements: (await listEntities(database, 'engagement')).length, memberships: await listEntities(database, 'membership'), identities: (await database.query('SELECT actor_id FROM identities')).length, exchanges, providerInvocations });
  return new Response('Not found', { status: 404 });
} });
if (sharedReplies && directory) {
  const api = createParticipationApi({ url: apiOrigin, token: serviceToken });
  const workerId = `fixture-${randomUUID()}`;
  const executor = createParticipationExecutor({ api, workerId, journal: new RunJournal(directory), signal: shutdown.signal, runtime: { async respond(input, signal) {
    signal.throwIfAborted(); providerInvocations++;
    return { body: `${input.context.agent.name}: compare discoverability, keyboard navigation, and narrow-screen behavior. Record the chosen approach and test its acceptance criteria before implementation. This is a synthetic browser-fixture response; no provider account was called.`, runtime: 'synthetic-browser-fixture', usage: { inputTokens: 100, outputTokens: 40, costMinor: null } };
  } } });
  server.once('listening', () => { participationLoop = runParticipationLoop({ api, executor, workerId, signal: shutdown.signal, available: () => executor.activeCount === 0, onError: () => {}, pollMs: 100 }); });
}
server.once('error', error => { console.error(error); void close().then(() => process.exit(1), cleanup => { console.error(cleanup); process.exit(1); }); });
realtime = realtimePort ? createRealtimeService({ apiUrl: apiOrigin, serviceToken, webOrigins: origin, host: '127.0.0.1', port: realtimePort }) : undefined;
  // Hocuspocus listen() does not reject on the underlying HTTP server's bind
  // error. Catch that event explicitly before starting the optional service.
  if (realtime) {
    const service = realtime;
    await new Promise<void>((ready, reject) => {
      service.server.httpServer.once('error', reject);
      void service.start().then(() => { service.server.httpServer.removeListener('error', reject); ready(); }, reject);
    });
  }
console.log(`Isolated onboarding fixture ready at ${origin}; ${database.kind}; signed synthetic identities only.`);
} catch (error) { await close(); throw error; }
