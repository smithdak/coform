import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createDatabase, getEntity, listEntities, putEntity, type Database, type Row } from '@coform/persistence';
import type { Actor, Channel, Membership, Scope } from '@coform/contracts';
import { createApp } from '../src/app.js';
import type { OidcFetch } from '../src/auth.js';

const origin = 'https://coform.example';
const issuer = 'https://identity.example';
const config = { issuer, clientId: 'coform-test', clientSecret: 'isolated-test-secret', redirectUri: `${origin}/api/auth/oidc/callback`, bootstrapEmail: 'owner@example.com', label: 'Team identity' };
const schema = `coform_identity_${randomUUID().replaceAll('-', '')}`;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const wrongKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>;
type Profile = { sub?: string; email?: string; email_verified?: boolean; name?: string; nonce?: string; aud?: string; iss?: string; exp?: number; badSignature?: boolean };
const codes = new Map<string, { nonce: string; challenge: string; profile: Profile }>();
let exchanges = 0;
const transport: OidcFetch = async (url, init) => {
  const target = new URL(url);
  if (target.href === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
  if (target.href === `${issuer}/keys`) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test-key', use: 'sig', alg: 'RS256' }] });
  if (target.href !== `${issuer}/token`) throw new Error(`Unexpected external identity request: ${target.href}`);
  exchanges++;
  const body = new URLSearchParams(init.body as URLSearchParams);
  const entry = codes.get(body.get('code') ?? '');
  if (!entry) return Response.json({ error: 'invalid_grant' }, { status: 400 });
  codes.delete(body.get('code')!);
  expect(body.get('redirect_uri')).toBe(config.redirectUri);
  expect(body.get('client_id')).toBe(config.clientId);
  expect(body.get('client_secret')).toBe(config.clientSecret);
  expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(entry.challenge);
  const timestamp = Math.floor(Date.now() / 1000);
  const { badSignature, ...profile } = entry.profile;
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss: issuer, sub: 'owner-subject', aud: config.clientId, iat: timestamp, exp: timestamp + 300, nonce: entry.nonce, email: 'owner@example.com', email_verified: true, name: 'Owner', ...profile })).toString('base64url');
  const unsigned = `${header}.${payload}`;
  const signature = sign('RSA-SHA256', Buffer.from(unsigned), badSignature ? wrongKey : privateKey).toString('base64url');
  return Response.json({ token_type: 'Bearer', access_token: 'discarded-provider-access-token', id_token: `${unsigned}.${signature}`, expires_in: 300 });
};
const options = () => ({ database, sessionTokens: {}, webOrigin: origin, secureCookies: true, oidc: config, oidcFetch: transport });
const request = (path: string, method = 'GET', body?: unknown, cookie = '', key = randomUUID()) => app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const cookie = (response: Response, name: string) => response.headers.getSetCookie().find(value => value.startsWith(`${name}=`))?.split(';')[0] ?? '';
async function json<T>(response: Response, status = 200): Promise<T> { const result = await response.json(); expect(response.status, JSON.stringify(result)).toBe(status); return result as T; }
async function start(invitation?: string, existing = '') {
  const response = await request('/api/auth/oidc/start', 'POST', invitation ? { invitation } : {}, existing);
  const result = await json<{ url: string }>(response);
  const url = new URL(result.url);
  expect(url.origin).toBe(issuer); expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  expect(url.searchParams.get('scope')).toBe('openid email profile');
  expect(response.headers.get('set-cookie')).toContain('HttpOnly'); expect(response.headers.get('set-cookie')).toContain('Secure'); expect(response.headers.get('set-cookie')).toContain('SameSite=Lax');
  return { url, browser: cookie(response, 'coform_login') };
}
function callback(login: Awaited<ReturnType<typeof start>>, profile: Profile = {}) {
  const code = randomUUID();
  codes.set(code, { nonce: login.url.searchParams.get('nonce')!, challenge: login.url.searchParams.get('code_challenge')!, profile });
  return `/api/auth/oidc/callback?code=${code}&state=${login.url.searchParams.get('state')}`;
}
async function login(profile: Profile = {}, invitation?: string) {
  const flow = await start(invitation);
  return app.request(callback(flow, profile), { headers: { Cookie: flow.browser } });
}
async function boot() {
  const response = await login(); expect(response.headers.get('location')).toBe(origin);
  const owner = cookie(response, 'coform_session');
  const created = await json<{ scope: Scope }>(await request('/api/onboarding', 'POST', { organizationName: 'Private Studio', workspaceName: 'Delivery', clientName: 'Real client', engagementName: 'First engagement' }, owner), 201);
  const channels = await listEntities<Channel>(database, 'channel', created.scope.engagementId);
  return { owner, scope: created.scope, channels };
}
async function invite(owner: string, scope: Scope, channelIds: string[], email = 'teammate@example.com', role = 'member', key = randomUUID()) {
  const body = { email, role, channelIds };
  const response = await request(`/api/engagements/${scope.engagementId}/invitations`, 'POST', body, owner, key);
  const result = await json<{ id: string; url: string }>(response, 201);
  return { ...result, token: new URL(result.url).hash.slice('#invitation='.length), body, key };
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,identities,invitations,login_transactions RESTART IDENTITY');
  codes.clear(); exchanges = 0; app = await createApp(options());
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

it('onboards a fresh verified owner through signed OIDC and persists a real workspace without seed actors or tokens', async () => {
  expect(await listEntities(database, 'actor')).toEqual([]);
  expect(await json(await request('/api/auth/config'))).toEqual({ oidc: { label: 'Team identity' }, localTokensEnabled: false });
  const flow = await start(); const redirect = callback(flow);
  app = await createApp(options()); // State survives application restart.
  const response = await app.request(redirect, { headers: { Cookie: flow.browser } });
  expect(response.headers.get('location')).toBe(origin);
  const owner = cookie(response, 'coform_session');
  expect(owner).toBeTruthy(); expect(response.headers.getSetCookie().find(value => value.startsWith('coform_session='))).toContain('Secure');
  expect(await json(await request('/api/session', 'GET', undefined, owner))).toMatchObject({ onboarding: { required: true }, workspaces: [] });
  const input = { organizationName: 'Private Studio', workspaceName: 'Delivery', clientName: 'Real client', engagementName: 'First engagement' };
  const [first, replay] = await Promise.all([request('/api/onboarding', 'POST', input, owner), request('/api/onboarding', 'POST', input, owner)]);
  expect(await json(first, 201)).toEqual(await json(replay, 201));
  const session = await json<{ actor: Actor; memberships: Membership[]; workspaces: { name: string }[] }>(await request('/api/session', 'GET', undefined, owner));
  expect(session.workspaces[0]?.name).toBe('Delivery'); expect(session.memberships[0]?.role).toBe('admin');
  const scope = session.memberships[0]!.scope;
  expect(await database.query("SELECT client_id,engagement_id FROM entities WHERE kind='installation' AND id='private-team'"))
    .toEqual([{ client_id: scope.clientId, engagement_id: scope.engagementId }]);
  expect(await listEntities(database, 'installation', scope.engagementId)).toEqual([await getEntity(database, 'installation', 'private-team')]);
  expect(await listEntities(database, 'engagement')).toHaveLength(1); expect(await listEntities(database, 'channel')).toHaveLength(5);
  expect((await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'human')).toHaveLength(1); expect(await listEntities(database, 'work')).toEqual([]);
  const team = (await listEntities<Membership>(database, 'membership', scope.engagementId)).filter(member => member.role === 'agent');
  expect(team).toHaveLength(12); expect(team.filter(member => member.agencyTeam?.level === 'lead')).toHaveLength(3);
  for (const kind of ['run', 'budget-reservation', 'delegation-mandate', 'subscription-consent', 'participation-policy']) expect(await listEntities(database, kind)).toEqual([]);
  expect((await database.query<{ count: number }>('SELECT count(*)::int AS count FROM identities'))[0]?.count).toBe(1);
  expect((await database.query<{ token_hash: string }>('SELECT token_hash FROM sessions'))[0]?.token_hash).not.toContain(owner.split('=')[1]);
  expect((await request('/api/auth/session', 'POST', { token: 'anything-at-least-sixteen-characters' })).status).toBe(401);
});

it('an authenticated owner can replay onboarding to repair only empty legacy installation indexes without changing retained records', async () => {
  const { owner, scope } = await boot();
  await database.query("UPDATE entities SET client_id='',engagement_id='' WHERE kind='installation' AND id='private-team'");
  const retained = await database.query("SELECT body,revision,created_at::text,updated_at::text FROM entities WHERE kind='installation' AND id='private-team'");
  const events = await database.query('SELECT * FROM outbox ORDER BY sequence');
  const input = { organizationName: 'Ignored replacement', workspaceName: 'Ignored replacement', clientName: 'Ignored replacement', engagementName: 'Ignored replacement' };
  expect((await request('/api/onboarding', 'POST', input)).status).toBe(401);
  expect(await database.query("SELECT client_id,engagement_id FROM entities WHERE kind='installation' AND id='private-team'"))
    .toEqual([{ client_id: '', engagement_id: '' }]);
  expect(await json(await request('/api/onboarding', 'POST', input, owner), 201)).toEqual({ scope });
  expect(await database.query("SELECT client_id,engagement_id FROM entities WHERE kind='installation' AND id='private-team'"))
    .toEqual([{ client_id: scope.clientId, engagement_id: scope.engagementId }]);
  expect(await database.query("SELECT body,revision,created_at::text,updated_at::text FROM entities WHERE kind='installation' AND id='private-team'"))
    .toEqual(retained);
  expect(await database.query('SELECT * FROM outbox ORDER BY sequence')).toEqual(events);
  expect(await listEntities(database, 'engagement')).toHaveLength(1);
  // A different nonempty scope is corruption, not the known bootstrap defect.
  await database.query("UPDATE entities SET client_id='unexpected-client' WHERE kind='installation' AND id='private-team'");
  expect(await json(await request('/api/onboarding', 'POST', input, owner), 201)).toEqual({ scope });
  expect((await database.query("SELECT client_id FROM entities WHERE kind='installation' AND id='private-team'"))[0]?.client_id).toBe('unexpected-client');
});

it.each([
  { profile: { email: 'stranger@example.com' }, error: 'INVITATION_REQUIRED' },
  { profile: { email_verified: false }, error: 'VERIFIED_EMAIL_REQUIRED' },
  { profile: { nonce: 'forged-nonce' }, error: 'SIGN_IN_FAILED' },
  { profile: { aud: 'another-client' }, error: 'SIGN_IN_FAILED' },
  { profile: { iss: 'https://another-issuer.example' }, error: 'SIGN_IN_FAILED' },
  { profile: { exp: 1 }, error: 'SIGN_IN_FAILED' },
  { profile: { badSignature: true }, error: 'SIGN_IN_FAILED' },
])('rejects invalid or unauthorized identity: $error $profile', async ({ profile, error }) => {
  const response = await login(profile);
  expect(response.headers.get('location')).toBe(`${origin}/?authError=${error}`); expect(cookie(response, 'coform_session')).toBe('');
  expect(await listEntities(database, 'actor')).toEqual([]); expect(await database.query('SELECT * FROM identities')).toEqual([]);
});

it('binds state to the initiating browser, expires it, and prevents callback replay', async () => {
  const flow = await start(); const path = callback(flow);
  const wrongBrowser = await start();
  const rejected = await app.request(path, { headers: { Cookie: wrongBrowser.browser } });
  expect(rejected.headers.get('location')).toContain('LOGIN_EXPIRED'); expect(exchanges).toBe(0);
  const response = await app.request(path, { headers: { Cookie: flow.browser } }); expect(cookie(response, 'coform_session')).toBeTruthy();
  const replay = await app.request(path, { headers: { Cookie: flow.browser } }); expect(replay.headers.get('location')).toContain('LOGIN_EXPIRED'); expect(exchanges).toBe(1);
  const expired = await start(); await database.query("UPDATE login_transactions SET expires_at = clock_timestamp() - interval '1 second'");
  expect((await app.request(callback(expired), { headers: { Cookie: expired.browser } })).headers.get('location')).toContain('LOGIN_EXPIRED');
  expect((await app.request('/api/auth/oidc/start', { method: 'POST', body: '{}' })).status).toBe(403);
});

it('does not auto-link a different subject with the owner email after bootstrap', async () => {
  await boot();
  const response = await login({ sub: 'different-subject-same-email' });
  expect(response.headers.get('location')).toContain('INVITATION_REQUIRED'); expect((await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'human')).toHaveLength(1);
});

it('accepts one invited identity with selected channels and prevents unauthorized setup, invitation creation, and replay', async () => {
  const { owner, scope, channels } = await boot();
  const invitation = await invite(owner, scope, [channels[0]!.id]);
  const wrong = await login({ sub: 'wrong-subject', email: 'wrong@example.com' }, invitation.token);
  expect(wrong.headers.get('location')).toContain('INVITATION_UNAVAILABLE');
  const accepted = await login({ sub: 'teammate', email: 'teammate@example.com', name: 'Teammate' }, invitation.token);
  expect(accepted.headers.get('location')).toBe(origin);
  const member = cookie(accepted, 'coform_session');
  const session = await json<{ actor: Actor; memberships: Membership[] }>(await request('/api/session', 'GET', undefined, member));
  expect(session.memberships[0]).toMatchObject({ role: 'member', channelIds: [channels[0]!.id] });
  expect((await request(`/api/channels/${channels[0]!.id}/messages`, 'GET', undefined, member)).status).toBe(200);
  expect((await request(`/api/channels/${channels[1]!.id}/messages`, 'GET', undefined, member)).status).toBe(403);
  expect((await request(`/api/engagements/${scope.engagementId}/invitations`, 'POST', invitation.body, member)).status).toBe(403);
  expect((await request('/api/onboarding', 'POST', { organizationName: 'Hijack', workspaceName: 'Hijack', clientName: 'Hijack', engagementName: 'Hijack' }, member)).status).toBe(403);
  expect((await login({ sub: 'teammate', email: 'teammate@example.com' }, invitation.token)).headers.get('location')).toContain('INVITATION_UNAVAILABLE');
  expect(cookie(await login({ sub: 'teammate', email: 'teammate@example.com' }), 'coform_session')).toBeTruthy();
  const listing = await json<{ invitations: Record<string, unknown>[] }>(await request(`/api/engagements/${scope.engagementId}/invitations`, 'GET', undefined, owner));
  expect(listing.invitations[0]?.accepted_at).toBeTruthy(); expect(listing.invitations[0]).not.toHaveProperty('token_hash');
});

it.each(['revoked', 'expired', 'inviter-revoked', 'channel-removed'] as const)('invalidates an invitation after %s', async kind => {
  const { owner, scope, channels } = await boot(); const invitation = await invite(owner, scope, [channels[0]!.id]);
  if (kind === 'revoked') expect((await request(`/api/engagements/${scope.engagementId}/invitations/${invitation.id}`, 'DELETE', undefined, owner)).status).toBe(200);
  if (kind === 'expired') await database.query("UPDATE invitations SET expires_at = clock_timestamp() - interval '1 second'");
  if (kind === 'inviter-revoked') {
    const permission = (await listEntities<Membership>(database, 'membership')).find(member => member.role === 'admin')!;
    await putEntity(database, 'membership', { ...permission, revokedAt: new Date().toISOString() });
  }
  if (kind === 'channel-removed') await putEntity(database, 'channel', { ...channels[0]!, memberIds: [] });
  const response = await login({ sub: 'teammate', email: 'teammate@example.com' }, invitation.token);
  expect(cookie(response, 'coform_session')).toBe(''); expect(response.headers.get('location')).toContain('authError=');
  expect((await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'human')).toHaveLength(1);
});

it('limits clients to selected client channels and refuses internal channel invitations', async () => {
  const { owner, scope, channels } = await boot();
  expect((await request(`/api/engagements/${scope.engagementId}/invitations`, 'POST', { email: 'client@example.com', role: 'guest', channelIds: [channels[0]!.id] }, owner)).status).toBe(403);
  const room = { ...channels[0]!, id: 'client-review', visibility: 'client' as const };
  await putEntity(database, 'channel', room);
  const permission = (await listEntities<Membership>(database, 'membership')).find(member => member.role === 'admin')!;
  await putEntity(database, 'membership', { ...permission, channelIds: [...permission.channelIds, room.id] });
  const invitation = await invite(owner, scope, [room.id], 'client@example.com', 'guest');
  const response = await login({ sub: 'client', email: 'client@example.com' }, invitation.token); const client = cookie(response, 'coform_session');
  expect(client).toBeTruthy();
  expect((await request(`/api/channels/${room.id}/messages`, 'GET', undefined, client)).status).toBe(200);
  expect((await request(`/api/channels/${channels[0]!.id}/messages`, 'GET', undefined, client)).status).toBe(403);
  expect((await request(`/api/engagements/${scope.engagementId}/invitations`, 'GET', undefined, client)).status).toBe(403);
});

it('does not elevate existing members through invitations and revalidates admin authority for cached invitation receipts', async () => {
  const { owner, scope, channels } = await boot(); const invitation = await invite(owner, scope, [channels[0]!.id]);
  await login({ sub: 'teammate', email: 'teammate@example.com' }, invitation.token);
  const elevation = await invite(owner, scope, [channels[0]!.id], 'teammate@example.com', 'admin');
  expect((await login({ sub: 'teammate', email: 'teammate@example.com' }, elevation.token)).headers.get('location')).toContain('ALREADY_MEMBER');
  expect((await listEntities<Membership>(database, 'membership')).filter(member => member.role !== 'agent').map(member => member.role).sort()).toEqual(['admin', 'member']);
  const ownerPermission = (await listEntities<Membership>(database, 'membership')).find(member => member.role === 'admin')!;
  await putEntity(database, 'membership', { ...ownerPermission, role: 'member' });
  expect((await request(`/api/engagements/${scope.engagementId}/invitations`, 'POST', invitation.body, owner, invitation.key)).status).toBe(403);
});

it.each(['channel-removed', 'membership-channel-removed', 'channel-archived'] as const)('rechecks %s before replaying a private invitation receipt and preserves the original on restored access', async change => {
  const { owner, scope, channels } = await boot(); const room = channels[0]!;
  const invitation = await invite(owner, scope, [room.id]);
  const [original] = await database.query<{ id: string; token_hash: string; expires_at: Date | string; channel_ids: string[] }>('SELECT id,token_hash,expires_at,channel_ids FROM invitations WHERE id = $1', [invitation.id]);
  const permission = (await listEntities<Membership>(database, 'membership')).find(member => member.role === 'admin')!;
  if (change === 'channel-removed') await putEntity(database, 'channel', { ...room, memberIds: [] });
  if (change === 'membership-channel-removed') await putEntity(database, 'membership', { ...permission, channelIds: [] });
  if (change === 'channel-archived') await putEntity(database, 'channel', { ...room, archivedAt: new Date().toISOString() });
  const denied = await request(`/api/engagements/${scope.engagementId}/invitations`, 'POST', invitation.body, owner, invitation.key);
  expect(denied.status).toBe(403); const deniedBody = await denied.json(); expect(deniedBody).not.toHaveProperty('url'); expect(JSON.stringify(deniedBody)).not.toContain(invitation.token);
  const eligibility = await json<{ receiptAccess: { id: string; available: boolean } }>(await request(`/api/engagements/${scope.engagementId}/invitations?receiptId=${invitation.id}`, 'GET', undefined, owner));
  expect(eligibility.receiptAccess).toEqual({ id: invitation.id, available: false }); expect(JSON.stringify(eligibility)).not.toContain(invitation.token);
  await putEntity(database, 'channel', room); await putEntity(database, 'membership', permission);
  const replay = await json<{ id: string; url: string }>(await request(`/api/engagements/${scope.engagementId}/invitations`, 'POST', invitation.body, owner, invitation.key), 201);
  expect(replay).toMatchObject({ id: invitation.id, url: invitation.url });
  const eligible = await json<{ receiptAccess: { id: string; available: boolean } }>(await request(`/api/engagements/${scope.engagementId}/invitations?receiptId=${invitation.id}`, 'GET', undefined, owner));
  expect(eligible.receiptAccess).toEqual({ id: invitation.id, available: true }); expect(JSON.stringify(eligible)).not.toContain(invitation.token);
  expect(await database.query('SELECT id,token_hash,expires_at,channel_ids FROM invitations')).toEqual([original]);
});

it('authorizes saved invitation link display only for its creator and live exact-scope invitation', async () => {
  const { owner, scope, channels } = await boot(); const invitation = await invite(owner, scope, [channels[0]!.id]);
  const adminInvite = await invite(owner, scope, [channels[0]!.id], 'admin@example.com', 'admin');
  const administrator = cookie(await login({ sub: 'second-admin', email: 'admin@example.com' }, adminInvite.token), 'coform_session');
  const read = async (id: string, session = owner) => json<{ receiptAccess: { id: string; available: boolean } }>(await request(`/api/engagements/${scope.engagementId}/invitations?receiptId=${id}`, 'GET', undefined, session));
  expect((await read(invitation.id, administrator)).receiptAccess.available).toBe(false);
  expect((await read(adminInvite.id)).receiptAccess.available).toBe(false); // accepted
  expect((await read('not-an-invitation')).receiptAccess.available).toBe(false);
  await database.query("UPDATE invitations SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [invitation.id]);
  expect((await read(invitation.id)).receiptAccess.available).toBe(false);
  const revoked = await invite(owner, scope, [channels[0]!.id], 'revoked@example.com');
  await request(`/api/engagements/${scope.engagementId}/invitations/${revoked.id}`, 'DELETE', undefined, owner);
  expect((await read(revoked.id)).receiptAccess.available).toBe(false);
  const changed = await invite(owner, scope, [channels[0]!.id], 'changed-scope@example.com');
  await database.query("UPDATE invitations SET scope = jsonb_set(scope,'{workspaceId}','\"another-workspace\"') WHERE id = $1", [changed.id]);
  expect((await read(changed.id)).receiptAccess.available).toBe(false);
});

it.skipIf(!process.env['TEST_DATABASE_URL']).each(['session-logout', 'invitation-expiry'] as const)('does not publish saved-link eligibility after %s during the current channel walk', async change => {
  const { owner, scope, channels } = await boot(); const invitation = await invite(owner, scope, [channels[0]!.id]);
  let reached!: () => void, resume!: () => void;
  const entered = new Promise<void>(resolve => { reached = resolve; }), release = new Promise<void>(resolve => { resume = resolve; }); let armed = false;
  const observed: Database = { ...database, transaction: action => database.transaction(sql => action({
    async query<T extends Row>(statement: string, parameters?: unknown[]) {
      const rows = await sql.query<T>(statement, parameters);
      if (armed && parameters?.[0] === 'channel' && parameters[1] === channels[0]!.id) { armed = false; reached(); await release; }
      return rows;
    },
  })) };
  app = await createApp({ ...options(), database: observed });
  let expiresAt = 0;
  if (change === 'invitation-expiry') {
    const [row] = await database.query<{ expires_ms: string }>("UPDATE invitations SET expires_at=clock_timestamp()+interval '1 second' WHERE id = $1 RETURNING (extract(epoch FROM expires_at)*1000)::text AS expires_ms", [invitation.id]);
    expiresAt = Number(row!.expires_ms);
  }
  armed = true;
  const pending = request(`/api/engagements/${scope.engagementId}/invitations?receiptId=${invitation.id}`, 'GET', undefined, owner);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([entered, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Invitation channel walk did not reach its gate')), 2000); })]);
    if (change === 'session-logout') expect((await request('/api/auth/session', 'DELETE', undefined, owner)).status).toBe(200);
    else await new Promise(resolve => setTimeout(resolve, Math.max(0, expiresAt - Date.now()) + 20));
  } finally { if (timer) clearTimeout(timer); resume(); }
  const response = await pending;
  if (change === 'session-logout') expect(await json(response, 401)).toMatchObject({ error: { code: 'SESSION_EXPIRED' } });
  else expect(await json(response)).toMatchObject({ receiptAccess: { id: invitation.id, available: false } });
});

it('revokes the session on logout and refuses owner setup from an expired session', async () => {
  const response = await login(); const owner = cookie(response, 'coform_session');
  expect((await request('/api/auth/session', 'DELETE', undefined, owner)).status).toBe(200);
  expect((await request('/api/session', 'GET', undefined, owner)).status).toBe(401);
  expect((await request('/api/onboarding', 'POST', { organizationName: 'No', workspaceName: 'No', clientName: 'No', engagementName: 'No' }, owner)).status).toBe(401);
});

it('fails closed on unsafe identity configuration', async () => {
  await expect(createApp({ ...options(), secureCookies: false })).rejects.toThrow('secure cookies');
  await expect(createApp({ ...options(), oidc: { ...config, redirectUri: 'https://evil.example/api/auth/oidc/callback' } })).rejects.toThrow('share an origin');
  await expect(createApp({ ...options(), oidc: { ...config, issuer: 'http://identity.example' } })).rejects.toThrow('HTTPS issuer');
  expect(await getEntity(database, 'installation', 'private-team')).toBeUndefined();
});
