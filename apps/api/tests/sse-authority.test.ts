import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { appendEvent, createDatabase, getEntity, putEntity, type Database, type Row } from '@coform/persistence';
import type { Channel, WorkItem } from '@coform/contracts';
import { createApp } from '../src/app.js';

const origin = 'http://localhost:5173';
const token = 'sse-authority-jordan-token';
const schema = `coform_sse_auth_${randomUUID().replaceAll('-', '')}`;
let database: Database;
let app: Awaited<ReturnType<typeof createApp>>;
let cookie: string;
const options = () => ({ database, webOrigin: origin, sessionTokens: { [token]: 'human-jordan' } });
async function request(path: string, method = 'GET', body?: unknown) {
  return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp(options());
  const login = await request('/api/auth/session', 'POST', { token });
  expect(login.status).toBe(200); cookie = login.headers.get('set-cookie')!.split(';')[0]!;
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

async function revokeDiscoverySource() {
  return database.transaction(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['eng-northstar']);
    const channel = (await getEntity<Channel>(sql, 'channel', 'channel-discovery', true))!;
    const work = (await getEntity<WorkItem>(sql, 'work', 'work-discovery'))!;
    await putEntity(sql, 'channel', { ...channel, memberIds: channel.memberIds.filter((id) => id !== 'human-jordan') });
    return appendEvent(sql, { type: 'work.updated', scope: work.scope, aggregateId: work.id, payload: { workItem: work } });
  });
}

test.each(['visible content', 'filtered change'] as const)('stops %s publication when the actual session is revoked during event authorization', async (kind) => {
  const first = 'SSE_REVOKED_FIRST_PRIVATE_CONTENT';
  const second = 'SSE_REVOKED_LATER_PRIVATE_CONTENT';
  if (kind === 'visible content') {
    for (const body of [first, second]) expect((await request('/api/channels/channel-discovery/messages', 'POST', { body })).status).toBe(201);
  } else await revokeDiscoverySource();
  let scanning = false; let held = false; let arrive!: () => void; let release!: () => void;
  const arrived = new Promise<void>((resolve) => { arrive = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const delayed: Database = { ...database, query: async <T extends Row>(statement: string, parameters?: unknown[]): Promise<T[]> => {
    const rows = await database.query<T>(statement, parameters);
    if (statement.includes('SELECT o.sequence::text,o.body,o.created_at FROM outbox o')) scanning = true;
    // Hold a completed ACL read, not a SQL transaction, so real logout can commit
    // while eventVisible still awaits its first source authorization.
    if (scanning && !held && parameters?.[0] === 'channel' && parameters[1] === 'channel-discovery') {
      held = true; arrive(); await gate;
    }
    return rows;
  } };
  app = await createApp({ ...options(), database: delayed });
  const response = await request('/api/events?engagementId=eng-northstar&cursor=0');
  expect(response.status).toBe(200);
  const content = response.text();
  try {
    await arrived;
    expect((await request('/api/auth/session', 'DELETE')).status).toBe(200);
    expect((await request('/api/session')).status).toBe(401);
  } finally { release(); }
  const emitted = await content;
  expect(held).toBe(true);
  expect(emitted).not.toContain(first);
  expect(emitted).not.toContain(second);
  expect(emitted).not.toContain('data:');
  // The session was revoked without removing engagement membership.
  expect((await database.query<{ count: number }>("SELECT count(*)::int AS count FROM entities WHERE kind='membership' AND id='membership-jordan' AND body->>'revokedAt' IS NULL"))[0]?.count).toBe(1);
});

test('signals a filtered-only source change without disclosing hidden content or identities', async () => {
  const before = await (await request('/api/engagements/eng-northstar')).json() as { watermark: string; workItems: WorkItem[]; channels: Channel[] };
  expect(before.workItems.some((work) => work.id === 'work-discovery')).toBe(true);
  expect(before.channels.some((channel) => channel.id === 'channel-discovery')).toBe(true);
  const tail = await revokeDiscoverySource();
  const response = await request(`/api/events?engagementId=eng-northstar&cursor=${before.watermark}`);
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  let emitted: string;
  try { emitted = new TextDecoder().decode((await reader.read()).value); }
  finally { await reader.cancel(); }
  expect(emitted).toBe(`event: change\ndata: {}\nid: ${tail}\n\n`);
  expect(emitted).not.toContain('work-discovery');
  expect(emitted).not.toContain('channel-discovery');
  const after = await (await request('/api/engagements/eng-northstar')).json() as typeof before;
  expect(after.workItems.some((work) => work.id === 'work-discovery')).toBe(false);
  expect(after.channels.some((channel) => channel.id === 'channel-discovery')).toBe(false);
  expect(after.watermark).toBe(tail);
  expect((await request('/api/channels/channel-discovery/messages')).status).toBe(403);
});
