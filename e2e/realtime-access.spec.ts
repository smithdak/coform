import { test, expect } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { createHash, randomUUID } from 'node:crypto';
import { createApp } from '../apps/api/src/app.js';
import { createDatabase, type Database, type Row } from '../packages/persistence/src/index.js';
import { createRealtimeService } from '../apps/realtime/src/application.js';
import { encodeFrontier } from '../packages/document-sync/src/frontier.js';
import { canonicalFromUpdate, MAX_UPDATE_BYTES } from '../packages/document-sync/src/canonical.js';

/** These tests use actual HTTP/WebSocket services and a fresh PostgreSQL-compatible
 * store on ephemeral ports. They never revoke access in a running installation. */
const origin = 'http://localhost:5173';
const tokens = { alex: 'isolated-alex-token-123456', jordan: 'isolated-jordan-token-123456' };
type DocumentRecord = { id: string; content: string; revision: number; durableRevision: number; updatedBy: { id: string } };
type Receipt = { type: string; revision?: number; stateDigest?: string };
type Participant = {
  document: Y.Doc;
  provider: HocuspocusProvider;
  socket: HocuspocusProviderWebsocket;
  receipts: Receipt[];
  denials: string[];
  closed: string[];
  updates: number;
};

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
type BoundaryMode = 'delay-commit' | 'fail-commit' | 'delay-request' | 'lose-response' | 'delay-response' | 'delay-refresh' | 'lose-refresh-response';
type Boundary = {
  mode: BoundaryMode;
  entered: ReturnType<typeof signal>;
  released: ReturnType<typeof signal>;
  completed: ReturnType<typeof signal>;
  responseStatus?: number;
};
let nextBoundary: Boundary | undefined;
const boundaries: Boundary[] = [];
function armBoundary(mode: BoundaryMode): Boundary {
  expect(nextBoundary, 'Only one controlled boundary may be armed at once').toBeUndefined();
  const boundary = { mode, entered: signal(), released: signal(), completed: signal() };
  boundaries.push(boundary); nextBoundary = boundary;
  return boundary;
}
function claimBoundary(modes: BoundaryMode[]): Boundary | undefined {
  if (!nextBoundary || !modes.includes(nextBoundary.mode)) return undefined;
  const boundary = nextBoundary; nextBoundary = undefined;
  return boundary;
}

/** The adapter still executes the real transaction. Hold immediately before its
 * commit, or throw there to make PostgreSQL roll back every materialized write.
 * This hook exists only in the isolated test harness. */
function controlledDatabase(actual: Database): Database {
  return {
    kind: actual.kind, query: actual.query.bind(actual), close: actual.close.bind(actual),
    transaction: (action) => actual.transaction(async (transaction) => {
      let wroteCanonicalState = false;
      const result = await action({
        async query<T extends Row>(statement: string, parameters?: unknown[]): Promise<T[]> {
          const rows = await transaction.query<T>(statement, parameters);
          if (/\b(?:INSERT\s+INTO|UPDATE)\s+document_updates\b/i.test(statement)) wroteCanonicalState = true;
          return rows;
        },
      });
      const boundary = wroteCanonicalState ? claimBoundary(['delay-commit', 'fail-commit']) : undefined;
      if (boundary) {
        boundary.entered.resolve();
        await boundary.released.promise;
        boundary.completed.resolve();
        if (boundary.mode === 'fail-commit') throw new Error('Isolated fixture: canonical transaction commit failed');
      }
      return result;
    }),
  };
}

let database: Database;
let apiServer: ServerType;
let apiUrl: string;
let service: ReturnType<typeof createRealtimeService>;
let websocketUrl: string;
let alexCookie: string;
let jordanCookie: string;
let documentId: string;
let serviceToken: string;
const participants: Participant[] = [];

async function request(path: string, cookie: string, method = 'GET', body?: unknown): Promise<Response> {
  return fetch(`${apiUrl}${path}`, {
    method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000),
  });
}
async function signIn(token: string): Promise<string> {
  const response = await request('/api/auth/session', '', 'POST', { token });
  expect(response.status).toBe(200);
  expect(response.headers.get('Set-Cookie')).toContain('HttpOnly');
  return response.headers.get('Set-Cookie')!.split(';')[0]!;
}
async function durableDocument(): Promise<DocumentRecord> {
  const response = await request(`/api/documents/${documentId}`, alexCookie);
  expect(response.status).toBe(200);
  return (await response.json() as { document: DocumentRecord }).document;
}
function text(participant: Participant): string { return participant.document.getXmlFragment('default').toString(); }
function frontierDigest(document: Y.Doc): string {
  return createHash('sha256').update(encodeFrontier(document)).digest('hex');
}
function paragraphText(participant: Participant): Y.XmlText {
  const paragraph = participant.document.getXmlFragment('default').get(0);
  if (!(paragraph instanceof Y.XmlElement)) throw new Error('Expected a real paragraph in the shared Ydoc');
  const value = paragraph.get(0);
  if (!(value instanceof Y.XmlText)) throw new Error('Expected a real Y.XmlText in the shared paragraph');
  return value;
}
function edit(participant: Participant, content: string): void {
  participant.document.transact(() => {
    const fragment = participant.document.getXmlFragment('default');
    fragment.delete(0, fragment.length);
    const paragraph = new Y.XmlElement('paragraph');
    const value = new Y.XmlText();
    value.insert(0, content);
    paragraph.insert(0, [value]);
    fragment.insert(0, [paragraph]);
  });
}
async function join(cookie: string, initialUpdate?: Uint8Array): Promise<Participant> {
  class AuthenticatedSocket extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { Origin: origin, Cookie: cookie } });
    }
  }
  const document = new Y.Doc();
  if (initialUpdate) Y.applyUpdate(document, initialUpdate);
  const receipts: Receipt[] = []; const denials: string[] = []; const closed: string[] = [];
  const socket = new HocuspocusProviderWebsocket({ url: websocketUrl, WebSocketPolyfill: AuthenticatedSocket, autoConnect: false, delay: 100, minDelay: 100, maxDelay: 200, jitter: false });
  const provider = new HocuspocusProvider({
    name: documentId, document, websocketProvider: socket, token: 'session',
    onAuthenticationFailed: ({ reason }) => { denials.push(reason); },
    onClose: ({ event }) => { closed.push(event.reason); },
    onStateless: ({ payload }) => {
      const receipt = JSON.parse(payload) as Receipt;
      receipts.push(receipt);
      // Failure cases explicitly control reconnect so a later authorized retry
      // cannot be mistaken for a leaked or rolled-back transaction.
      if (receipt.type === 'save-failed') socket.disconnect();
    },
  });
  const participant = { document, provider, socket, receipts, denials, closed, updates: 0 };
  document.on('update', () => { participant.updates += 1; });
  participants.push(participant);
  provider.attach();
  await socket.connect();
  await expect.poll(() => provider.isAuthenticated && provider.synced).toBe(true);
  await expect.poll(() => provider.hasUnsyncedChanges).toBe(false);
  return participant;
}
async function waitForSave(participant: Participant, content: string): Promise<void> {
  await expect.poll(async () => (await durableDocument()).content).toContain(content);
  const saved = await durableDocument();
  await expect.poll(() => participant.receipts.some((receipt) => receipt.type === 'durable-save' && receipt.revision === saved.revision)).toBe(true);
  expect(saved.durableRevision).toBe(saved.revision);
}
async function waitForMatchingReceipt(participant: Participant): Promise<void> {
  await expect.poll(() => participant.receipts.some((receipt) => receipt.type === 'durable-save'
    && receipt.stateDigest?.replace(/^sha256:/, '') === frontierDigest(participant.document))).toBe(true);
}
function savedReceipts(participant: Participant): Receipt[] { return participant.receipts.filter((receipt) => receipt.type === 'durable-save'); }
async function canonicalHistorySize(): Promise<number> {
  const rows = await database.query<{ count: string }>('SELECT count(*)::text AS count FROM document_updates WHERE document_id = $1', [documentId]);
  return Number(rows[0]!.count);
}
async function settleFrames(): Promise<void> {
  // The fault barrier is already reached. Give any incorrectly early WebSocket
  // frames time to arrive, without using elapsed time to claim a successful save.
  await new Promise((resolve) => setTimeout(resolve, 200));
}
async function restartRealtime(): Promise<void> {
  for (const participant of participants) participant.socket.disconnect();
  await service.stop();
  service = createRealtimeService({ apiUrl, serviceToken, webOrigins: origin, host: '127.0.0.1', port: 0 });
  websocketUrl = `ws://127.0.0.1:${await service.start()}/collaboration`;
}
async function revokeJordan(): Promise<void> {
  const response = await request('/api/memberships/membership-jordan', alexCookie, 'DELETE', { expectedRevision: 1 });
  expect(response.status).toBe(200);
}

test.beforeEach(async () => {
  nextBoundary = undefined;
  database = controlledDatabase(await createDatabase());
  serviceToken = randomUUID();
  const app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan' } });
  apiServer = await new Promise<ServerType>((resolve) => {
    const running = serve({ fetch: async (incoming) => {
      const isState = /^\/api\/internal\/documents\/[^/]+\/state$/.test(new URL(incoming.url).pathname);
      const boundary = isState && incoming.method === 'PUT' ? claimBoundary(['delay-request', 'lose-response', 'delay-response'])
        : isState && incoming.method === 'GET' ? claimBoundary(['delay-refresh', 'lose-refresh-response']) : undefined;
      if (boundary?.mode === 'delay-request' || boundary?.mode === 'delay-refresh') {
        boundary.entered.resolve(); await boundary.released.promise;
      }
      const response = await app.fetch(incoming);
      if (!boundary) return response;
      boundary.responseStatus = response.status;
      if (boundary.mode !== 'delay-request' && boundary.mode !== 'delay-refresh') {
        boundary.entered.resolve(); await boundary.released.promise;
      }
      boundary.completed.resolve();
      // A committed operation whose success response is lost is ambiguous to the
      // realtime process; reconnect must merge its duplicate update idempotently.
      if (boundary.mode === 'lose-response' || boundary.mode === 'lose-refresh-response') return Response.json({ error: { code: 'fixture-response-lost', message: 'Isolated fixture discarded the committed response' } }, { status: 503 });
      return response;
    }, hostname: '127.0.0.1', port: 0 }, () => resolve(running));
  });
  const address = apiServer.address();
  if (!address || typeof address === 'string') throw new Error('The isolated API did not bind a TCP port');
  apiUrl = `http://127.0.0.1:${address.port}`;
  service = createRealtimeService({ apiUrl, serviceToken, webOrigins: origin, host: '127.0.0.1', port: 0 });
  websocketUrl = `ws://127.0.0.1:${await service.start()}/collaboration`;
  [alexCookie, jordanCookie] = await Promise.all([signIn(tokens.alex), signIn(tokens.jordan)]);
  const created = await request('/api/engagements/eng-northstar/documents', alexCookie, 'POST', { title: `Access regression ${randomUUID()}`, content: '<p>Authorized starting brief.</p>' });
  expect(created.status).toBe(201);
  documentId = (await created.json() as { document: DocumentRecord }).document.id;
});

test.afterEach(async () => {
  nextBoundary = undefined;
  for (const boundary of boundaries.splice(0)) boundary.released.resolve();
  for (const participant of participants.splice(0)) {
    participant.socket.disconnect(); participant.provider.destroy(); participant.socket.destroy(); participant.document.destroy();
  }
  if (service) await service.stop();
  if (apiServer) await new Promise<void>((resolve, reject) => {
    apiServer.close((error) => error ? reject(error) : resolve());
    if ('closeAllConnections' in apiServer) apiServer.closeAllConnections();
  });
  if (database) await database.close();
});

test('revocation closes a live document subscription and SSE, denies updates, and prevents later shared content from leaking', async () => {
  const alex = await join(alexCookie); const jordan = await join(jordanCookie);
  edit(jordan, 'A shared and durably saved baseline.');
  await waitForSave(jordan, 'A shared and durably saved baseline.');
  await expect.poll(() => text(alex)).toContain('A shared and durably saved baseline.');
  expect((await durableDocument()).updatedBy.id).toBe('human-jordan');

  const stream = await request('/api/events?engagementId=eng-northstar', jordanCookie);
  expect(stream.status).toBe(200);
  const reader = stream.body!.getReader();
  let streamClosed = false;
  const consumed = (async () => { while (!(await reader.read()).done) { /* Drain real durable event frames. */ } streamClosed = true; })();
  await revokeJordan();
  await expect.poll(() => jordan.closed.some((reason) => reason.includes('Access revoked'))).toBe(true);
  await expect.poll(() => streamClosed).toBe(true);
  await consumed;
  expect(jordan.provider.isAuthenticated).toBe(false);
  expect(service.server.hocuspocus.documents.get(documentId)?.getConnections().some((connection) => connection.context.actor.id === 'human-jordan')).toBe(false);

  const secret = `Post-revocation content ${randomUUID()}`;
  edit(alex, secret);
  await waitForSave(alex, secret);
  expect(text(jordan)).not.toContain(secret);
  edit(jordan, 'REVOKED_LIVE_WRITE_MUST_NOT_PERSIST');
  const denied = await request(`/api/documents/${documentId}`, jordanCookie, 'PUT', { expectedRevision: (await durableDocument()).revision, content: 'REVOKED_HTTP_WRITE_MUST_NOT_PERSIST' });
  expect(denied.status).toBe(403);
  expect((await request(`/api/documents/${documentId}`, jordanCookie)).status).toBe(403);
  const observer = await join(alexCookie);
  expect(text(observer)).toContain(secret);
  expect((await durableDocument()).content).not.toContain('MUST_NOT_PERSIST');
  expect(text(observer)).not.toContain('REVOKED_LIVE_WRITE');
});

test('offline queued CRDT edits cannot reconnect or change persisted content after membership is revoked', async () => {
  const alex = await join(alexCookie); const jordan = await join(jordanCookie);
  edit(alex, 'The last shared online version.');
  await waitForSave(alex, 'The last shared online version.');
  await expect.poll(() => text(jordan)).toContain('The last shared online version.');
  jordan.socket.disconnect();
  await expect.poll(() => jordan.socket.status).toBe('disconnected');
  edit(jordan, 'OFFLINE_REVOKED_CHANGE_MUST_NOT_REPLAY');
  expect(text(jordan)).toContain('OFFLINE_REVOKED_CHANGE_MUST_NOT_REPLAY');
  expect(jordan.provider.hasUnsyncedChanges).toBe(true);

  await revokeJordan();
  const authorized = 'An authorized revision made while the other participant is offline.';
  edit(alex, authorized);
  await waitForSave(alex, authorized);
  const durableBeforeReconnect = await durableDocument();
  const receiptsBeforeReconnect = jordan.receipts.length;
  await jordan.socket.connect();
  await expect.poll(() => jordan.denials.length).toBeGreaterThan(0);
  expect(jordan.provider.isAuthenticated).toBe(false);
  expect(jordan.provider.synced).toBe(false);
  expect(text(jordan)).not.toContain(authorized);
  expect(jordan.receipts.length).toBe(receiptsBeforeReconnect);

  const observer = await join(alexCookie);
  expect(text(observer)).toContain(authorized);
  expect(text(observer)).not.toContain('OFFLINE_REVOKED_CHANGE');
  const durableAfterReconnect = await durableDocument();
  expect(durableAfterReconnect.content).toBe(durableBeforeReconnect.content);
  expect(durableAfterReconnect.updatedBy.id).toBe('human-alex');
  expect((await request(`/api/documents/${documentId}`, jordanCookie)).status).toBe(403);
});

test('a delayed database commit sends neither peer content nor a new durable receipt before commit', async () => {
  const alex = await join(alexCookie); const jordan = await join(jordanCookie);
  await waitForMatchingReceipt(alex); await waitForMatchingReceipt(jordan);
  const before = await durableDocument();
  const beforeText = text(jordan); const beforeUpdates = jordan.updates;
  const boundary = armBoundary('delay-commit');
  const replacement = `Committed only after database release ${randomUUID()}`;
  edit(alex, replacement);
  await boundary.entered.promise;
  await settleFrames();
  expect(text(alex)).toContain(replacement); // The writer's local edit is allowed.
  expect(text(jordan)).toBe(beforeText);
  expect(jordan.updates).toBe(beforeUpdates);
  expect(savedReceipts(alex).every((receipt) => receipt.revision! <= before.revision)).toBe(true);
  expect(savedReceipts(jordan).every((receipt) => receipt.revision! <= before.revision)).toBe(true);

  boundary.released.resolve();
  await waitForSave(alex, replacement);
  await expect.poll(() => text(jordan)).toContain(replacement);
  await waitForMatchingReceipt(jordan);
  expect((await durableDocument()).revision).toBe(before.revision + 1);
});

test('a rolled-back canonical transaction cannot reach peers or survive a room restart', async () => {
  const alex = await join(alexCookie); const jordan = await join(jordanCookie);
  await waitForMatchingReceipt(alex); await waitForMatchingReceipt(jordan);
  const before = await durableDocument(); const history = await canonicalHistorySize();
  const beforeText = text(jordan); const beforeUpdates = jordan.updates;
  const boundary = armBoundary('fail-commit');
  edit(alex, 'ROLLED_BACK_CONTENT_MUST_NEVER_REACH_A_PEER');
  await boundary.entered.promise;
  await settleFrames();
  expect(text(jordan)).toBe(beforeText);
  expect(jordan.updates).toBe(beforeUpdates);
  boundary.released.resolve();
  await expect.poll(() => alex.receipts.some((receipt) => receipt.type === 'save-failed')).toBe(true);
  // Keep the rejected writer offline: reconnecting it would be a fresh authorized
  // retry, not evidence that the failed transaction itself was durable.
  alex.socket.disconnect(); jordan.socket.disconnect();
  expect(text(jordan)).toBe(beforeText);
  expect(savedReceipts(jordan).every((receipt) => receipt.revision! <= before.revision)).toBe(true);
  const failed = await durableDocument();
  expect(failed.content).toBe(before.content);
  expect(failed.revision).toBe(before.revision);
  expect(await canonicalHistorySize()).toBe(history);

  await restartRealtime();
  const observer = await join(alexCookie);
  expect(text(observer)).toBe(beforeText);
  expect(text(observer)).not.toContain('ROLLED_BACK_CONTENT');
});

test('a committed update whose response is lost replays after reconnect without a second durable revision', async () => {
  const alex = await join(alexCookie); const jordan = await join(jordanCookie);
  await waitForMatchingReceipt(alex); await waitForMatchingReceipt(jordan);
  const before = await durableDocument(); const history = await canonicalHistorySize();
  const boundary = armBoundary('lose-response');
  const replacement = `A committed response can be recovered ${randomUUID()}`;
  edit(alex, replacement);
  await boundary.entered.promise;
  expect(boundary.responseStatus).toBe(200);
  expect((await durableDocument()).content).toContain(replacement);
  expect(text(jordan)).not.toContain(replacement);
  expect(savedReceipts(alex).every((receipt) => receipt.revision! <= before.revision)).toBe(true);
  const unacknowledged = Y.encodeStateAsUpdate(alex.document);
  boundary.released.resolve();
  await expect.poll(() => alex.receipts.some((receipt) => receipt.type === 'save-failed')).toBe(true);
  await restartRealtime();

  // Reconstruct the disconnected client's unchanged, unacknowledged local Ydoc.
  // Its first sync with the fresh process must reconcile against canonical data.
  const recovered = await join(alexCookie, unacknowledged);
  expect(text(recovered)).toContain(replacement);
  await waitForMatchingReceipt(recovered);
  const after = await durableDocument();
  expect(after.revision).toBe(before.revision + 1);
  expect(after.content).toContain(replacement);
  expect(await canonicalHistorySize()).toBe(history + 1);
  const observer = await join(jordanCookie);
  expect(text(observer)).toBe(text(recovered));
});

test('offline concurrent insertion and deletion converge with canonical content and deletion-aware durable receipts', async () => {
  const alex = await join(alexCookie); const jordan = await join(jordanCookie);
  edit(alex, 'alpha DELETE omega');
  await waitForSave(alex, 'alpha DELETE omega');
  await expect.poll(() => text(jordan)).toContain('alpha DELETE omega');
  await waitForMatchingReceipt(alex); await waitForMatchingReceipt(jordan);
  const baseline = new Y.Doc(); Y.applyUpdate(baseline, Y.encodeStateAsUpdate(alex.document));
  jordan.socket.disconnect();
  await expect.poll(() => jordan.socket.status).toBe('disconnected');
  const jordanValue = paragraphText(jordan);
  jordan.document.transact(() => { jordanValue.delete(6, 7); jordanValue.insert(jordanValue.length, ' Jordan offline'); });
  paragraphText(alex).insert(0, 'Alex online ');
  await waitForSave(alex, 'Alex online alpha DELETE omega');
  expect(text(jordan)).not.toContain('Alex online');
  expect(jordan.provider.hasUnsyncedChanges).toBe(true);
  Y.applyUpdate(baseline, Y.encodeStateAsUpdate(alex.document));
  Y.applyUpdate(baseline, Y.encodeStateAsUpdate(jordan.document));
  const expected = baseline.getXmlFragment('default').toString();

  await jordan.socket.connect();
  await expect.poll(() => jordan.provider.isAuthenticated && jordan.provider.synced && !jordan.provider.hasUnsyncedChanges).toBe(true);
  await expect.poll(() => text(alex)).toBe(expected);
  await expect.poll(() => text(jordan)).toBe(expected);
  await waitForSave(jordan, 'Alex online alpha omega Jordan offline');
  await waitForMatchingReceipt(alex); await waitForMatchingReceipt(jordan);
  expect(frontierDigest(alex.document)).toBe(frontierDigest(jordan.document));
  expect((await durableDocument()).content).not.toContain('DELETE');
  await restartRealtime();
  const observer = await join(alexCookie);
  expect(text(observer)).toBe(expected);
  await waitForMatchingReceipt(observer);
  baseline.destroy();
});

test('revoking the author while a persistence request is queued denies it before any durable or peer effect', async () => {
  const alex = await join(alexCookie); const jordan = await join(jordanCookie);
  await waitForMatchingReceipt(alex); await waitForMatchingReceipt(jordan);
  const before = await durableDocument(); const history = await canonicalHistorySize();
  const boundary = armBoundary('delay-request');
  edit(jordan, 'QUEUED_REVOKED_AUTHOR_MUST_NOT_COMMIT');
  await boundary.entered.promise;
  await revokeJordan();
  boundary.released.resolve();
  await boundary.completed.promise;
  expect(boundary.responseStatus).toBe(403);
  await expect.poll(() => jordan.closed.length).toBeGreaterThan(0);
  expect(text(alex)).not.toContain('QUEUED_REVOKED_AUTHOR');
  expect(savedReceipts(alex).every((receipt) => receipt.revision! <= before.revision)).toBe(true);
  expect((await durableDocument()).content).toBe(before.content);
  expect((await durableDocument()).revision).toBe(before.revision);
  expect(await canonicalHistorySize()).toBe(history);
});

test('a reader revoked after commit but before its response receives neither the new content nor receipt', async () => {
  const alex = await join(alexCookie); const jordan = await join(jordanCookie);
  await waitForMatchingReceipt(alex); await waitForMatchingReceipt(jordan);
  const before = await durableDocument();
  const boundary = armBoundary('delay-response');
  const secret = `Authorized committed content ${randomUUID()}`;
  edit(alex, secret);
  await boundary.entered.promise;
  expect(boundary.responseStatus).toBe(200);
  expect((await durableDocument()).content).toContain(secret);
  expect(text(jordan)).not.toContain(secret);
  await revokeJordan();
  boundary.released.resolve();
  await expect.poll(() => jordan.closed.some((reason) => reason.includes('Access revoked'))).toBe(true);
  await waitForSave(alex, secret);
  expect(text(jordan)).not.toContain(secret);
  expect(savedReceipts(jordan).every((receipt) => receipt.revision! <= before.revision)).toBe(true);
  const observer = await join(alexCookie);
  expect(text(observer)).toContain(secret);
});

test('an authorized canonical refresh excludes a reader revoked while that refresh is queued', async () => {
  const alex = await join(alexCookie); const jordan = await join(jordanCookie);
  await waitForMatchingReceipt(alex); await waitForMatchingReceipt(jordan);
  const before = await durableDocument();
  const boundary = armBoundary('delay-refresh');
  await boundary.entered.promise; // The real periodic API refresh is now waiting.
  const external = new Y.Doc(); Y.applyUpdate(external, Y.encodeStateAsUpdate(alex.document));
  const secret = `External canonical change ${randomUUID()}`;
  edit({ ...alex, document: external }, secret);
  const sessionToken = decodeURIComponent(alexCookie.slice('coform_session='.length));
  const response = await fetch(`${apiUrl}/api/internal/documents/${documentId}/state`, {
    method: 'PUT', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ sessionToken, updateBase64: Buffer.from(Y.encodeStateAsUpdate(external)).toString('base64') }),
    signal: AbortSignal.timeout(10_000),
  });
  expect(response.status).toBe(200);
  expect(text(alex)).not.toContain(secret);
  expect(text(jordan)).not.toContain(secret);
  await revokeJordan();
  boundary.released.resolve();
  await expect.poll(() => jordan.closed.some((reason) => reason.includes('Access revoked'))).toBe(true);
  await expect.poll(() => text(alex)).toContain(secret);
  await waitForMatchingReceipt(alex);
  expect(text(jordan)).not.toContain(secret);
  expect(savedReceipts(jordan).every((receipt) => receipt.revision! <= before.revision)).toBe(true);
  expect((await durableDocument()).revision).toBe(before.revision + 1);
  external.destroy();
});

test('the last client disconnect cannot unload a pending canonical save or split the room queue on reconnect', async () => {
  const alex = await join(alexCookie); await waitForMatchingReceipt(alex);
  const before = await durableDocument(); const history = await canonicalHistorySize();
  const room = service.server.hocuspocus.documents.get(documentId)!;
  const boundary = armBoundary('delay-response');
  const replacement = `Committed while the last client disconnects ${randomUUID()}`;
  edit(alex, replacement); await boundary.entered.promise;
  expect(boundary.responseStatus).toBe(200);
  alex.socket.disconnect();
  await expect.poll(() => room.getConnectionsCount()).toBe(0);
  await settleFrames();
  expect(service.server.hocuspocus.documents.get(documentId), 'The pending room must retain its queue until the response is resolved').toBe(room);

  const joining = join(jordanCookie);
  await expect.poll(() => room.getConnectionsCount()).toBe(1);
  expect(service.server.hocuspocus.documents.get(documentId)).toBe(room);
  boundary.released.resolve();
  const jordan = await joining;
  await waitForSave(jordan, replacement); await waitForMatchingReceipt(jordan);
  expect(jordan.receipts.some((receipt) => receipt.type === 'save-failed')).toBe(false);
  expect(text(jordan)).toContain(replacement);
  expect((await durableDocument()).revision).toBe(before.revision + 1);
  expect(await canonicalHistorySize()).toBe(history + 1);
});

test('an old lost response after the last client disconnect does not poison a replacement room', async () => {
  const alex = await join(alexCookie); await waitForMatchingReceipt(alex);
  const before = await durableDocument(); const history = await canonicalHistorySize();
  const room = service.server.hocuspocus.documents.get(documentId)!;
  const boundary = armBoundary('lose-response');
  const replacement = `Recover without restarting the room service ${randomUUID()}`;
  edit(alex, replacement); await boundary.entered.promise;
  expect(boundary.responseStatus).toBe(200);
  alex.socket.disconnect();
  await expect.poll(() => room.getConnectionsCount()).toBe(0);
  await settleFrames();
  boundary.released.resolve(); await boundary.completed.promise;
  await expect.poll(() => service.server.hocuspocus.documents.has(documentId)).toBe(false);

  // The failure belongs to the old instance. A new one reloads committed truth
  // without a process restart or another canonical revision.
  const observer = await join(jordanCookie);
  expect(service.server.hocuspocus.documents.get(documentId)).not.toBe(room);
  expect(text(observer)).toContain(replacement);
  await waitForMatchingReceipt(observer);
  expect(observer.receipts.some((receipt) => receipt.type === 'save-failed')).toBe(false);
  expect((await durableDocument()).revision).toBe(before.revision + 1);
  expect(await canonicalHistorySize()).toBe(history + 1);
});

test('a periodic refresh retains the shared room queue when its last client disconnects', async () => {
  const alex = await join(alexCookie); await waitForMatchingReceipt(alex);
  const before = await durableDocument(); const room = service.server.hocuspocus.documents.get(documentId)!;
  const boundary = armBoundary('delay-refresh'); await boundary.entered.promise;
  alex.socket.disconnect(); await expect.poll(() => room.getConnectionsCount()).toBe(0);
  await settleFrames();
  expect(service.server.hocuspocus.documents.get(documentId), 'A refresh is pending even though connection messages have drained').toBe(room);
  const joining = join(jordanCookie);
  await expect.poll(() => room.getConnectionsCount()).toBe(1);
  expect(service.server.hocuspocus.documents.get(documentId)).toBe(room);
  boundary.released.resolve(); const jordan = await joining;
  await waitForMatchingReceipt(jordan);
  expect(text(jordan)).toBe(text(alex));
  expect(jordan.receipts.some((receipt) => receipt.type === 'save-failed')).toBe(false);
  expect((await durableDocument()).revision).toBe(before.revision);
});

test('a lost periodic refresh response cannot poison a later room with the same name', async () => {
  const alex = await join(alexCookie); await waitForMatchingReceipt(alex);
  const before = await durableDocument(); const room = service.server.hocuspocus.documents.get(documentId)!;
  const boundary = armBoundary('lose-refresh-response'); await boundary.entered.promise;
  alex.socket.disconnect(); await expect.poll(() => room.getConnectionsCount()).toBe(0);
  await settleFrames(); boundary.released.resolve(); await boundary.completed.promise;
  await expect.poll(() => service.server.hocuspocus.documents.has(documentId)).toBe(false);
  const observer = await join(jordanCookie);
  expect(service.server.hocuspocus.documents.get(documentId)).not.toBe(room);
  await waitForMatchingReceipt(observer);
  expect(observer.receipts.some((receipt) => receipt.type === 'save-failed')).toBe(false);
  expect(text(observer)).toBe(text(alex));
  expect((await durableDocument()).revision).toBe(before.revision);
});

test('an offline editor reconnects with an API-valid complete update larger than one megabyte', async () => {
  const alex = await join(alexCookie); const jordan = await join(jordanCookie);
  await waitForMatchingReceipt(alex); await waitForMatchingReceipt(jordan);
  const before = await durableDocument();
  alex.socket.disconnect(); await expect.poll(() => alex.socket.status).toBe('disconnected');
  const content = paragraphText(alex);
  content.insert(content.length, 'x'.repeat(1_050_000));
  const fullUpdate = Y.encodeStateAsUpdate(alex.document);
  expect(fullUpdate.byteLength).toBeGreaterThan(1_000_000);
  expect(fullUpdate.byteLength).toBeLessThan(MAX_UPDATE_BYTES);
  // Validate the same complete bytes accepted by the API, without bypassing the
  // real WebSocket path to save the offline editor's change.
  const expected = canonicalFromUpdate(Buffer.from(fullUpdate).toString('base64'));
  expect(alex.provider.hasUnsyncedChanges).toBe(true);
  await alex.socket.connect();
  await expect.poll(() => alex.provider.isAuthenticated && alex.provider.synced && !alex.provider.hasUnsyncedChanges).toBe(true);
  await expect.poll(async () => createHash('sha256').update((await durableDocument()).content).digest('hex')).toBe(expected.contentDigest);
  await expect.poll(() => frontierDigest(jordan.document)).toBe(expected.stateDigest);
  await waitForMatchingReceipt(alex); await waitForMatchingReceipt(jordan);
  expect((await durableDocument()).revision).toBe(before.revision + 1);
  expect(alex.receipts.some((receipt) => receipt.type === 'save-failed')).toBe(false);
});
