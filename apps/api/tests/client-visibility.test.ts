import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Actor, ArtifactVersion, Channel, Membership, MessageRevision } from '@coform/contracts';
import { appendEvent, createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { northstarScope as scope } from '../src/seed.js';
import { replaceCanonicalContent } from './fixtures/document-state.js';
import type { CanonicalDocumentState } from '../src/document-state.js';

const origin = 'http://localhost:5173', serviceToken = 'client-visibility-service';
const schema = `coform_client_visibility_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let owner: string; let guest: string;
const options = () => ({ database, webOrigin: origin, serviceToken, sessionTokens: { 'client-owner-token': 'human-alex', 'client-guest-token': 'human-jordan' } });
async function request(path: string, method = 'GET', body?: unknown, cookie = guest) { return app.request(path, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
async function internal(path: string, method: string, cookie: string, body?: object) { const sessionToken = cookie.slice(cookie.indexOf('=') + 1); return app.request(`/api/internal${path}`, { method, headers: { Authorization: `Bearer ${serviceToken}`, 'x-coform-session': sessionToken, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify({ ...body, sessionToken }) }) }); }
async function json<T>(response: Response, status = 200): Promise<T> { const body: unknown = await response.json(); expect(response.status, JSON.stringify(body)).toBe(status); return body as T; }
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY'); app = await createApp(options());
  for (const who of ['owner', 'guest']) { const login = await request('/api/auth/session', 'POST', { token: `client-${who}-token` }, ''); expect(login.status).toBe(200); const cookie = login.headers.get('set-cookie')!.split(';')[0]!; if (who === 'owner') owner = cookie; else guest = cookie; }
  const engagement = (await getEntity<{ id: string; scope: typeof scope }>(database, 'engagement', scope.engagementId))!;
  await putEntity(database, 'engagement', { ...engagement, budgetMinor: 12345, objective: 'INTERNAL_OBJECTIVE' });
  const admin = (await getEntity<Membership>(database, 'membership', 'membership-alex'))!;
  const member = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!;
  await putEntity(database, 'membership', { ...admin, channelIds: [...admin.channelIds, 'client-review'] });
  await putEntity(database, 'membership', { ...member, role: 'guest', channelIds: ['client-review'] });
  await putEntity(database, 'channel', { id: 'client-review', scope, name: 'Client review', description: 'Explicitly shared updates', visibility: 'client', memberIds: ['human-alex', 'human-jordan', 'agent-analyst', 'revoked-peer'], revision: 1, createdAt: new Date().toISOString() } satisfies Channel);
  await putEntity(database, 'actor', { id: 'revoked-peer', kind: 'human', name: 'Revoked private identity', role: 'Internal reviewer', availability: 'offline' } satisfies Actor);
  await putEntity(database, 'membership', { ...member, id: 'revoked-peer-membership', actorId: 'revoked-peer', channelIds: ['client-review'], revokedAt: new Date().toISOString() });
  await json(await request('/api/channels/client-review/messages', 'POST', { body: 'A shared client update.' }, owner), 201);
  await appendEvent(database, { type: 'membership.created', scope, aggregateId: 'private-agent-membership', payload: { actorId: 'INTERNAL_AGENT_ID', role: 'agent' } });
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('guest snapshots and channel listings expose only current client peers and omit team budgets, topology and raw events', async () => {
  const snapshot = await json<{ members: Actor[]; channels: Channel[]; engagement: object; events: unknown[] }>(await request('/api/engagements/eng-northstar'));
  expect(snapshot.members.map(actor => actor.id).sort()).toEqual(['human-alex', 'human-jordan']); expect(snapshot.channels.map(channel => channel.id)).toEqual(['client-review']); expect(snapshot.channels[0]!.memberIds.sort()).toEqual(['human-alex', 'human-jordan']);
  expect(snapshot.engagement).toEqual({ id: 'eng-northstar', name: expect.any(String), description: '' }); expect(snapshot.events).toEqual([]);
  const listing = await json<{ clientMembers: Actor[]; members: Actor[]; channels: Channel[]; canManage: boolean }>(await request('/api/engagements/eng-northstar/channels'));
  expect(listing.clientMembers.map(actor => actor.id).sort()).toEqual(['human-alex', 'human-jordan']); expect(listing.members).toEqual([]); expect(listing.channels).toEqual(snapshot.channels); expect(listing.canManage).toBe(false);
  const team = await json<{ members: Actor[]; engagement: { budgetMinor: number } }>(await request('/api/engagements/eng-northstar', 'GET', undefined, owner)); expect(team.members.some(actor => actor.id === 'agent-analyst')).toBe(true); expect(team.engagement.budgetMinor).toBeTypeOf('number');
  expect(JSON.stringify(snapshot)).not.toContain('INTERNAL_AGENT_ID'); expect(JSON.stringify(snapshot)).not.toContain('Revoked private identity');
});
test('guest API access remains read-only and cannot inspect private work, documents, artifact bodies or repository/environment configuration', async () => {
  const accepted = await json<{ artifact: ArtifactVersion }>(await request('/api/documents/document-brief/accept', 'POST', { expectedRevision: 1 }, owner));
  // An accidentally broad artifact audience never replaces the guest role/source boundary.
  await putEntity(database, 'artifact', { ...accepted.artifact, audience: [...accepted.artifact.audience, 'human-jordan'] });
  for (const path of ['/api/channels/channel-discovery/messages', '/api/documents/document-brief', `/api/artifacts/${accepted.artifact.id}`, '/api/engagements/eng-northstar/engineering', '/api/engagements/eng-northstar/delivery', '/api/engagements/eng-northstar/agent-configuration', '/api/engagements/eng-northstar/sources']) expect((await request(path)).status, path).toBe(403);
  for (const [path, body] of [['/api/channels/client-review/messages', { body: 'Not authorized to write.' }], ['/api/engagements/eng-northstar/work-items', { title: 'Not authorized to create.' }], ['/api/engagements/eng-northstar/artifacts', { workItemId: 'work-discovery', expectedRevision: 1, body: 'No publication', mediaType: 'text/plain' }]] as const) expect((await request(path, 'POST', body)).status, path).toBe(403);
  expect((await json<{ messages: MessageRevision[] }>(await request('/api/channels/client-review/messages'))).messages.map(message => message.body)).toEqual(['A shared client update.']);
});
test('guest SSE sends anonymous invalidation only, and membership removal closes existing streams and denies new reads', async () => {
  const response = await request('/api/events?engagementId=eng-northstar&cursor=0'); expect(response.status).toBe(200); const reader = response.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value); expect(first).toMatch(/^event: change\ndata: \{\}\nid: \d+\n\n$/u); expect(first).not.toContain('INTERNAL_AGENT_ID'); expect(first).not.toContain('shared client update');
  const membership = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!;
  await json(await request(`/api/memberships/${membership.id}`, 'DELETE', { expectedRevision: membership.revision }, owner));
  expect(await reader.read()).toEqual({ value: undefined, done: true });
  expect((await request('/api/events?engagementId=eng-northstar&cursor=0')).status).toBe(403); expect((await request('/api/channels/client-review/messages')).status).toBe(403); expect((await request('/api/engagements/eng-northstar')).status).toBe(403);
});
test('channel removal clears guest peer projections and never revives source access from a cached client snapshot', async () => {
  const before = await json<{ channels: Channel[] }>(await request('/api/engagements/eng-northstar')); expect(before.channels).toHaveLength(1);
  const membership = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!; await putEntity(database, 'membership', { ...membership, revision: 2, channelIds: [] });
  const after = await json<{ channels: Channel[]; members: Actor[] }>(await request('/api/engagements/eng-northstar')); expect(after.channels).toEqual([]); expect(after.members).toEqual([]); expect((await request('/api/channels/client-review/messages')).status).toBe(403);
});
test('guest and revoked browser sessions cannot authorize, read, initialize or commit Yjs document state through the trusted realtime gateway', async () => {
  const initial = await json<CanonicalDocumentState>(await internal('/documents/document-brief/state/initialize', 'POST', owner, {}));
  const before = await database.query('SELECT * FROM document_updates WHERE document_id=$1', ['document-brief']);
  for (const write of [false, true]) expect((await internal('/authorize', 'POST', guest, { documentId: 'document-brief', write })).status).toBe(403);
  expect((await internal('/documents/document-brief/state', 'GET', guest)).status).toBe(403);
  expect((await internal('/documents/document-brief/state/initialize', 'POST', guest, {})).status).toBe(403);
  expect((await internal('/documents/document-brief/state', 'PUT', guest, { updateBase64: replaceCanonicalContent(initial, '<p>Forbidden guest content.</p>') })).status).toBe(403);
  const admin = (await getEntity<Membership>(database, 'membership', 'membership-alex'))!; await putEntity(database, 'membership', { ...admin, revokedAt: new Date().toISOString(), revision: 2 });
  expect((await internal('/documents/document-brief/state', 'PUT', owner, { updateBase64: replaceCanonicalContent(initial, '<p>Forbidden revoked content.</p>') })).status).toBe(403);
  expect(await database.query('SELECT * FROM document_updates WHERE document_id=$1', ['document-brief'])).toEqual(before);
  expect((await listEntities(database, 'document')).some(value => JSON.stringify(value).includes('Forbidden'))).toBe(false);
});
