import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { ISSUER, RESOURCE, SCOPES } from '../../packages/subscription-auth/src/types.js';

/** Signed synthetic OAuth exchanged only through an injected transport. This
 * cannot establish a real account, issuer handshake, model access or allowance. */
export function syntheticSubscriptionAuth(directory: string, selection: { ownerId: string; connectionId: string }) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const clientId = 'oaiapp_coform_installation_fixture', subject = 'coform-installation-synthetic-account';
  const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'installation-fixture', use: 'sig', alg: 'RS256' };
  let nonce = '', challenge = '', exchanges = 0, refreshes = 0;
  function token(extra: Record<string, unknown> = {}) {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: jwk.kid })).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const payload = Buffer.from(JSON.stringify({ iss: ISSUER, aud: clientId, sub: subject, email: 'synthetic-owner@example.test', iat: now, exp: now + 3600, nonce, ...extra })).toString('base64url');
    const unsigned = `${header}.${payload}`;
    return `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), pair.privateKey).toString('base64url')}`;
  }
  const transport: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, 'error');
    const url = String(input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/api/accounts/authorize`, token_endpoint: `${ISSUER}/api/accounts/oauth/token`, jwks_uri: `${ISSUER}/fixture-keys`, revocation_endpoint: `${ISSUER}/fixture-revoke` });
    if (url === `${ISSUER}/fixture-keys`) return Response.json({ keys: [jwk] });
    if (url === `${ISSUER}/fixture-revoke`) return new Response('', { status: 200 });
    assert.equal(url, `${ISSUER}/api/accounts/oauth/token`, 'Synthetic fixture refuses every other network request');
    const body = new URLSearchParams(init?.body as URLSearchParams);
    assert.equal(body.get('client_id'), clientId); assert.equal(body.get('resource'), RESOURCE);
    if (body.get('grant_type') === 'authorization_code') {
      exchanges++;
      assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), challenge);
      assert.equal(body.get('code'), 'synthetic-one-shot-code');
    } else { assert.equal(body.get('grant_type'), 'refresh_token'); refreshes++; }
    return Response.json({ access_token: token({ aud: RESOURCE, client_id: clientId, scope: SCOPES }), id_token: token(), refresh_token: 'synthetic-refresh-never-an-account-credential', token_type: 'Bearer', scope: SCOPES, expires_in: 3600, earliest_refresh_at: Math.floor(Date.now() / 1000) });
  };
  const auth = createSubscriptionAuth({ directory, fetch: transport });
  return {
    auth,
    async connect() {
      const redirectUri = 'http://127.0.0.1:1455/auth/callback';
      const started = await auth.beginAuthorization({ ...selection, label: 'Synthetic installed ChatGPT plan', redirectUri });
      const authorization = new URL(started.authorizationUrl);
      nonce = authorization.searchParams.get('nonce')!; challenge = authorization.searchParams.get('code_challenge')!;
      assert.ok(nonce && challenge);
      return auth.completeAuthorization({ ...selection, callbackUrl: `${redirectUri}?${new URLSearchParams({ state: authorization.searchParams.get('state')!, code: 'synthetic-one-shot-code', client_id: clientId })}` });
    },
    counts: () => ({ syntheticExchanges: exchanges, syntheticRefreshes: refreshes, realAccountCalls: 0 as const }),
  };
}
