import { test, expect } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { createApp } from '../apps/api/src/app.js';
import { createRealtimeService } from '../apps/realtime/src/application.js';
import { createPreparationApi, createPreparationExecutor } from '../apps/runner/src/execution.js';
import { RunJournal } from '../apps/runner/src/journal.js';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '../packages/persistence/src/index.js';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements.js';
import type { CanonicalDocumentState } from '../apps/api/src/document-state.js';
import type { ArtifactVersion, AnchorRequest, BudgetProjection, DocumentRun, DocumentProposalDetail, DocumentSuggestionRequestReceipt, DocumentSuggestionDetail, SharedDocument, WorkItem } from '../packages/contracts/src/index.js';
import type { DocumentSuggestionRuntime, SuggestionInput, SuggestionRuntimeResult } from '../packages/runtime-api/src/index.js';

// Actual HTTP API, executor journal and WebSocket services. The only injected
// behavior is an explicitly synthetic provider response and optional transport
// failure. No agent session, model key, native account or external effect exists.
const origin = 'http://localhost:5173';
const result: SuggestionRuntimeResult = { replacement: 'reviewed wording', reason: 'Explicit synthetic suggestion for service-boundary verification.', runtime: 'synthetic-service-fixture', usage: { costMinor: null, inputTokens: 80, outputTokens: 15 } };
function barrier() { let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; }); return { promise, resolve }; }
type Participant = { document: Y.Doc; provider: HocuspocusProvider; socket: HocuspocusProviderWebsocket };
let database: Database; let server: ServerType; let realtime: ReturnType<typeof createRealtimeService>;
let apiUrl: string; let websocketUrl: string; let serviceToken: string; let alex: string; let jordan: string; let directory: string;
let targetDocument: SharedDocument; let work: WorkItem; let sourceArtifactId: string;
let loseCheckpointResponse: boolean; let lostCheckpoint: { path: string; body: unknown; key: string } | undefined;
let releaseGeneration: ReturnType<typeof barrier>; let generationStarted: ReturnType<typeof barrier>;
let generationCalls: number; let generationInput: SuggestionInput | undefined;
const participants: Participant[] = [];

async function request(path: string, cookie = alex, method = 'GET', body?: unknown, key: string = randomUUID()) {
  return fetch(apiUrl + '/api' + path, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
}
async function internal(path: string, body?: unknown, key: string = randomUUID()) {
  return fetch(apiUrl + '/api/internal' + path, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + serviceToken, 'Content-Type': 'application/json', 'Idempotency-Key': key, 'x-coform-session': decodeURIComponent(alex.slice('coform_session='.length)) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
}
async function parsed<T>(response: Response, status: number): Promise<T> { expect(response.status, await response.clone().text()).toBe(status); return response.json() as Promise<T>; }
async function current(): Promise<SharedDocument> { return (await parsed<{ document: SharedDocument }>(await request('/documents/' + targetDocument.id), 200)).document; }
function span(participant: Participant): Y.XmlText {
  const paragraph = participant.document.getXmlFragment('default').get(0);
  if (!(paragraph instanceof Y.XmlElement) || !(paragraph.get(0) instanceof Y.XmlText)) throw new Error('The live text span is missing');
  return paragraph.get(0) as Y.XmlText;
}
function plain(participant: Participant): string { return span(participant).toDelta().map((item: { insert: unknown }) => { if (typeof item.insert !== 'string') throw new Error('Unexpected embedded content'); return item.insert; }).join(''); }
async function connect(cookie: string): Promise<Participant> {
  class AuthenticatedSocket extends WebSocket {
    constructor(url: string, protocols?: string | string[]) { super(url, protocols, { headers: { Origin: origin, Cookie: cookie } }); }
  }
  const document = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({ url: websocketUrl, WebSocketPolyfill: AuthenticatedSocket, autoConnect: false, delay: 100, minDelay: 100, maxDelay: 200, jitter: false });
  const provider = new HocuspocusProvider({ name: targetDocument.id, document, websocketProvider: socket, token: 'session' });
  const participant = { document, provider, socket }; participants.push(participant);
  provider.attach(); await socket.connect();
  await expect.poll(() => provider.isAuthenticated && provider.synced && !provider.hasUnsyncedChanges).toBe(true);
  return participant;
}
async function capture(participant: Participant): Promise<DocumentSuggestionRequestReceipt> {
  const state = await parsed<CanonicalDocumentState>(await internal('/documents/' + targetDocument.id + '/state'), 200);
  const text = span(participant); const expectedText = 'replace me'; const start = plain(participant).indexOf(expectedText);
  expect(start).toBeGreaterThanOrEqual(0);
  const anchor: AnchorRequest = { profile: 'yjs-span-v1', start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, start, 0)) as AnchorRequest['start'], end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, start + expectedText.length, -1)) as AnchorRequest['end'], expectedText };
  return parsed(await request('/documents/' + targetDocument.id + '/suggestion-requests', alex, 'POST', { workItemId: work.id, expectedWorkRevision: work.revision, baseRevision: state.revision, baseStateDigest: state.stateDigest, anchor, instruction: 'Clarify this phrase using the accepted condition; retain the meaning.' }), 201);
}
async function admit(receipt: DocumentSuggestionRequestReceipt) {
  return parsed<{ run: DocumentRun; work: WorkItem }>(await internal('/runs', { workItemId: work.id, expectedRevision: receipt.workItem.revision }), 201);
}
function executor(workerId = 'synthetic-suggestion-worker', output = result) {
  const suggestionRuntime: DocumentSuggestionRuntime = { async suggest(input, signal) {
    generationCalls++; generationInput = structuredClone(input); generationStarted.resolve();
    await releaseGeneration.promise; signal.throwIfAborted(); return structuredClone(output);
  } };
  return createPreparationExecutor({ api: createPreparationApi({ url: apiUrl, token: serviceToken }), journal: new RunJournal(pathJoin(directory, workerId)), workerId, suggestionRuntime });
}
async function detail(receipt: DocumentSuggestionRequestReceipt) {
  return parsed<DocumentSuggestionDetail>(await request('/document-suggestion-requests/' + receipt.target.id), 200);
}
async function proposal(receipt: DocumentSuggestionRequestReceipt): Promise<DocumentProposalDetail> {
  const record = await detail(receipt); expect(record.run?.outputProposalId).toBeTruthy();
  return parsed(await request('/document-proposals/' + record.run!.outputProposalId), 200);
}

test.beforeEach(async () => {
  test.setTimeout(60000); generationCalls = 0; generationInput = undefined; loseCheckpointResponse = false; lostCheckpoint = undefined;
  releaseGeneration = barrier(); generationStarted = barrier();
  database = await createDatabase(); directory = await mkdtemp(pathJoin(tmpdir(), 'coform-suggestion-service-')); serviceToken = randomUUID();
  const tokens = { alex: randomUUID(), jordan: randomUUID() };
  const app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan' }, providersConfigured: true,
    executionLimits: { limitMinor: 1000, providerReservationMinor: 50 } });
  server = await new Promise<ServerType>((done) => {
    const running = serve({ hostname: '127.0.0.1', port: 0, fetch: async (incoming) => {
      const path = new URL(incoming.url).pathname;
      let checkpoint: unknown;
      if (loseCheckpointResponse && incoming.method === 'POST' && path.endsWith('/checkpoint')) checkpoint = await incoming.clone().json();
      const response = await app.fetch(incoming);
      if (checkpoint && typeof checkpoint === 'object' && 'suggestion' in checkpoint && response.ok) {
        loseCheckpointResponse = false; lostCheckpoint = { path: path.slice('/api/internal'.length), body: checkpoint, key: incoming.headers.get('idempotency-key')! };
        return new Response(JSON.stringify({ error: { code: 'SYNTHETIC_RESPONSE_LOSS', message: 'The committed response was intentionally lost.' } }), { status: 503, headers: { 'Content-Type': 'application/json' } });
      }
      return response;
    } }, () => done(running));
  });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('The isolated API did not listen');
  apiUrl = 'http://127.0.0.1:' + address.port;
  async function signIn(token: string) { const response = await request('/auth/session', '', 'POST', { token }); expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!; }
  [alex, jordan] = await Promise.all([signIn(tokens.alex), signIn(tokens.jordan)]);
  targetDocument = (await parsed<{ document: SharedDocument }>(await request('/engagements/eng-northstar/documents', alex, 'POST', { title: 'Synthetic fenced suggestion target', content: '<p>A prefix replace me and suffix.</p>' }), 201)).document;
  work = (await parsed<{ workItem: WorkItem }>(await request('/engagements/eng-northstar/work-items', alex, 'POST', { title: 'Synthetic bounded suggestion work', objective: 'Clarify wording while preserving the accepted business condition.', assigneeId: 'agent-analyst' }), 201)).workItem;
  const accepted = await selectAcceptedRequirement((path, method, body) => request(path.slice('/api'.length), alex, method, body), work, { condition: 'The wording preserves the independently accepted business outcome.' });
  work = accepted.workItem; sourceArtifactId = accepted.sourceArtifactId;
  realtime = createRealtimeService({ apiUrl, serviceToken, webOrigins: origin, host: '127.0.0.1', port: 0 });
  websocketUrl = 'ws://127.0.0.1:' + await realtime.start() + '/collaboration';
});
test.afterEach(async () => {
  releaseGeneration?.resolve();
  for (const participant of participants.splice(0)) { participant.socket.disconnect(); participant.provider.destroy(); participant.socket.destroy(); participant.document.destroy(); }
  await realtime?.stop();
  if (server) await new Promise<void>((done, reject) => { server.close((error) => error ? reject(error) : done()); if ('closeAllConnections' in server) server.closeAllConnections(); });
  await database?.close(); if (directory) await rm(directory, { recursive: true, force: true });
});

test('a committed suggestion survives response loss and restart without another invocation or proposal', async () => {
  const a = await connect(alex); const b = await connect(jordan); const before = await current();
  const accepted = await parsed<{ artifact: ArtifactVersion }>(await request('/documents/' + targetDocument.id + '/accept', alex, 'POST', { expectedRevision: before.revision }), 200);
  const receipt = await capture(a); const { run } = await admit(receipt); const worker = executor();
  loseCheckpointResponse = true;
  const execution = worker.execute({ id: run.id, fencingGeneration: run.fencingGeneration }).then((value) => ({ value }), (error: unknown) => ({ error }));
  await generationStarted.promise;
  span(b).insert(0, 'A concurrent human addition. ');
  await expect.poll(async () => (await current()).content).toContain('A concurrent human addition.');
  const priorPublication = await current(); releaseGeneration.resolve();
  expect(await execution).toHaveProperty('error'); expect(lostCheckpoint).toBeDefined();
  const recorded = await proposal(receipt);
  expect(recorded.proposal.author).toEqual({ id: 'agent-analyst', kind: 'agent' });
  expect((await current()).revision).toBe(priorPublication.revision);
  expect(await executor().execute({ id: run.id, fencingGeneration: run.fencingGeneration })).toEqual({ status: 'verifying' });
  expect((await internal(lostCheckpoint!.path, lostCheckpoint!.body, lostCheckpoint!.key)).status).toBe(200);
  expect(generationCalls).toBe(1); expect(await listEntities(database, 'document-proposal')).toHaveLength(1);
  expect(generationInput!.contextBundle.sources.map((source) => source.id)).toContain(sourceArtifactId);
  expect(generationInput!.contextBundle.sources.some((source) => source.body.includes('independently accepted business outcome'))).toBe(true);
  const decision = await parsed<DocumentProposalDetail>(await request('/document-proposals/' + recorded.proposal.id + '/decisions', jordan, 'POST', { expectedProposalDigest: recorded.proposal.digest, outcome: 'apply', reason: 'Human review approves this exact synthetic replacement.' }), 200);
  expect(decision.decision?.outcome).toBe('applied');
  await expect.poll(() => plain(a)).toContain('A concurrent human addition. A prefix reviewed wording');
  await expect.poll(() => plain(b)).toBe(plain(a));
  expect((await parsed<{ artifact: ArtifactVersion }>(await request('/artifacts/' + accepted.artifact.id), 200)).artifact).toEqual(accepted.artifact);
  const budget = await parsed<BudgetProjection>(await request('/engagements/eng-northstar/budget'), 200);
  expect(budget.budget).toMatchObject({ consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: 0, reservedMinor: 50, unknownUsage: true });
});

test('same-text recreation during invocation retains the captured proposal and records a stale human decision', async () => {
  const a = await connect(alex); const b = await connect(jordan); const receipt = await capture(a); const { run } = await admit(receipt);
  const execution = executor().execute({ id: run.id, fencingGeneration: run.fencingGeneration });
  await generationStarted.promise;
  const value = span(b); const start = plain(b).indexOf('replace me');
  b.document.transact(() => { value.delete(start, 'replace me'.length); value.insert(start, 'replace me'); });
  await expect.poll(async () => (await current()).revision).toBeGreaterThan(receipt.target.baseRevision);
  const before = await current(); releaseGeneration.resolve(); expect(await execution).toEqual({ status: 'verifying' });
  const recorded = await proposal(receipt); expect(recorded.proposal.anchor).toEqual(receipt.target.anchor);
  const decision = await parsed<DocumentProposalDetail>(await request('/document-proposals/' + recorded.proposal.id + '/decisions', alex, 'POST', { expectedProposalDigest: recorded.proposal.digest, outcome: 'apply', reason: 'Explicitly attempt the captured text after a same-text edit.' }), 200);
  expect(decision.decision?.outcome).toBe('stale'); expect(decision.application).toBeUndefined();
  expect((await current()).revision).toBe(before.revision); expect(plain(a)).toContain('replace me'); expect(generationCalls).toBe(1);
});

test('revoking an actual execution source during invocation prevents publication and repeat execution', async () => {
  const a = await connect(alex); const receipt = await capture(a); const { run } = await admit(receipt); const before = await current();
  const execution = executor().execute({ id: run.id, fencingGeneration: run.fencingGeneration }).then((value) => ({ value }), (error: unknown) => ({ error }));
  await generationStarted.promise;
  const source = (await getEntity<ArtifactVersion>(database, 'artifact', sourceArtifactId))!;
  await putEntity(database, 'artifact', { ...source, audience: source.audience.filter((id) => id !== 'agent-analyst') });
  releaseGeneration.resolve(); expect(await execution).toHaveProperty('error');
  await expect(executor().execute({ id: run.id, fencingGeneration: run.fencingGeneration })).rejects.toBeDefined();
  expect(generationCalls).toBe(1); expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
  expect((await getEntity<SharedDocument>(database, 'document', targetDocument.id))!.revision).toBe(before.revision);
  const held = await parsed<BudgetProjection>(await request('/engagements/eng-northstar/budget'), 200);
  expect(held.budget).toMatchObject({ consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: 1 });
});

test('competing actual executor processes cannot dispatch the same suggestion twice', async () => {
  const a = await connect(alex); const receipt = await capture(a); const { run } = await admit(receipt);
  const first = executor('first-synthetic-worker'); const second = executor('second-synthetic-worker');
  const outcomes = Promise.allSettled([first.execute({ id: run.id, fencingGeneration: run.fencingGeneration }), second.execute({ id: run.id, fencingGeneration: run.fencingGeneration })]);
  await generationStarted.promise; releaseGeneration.resolve();
  const settled = await outcomes;
  expect(settled.filter((entry) => entry.status === 'fulfilled' && entry.value.status === 'verifying')).toHaveLength(1);
  expect(generationCalls).toBe(1); expect(await listEntities(database, 'document-proposal')).toHaveLength(1);
  const budget = await parsed<BudgetProjection>(await request('/engagements/eng-northstar/budget'), 200);
  expect(budget.budget).toMatchObject({ consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: 0 });
});

test('a selection changed before dispatch records a blocker without invoking or charging', async () => {
  const a = await connect(alex); const receipt = await capture(a); const { run } = await admit(receipt);
  const text = span(a); const start = plain(a).indexOf('replace me');
  a.document.transact(() => { text.delete(start, 'replace me'.length); text.insert(start, 'replace me'); });
  await expect.poll(async () => (await current()).revision).toBeGreaterThan(receipt.target.baseRevision);
  const before = await current();
  expect(await executor().execute({ id: run.id, fencingGeneration: run.fencingGeneration })).toEqual({ status: 'blocked' });
  const blocked = await detail(receipt);
  expect(blocked.run?.status).toBe('blocked');
  expect((await getEntity<DocumentRun>(database, 'run', run.id))!.workerId).toBeUndefined();
  expect(blocked.run?.outputProposalId).toBeUndefined(); expect(generationCalls).toBe(0);
  expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
  expect((await current()).revision).toBe(before.revision);
  const budget = await parsed<BudgetProjection>(await request('/engagements/eng-northstar/budget'), 200);
  expect(budget.budget).toMatchObject({ consumedRuntimeSeconds: 0, consumedGenerations: 0, activeReservations: 0, reservedMinor: 0, unknownUsage: false });
});

test('unchanged provider text records no proposal and frees only the observed local execution slot', async () => {
  const a = await connect(alex); const receipt = await capture(a); const { run } = await admit(receipt); const before = await current();
  releaseGeneration.resolve();
  expect(await executor('synthetic-suggestion-worker', { ...result, replacement: 'replace me' }).execute({ id: run.id, fencingGeneration: run.fencingGeneration })).toEqual({ status: 'blocked' });
  const blocked = await detail(receipt);
  expect(blocked.run?.summary).toContain('No proposal was created'); expect(blocked.run?.outputProposalId).toBeUndefined();
  expect(blocked.workItem.status).toBe('blocked');
  expect(await executor().execute({ id: run.id, fencingGeneration: run.fencingGeneration })).toEqual({ status: 'blocked' });
  expect(generationCalls).toBe(1); expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
  expect((await current()).revision).toBe(before.revision);
  const budget = await parsed<BudgetProjection>(await request('/engagements/eng-northstar/budget'), 200);
  expect(budget.budget).toMatchObject({ consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: 0, reservedMinor: 50, unknownUsage: true });
});

test('a dispatched run with a missing journal cannot invoke again or release an unobserved execution slot', async () => {
  const a = await connect(alex); const receipt = await capture(a); const { run } = await admit(receipt); const before = await current();
  const workerId = 'synthetic-suggestion-worker';
  await parsed(await internal('/runs/' + run.id + '/dispatch', { fencingGeneration: run.fencingGeneration, workerId }), 200);
  expect(await executor(workerId).execute({ id: run.id, fencingGeneration: run.fencingGeneration })).toEqual({ status: 'blocked' });
  const blocked = await detail(receipt);
  expect(blocked.run?.summary).toContain('uncertain outcome'); expect(blocked.run?.outputProposalId).toBeUndefined();
  expect(await executor(workerId).execute({ id: run.id, fencingGeneration: run.fencingGeneration })).toEqual({ status: 'blocked' });
  expect(generationCalls).toBe(0); expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
  expect((await current()).revision).toBe(before.revision);
  const budget = await parsed<BudgetProjection>(await request('/engagements/eng-northstar/budget'), 200);
  expect(budget.budget).toMatchObject({ consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: 1, reservedMinor: 50, unknownUsage: true });
});
