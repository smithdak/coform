import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { type Actor, type Channel, type Membership, type Scope } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';

const origin = 'http://localhost:5173';
const scope: Scope = { organizationId: 'fresh-org', workspaceId: 'fresh-workspace', clientId: 'fresh-client', clientSpaceId: 'fresh-space', engagementId: 'fresh-engagement' };
const schema = `agents_${randomUUID().replaceAll('-', '')}`;
const owner: Actor = { id: 'fresh-owner', kind: 'human', name: 'Owner', role: 'Owner', availability: 'active' };
const teammate: Actor = { ...owner, id: 'fresh-teammate', name: 'Teammate' };
const body = { name: 'Engineering specialist', role: 'Implement accepted requirements', channelIds: ['fresh-channel'] };
const tokens = { 'fresh-owner-protocol-test-token': owner.id, 'fresh-teammate-protocol-test-token': teammate.id };
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let cookie: string; let memberCookie: string;
async function login(token: string) {
  const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!;
}
const request = (path: string, input?: unknown, session = cookie, key = randomUUID()) => app.request(`/api${path}`, { method: input === undefined ? 'GET' : 'POST', headers: { Origin: origin, Cookie: session, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
const endpoint = `/engagements/${scope.engagementId}`;
async function json<T>(response: Response, status = 200): Promise<T> { const result = await response.json(); expect(response.status, JSON.stringify(result)).toBe(status); return result as T; }
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  // Explicit seed-free identity/control-plane fixture; OIDC itself is covered in auth.test.ts.
  for (const actor of [owner, teammate]) await putEntity(database, 'actor', actor, true);
  await putEntity(database, 'engagement', { id: scope.engagementId, scope, name: 'Fresh engagement', clientName: 'Fresh client' }, true);
  await putEntity(database, 'channel', { id: 'fresh-channel', scope, name: 'engineering', description: '', visibility: 'internal', memberIds: [owner.id, teammate.id], revision: 1, createdAt: new Date().toISOString() } satisfies Channel, true);
  for (const actor of [owner, teammate]) await putEntity(database, 'membership', { id: `${actor.id}-membership`, scope, actorId: actor.id, role: actor.id === owner.id ? 'admin' : 'member', channelIds: ['fresh-channel'], revision: 1 } satisfies Membership, true);
  app = await createApp({ database, seedSample: false, sessionTokens: tokens, webOrigin: origin });
  cookie = await login('fresh-owner-protocol-test-token'); memberCookie = await login('fresh-teammate-protocol-test-token');
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('a fresh team administrator creates one scoped assignable agent with both channel permissions and no execution', async () => {
  const key = randomUUID();
  const created = await json<{ agent: Actor; membership: Membership }>(await request(`${endpoint}/agents`, body, cookie, key), 201);
  expect(created.agent).toMatchObject({ kind: 'agent', name: body.name, role: body.role, availability: 'idle' });
  expect(created.agent.id).toMatch(/^agent-/);
  expect(created.membership).toMatchObject({ scope, actorId: created.agent.id, role: 'agent', channelIds: ['fresh-channel'] });
  expect(await getEntity(database, 'channel', 'fresh-channel')).toMatchObject({ revision: 2, memberIds: [owner.id, teammate.id, created.agent.id] });
  expect(await json(await request(`${endpoint}/agents`, body, cookie, key), 201)).toEqual(created);
  const configuration = await json<{ scope: Scope; agents: { actor: Actor; membership: Membership }[]; repositories: unknown[]; runtimes: unknown[] }>(await request(`${endpoint}/agent-configuration`));
  expect(configuration).toEqual({ scope, agents: [{ actor: created.agent, membership: created.membership }], repositories: [], runtimes: [] });
  const task = await json<{ workItem: { assignee: { id: string; kind: string }; status: string } }>(await request(`${endpoint}/work-items`, { title: 'First real engineering work', objective: 'Implement accepted requirements', executionKind: 'engineering', assigneeId: created.agent.id }), 201);
  expect(task.workItem.assignee).toEqual({ id: created.agent.id, kind: 'agent' }); expect(task.workItem.status).toBe('proposed');
  for (const kind of ['run', 'engineering-job', 'budget-reservation', 'engineering-grant']) expect(await listEntities(database, kind)).toHaveLength(0);
  expect((await listEntities<Actor>(database, 'actor')).some(actor => actor.id === 'agent-analyst')).toBe(false);
});
test('membership administrators alone can create agents and inspect scoped runtime configuration, including cached receipt replay', async () => {
  expect((await request(`${endpoint}/agents`, body, memberCookie)).status).toBe(403);
  expect((await request(`${endpoint}/agent-configuration`, undefined, memberCookie)).status).toBe(403);
  const key = randomUUID(); await json(await request(`${endpoint}/agents`, body, cookie, key), 201);
  const permission = (await getEntity<Membership>(database, 'membership', `${owner.id}-membership`))!;
  await putEntity(database, 'membership', { ...permission, role: 'member' });
  expect((await request(`${endpoint}/agents`, body, cookie, key)).status).toBe(403);
  expect((await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'agent')).toHaveLength(1);
});
test('refuses scope substitution, archived channels, duplicates, and browser-supplied runtime credentials or identities', async () => {
  for (const injection of [{ id: 'known-agent' }, { kind: 'human' }, { scope }, { provider: { model: 'unapproved' } }, { apiKey: 'forbidden' }, { runtimeId: 'operator-runtime' }]) expect((await request(`${endpoint}/agents`, { ...body, ...injection })).status).toBe(400);
  expect((await request(`${endpoint}/agents`, { ...body, channelIds: ['fresh-channel', 'fresh-channel'] })).status).toBe(400);
  const channel = (await getEntity<Channel>(database, 'channel', 'fresh-channel'))!;
  await putEntity(database, 'channel', { ...channel, archivedAt: new Date().toISOString() });
  expect((await request(`${endpoint}/agents`, body)).status).toBe(403);
  await putEntity(database, 'channel', { ...channel, scope: { ...scope, clientId: 'different-client' } });
  expect((await request(`${endpoint}/agents`, body)).status).toBe(403);
  expect((await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'agent')).toHaveLength(0);
});
test('serializes competing same-name creation without duplicate memberships', async () => {
  const results = await Promise.all([request(`${endpoint}/agents`, body), request(`${endpoint}/agents`, { ...body, name: body.name.toUpperCase() })]);
  expect(results.map(result => result.status).sort()).toEqual([201, 409]);
  expect((await listEntities<Membership>(database, 'membership')).filter(member => member.role === 'agent')).toHaveLength(1);
});
