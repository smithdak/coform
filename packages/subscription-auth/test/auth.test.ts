import { afterEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, rm, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSubscriptionAuth, startSubscriptionLoopback, type SubscriptionAuth } from '../src/index.js';
import { ISSUER, RESOURCE, SCOPES } from '../src/types.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'fixture', use: 'sig', alg: 'RS256' };
const bases: string[] = [];
const selection = { ownerId: 'human:owner/with-dots.', connectionId: 'subscription-1' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'coform-subscription-auth-')); bases.push(directory); await chmod(directory, 0o700);
  let now = Date.now(); let nonce = ''; let clientId = 'oaiapp_one'; let subject = 'subject-one';
  let scope = SCOPES; let claims: Record<string, unknown> = {}; let tokenFailure = false; let revokeFailure = false;
  let exchange = 0; let refresh = 0; let revocations = 0; let lastTokenBody = new URLSearchParams();
  let refreshHook: (() => Promise<void>) | undefined;
  const jwt = (extra: Record<string, unknown> = {}) => {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ iss: ISSUER, aud: clientId, sub: subject, email: 'same@example.test', iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600, nonce, ...claims, ...extra })).toString('base64url');
    return `${header}.${payload}.${sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), pair.privateKey).toString('base64url')}`;
  };
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input); expect(init?.redirect).toBe('error');
    if (url === `${ISSUER}/.well-known/openid-configuration`) return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/api/accounts/authorize`, token_endpoint: `${ISSUER}/api/accounts/oauth/token`, jwks_uri: `${ISSUER}/jwks`, revocation_endpoint: `${ISSUER}/revoke` });
    if (url === `${ISSUER}/jwks`) return json({ keys: [jwk] });
    if (url === `${ISSUER}/revoke`) { revocations++; return revokeFailure ? new Response('', { status: 503 }) : new Response('', { status: 200 }); }
    if (url !== `${ISSUER}/api/accounts/oauth/token`) throw new Error('UNEXPECTED_NETWORK');
    lastTokenBody = new URLSearchParams(init?.body as URLSearchParams);
    expect(lastTokenBody.get('client_id')).toBe(clientId); expect(lastTokenBody.get('resource')).toBe(RESOURCE);
    if (lastTokenBody.get('grant_type') === 'refresh_token') { refresh++; expect(lastTokenBody.has('scope')).toBe(false); await refreshHook?.(); }
    else {
      exchange++; expect(lastTokenBody.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const records = await Promise.all((await readdir(directory)).filter((name) => name.startsWith('connection-')).map(async (file) => JSON.parse(await readFile(join(directory, file), 'utf8'))));
      const persisted = records.find((record) => record.clientId === clientId && record.pending?.phase === 'exchanging');
      expect(persisted.clientId).toBe(clientId); expect(persisted.pending.phase).toBe('exchanging');
    }
    if (tokenFailure) throw new Error('mock credential-secret-do-not-expose');
    return json({ access_token: jwt({ aud: RESOURCE, client_id: clientId, scope }), refresh_token: `refresh-secret-${refresh}`,
      id_token: jwt(), scope, token_type: 'Bearer', expires_in: 3600, earliest_refresh_at: Math.floor(now / 1000) });
  };
  const auth = createSubscriptionAuth({ directory, fetch: mockFetch, now: () => now });
  async function begin(selected = selection, existingAuth: SubscriptionAuth = auth) {
    const start = await existingAuth.beginAuthorization({ ...selected, label: 'My ChatGPT account', redirectUri: 'http://127.0.0.1:1455/auth/callback' });
    const url = new URL(start.authorizationUrl); nonce = url.searchParams.get('nonce')!;
    return { start, url, callbackUrl: `http://127.0.0.1:1455/auth/callback?${new URLSearchParams({ state: url.searchParams.get('state')!, code: 'one-shot-code', client_id: clientId })}` };
  }
  async function connect(selected = selection) { const start = await begin(selected); return auth.completeAuthorization({ ...selected, callbackUrl: start.callbackUrl }); }
  return { directory, auth, mockFetch, begin, connect, jwt, now: () => now, advance: (ms: number) => { now += ms; },
    setNonce: (value: string) => { nonce = value; }, setClient: (value: string) => { clientId = value; }, setSubject: (value: string) => { subject = value; },
    setClaims: (value: Record<string, unknown>) => { claims = value; }, setScope: (value: string) => { scope = value; },
    failTokens: () => { tokenFailure = true; }, failRevoke: () => { revokeFailure = true; },
    refreshHook: (hook: () => Promise<void>) => { refreshHook = hook; },
    counts: () => ({ exchange, refresh, revocations }), lastBody: () => lastTokenBody };
}
afterEach(async () => { await Promise.all(bases.splice(0).map((base) => rm(base, { recursive: true, force: true }))); });

describe('protected ChatGPT subscription authentication', () => {
  it('binds PKCE/nonce/dynamic issued ID, stores private bytes, and exposes only opaque authority', async () => {
    const f = await fixture(); const first = await f.begin();
    expect(first.url.searchParams.get('client_id')).toBe('dynamic_agent_client'); expect(first.url.searchParams.get('agent_name_hint')).toBe('Coform');
    const host = first.url.searchParams.get('ext_agent_host_id'); expect(host).toMatch(/^urn:uuid:/);
    const result = await f.auth.completeAuthorization({ ...selection, callbackUrl: first.callbackUrl });
    expect(result.status).toBe('ready'); expect(result.planUsageEnabled).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/refresh-secret|accessToken|subject-one|same@example|oaiapp_/);
    const credential = await f.auth.accessToken({ expectedConnection: result.connection }); expect(credential.connection).toEqual(result.connection);
    for (const file of await readdir(f.directory)) expect((await stat(join(f.directory, file))).mode & 0o777).toBe(0o600);
    const next = await f.begin(); expect(next.url.searchParams.get('client_id')).toBe('oaiapp_one'); expect(next.url.searchParams.has('agent_name_hint')).toBe(false);
    expect(next.url.searchParams.get('ext_agent_host_id')).toBe(host); expect(next.url.searchParams.has('id_token_hint')).toBe(true);
  });
  it('rejects state/client drift and callback replay without exchange', async () => {
    const f = await fixture(); const start = await f.begin();
    await expect(f.auth.completeAuthorization({ ...selection, callbackUrl: start.callbackUrl.replace('state=', 'state=bad') })).rejects.toThrow('SUBSCRIPTION_STATE_INVALID');
    const result = await f.auth.completeAuthorization({ ...selection, callbackUrl: start.callbackUrl });
    await expect(f.auth.completeAuthorization({ ...selection, callbackUrl: start.callbackUrl })).rejects.toThrow('SUBSCRIPTION_AUTHORIZATION_EXPIRED');
    const again = await f.begin(); await expect(f.auth.completeAuthorization({ ...selection, callbackUrl: again.callbackUrl.replace('oaiapp_one', 'oaiapp_other') })).rejects.toThrow('SUBSCRIPTION_REGISTRATION_INVALID');
    expect(f.counts().exchange).toBe(1); expect((await f.auth.observe(selection)).connection).toEqual(result.connection);
  });
  it.each([{ nonce: 'wrong' }, { iss: 'https://evil.invalid' }, { aud: 'other-client' }, { exp: 1 }, { azp: 'other-client' }])('rejects signed but wrong ID-token claims %j', async (claims) => {
    const f = await fixture(); f.setClaims(claims); await expect(f.connect()).rejects.toThrow('SUBSCRIPTION_AUTHORIZATION_FAILED');
    expect((await f.auth.observe(selection)).status).toBe('disconnected');
    const retry = await f.begin(); expect(retry.url.searchParams.get('client_id')).toBe('oaiapp_one');
  });
  it('retains issued client before lost code response and retries only fresh authorization', async () => {
    const f = await fixture(); f.failTokens(); const attempt = await f.begin();
    await expect(f.auth.completeAuthorization({ ...selection, callbackUrl: attempt.callbackUrl })).rejects.toThrow('SUBSCRIPTION_AUTHORIZATION_FAILED');
    await expect(f.auth.completeAuthorization({ ...selection, callbackUrl: attempt.callbackUrl })).rejects.toThrow('SUBSCRIPTION_AUTHORIZATION_EXPIRED');
    expect((await f.begin()).url.searchParams.get('client_id')).toBe('oaiapp_one'); expect(f.counts().exchange).toBe(1);
  });
  it('keeps same-email registrations separate and refuses identity substitution on reconnect', async () => {
    const f = await fixture(); const first = await f.connect(); f.setSubject('subject-two');
    await expect(f.connect()).rejects.toThrow('SUBSCRIPTION_AUTHORIZATION_FAILED');
    expect((await f.auth.observe(selection)).connection).toEqual(first.connection);
    f.setClient('oaiapp_two'); const second = await f.connect({ ...selection, connectionId: 'subscription-2' });
    expect(second.connection.digest).not.toBe(first.connection.digest);
  });
  it('retains declined inference scope as signed in but cannot issue inference credential', async () => {
    const f = await fixture(); f.setScope('openid profile email offline_access'); const result = await f.connect();
    expect(result.status).toBe('plan-disabled'); expect(result.planUsageEnabled).toBe(false);
    await expect(f.auth.accessToken({ expectedConnection: result.connection })).rejects.toThrow('SUBSCRIPTION_REAUTHORIZATION_REQUIRED');
  });
  it('serializes rotating refresh across independent factories and preserves authority ref', async () => {
    const f = await fixture(); const connected = await f.connect(); f.advance(3_590_000);
    const other = createSubscriptionAuth({ directory: f.directory, fetch: f.mockFetch, now: f.now });
    const tokens = await Promise.all([f.auth, other, f.auth, other].map((auth) => auth.accessToken({ expectedConnection: connected.connection })));
    expect(f.counts().refresh).toBe(1); expect(tokens.every((token) => token.connection.digest === connected.connection.digest)).toBe(true);
    expect(new Set(tokens.map((token) => token.accessToken)).size).toBe(1);
  });
  it('never reuses a refresh token after an unknown response, including process-style reconstruction', async () => {
    const f = await fixture(); const connected = await f.connect(); f.advance(3_590_000); f.failTokens();
    await expect(f.auth.accessToken({ expectedConnection: connected.connection })).rejects.toThrow('SUBSCRIPTION_REFRESH_UNCERTAIN');
    const recovered = createSubscriptionAuth({ directory: f.directory, fetch: f.mockFetch, now: f.now });
    expect((await recovered.observe(selection)).status).toBe('refresh-uncertain');
    await expect(recovered.accessToken({ expectedConnection: connected.connection })).rejects.toThrow('SUBSCRIPTION_REAUTHORIZATION_REQUIRED');
    expect(f.counts().refresh).toBe(1);
  });
  it('fences before signout and truthfully reports unconfirmed remote revocation', async () => {
    const f = await fixture(); const connected = await f.connect(); f.failRevoke();
    const result = await f.auth.disconnect(selection); expect(result.status).toBe('disconnected'); expect(result.remoteRevocation).toBe('unconfirmed');
    await expect(f.auth.accessToken({ expectedConnection: connected.connection })).rejects.toThrow('SUBSCRIPTION_AUTHORITY_CHANGED');
    const record = JSON.parse(await readFile(join(f.directory, (await readdir(f.directory)).find((v) => v.startsWith('connection-'))!), 'utf8'));
    expect(record.credentials).toBeUndefined(); expect(record.clientId).toBe('oaiapp_one');
    const next = await f.begin(); expect(next.url.searchParams.has('id_token_hint')).toBe(false);
  });
  it('refuses unsafe private storage and symlink substitutions', async () => {
    const f = await fixture(); await f.auth.initializeHost(); await chmod(join(f.directory, 'host.json'), 0o644);
    await expect(f.auth.initializeHost()).rejects.toThrow('SUBSCRIPTION_HOST_INVALID');
    await chmod(join(f.directory, 'host.json'), 0o600);
    const alias = `${f.directory}-link`; bases.push(alias); await symlink(f.directory, alias);
    await expect(createSubscriptionAuth({ directory: alias }).initializeHost()).rejects.toThrow('SUBSCRIPTION_SYMLINK_REFUSED');
  });
  it('binds an actual loopback listener before authorization and rejects hostile state before valid callback', async () => {
    const f = await fixture(); const listener = await startSubscriptionLoopback(f.auth, { ...selection, label: 'Loopback' });
    try {
      const authorization = new URL(listener.authorizationUrl); f.setNonce(authorization.searchParams.get('nonce')!);
      const redirect = authorization.searchParams.get('redirect_uri')!;
      const invalid = await fetch(`${redirect}?state=wrong&code=code&client_id=oaiapp_one`); expect(invalid.status).toBe(400);
      const valid = await fetch(`${redirect}?${new URLSearchParams({ state: authorization.searchParams.get('state')!, code: 'code', client_id: 'oaiapp_one' })}`);
      expect(valid.status).toBe(200); expect(await valid.text()).not.toContain('token'); expect((await listener.completed).status).toBe('ready');
    } finally { await listener.close(); }
  });
  it('moves only an exact same-app protected export, preserves destination host and fences source refresh', async () => {
    const f = await fixture(); const ready = await f.connect();
    const targetDirectory = await mkdtemp(join(tmpdir(), 'coform-subscription-target-')); bases.push(targetDirectory); await chmod(targetDirectory, 0o700);
    const target = createSubscriptionAuth({ directory: targetDirectory, fetch: f.mockFetch, now: f.now });
    const targetHost = await target.initializeHost(); const sourceHost = await f.auth.initializeHost(); expect(targetHost).not.toBe(sourceHost);
    const path = join(f.directory, 'transfer.json'); const exported = await f.auth.exportForTransfer({ expectedConnection: ready.connection, path });
    expect((await f.auth.observe(selection)).status).toBe('disconnected');
    await expect(f.auth.accessToken({ expectedConnection: ready.connection })).rejects.toThrow('SUBSCRIPTION_AUTHORITY_CHANGED');
    await expect(target.importTransfer({ ...selection, path, acceptedTransferDigest: '0'.repeat(64) })).rejects.toThrow('SUBSCRIPTION_TRANSFER_INVALID');
    await expect(target.importTransfer({ ...selection, ownerId: 'another-owner', path, acceptedTransferDigest: exported.transferDigest })).rejects.toThrow('SUBSCRIPTION_TRANSFER_INVALID');
    const imported = await target.importTransfer({ ...selection, path, acceptedTransferDigest: exported.transferDigest });
    expect(imported.status).toBe('ready'); expect(imported.connection.digest).not.toBe(ready.connection.digest);
    expect(await target.initializeHost()).toBe(targetHost); await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await target.accessToken({ expectedConnection: imported.connection })).connection).toEqual(imported.connection);
  });
  it('closes owner-only loopback on cancellation without an exchange', async () => {
    const f = await fixture(); const controller = new AbortController();
    const listener = await startSubscriptionLoopback(f.auth, { ...selection, label: 'Cancelled' }, { signal: controller.signal });
    controller.abort(); await expect(listener.completed).rejects.toThrow('SUBSCRIPTION_AUTHORIZATION_CANCELLED');
    await listener.close(); expect(f.counts().exchange).toBe(0);
  });
  it('observation of an uninitialized store never creates host identity or directories', async () => {
    const f = await fixture(); await expect(f.auth.observe(selection)).rejects.toThrow('SUBSCRIPTION_HOST_INVALID');
    expect(await readdir(f.directory)).toEqual([]);
    const missing = join(f.directory, 'missing'); await expect(createSubscriptionAuth({ directory: missing }).observe(selection)).rejects.toThrow('SUBSCRIPTION_HOST_INVALID');
    await expect(stat(missing)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('canonicalizes selection field order so disconnect cannot race rotating refresh', async () => {
    const f = await fixture(); const connected = await f.connect(); f.advance(3_590_000);
    let entered!: () => void; const started = new Promise<void>((done) => { entered = done; });
    let release!: () => void; const blocked = new Promise<void>((done) => { release = done; });
    f.refreshHook(async () => { entered(); await blocked; });
    const refreshed = f.auth.accessToken({ expectedConnection: connected.connection }); await started;
    let disconnected = false;
    const signout = f.auth.disconnect({ connectionId: selection.connectionId, ownerId: selection.ownerId }).then((value) => { disconnected = true; return value; });
    try { await new Promise((done) => setTimeout(done, 100)); expect(disconnected).toBe(false); expect(f.counts().revocations).toBe(0); }
    finally { release(); }
    await refreshed; await signout; expect((await f.auth.observe(selection)).status).toBe('disconnected');
  });
  it('serializes rotating refresh in two actual independent Node processes', async () => {
    const f = await fixture(); const connected = await f.connect(); f.advance(3_590_000);
    const server = createServer((request, response) => {
      void (async () => {
        const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks).toString();
        const result = await f.mockFetch(`${ISSUER}${request.url}`, { method: request.method ?? 'GET', redirect: 'error', ...(body ? { body } : {}) });
        response.writeHead(result.status, { 'content-type': 'application/json' }).end(await result.text());
      })().catch(() => response.writeHead(500).end());
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('fixture address');
    const local = `http://127.0.0.1:${address.port}`;
    const module = new URL('../src/index.ts', import.meta.url).href;
    const loader = fileURLToPath(new URL('../../../node_modules/tsx/dist/loader.mjs', import.meta.url));
    const script = `const {createSubscriptionAuth}=await import(${JSON.stringify(module)});const auth=createSubscriptionAuth({directory:${JSON.stringify(f.directory)},now:()=>${f.now()},fetch:(url,init)=>fetch(${JSON.stringify(local)}+new URL(url).pathname,init)});const credential=await auth.accessToken({expectedConnection:${JSON.stringify(connected.connection)}});process.stdout.write(JSON.stringify(credential.connection));`;
    const run = () => new Promise<string>((done, reject) => {
      const child = spawn(process.execPath, ['--import', loader, '--input-type=module', '-e', script], { env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 });
      let output = ''; child.stdout.on('data', (part: Buffer) => { output += part.toString(); }); child.stderr.resume(); child.once('error', reject);
      child.once('close', (code) => code === 0 ? done(output) : reject(new Error(`fixture child exit ${code}`)));
    });
    try { const outputs = await Promise.all([run(), run()]); expect(outputs.map((v) => JSON.parse(v))).toEqual([connected.connection, connected.connection]); expect(f.counts().refresh).toBe(1); }
    finally { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); }
  }, 20_000);
});
