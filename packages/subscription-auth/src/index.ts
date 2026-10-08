import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicPrivate, hash, privateDirectory, readPrivate, withStoreLock } from './store.js';
import { discovery, equalSecret, pkceChallenge, request, tokenResponse, validateToken, type AuthTransport } from './oauth.js';
import { CALLBACK_PATH, ISSUER, RESOURCE, SCOPES, RecordSchema, SelectionSchema, fail,
  type Registration, type Selection, type SubscriptionConnectionRef, type SubscriptionObservation, type OperationOptions } from './types.js';
import { transferOperations } from './transfer.js';
export { SubscriptionAuthError } from './types.js';
export type { Selection, SubscriptionConnectionRef, SubscriptionObservation, OperationOptions } from './types.js';
export { startSubscriptionLoopback } from './loopback.js';
const random = () => randomBytes(32).toString('base64url');
const enabled = (record: Registration) => ['chatgpt.tokens.use.direct', 'resource.invoke'].every((scope) => record.credentials?.scopes.includes(scope));
function json(raw: string): unknown { try { return JSON.parse(raw); } catch { fail('SUBSCRIPTION_RECORD_INVALID'); } }
function reference(record: Registration): SubscriptionConnectionRef {
  const { ownerId, connectionId, revision, bindingNonce, hostId, clientId, identity } = record;
  return { id: connectionId, ownerId, revision, digest: hash(JSON.stringify({ ownerId, connectionId, revision, bindingNonce, hostId, clientId, identity: identity && { issuer: identity.issuer, subject: identity.subject } })) };
}
function observation(record: Registration, now: number): SubscriptionObservation {
  const credentials = record.credentials;
  let status = record.status === 'transferred' ? 'disconnected' as const : record.status;
  if (record.refreshPending) status = 'refresh-uncertain';
  else if (status === 'ready' && (!credentials || credentials.expiresAt <= now && !credentials.refreshToken)) status = 'reauthorization-required';
  return { connection: reference(record), label: record.label, status, planUsageEnabled: status === 'ready' && enabled(record) };
}
function sameReference(actual: SubscriptionConnectionRef, expected: SubscriptionConnectionRef): boolean {
  return actual.id === expected.id && actual.ownerId === expected.ownerId && actual.revision === expected.revision && actual.digest === expected.digest;
}
function callback(input: string): URL {
  const url = new URL(input);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== CALLBACK_PATH || url.username || url.password || url.hash) fail('SUBSCRIPTION_CALLBACK_INVALID');
  return url;
}
export type SubscriptionAuthOptions = {
  directory: string; assertActive?: () => Promise<void> | void;
  /** Inject only for hermetic tests. Production always uses fixed official origins. */
  fetch?: typeof fetch; now?: () => number;
};
export function createSubscriptionAuth(options: SubscriptionAuthOptions) {
  const transport: AuthTransport = { fetch: options.fetch ?? fetch, now: options.now ?? Date.now };
  const pathFor = (selection: Selection) => join(options.directory, `connection-${hash(JSON.stringify(SelectionSchema.parse(selection)))}.json`);
  async function readHost(): Promise<string> {
    try {
      await privateDirectory(options.directory);
      return z.object({ version: z.literal(1), app: z.literal('Coform'), hostId: z.string().regex(/^urn:uuid:[0-9a-f-]{36}$/) }).strict().parse(json(await readPrivate(join(options.directory, 'host.json')))).hostId;
    } catch { fail('SUBSCRIPTION_HOST_INVALID'); }
  }
  async function initializeHost(operation: OperationOptions = {}): Promise<string> {
    return withStoreLock(options.directory, 'host', operation.signal, async (check) => {
      await options.assertActive?.(); check();
      const path = join(options.directory, 'host.json');
      try { return z.object({ version: z.literal(1), app: z.literal('Coform'), hostId: z.string().regex(/^urn:uuid:[0-9a-f-]{36}$/) }).strict().parse(json(await readPrivate(path))).hostId; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') fail('SUBSCRIPTION_HOST_INVALID'); }
      const hostId = `urn:uuid:${randomUUID()}`;
      await atomicPrivate(path, { version: 1, app: 'Coform', hostId }, check); return hostId;
    });
  }
  async function locked<T>(selection: Selection, operation: OperationOptions, action: (record: Registration | undefined, save: (record: Registration) => Promise<void>, signal: AbortSignal) => Promise<T>): Promise<T> {
    selection = SelectionSchema.parse(selection);
    const hostId = await readHost();
    return withStoreLock(options.directory, JSON.stringify(selection), operation.signal, async (check, signal) => {
      await options.assertActive?.(); check();
      let record: Registration | undefined;
      try { const parsed = RecordSchema.safeParse(json(await readPrivate(pathFor(selection)))); if (!parsed.success) fail('SUBSCRIPTION_RECORD_INVALID'); record = parsed.data; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (record && (record.ownerId !== selection.ownerId || record.connectionId !== selection.connectionId || record.hostId !== hostId)) fail('SUBSCRIPTION_RECORD_BINDING_INVALID');
      const save = async (next: Registration) => {
        await options.assertActive?.(); check();
        if (next.hostId !== hostId || next.ownerId !== selection.ownerId || next.connectionId !== selection.connectionId) fail('SUBSCRIPTION_RECORD_BINDING_INVALID');
        const parsed = RecordSchema.safeParse(next); if (!parsed.success) fail('SUBSCRIPTION_RECORD_INVALID');
        await atomicPrivate(pathFor(selection), parsed.data, check);
      };
      return action(record, save, signal);
    }, false);
  }
  async function observe(selection: Selection, operation: OperationOptions = {}): Promise<SubscriptionObservation> {
    return locked(selection, operation, async (record) => { if (!record) fail('SUBSCRIPTION_CONNECTION_NOT_FOUND'); return observation(record, transport.now()); });
  }
  async function beginAuthorization(input: Selection & { label: string; redirectUri: string; reconsent?: boolean }, operation: OperationOptions = {}) {
    const selection = SelectionSchema.parse({ ownerId: input.ownerId, connectionId: input.connectionId });
    const redirect = callback(input.redirectUri); if (redirect.search) fail('SUBSCRIPTION_CALLBACK_INVALID');
    await initializeHost(operation);
    return locked(selection, operation, async (existing, save, signal) => {
      if (existing?.transferPending) fail('SUBSCRIPTION_TRANSFER_PENDING');
      const config = await discovery(transport, signal);
      const hostId = await initializeHost({ signal });
      const record: Registration = existing ?? { version: 1, app: 'Coform', ...selection, hostId, bindingNonce: randomUUID(), revision: 1,
        label: z.string().min(1).max(100).parse(input.label), status: 'disconnected', refreshPending: false };
      const pending = { state: random(), nonce: random(), verifier: random(), redirectUri: redirect.toString(), expiresAt: transport.now() + 600_000, phase: 'waiting' as const };
      await save({ ...record, pending });
      const params = new URLSearchParams({ client_id: record.clientId ?? 'dynamic_agent_client', ext_agent_host_id: hostId,
        response_type: 'code', redirect_uri: pending.redirectUri, scope: SCOPES, resource: RESOURCE, state: pending.state,
        nonce: pending.nonce, code_challenge_method: 'S256', code_challenge: pkceChallenge(pending.verifier) });
      if (!record.clientId) params.set('agent_name_hint', 'Coform');
      if (record.credentials?.idToken) params.set('id_token_hint', record.credentials.idToken);
      if (record.identity?.email) params.set('login_hint', record.identity.email);
      if (input.reconsent) params.set('prompt', 'consent');
      // This URL may contain an ID-token hint. Give it only to the owner's local browser; never log it.
      return { authorizationUrl: `${config.authorization_endpoint}?${params}`, expiresAt: pending.expiresAt, connection: reference(record) };
    });
  }
  async function cancelAuthorization(selection: Selection, operation: OperationOptions = {}) {
    return locked(selection, operation, async (record, save) => {
      if (!record) fail('SUBSCRIPTION_CONNECTION_NOT_FOUND');
      const { pending: _pending, ...rest } = record; await save(rest); return observation(rest, transport.now());
    });
  }
  async function completeAuthorization(input: Selection & { callbackUrl: string }, operation: OperationOptions = {}) {
    const selection = SelectionSchema.parse({ ownerId: input.ownerId, connectionId: input.connectionId });
    const url = callback(input.callbackUrl);
    return locked(selection, operation, async (record, save, signal) => {
      if (!record?.pending || record.pending.phase !== 'waiting' || record.pending.expiresAt <= transport.now()) fail('SUBSCRIPTION_AUTHORIZATION_EXPIRED');
      const pending = record.pending;
      if (`${url.origin}${url.pathname}` !== pending.redirectUri || url.searchParams.getAll('state').length !== 1 || !equalSecret(url.searchParams.get('state') ?? '', pending.state)) fail('SUBSCRIPTION_STATE_INVALID');
      for (const key of ['code', 'client_id', 'error']) if (url.searchParams.getAll(key).length > 1) fail('SUBSCRIPTION_CALLBACK_INVALID');
      const { pending: _old, ...base } = record;
      if (url.searchParams.has('error')) { await save(base); fail('SUBSCRIPTION_AUTHORIZATION_DECLINED'); }
      const code = url.searchParams.get('code');
      const clientId = url.searchParams.get('client_id') ?? record.clientId;
      if (!code || code.length > 16_384 || !clientId || clientId === 'dynamic_agent_client' || clientId.length > 500 || record.clientId && clientId !== record.clientId) fail('SUBSCRIPTION_REGISTRATION_INVALID');
      // Persist issued registration and consumed-attempt marker BEFORE the one-shot code exchange.
      const exchanging = { ...record, clientId, pending: { ...pending, phase: 'exchanging' as const } };
      await save(exchanging);
      try {
        const config = await discovery(transport, signal);
        const response = await request(transport, config.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: pending.verifier, redirect_uri: pending.redirectUri, resource: RESOURCE }) }, signal);
        if (response.status !== 200) fail('SUBSCRIPTION_CODE_EXCHANGE_FAILED');
        const credentials = tokenResponse(response.body, transport.now()); credentials.idTokenNonce = pending.nonce;
        const claims = await validateToken(transport, config, credentials.idToken, { audience: clientId, nonce: pending.nonce, ...(record.identity ? { subject: record.identity.subject } : {}) }, signal);
        const identity = { issuer: ISSUER as typeof ISSUER, subject: claims.sub as string, ...(typeof claims.email === 'string' ? { email: claims.email } : {}) };
        const updated: Registration = { ...base, clientId, identity, credentials, revision: record.revision + 1, refreshPending: false, status: 'ready' };
        if (!enabled(updated)) updated.status = 'plan-disabled';
        await save(updated); return observation(updated, transport.now());
      } catch {
        // Retain clientId, discard code/PKCE. A fresh authorization uses this registration, never dynamic_agent_client.
        await save({ ...base, clientId }); fail('SUBSCRIPTION_AUTHORIZATION_FAILED');
      }
    });
  }
  async function accessToken(input: { expectedConnection: SubscriptionConnectionRef; signal?: AbortSignal }) {
    const expected = input.expectedConnection;
    return locked({ ownerId: expected.ownerId, connectionId: expected.id }, input.signal ? { signal: input.signal } : {}, async (record, save, signal) => {
      if (!record || !sameReference(reference(record), expected)) fail('SUBSCRIPTION_AUTHORITY_CHANGED');
      if (observation(record, transport.now()).status !== 'ready' || !enabled(record) || !record.credentials || !record.clientId || !record.identity) fail('SUBSCRIPTION_REAUTHORIZATION_REQUIRED');
      let current = record;
      if (current.credentials!.expiresAt - transport.now() <= 30_000 && current.credentials!.refreshToken && current.credentials!.earliestRefreshAt <= transport.now()) {
        await save({ ...current, refreshPending: true });
        try {
          const config = await discovery(transport, signal);
          const response = await request(transport, config.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'refresh_token', client_id: current.clientId!, refresh_token: current.credentials!.refreshToken!, resource: RESOURCE }) }, signal);
          if (response.status !== 200) fail('SUBSCRIPTION_REFRESH_FAILED');
          const credentials = tokenResponse(response.body, transport.now(), current.credentials);
          if (credentials.idToken !== current.credentials!.idToken) {
            await validateToken(transport, config, credentials.idToken, { audience: current.clientId!, subject: current.identity!.subject }, signal);
            // Refresh responses need not repeat nonce. Retained nonce remains bound to original authenticated sign-in for export.
          }
          const sameScopes = [...credentials.scopes].sort().join(' ') === [...current.credentials!.scopes].sort().join(' ');
          current = { ...current, credentials, refreshPending: false, revision: current.revision + (sameScopes ? 0 : 1), status: 'ready' };
          if (!enabled(current)) current.status = 'plan-disabled';
          await save(current);
        } catch {
          // A request may have consumed the rotating token. Keep the pending marker; never automatically replay it.
          fail('SUBSCRIPTION_REFRESH_UNCERTAIN');
        }
      }
      if (!sameReference(reference(current), expected) || !enabled(current)) fail('SUBSCRIPTION_AUTHORITY_CHANGED');
      if (current.credentials!.expiresAt <= transport.now()) fail('SUBSCRIPTION_ACCESS_EXPIRED');
      await options.assertActive?.(); signal.throwIfAborted();
      return { accessToken: current.credentials!.accessToken, connection: reference(current), expiresAt: new Date(current.credentials!.expiresAt).toISOString() };
    });
  }
  async function disconnect(selection: Selection, operation: OperationOptions = {}) {
    return locked(selection, operation, async (record, save, signal) => {
      if (!record) fail('SUBSCRIPTION_CONNECTION_NOT_FOUND');
      const { credentials: directCredentials, pending: _pending, transferPending, ...base } = record;
      const credentials = directCredentials ?? transferPending?.bundle.credentials;
      const disconnected: Registration = { ...base, revision: record.revision + 1, status: 'disconnected', refreshPending: false, remoteRevocation: 'unconfirmed' };
      // Fence local requests before attempting any network revocation; clearing is durable even if it fails.
      await save(disconnected);
      let confirmed = false;
      if (credentials?.refreshToken && record.clientId) {
        try {
          const config = await discovery(transport, signal);
          const result = await request(transport, config.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: credentials.refreshToken, token_type_hint: 'refresh_token', client_id: record.clientId }) }, signal);
          confirmed = result.status === 200 && result.body.length === 0;
        } catch { /* Local disconnect is still committed; never report remote success. */ }
      }
      disconnected.remoteRevocation = confirmed ? 'confirmed' : 'unconfirmed';
      if (!signal.aborted) await save(disconnected);
      return { ...observation(disconnected, transport.now()), remoteRevocation: disconnected.remoteRevocation };
    });
  }
  const transfers = transferOperations({ transport, locked, initializeHost, observation, reference, sameReference });
  return { initializeHost, observe, beginAuthorization, cancelAuthorization, completeAuthorization, accessToken, disconnect, ...transfers };
}
export type SubscriptionAuth = ReturnType<typeof createSubscriptionAuth>;
