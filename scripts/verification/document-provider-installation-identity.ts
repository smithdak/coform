import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createApp } from '../../apps/api/src/app.js';
import type { OidcConfiguration, OidcFetch } from '../../apps/api/src/auth.js';
import type { Actor, Membership, Scope, Channel } from '../../packages/contracts/src/index.js';
import { listEntities, type Database } from '../../packages/persistence/src/index.js';
import { assertFreshTeamActors } from '../delivery-setup/fixture.js';

/** Deliberately in-process signed synthetic OIDC bootstrap on the disposable
 * installed database. This proves no installed issuer/TLS handshake. Subsequent
 * session/configuration requests go through the actual container API. */
export async function bootstrapDocumentInstallationTeam(input: { database: Database; origin: string; oidc: OidcConfiguration }) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let nonce = '', challenge = '', issuerRequests = 0;
  const issuer = input.oidc.issuer;
  const oidcFetch: OidcFetch = async (url, init) => {
    issuerRequests++;
    if (url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
    if (url === `${issuer}/keys`) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'document-installation-fixture', use: 'sig', alg: 'RS256' }] });
    assert.equal(url, `${issuer}/token`);
    const body = new URLSearchParams(init.body as URLSearchParams);
    assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), challenge);
    const now = Math.floor(Date.now() / 1000), header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'document-installation-fixture' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ iss: issuer, sub: `synthetic-owner-${randomUUID()}`, aud: input.oidc.clientId, iat: now, exp: now + 300, nonce, email: input.oidc.bootstrapEmail, email_verified: true, name: 'Disposable installation operator' })).toString('base64url');
    const unsigned = `${header}.${payload}`;
    return Response.json({ token_type: 'Bearer', access_token: 'synthetic-local-identity-only', id_token: `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`, expires_in: 300 });
  };
  const app = await createApp({ database: input.database, sessionTokens: {}, seedSample: false, webOrigin: input.origin, secureCookies: false, oidc: input.oidc, oidcFetch });
  const request = (path: string, body?: unknown, cookie = '') => app.request(path, { method: body === undefined ? 'GET' : 'POST', headers: { Cookie: cookie, Origin: input.origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const started = await request('/api/auth/oidc/start', {}); assert.equal(started.status, 200);
  const authorization = new URL((await started.json() as { url: string }).url); assert.equal(authorization.origin, issuer);
  nonce = authorization.searchParams.get('nonce')!; challenge = authorization.searchParams.get('code_challenge')!;
  const loginCookie = started.headers.getSetCookie().find(value => value.startsWith('coform_login='))!.split(';')[0]!;
  const callback = await app.request(`/api/auth/oidc/callback?code=synthetic&state=${authorization.searchParams.get('state')}`, { headers: { Cookie: loginCookie } });
  assert.equal(callback.status, 302);
  const cookie = callback.headers.getSetCookie().find(value => value.startsWith('coform_session='))!.split(';')[0]!;
  const onboarded = await request('/api/onboarding', { organizationName: 'Disposable document team', workspaceName: 'Private specialists', clientName: 'Synthetic client', engagementName: 'First document configuration' }, cookie); assert.equal(onboarded.status, 201);
  const scope = (await onboarded.json() as { scope: Scope }).scope;
  const session = await (await request('/api/session', undefined, cookie)).json() as { actor: Actor };
  const channels = await listEntities<Channel>(input.database, 'channel', scope.engagementId);
  const created = await request(`/api/engagements/${scope.engagementId}/agents`, { name: 'Document specialist', role: 'Prepare bounded reviewable documents', channelIds: [channels[0]!.id] }, cookie); assert.equal(created.status, 201);
  const agent = await created.json() as { agent: Actor; membership: Membership };
  assert.notEqual(scope.engagementId, 'eng-northstar'); assert.notEqual(session.actor.id, 'human-alex'); await assertFreshTeamActors(input.database, scope, session.actor, agent.agent, ['service-worker']);
  return { scope, owner: session.actor, agent: agent.agent, cookie, issuerRequests };
}
