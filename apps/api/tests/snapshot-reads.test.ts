import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createDatabase, getEntity, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import type { Channel, Membership, WorkItem } from '@coform/contracts';
import { createApp } from '../src/app.js';
import { entitySnapshotReader } from '../src/snapshot.js';

const origin = 'http://localhost:5173';
const schema = `coform_snapshot_reads_${randomUUID().replaceAll('-', '')}`;
let database: Database;
let app: Awaited<ReturnType<typeof createApp>>;
let cookie: string;
let countReads = false;
let queries = 0;
const counted = (connection: SqlConnection): SqlConnection => ({ query: async (statement, parameters) => {
  if (countReads) queries++;
  return connection.query(statement, parameters);
} });
beforeAll(async () => {
  database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {});
  const measured: Database = { ...database, ...counted(database), transaction: action => database.transaction(sql => action(counted(sql))) };
  app = await createApp({ database: measured, webOrigin: origin, sessionTokens: { 'snapshot-reader-token': 'human-jordan' } });
  const login = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'snapshot-reader-token' }) });
  expect(login.status).toBe(200); cookie = login.headers.get('set-cookie')!.split(';')[0]!;
}, 30_000);
afterAll(async () => {
  if (!database) return;
  try { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await database.close(); }
});

test('history size does not multiply shared authority reads, and the next request observes revocation', async () => {
  const work = (await getEntity<WorkItem>(database, 'work', 'work-discovery'))!;
  await database.transaction(async sql => {
    for (let index = 0; index < 200; index++) await putEntity(sql, 'work', { ...work, id: `snapshot-history-${index}`, title: `Historical work ${index}` }, true);
    await putEntity(sql, 'work', { ...work, id: 'snapshot-private-work', title: 'PRIVATE_ENGINEERING_WORK', origin: { ...work.origin!, channelId: 'channel-engineering' } }, true);
  });
  const read = () => app.request('/api/engagements/eng-northstar', { headers: { Cookie: cookie } });
  countReads = true; queries = 0;
  const first = await read();
  countReads = false;
  expect(first.status).toBe(200);
  const visibleWork = (await first.json() as { workItems: WorkItem[] }).workItems;
  expect(visibleWork.filter(value => value.id.startsWith('snapshot-history-'))).toHaveLength(200);
  expect(visibleWork.some(value => value.id === 'snapshot-private-work')).toBe(true);
  // A representative history must need fewer than one database round trip per
  // task; it still executes the complete authority/source graph for every row.
  expect(queries).toBeLessThan(100);
  const channel = (await getEntity<Channel>(database, 'channel', 'channel-engineering'))!;
  await putEntity(database, 'channel', { ...channel, memberIds: channel.memberIds.filter(id => id !== 'human-jordan') });
  const narrowed = await read();
  expect(narrowed.status).toBe(200); expect(await narrowed.text()).not.toContain('PRIVATE_ENGINEERING_WORK');
  const permission = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!;
  await putEntity(database, 'membership', { ...permission, revokedAt: new Date().toISOString() });
  expect((await read()).status).toBe(403);
}, 20_000);

test('returned rows cannot mutate the retained permission rows inside a snapshot', async () => {
  await database.transaction(async connection => {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const reader = entitySnapshotReader(connection);
    const first = (await getEntity<Membership>(reader, 'membership', 'membership-alex'))!;
    first.channelIds.length = 0;
    const second = (await getEntity<Membership>(reader, 'membership', 'membership-alex'))!;
    expect(second.channelIds.length).toBeGreaterThan(0);
  });
});
