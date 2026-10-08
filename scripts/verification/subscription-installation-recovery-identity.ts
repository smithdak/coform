import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createApp } from '../../apps/api/src/app.js';
import type { OidcConfiguration, OidcFetch } from '../../apps/api/src/auth.js';
import type { Database } from '../../packages/persistence/src/index.js';

/** A signed synthetic login for an already retained identity. No session rows
 * are inserted by the fixture and no real issuer or TLS handshake is claimed. */
export async function signInRestoredSubscriptionOwner(input: { database: Database; origin: string; oidc: OidcConfiguration; actorId: string }) {
  const identities = await input.database.query<{ subject: string }>('SELECT subject FROM identities WHERE issuer=$1 AND actor_id=$2', [input.oidc.issuer, input.actorId]);
  assert.equal(identities.length, 1);
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const issuer = input.oidc.issuer;
  let nonce = '', challenge = '', issuerRequests = 0;
  const oidcFetch: OidcFetch = async (url, init) => {
    issuerRequests++;
    if (url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
    if (url === `${issuer}/keys`) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'subscription-restoration-fixture', use: 'sig', alg: 'RS256' }] });
    assert.equal(url, `${issuer}/token`);
    const body = new URLSearchParams(init.body as URLSearchParams);
    assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), challenge);
    const now = Math.floor(Date.now() / 1000), header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'subscription-restoration-fixture' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ iss: issuer, sub: identities[0]!.subject, aud: input.oidc.clientId, iat: now, exp: now + 300, nonce, email: input.oidc.bootstrapEmail, email_verified: true, name: 'Restored synthetic operator' })).toString('base64url');
    const unsigned = `${header}.${payload}`;
    return Response.json({ token_type: 'Bearer', access_token: 'synthetic-local-identity-only', id_token: `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`, expires_in: 300 });
  };
  const app = await createApp({ database: input.database, sessionTokens: {}, seedSample: false, webOrigin: input.origin, secureCookies: false, oidc: input.oidc, oidcFetch });
  const started = await app.request('/api/auth/oidc/start', { method: 'POST', headers: { Origin: input.origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: '{}' });
  assert.equal(started.status, 200);
  const authorization = new URL((await started.json() as { url: string }).url); assert.equal(authorization.origin, issuer);
  nonce = authorization.searchParams.get('nonce')!; challenge = authorization.searchParams.get('code_challenge')!;
  const loginCookie = started.headers.getSetCookie().find(value => value.startsWith('coform_login='))!.split(';')[0]!;
  const callback = await app.request(`/api/auth/oidc/callback?code=synthetic&state=${authorization.searchParams.get('state')}`, { headers: { Cookie: loginCookie } });
  assert.equal(callback.status, 302);
  const cookie = callback.headers.getSetCookie().find(value => value.startsWith('coform_session='))!.split(';')[0]!;
  const session = await app.request('/api/session', { headers: { Cookie: cookie, Origin: input.origin } });
  assert.equal(session.status, 200); assert.equal((await session.json() as { actor: { id: string } }).actor.id, input.actorId);
  return { cookie, issuerRequests, realIssuerCalls: 0 as const };
}
