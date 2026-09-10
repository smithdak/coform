import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, listEntities, type Database, type Row } from '@coform/persistence';
import type { MessageRevision } from '@coform/contracts';
import { createApp } from '../src/app.js';

const origin = 'http://localhost:5173';
const tokens = { 'message-authority-alex-token': 'human-alex', 'message-authority-jordan-token': 'human-jordan' };
const schema = `coform_message_auth_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let alex: string; let jordan: string;
const options = () => ({ database, webOrigin: origin, serviceToken: 'message-authority-service-token', sessionTokens: tokens });
async function request(path: string, method = 'GET', body?: unknown, cookie = jordan, key = randomUUID()) {
  return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function json<T>(response: Response, status: number): Promise<T> {
  const value = await response.json(); expect(response.status, JSON.stringify(value)).toBe(status); return value as T;
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp(options());
  async function login(token: string) {
    const response = await request('/api/auth/session', 'POST', { token }, ''); expect(response.status).toBe(200);
    return response.headers.get('set-cookie')!.split(';')[0]!;
  }
  alex = await login('message-authority-alex-token'); jordan = await login('message-authority-jordan-token');
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

type Operation = 'send' | 'edit' | 'work-create';
async function prepare(operation: Operation, cached: boolean) {
  const key = randomUUID();
  const original = operation === 'edit'
    ? (await json<{ message: MessageRevision }>(await request('/api/channels/channel-discovery/messages', 'POST', { body: 'Original attributed reply.', threadId: 'message-brief' }), 201)).message
    : undefined;
  const path = operation === 'work-create' ? '/api/engagements/eng-northstar/work-items' : original ? `/api/messages/${original.id}` : '/api/channels/channel-discovery/messages';
  const body = operation === 'work-create' ? { title: 'A queued public work command', objective: 'Only a current authenticated session may create this work.' } : original ? { expectedRevision: original.revision, body: 'Edited attributed reply.' } : { body: 'A queued attributed reply.', threadId: 'message-brief' };
  const execute = () => request(path, operation === 'edit' ? 'PUT' : 'POST', body, jordan, key);
  const status = operation === 'edit' ? 200 : 201;
  if (cached) {
    const saved = await json(await execute(), status);
    expect(await json(await execute(), status)).toEqual(saved);
  }
  return { execute, key, cached };
}
async function truth() {
  return {
    messages: await listEntities(database, 'message'),
    revisions: await listEntities(database, 'message-revision'),
    amendments: await listEntities(database, 'amendment'),
    workItems: await listEntities(database, 'work'),
    events: await database.query("SELECT sequence,body FROM outbox WHERE event_type IN ('message.created','message.edited','work.created') ORDER BY sequence"),
    receipts: await database.query("SELECT actor_id,idempotency_key,request_hash,result FROM command_receipts WHERE actor_id='human-jordan' ORDER BY idempotency_key"),
  };
}

const attempts = (['send', 'edit', 'work-create'] as const).flatMap((operation) => [false, true].map((cached) => ({ operation, cached })));
test.each(attempts)('rejects $operation after queued logout, including cached receipt=$cached', async ({ operation, cached }) => {
  const command = await prepare(operation, cached); const before = await truth();
  let armed = false; let arrived!: () => void; let release!: () => void;
  const waiting = new Promise<void>((resolve) => { arrived = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const delayed: Database = { ...database, transaction: async (action) => {
    if (armed) { armed = false; arrived(); await gate; }
    return database.transaction(action);
  } };
  app = await createApp({ ...options(), database: delayed }); armed = true;
  const pending = command.execute();
  try { await waiting; await json(await request('/api/auth/session', 'DELETE', undefined, jordan), 200); }
  finally { release(); }
  const denied = await pending;
  expect(denied.status).toBe(401); expect(await denied.json()).toMatchObject({ error: { code: 'SESSION_EXPIRED' } });
  expect(await truth()).toEqual(before);
  // Membership is deliberately still active; only session authority changed.
  expect((await database.query<{ count: number }>("SELECT count(*)::int AS count FROM entities WHERE kind='membership' AND id='membership-jordan' AND body->>'revokedAt' IS NULL"))[0]?.count).toBe(1);
});

test.each(attempts)('uses elapsed SQL time for queued $operation expiry, including cached receipt=$cached', async ({ operation, cached }) => {
  const command = await prepare(operation, cached); const before = await truth();
  let armed = false; let expiry = 0; let beganBeforeExpiry = false; let resumedAfterExpiry = false;
  const delayed: Database = { ...database, transaction: (action) => database.transaction((sql) => action({
    query: async <T extends Row>(statement: string, parameters?: unknown[]): Promise<T[]> => {
      const value = await sql.query<T>(statement, parameters);
      if (armed && statement.includes('pg_advisory_xact_lock(hashtext')) {
        armed = false;
        beganBeforeExpiry = (await sql.query<{ valid: boolean }>('SELECT now() < $1::timestamptz AS valid', [new Date(expiry).toISOString()]))[0]!.valid;
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, expiry + 50 - Date.now())));
        resumedAfterExpiry = (await sql.query<{ expired: boolean }>('SELECT clock_timestamp() > $1::timestamptz AS expired', [new Date(expiry).toISOString()]))[0]!.expired;
      }
      return value;
    },
  })) };
  app = await createApp({ ...options(), database: delayed }); expiry = Date.now() + 1_000;
  await database.query('UPDATE sessions SET expires_at=$2 WHERE token_hash=$1', [createHash('sha256').update(jordan.slice(jordan.indexOf('=') + 1)).digest('hex'), new Date(expiry).toISOString()]);
  armed = true; const denied = await command.execute();
  expect(armed).toBe(false); expect(beganBeforeExpiry).toBe(true); expect(resumedAfterExpiry).toBe(true);
  expect(denied.status).toBe(401); expect(await denied.json()).toMatchObject({ error: { code: 'SESSION_EXPIRED' } });
  expect(await truth()).toEqual(before);
});

test.each(['send', 'edit'] as const)('preserves channel revocation checks before replaying an authorized %s receipt', async (operation) => {
  const command = await prepare(operation, true);
  await json(await request('/api/memberships/membership-jordan', 'DELETE', { expectedRevision: 1 }, alex), 200);
  const before = await truth(); const denied = await command.execute();
  expect(denied.status).toBe(403);
  expect((await request('/api/channels/channel-discovery/messages')).status).toBe(403);
  expect((await request('/api/messages/message-brief/revisions')).status).toBe(403);
  expect(await truth()).toEqual(before);
});
