import { test, expect } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { createHash, randomUUID } from 'node:crypto';
import { createApp } from '../apps/api/src/app.js';
import { createRealtimeService } from '../apps/realtime/src/application.js';
import { createDatabase, type Database } from '../packages/persistence/src/index.js';
import type { AnchorRequest, LiveDocumentProposal, DocumentProposalDecision, DocumentProposalApplication, SharedDocument, ArtifactVersion } from '../packages/contracts/src/index.js';

/** Real HTTP and Hocuspocus services with isolated synthetic identities. These
 * cases exercise API-applied proposals alongside actual CRDT synchronization. */
const origin = 'http://localhost:5173';
type Detail = { proposal: LiveDocumentProposal; decision?: DocumentProposalDecision; application?: DocumentProposalApplication };
type Participant = { document: Y.Doc; provider: HocuspocusProvider; socket: HocuspocusProviderWebsocket; revisions: number[] };
function signal() { let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; }); return { promise, resolve }; }
type Barrier = { entered: ReturnType<typeof signal>; release: ReturnType<typeof signal> };
let database: Database;
let apiServer: ServerType;
let realtime: ReturnType<typeof createRealtimeService>;
let apiUrl: string;
let websocketUrl: string;
let serviceToken: string;
let documentId: string;
let alex: string;
let jordan: string;
let agent: string;
let heldUpdate: Barrier | undefined;
let updateBarrier: Barrier | undefined;
let loseDecisionResponse = false;
const participants: Participant[] = [];

async function request(path: string, cookie = alex, method = 'GET', body?: unknown, key = randomUUID()) {
  return fetch(apiUrl + '/api' + path, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
}
async function draft(): Promise<SharedDocument> {
  const response = await request('/documents/' + documentId);
  expect(response.status).toBe(200);
  return (await response.json() as { document: SharedDocument }).document;
}
async function canonical() {
  const response = await fetch(apiUrl + '/api/internal/documents/' + documentId + '/state', {
    headers: { Authorization: 'Bearer ' + serviceToken, 'x-coform-session': alex.slice('coform_session='.length) }, signal: AbortSignal.timeout(10_000),
  });
  expect(response.status).toBe(200);
  return await response.json() as { revision: number; stateDigest: string; content: string; updateBase64: string };
}
function span(participant: Participant): Y.XmlText {
  const paragraph = participant.document.getXmlFragment('default').get(0);
  if (!(paragraph instanceof Y.XmlElement) || !(paragraph.get(0) instanceof Y.XmlText)) throw new Error('Expected an actual shared paragraph');
  return paragraph.get(0) as Y.XmlText;
}
function text(participant: Participant): string { return span(participant).toDelta().map((part: { insert: unknown }) => { if (typeof part.insert !== 'string') throw new Error('Unexpected embedded content'); return part.insert; }).join(''); }
async function join(cookie: string): Promise<Participant> {
  class AuthenticatedSocket extends WebSocket {
    constructor(url: string, protocols?: string | string[]) { super(url, protocols, { headers: { Origin: origin, Cookie: cookie } }); }
  }
  const document = new Y.Doc(); const revisions: number[] = [];
  const socket = new HocuspocusProviderWebsocket({ url: websocketUrl, WebSocketPolyfill: AuthenticatedSocket, autoConnect: false, delay: 100, minDelay: 100, maxDelay: 200, jitter: false });
  const provider = new HocuspocusProvider({ name: documentId, document, websocketProvider: socket, token: 'session', onStateless: ({ payload }) => {
    const receipt = JSON.parse(payload) as { type: string; revision?: number };
    if (receipt.type === 'durable-save' && receipt.revision) revisions.push(receipt.revision);
  } });
  const participant = { document, provider, socket, revisions }; participants.push(participant);
  provider.attach(); await socket.connect();
  await expect.poll(() => provider.isAuthenticated && provider.synced && !provider.hasUnsyncedChanges).toBe(true);
  return participant;
}
async function propose(participant: Participant, cookie = agent): Promise<LiveDocumentProposal> {
  const current = await canonical(); const value = span(participant); const expectedText = 'replace me';
  const start = text(participant).indexOf(expectedText); expect(start).toBeGreaterThanOrEqual(0);
  const anchor: AnchorRequest = { profile: 'yjs-span-v1', start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(value, start, 0)) as AnchorRequest['start'], end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(value, start + expectedText.length, -1)) as AnchorRequest['end'], expectedText };
  const response = await request('/documents/' + documentId + '/proposals', cookie, 'POST', { baseRevision: current.revision, baseStateDigest: current.stateDigest, anchor, replacement: 'the reviewed suggestion', reason: 'Synthetic attributed suggestion; no provider execution.' });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json() as { proposal: LiveDocumentProposal }).proposal;
}
async function decide(proposal: LiveDocumentProposal, key = randomUUID()) {
  return request('/document-proposals/' + proposal.id + '/decisions', alex, 'POST', { expectedProposalDigest: proposal.digest, outcome: 'apply', reason: 'Explicit human approval of this exact synthetic draft suggestion.' }, key);
}
async function restartedReader(): Promise<Participant> {
  for (const participant of participants) participant.socket.disconnect();
  await realtime.stop();
  realtime = createRealtimeService({ apiUrl, serviceToken, webOrigins: origin, host: '127.0.0.1', port: 0 });
  websocketUrl = 'ws://127.0.0.1:' + await realtime.start() + '/collaboration';
  return join(alex);
}

test.beforeEach(async () => {
  heldUpdate = undefined; updateBarrier = undefined; loseDecisionResponse = false;
  database = await createDatabase(); serviceToken = randomUUID();
  const tokens = { alex: randomUUID(), jordan: randomUUID(), agent: randomUUID() };
  const app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan' } });
  // Human login deliberately cannot mint agent sessions. This isolated database
  // capability exercises agent authorization without adding a production login.
  await database.query('INSERT INTO sessions (token_hash,actor_id,expires_at) VALUES ($1,$2,$3)', [createHash('sha256').update(tokens.agent).digest('hex'), 'agent-analyst', new Date(Date.now() + 60_000).toISOString()]);
  agent = 'coform_session=' + tokens.agent;
  apiServer = await new Promise<ServerType>((resolve) => {
    const running = serve({ hostname: '127.0.0.1', port: 0, fetch: async (incoming) => {
      const path = new URL(incoming.url).pathname;
      if (heldUpdate && incoming.method === 'PUT' && /^\/api\/internal\/documents\/[^/]+\/state$/.test(path)) {
        const boundary = heldUpdate; heldUpdate = undefined; boundary.entered.resolve(); await boundary.release.promise;
      }
      const result = await app.fetch(incoming);
      if (loseDecisionResponse && incoming.method === 'POST' && /^\/api\/document-proposals\/[^/]+\/decisions$/.test(path) && result.status === 200) {
        loseDecisionResponse = false;
        return new Response(JSON.stringify({ error: { code: 'SYNTHETIC_RESPONSE_LOSS' } }), { status: 503, headers: { 'Content-Type': 'application/json' } });
      }
      return result;
    } }, () => resolve(running));
  });
  const address = apiServer.address(); if (!address || typeof address === 'string') throw new Error('Isolated API did not start');
  apiUrl = 'http://127.0.0.1:' + address.port;
  async function signIn(token: string) { const response = await request('/auth/session', '', 'POST', { token }); expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!; }
  [alex, jordan] = await Promise.all([signIn(tokens.alex), signIn(tokens.jordan)]);
  const created = await request('/engagements/eng-northstar/documents', alex, 'POST', { title: 'Shared proposal synchronization fixture', content: '<p>A prefix replace me and suffix.</p>' });
  expect(created.status).toBe(201); documentId = (await created.json() as { document: SharedDocument }).document.id;
  realtime = createRealtimeService({ apiUrl, serviceToken, webOrigins: origin, host: '127.0.0.1', port: 0 });
  websocketUrl = 'ws://127.0.0.1:' + await realtime.start() + '/collaboration';
});

test.afterEach(async () => {
  heldUpdate?.release.resolve(); updateBarrier?.release.resolve();
  for (const participant of participants.splice(0)) { participant.socket.disconnect(); participant.provider.destroy(); participant.socket.destroy(); participant.document.destroy(); }
  await realtime?.stop();
  await new Promise<void>((resolve, reject) => { apiServer.close((error) => error ? reject(error) : resolve()); if ('closeAllConnections' in apiServer) apiServer.closeAllConnections(); });
  await database?.close();
});

test('an attributed agent suggestion reaches both live editors only after human application while accepted artifacts stay immutable', async () => {
  const accepted = await request('/documents/' + documentId + '/accept', alex, 'POST', { expectedRevision: 1 });
  expect(accepted.status).toBe(200); const artifact = (await accepted.json() as { artifact: ArtifactVersion }).artifact;
  const a = await join(alex); const b = await join(jordan); const before = await draft();
  const proposal = await propose(a);
  expect(proposal.author).toEqual({ id: 'agent-analyst', kind: 'agent' });
  expect((await draft()).revision).toBe(before.revision); expect(text(b)).toContain('replace me');
  span(b).insert(0, 'Jordan added context. ');
  await expect.poll(async () => (await draft()).content).toContain('Jordan added context.');
  const priorApplication = await draft();
  const response = await decide(proposal); expect(response.status, await response.clone().text()).toBe(200);
  const detail = await response.json() as Detail;
  expect(detail.decision?.outcome).toBe('applied'); expect(detail.application?.author).toEqual(proposal.author);
  expect(detail.application?.appliedBy).toEqual({ id: 'human-alex', kind: 'human' });
  await expect.poll(() => text(a)).toBe('Jordan added context. A prefix the reviewed suggestion and suffix.');
  await expect.poll(() => text(b)).toBe(text(a));
  const after = await draft(); expect(after.revision).toBe(priorApplication.revision + 1); expect(after.updatedBy).toEqual(proposal.author);
  expect(after.contributors).toContainEqual(proposal.author); expect(after.contributors).toContainEqual({ id: 'human-jordan', kind: 'human' });
  const retained = await request('/artifacts/' + artifact.id);
  expect((await retained.json() as { artifact: ArtifactVersion }).artifact).toEqual(artifact);
  expect(after.acceptedArtifactId).toBe(artifact.id);
  expect((await canonical()).content).toBe(after.content);
  expect(text(await restartedReader())).toBe(text(a));
});

test('identical text recreated inside the original span records one stale decision without changing the live draft', async () => {
  const a = await join(alex); const b = await join(jordan); const proposal = await propose(a);
  const before = await draft(); const start = text(b).indexOf('replace me');
  b.document.transact(() => { span(b).delete(start + 3, 1); span(b).insert(start + 3, 'l'); });
  await expect.poll(async () => (await draft()).revision).toBe(before.revision + 1);
  const unchanged = await draft(); expect(unchanged.content).toBe(before.content);
  const key = randomUUID(); const response = await decide(proposal, key); expect(response.status).toBe(200);
  const detail = await response.json() as Detail;
  expect(detail.decision?.outcome).toBe('stale'); expect(detail.application).toBeUndefined();
  const replay = await decide(proposal, key); expect(await replay.json()).toEqual(detail);
  expect((await decide(proposal)).status).toBe(409);
  expect((await draft()).revision).toBe(unchanged.revision);
  expect(text(a)).toBe('A prefix replace me and suffix.'); expect(text(b)).toBe(text(a));
});

test('a pending stale-client update merges with a committed proposal after response loss and never duplicates its application', async () => {
  const a = await join(alex); const b = await join(jordan); const proposal = await propose(a); const before = await draft();
  updateBarrier = { entered: signal(), release: signal() }; heldUpdate = updateBarrier;
  span(b).insert(0, 'Concurrent context. ');
  await updateBarrier.entered.promise;
  loseDecisionResponse = true; const key = randomUUID();
  const lost = await decide(proposal, key); expect(lost.status).toBe(503);
  expect((await draft()).content).toBe('<p>A prefix the reviewed suggestion and suffix.</p>');
  updateBarrier.release.resolve();
  await expect.poll(() => text(a)).toBe('Concurrent context. A prefix the reviewed suggestion and suffix.');
  await expect.poll(() => text(b)).toBe(text(a));
  const afterMerge = await draft(); expect(afterMerge.revision).toBe(before.revision + 2);
  const recovered = await decide(proposal, key); expect(recovered.status).toBe(200);
  const detail = await recovered.json() as Detail; expect(detail.decision?.outcome).toBe('applied');
  expect((await draft()).revision).toBe(afterMerge.revision);
  const read = await request('/document-proposals/' + proposal.id); expect(await read.json()).toEqual(detail);
  const observer = await restartedReader(); expect(text(observer)).toBe(text(a));
  expect((await canonical()).content).toBe(afterMerge.content);
  expect((await draft()).revision).toBe(afterMerge.revision);
});
