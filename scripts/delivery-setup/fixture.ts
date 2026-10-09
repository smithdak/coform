import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { Actor, Channel, EngineeringConfiguration, Membership, Scope } from '../../packages/contracts/src/index.js';
import type { DeliveryConfiguration } from '../../packages/delivery/src/index.js';
import { defaultAgencyTeam } from '../../packages/domain/src/agency-team.js';
import { createApp, type AppOptions } from '../../apps/api/src/app.js';
import type { OidcFetch } from '../../apps/api/src/auth.js';
import { listEntities, type Database } from '../../packages/persistence/src/index.js';

/** Fresh onboarding installs the declared agency identities, never sample people
 * or work. The fixture's explicitly created specialist is one additional actor. */
export async function assertFreshTeamActors(database: Database, scope: Scope, owner: Actor, specialist: Actor, expectedServiceIds: readonly string[] = []) {
  const actors = await listEntities<Actor>(database, 'actor');
  const members = await listEntities<Membership>(database, 'membership', scope.engagementId);
  const team = members.filter(member => member.agencyTeam);
  assert.deepEqual(actors.filter(actor => actor.kind === 'human').map(actor => actor.id), [owner.id]);
  assert.deepEqual(actors.filter(actor => actor.kind === 'service').map(actor => actor.id).sort(), [...expectedServiceIds].sort());
  assert.equal(owner.kind, 'human'); assert.equal(specialist.kind, 'agent');
  assert.equal(team.length, defaultAgencyTeam.roles.length);
  assert.deepEqual(team.map(member => member.agencyTeam!.roleId).sort(), defaultAgencyTeam.roles.map(role => role.id).sort());
  for (const role of defaultAgencyTeam.roles) {
    const member = team.find(value => value.agencyTeam!.roleId === role.id)!;
    assert.equal(member.role, 'agent'); assert.equal(member.revokedAt, undefined); assert.deepEqual(member.scope, scope);
    assert.equal(member.agencyTeam!.definitionId, defaultAgencyTeam.id); assert.equal(member.agencyTeam!.definitionVersion, defaultAgencyTeam.version);
    assert.equal(member.agencyTeam!.department, role.department); assert.equal(member.agencyTeam!.level, role.level);
    const actor = actors.find(value => value.id === member.actorId); assert.equal(actor?.kind, 'agent'); assert.equal(actor?.name, role.name);
  }
  assert.ok(!team.some(member => member.actorId === specialist.id));
  assert.deepEqual(actors.find(actor => actor.id === specialist.id), specialist);
  assert.deepEqual(actors.map(actor => actor.id).sort(), [owner.id, specialist.id, ...team.map(member => member.actorId), ...expectedServiceIds].sort());
}

/** Synthetic signed IdP, ordinary fresh-team onboarding and agent creation.
 * No seeded actors, test session tokens or fabricated acceptance records. */
export async function freshDeliveryTeam(database: Database) {
  const origin = 'https://delivery-setup.example', issuer = 'https://delivery-id.example';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }); let nonce = '', challenge = '';
  const oidcFetch: OidcFetch = async (url, init) => {
    if (url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
    if (url === `${issuer}/keys`) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'delivery-test', use: 'sig', alg: 'RS256' }] });
    assert.equal(url, `${issuer}/token`); const body = new URLSearchParams(init.body as URLSearchParams);
    assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), challenge);
    const now = Math.floor(Date.now() / 1000), header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'delivery-test' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ iss: issuer, sub: 'fresh-delivery-owner', aud: 'delivery-test', iat: now, exp: now + 300, nonce, email: 'delivery-owner@example.com', email_verified: true, name: 'Fresh delivery operator' })).toString('base64url');
    const unsigned = `${header}.${payload}`;
    return Response.json({ token_type: 'Bearer', access_token: 'discarded-synthetic-access-token', id_token: `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`, expires_in: 300 });
  };
  const options = { database, seedSample: false, sessionTokens: {}, webOrigin: origin, secureCookies: true, oidc: { issuer, clientId: 'delivery-test', clientSecret: 'synthetic-only', redirectUri: `${origin}/api/auth/oidc/callback`, bootstrapEmail: 'delivery-owner@example.com', label: 'Synthetic identity fixture' }, oidcFetch };
  let app = await createApp(options);
  const request = async (path: string, body?: unknown, cookie = '') => app.request(path, { method: body === undefined ? 'GET' : 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const login = await request('/api/auth/oidc/start', {}), authorization = new URL((await login.json() as { url: string }).url);
  nonce = authorization.searchParams.get('nonce')!; challenge = authorization.searchParams.get('code_challenge')!;
  const callback = await app.request(`/api/auth/oidc/callback?code=synthetic&state=${authorization.searchParams.get('state')}`, { headers: { Cookie: login.headers.getSetCookie().find(value => value.startsWith('coform_login='))!.split(';')[0]! } });
  const cookie = callback.headers.getSetCookie().find(value => value.startsWith('coform_session='))!.split(';')[0]!;
  const onboard = await request('/api/onboarding', { organizationName: 'Delivery setup team', workspaceName: 'Private work', clientName: 'Fresh client', engagementName: 'First application' }, cookie); assert.equal(onboard.status, 201);
  const scope = (await onboard.json() as { scope: Scope }).scope;
  const session = await (await request('/api/session', undefined, cookie)).json() as { actor: Actor; memberships: Membership[] };
  const channels = await listEntities<Channel>(database, 'channel', scope.engagementId);
  const created = await request(`/api/engagements/${scope.engagementId}/agents`, { name: 'Implementation specialist', role: 'Engineering', channelIds: [channels[0]!.id] }, cookie); assert.equal(created.status, 201);
  const agent = await created.json() as { agent: Actor; membership: Membership };
  assert.notEqual(scope.engagementId, 'eng-northstar'); assert.notEqual(session.actor.id, 'human-alex'); await assertFreshTeamActors(database, scope, session.actor, agent.agent);
  return { origin, scope, cookie, owner: session.actor, agent,
    transport: async (url: string, init: RequestInit) => { const target = new URL(url); assert.equal(target.origin, origin); assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error'); return app.request(target.pathname, init); },
    configure: async (engineering: EngineeringConfiguration, delivery?: DeliveryConfiguration, deliveryServiceToken?: string, runtime: Pick<AppOptions, 'engineeringServiceToken' | 'subscriptionObserver' | 'executionLimits'> = {}) => { app = await createApp({ ...options, engineering, ...(delivery ? { delivery } : {}), ...(deliveryServiceToken ? { deliveryServiceToken } : {}), ...runtime }); },
    request: (path: string, init?: RequestInit) => app.request(path, init),
    fetch: (request: Request) => app.fetch(request),
  };
}
