import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';

type Input = { apiUrl: string; websocketUrl: string; origin: string; documentId: string; authorizedCookie: string; revokedCookie: string; restart: () => Promise<void> };
export async function waitForRealtimeFixture(action: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) { if (await action()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error(`Realtime restart fixture did not confirm ${label}`);
}

export function connectRealtimeFixture(input: { websocketUrl: string; origin: string; documentId: string; cookie: string }) {
  class AuthenticatedSocket extends WebSocket {
    constructor(url: string, protocols?: string | string[]) { super(url, protocols, { headers: { Origin: input.origin, Cookie: input.cookie } }); }
  }
  const document = new Y.Doc(), state = { closed: 0, denied: 0, receipts: [] as number[] };
  const socket = new HocuspocusProviderWebsocket({ url: input.websocketUrl, WebSocketPolyfill: AuthenticatedSocket, autoConnect: false, delay: 100, minDelay: 100, maxDelay: 200, jitter: false });
  const provider = new HocuspocusProvider({ name: input.documentId, document, websocketProvider: socket, token: 'session', onClose: () => { state.closed++; }, onAuthenticationFailed: () => { state.denied++; }, onStateless: ({ payload }) => {
    const receipt = JSON.parse(payload) as { type?: string; revision?: number };
    if (receipt.type === 'durable-save' && Number.isInteger(receipt.revision)) state.receipts.push(receipt.revision!);
  } });
  provider.attach(); void socket.connect().catch(() => {});
  return { document, state, provider, socket, close() { socket.disconnect(); provider.destroy(); socket.destroy(); document.destroy(); } };
}
const eventually = waitForRealtimeFixture;

/** Synthetic, already authorized fixture sessions only. The caller supplies the
 * actual reviewed restart and owns the disposable database/service lifecycle. */
export async function rehearseRealtimeRestart(input: Input) {
  const participants: ReturnType<typeof connectRealtimeFixture>[] = [];
  function connect(cookie: string) {
    const participant = connectRealtimeFixture({ ...input, cookie }); participants.push(participant); return participant;
  }
  async function durable() {
    const response = await fetch(`${input.apiUrl}/api/documents/${encodeURIComponent(input.documentId)}`, { headers: { Cookie: input.authorizedCookie, Origin: input.origin }, signal: AbortSignal.timeout(5000), redirect: 'error' });
    assert.equal(response.status, 200);
    return (await response.json() as { document: { content: string; revision: number; durableRevision: number } }).document;
  }
  const text = 'Durable reviewed restart ' + randomUUID();
  try {
    const original = connect(input.authorizedCookie);
    await eventually(() => original.provider.isAuthenticated && original.provider.synced && original.state.receipts.length > 0, 'initial authorized document synchronization');
    original.document.transact(() => {
      const fragment = original.document.getXmlFragment('default'); fragment.delete(0, fragment.length);
      const paragraph = new Y.XmlElement('paragraph'), value = new Y.XmlText(); value.insert(0, text); paragraph.insert(0, [value]); fragment.insert(0, [paragraph]);
    });
    let before = await durable();
    await eventually(async () => { before = await durable(); return before.content.includes(text) && before.revision === before.durableRevision && original.state.receipts.includes(before.durableRevision); }, 'API-persisted update and exact durable receipt');
    const closedBefore = original.state.closed;
    await input.restart();
    try { await eventually(() => original.state.closed > closedBefore && original.provider.isAuthenticated && original.provider.synced, 'open client disconnect and authorized reconnect'); }
    catch (cause) { throw new Error(`Realtime reconnect state: ${JSON.stringify({ closed: original.state.closed, closedBefore, authenticated: original.provider.isAuthenticated, synced: original.provider.synced, status: original.socket.status, shouldConnect: original.socket.shouldConnect, denied: original.state.denied })}`, { cause }); }
    const fresh = connect(input.authorizedCookie);
    await eventually(() => fresh.provider.isAuthenticated && fresh.provider.synced && fresh.document.getXmlFragment('default').toString().includes(text), 'fresh client load from durable state');
    const after = await durable(); assert.equal(after.content, before.content); assert.equal(after.durableRevision, before.durableRevision);
    const denied = connect(input.revokedCookie);
    await eventually(() => denied.state.denied > 0, 'current revoked membership refusal');
    assert.equal(denied.provider.synced, false); assert.equal(denied.document.getXmlFragment('default').length, 0); assert.deepEqual(denied.state.receipts, []);
    const forbidden = await fetch(`${input.apiUrl}/api/documents/${encodeURIComponent(input.documentId)}`, { headers: { Cookie: input.revokedCookie, Origin: input.origin }, signal: AbortSignal.timeout(5000), redirect: 'error' });
    await forbidden.body?.cancel(); assert.ok([403, 404].includes(forbidden.status));
    return { durableRevision: after.durableRevision, reconnect: true, freshClientLoaded: true, revokedClientDenied: true, transport: 'loopback-websocket; TLS verified separately' };
  } finally {
    for (const participant of participants) participant.close();
  }
}
