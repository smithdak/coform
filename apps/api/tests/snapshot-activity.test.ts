import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { appendEvent, createDatabase, getEntity, putEntity, type Database } from '@coform/persistence';
import type { Channel, WorkItem } from '@coform/contracts';
import { createApp } from '../src/app.js';

const origin = 'http://localhost:5173';
const schema = `coform_snapshot_activity_${randomUUID().replaceAll('-', '')}`;
const serviceToken = 'snapshot-activity-service-token';
let database: Database;
let app: Awaited<ReturnType<typeof createApp>>;
let cookie: string;
type Activity = { id: string; type: string; payload: { marker?: string } };

beforeAll(async () => {
  database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {});
  app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { 'snapshot-activity-human-token': 'human-jordan' } });
  const login = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'snapshot-activity-human-token' }) });
  expect(login.status).toBe(200);
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
}, 30_000);
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('shows the latest activity after 200 events while preserving private filtering and forward cursor delivery', async () => {
  const work = (await getEntity<WorkItem>(database, 'work', 'work-discovery'))!;
  const sequences: string[] = [];
  const hiddenMarker = 'PRIVATE_ACTIVITY_MUST_NOT_APPEAR';
  const hiddenTail = await database.transaction(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [work.scope.engagementId]);
    // Exercise a long real outbox without invoking work execution or budgets.
    for (let index = 1; index <= 205; index++) sequences.push(await appendEvent(sql, {
      type: 'work.updated', scope: work.scope, aggregateId: work.id, payload: { workItem: work, marker: `activity-${index}` },
    }));
    const privateChannel = (await getEntity<Channel>(sql, 'channel', 'channel-engineering', true))!;
    await putEntity(sql, 'channel', { ...privateChannel, memberIds: privateChannel.memberIds.filter((id) => id !== 'human-jordan') });
    return appendEvent(sql, { type: 'message.created', scope: work.scope, aggregateId: 'private-message', payload: { channelId: privateChannel.id, marker: hiddenMarker } });
  });
  const response = await app.request(`/api/engagements/${work.scope.engagementId}`, { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  const snapshot = await response.json() as { events: Activity[]; watermark: string };
  expect(snapshot.events.map((event) => event.id)).toEqual(sequences.slice(6));
  expect(snapshot.events.at(-1)?.payload.marker).toBe('activity-205');
  expect(JSON.stringify(snapshot)).not.toContain(hiddenMarker);
  expect(snapshot.watermark).toBe(hiddenTail);

  // The snapshot's latest page must not change the service's forward replay.
  const historyResponse = await app.request('/api/internal/events?after=0', { headers: { Authorization: `Bearer ${serviceToken}` } });
  expect(historyResponse.status).toBe(200);
  const history = await historyResponse.json() as { events: Activity[] };
  expect(history.events.map((event) => event.id)).toEqual(sequences.slice(0, 200));
  const next = await database.transaction((sql) => appendEvent(sql, { type: 'work.updated', scope: work.scope, aggregateId: work.id, payload: { workItem: work, marker: 'activity-after-snapshot' } }));
  const stream = await app.request(`/api/events?engagementId=${work.scope.engagementId}&cursor=${snapshot.watermark}`, { headers: { Cookie: cookie } });
  expect(stream.status).toBe(200);
  const reader = stream.body!.getReader();
  try {
    const frame = new TextDecoder().decode((await reader.read()).value);
    expect(frame).toContain(`id: ${next}\n`);
    expect(frame).toContain('activity-after-snapshot');
    expect(frame).not.toContain('activity-205');
    expect(frame).not.toContain(hiddenMarker);
  } finally { await reader.cancel(); }
}, 15_000);
