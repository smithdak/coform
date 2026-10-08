import { createHash, createPublicKey, timingSafeEqual, verify, type JsonWebKey } from 'node:crypto';
import { z } from 'zod';
import { ISSUER, fail, type Credentials } from './types.js';

export type AuthTransport = { fetch: typeof fetch; now: () => number };
export type Discovery = { authorization_endpoint: string; token_endpoint: string; jwks_uri: string; revocation_endpoint: string };
function parseJson(raw: string, code: string): unknown { try { return JSON.parse(raw); } catch { fail(code); } }
const official = (input: string) => {
  const url = new URL(input);
  if (url.origin !== ISSUER || url.username || url.password || url.hash) fail('SUBSCRIPTION_ENDPOINT_REFUSED');
  return url.toString();
};
export async function boundedResponse(response: Response, max = 128_000): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader(); let count = 0; const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break;
      count += next.value.length; if (count > max) fail('SUBSCRIPTION_RESPONSE_TOO_LARGE'); chunks.push(next.value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { await reader.cancel().catch(() => undefined); }
}
export async function request(transport: AuthTransport, url: string, init: RequestInit, signal: AbortSignal): Promise<{ status: number; body: string }> {
  signal.throwIfAborted();
  try {
    const response = await transport.fetch(official(url), { ...init, redirect: 'error', signal });
    return { status: response.status, body: await boundedResponse(response) };
  } catch { fail(signal.aborted ? 'SUBSCRIPTION_OPERATION_ABORTED' : 'SUBSCRIPTION_NETWORK_UNCONFIRMED'); }
}
export async function discovery(transport: AuthTransport, signal: AbortSignal): Promise<Discovery> {
  const response = await request(transport, `${ISSUER}/.well-known/openid-configuration`, {}, signal);
  if (response.status !== 200) fail('SUBSCRIPTION_DISCOVERY_UNAVAILABLE');
  const parsed = z.object({ issuer: z.literal(ISSUER), authorization_endpoint: z.string(), token_endpoint: z.string(), jwks_uri: z.string(), revocation_endpoint: z.string() }).safeParse(parseJson(response.body, 'SUBSCRIPTION_DISCOVERY_INVALID'));
  if (!parsed.success) fail('SUBSCRIPTION_DISCOVERY_INVALID');
  const config = parsed.data;
  for (const endpoint of [config.authorization_endpoint, config.token_endpoint, config.jwks_uri, config.revocation_endpoint]) official(endpoint);
  if (config.authorization_endpoint !== `${ISSUER}/api/accounts/authorize` || config.token_endpoint !== `${ISSUER}/api/accounts/oauth/token`) fail('SUBSCRIPTION_DISCOVERY_INVALID');
  return config;
}
export function equalSecret(a: string, b: string): boolean {
  const left = Buffer.from(a); const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
export async function validateToken(transport: AuthTransport, config: Discovery, raw: string,
  expected: { audience: string; nonce?: string; subject?: string; clientId?: string }, signal: AbortSignal): Promise<Record<string, unknown>> {
  try {
    const parts = raw.split('.');
    if (parts.length !== 3 || raw.length > 32_768 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) fail('SUBSCRIPTION_ID_TOKEN_INVALID');
    const header = z.object({ alg: z.literal('RS256'), kid: z.string().min(1).max(500), crit: z.never().optional() }).parse(JSON.parse(Buffer.from(parts[0]!, 'base64url').toString()));
    const keysResponse = await request(transport, config.jwks_uri, {}, signal);
    if (keysResponse.status !== 200) fail('SUBSCRIPTION_JWKS_UNAVAILABLE');
    const keys = z.object({ keys: z.array(z.record(z.string(), z.unknown())).max(100) }).parse(JSON.parse(keysResponse.body)).keys;
    const candidates = keys.filter((key) => key.kid === header.kid && key.kty === 'RSA' && (!key.use || key.use === 'sig') && (!key.alg || key.alg === 'RS256') && (!key.key_ops || Array.isArray(key.key_ops) && key.key_ops.includes('verify')));
    if (candidates.length !== 1) fail('SUBSCRIPTION_ID_TOKEN_INVALID');
    const key = createPublicKey({ key: candidates[0] as JsonWebKey, format: 'jwk' });
    if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 || !verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, 'base64url'))) fail('SUBSCRIPTION_ID_TOKEN_INVALID');
    const claims = z.record(z.string(), z.unknown()).parse(JSON.parse(Buffer.from(parts[1]!, 'base64url').toString()));
    const now = Math.floor(transport.now() / 1000);
    const audience = typeof claims.aud === 'string' ? [claims.aud] : Array.isArray(claims.aud) ? claims.aud : [];
    if (claims.iss !== ISSUER || !audience.includes(expected.audience) || (audience.length > 1 && claims.azp !== expected.audience)
      || (claims.azp !== undefined && claims.azp !== expected.audience) || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 500
      || typeof claims.exp !== 'number' || !Number.isInteger(claims.exp) || claims.exp <= now
      || typeof claims.iat !== 'number' || !Number.isInteger(claims.iat) || claims.iat > now + 30
      || (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > now + 30))
      || (expected.nonce !== undefined && (typeof claims.nonce !== 'string' || !equalSecret(claims.nonce, expected.nonce)))
      || (expected.subject !== undefined && claims.sub !== expected.subject)
      || (expected.clientId !== undefined && claims.client_id !== expected.clientId)) fail('SUBSCRIPTION_ID_TOKEN_INVALID');
    return claims;
  } catch { fail('SUBSCRIPTION_ID_TOKEN_INVALID'); }
}
const ResponseSchema = z.object({
  access_token: z.string().min(1).max(32_768), refresh_token: z.string().min(1).max(32_768).optional(), id_token: z.string().min(1).max(32_768).optional(),
  token_type: z.string().refine((v) => v.toLowerCase() === 'bearer'), expires_in: z.number().int().min(1).max(86_400),
  scope: z.string().max(20_000), earliest_refresh_at: z.union([z.number().int().nonnegative(), z.string().datetime()]).optional(),
});
export function tokenResponse(raw: string, now: number, prior?: Credentials): Credentials {
  const parsed = ResponseSchema.safeParse(parseJson(raw, 'SUBSCRIPTION_TOKEN_RESPONSE_INVALID')); if (!parsed.success) fail('SUBSCRIPTION_TOKEN_RESPONSE_INVALID');
  const value = parsed.data;
  const scopes = [...new Set(value.scope.split(/\s+/).filter(Boolean))];
  const earliestRefreshAt = value.earliest_refresh_at === undefined ? now : typeof value.earliest_refresh_at === 'number' ? value.earliest_refresh_at * 1000 : Date.parse(value.earliest_refresh_at);
  if (!value.id_token && !prior) fail('SUBSCRIPTION_ID_TOKEN_REQUIRED');
  if (scopes.includes('offline_access') && !value.refresh_token) fail('SUBSCRIPTION_REFRESH_TOKEN_REQUIRED');
  return {
    accessToken: value.access_token, ...(value.refresh_token ? { refreshToken: value.refresh_token } : {}),
    idToken: value.id_token ?? prior!.idToken, idTokenNonce: prior?.idTokenNonce ?? '',
    scopes, expiresAt: now + value.expires_in * 1000, earliestRefreshAt, savedAt: now,
  };
}
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
