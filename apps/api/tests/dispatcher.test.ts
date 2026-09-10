import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { appendEvent, createDatabase, getEntity, putEntity, type Database, type Row, type SqlConnection } from '@coform/persistence';
import {
  dispatcherBindingDigest, type DispatcherBinding, type DispatcherStateResponse,
  type DispatcherIngestResponse, type DispatcherPollResponse, type DispatcherObserveResponse,
  type PendingDispatch, type Scope, type WorkItem,
} from '@coform/contracts';
import { createApp } from '../src/app.js';

const origin = 'http://localhost:5173';
const serviceToken = 'dispatcher-test-service-token';
const binding: DispatcherBinding = { schemaVersion: 1, consumerId: 'test-dispatcher', installationId: 'isolated-test', logicalTemporalTargetId: 'isolated-temporal', namespace: 'test', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
const schema = `coform_dispatcher_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let digest: string; let template: WorkItem;
const options = () => ({ database, webOrigin: origin, serviceToken, sessionTokens: { 'dispatcher-human-token': 'human-alex' }, dispatcherBindings: [binding] });
async function call(path = '', body?: unknown, token = serviceToken): Promise<Response> {
  return app.request(`/api/internal/dispatchers/${binding.consumerId}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function json<T>(response: Response, status = 200): Promise<T> {
  const value = await response.json(); expect(response.status, JSON.stringify(value)).toBe(status); return value as T;
}
async function state() { return (await json<DispatcherStateResponse>(await call())).consumer; }
async function ingest(expectedCursor?: string) { return json<DispatcherIngestResponse>(await call('/ingest', { bindingDigest: digest, expectedCursor: expectedCursor ?? (await state()).cursor })); }
async function poll() { return json<DispatcherPollResponse>(await call('/poll', { bindingDigest: digest })); }
async function observe(value: PendingDispatch, expectedEventSequence = value.newestEventSequence) {
  return json<DispatcherObserveResponse>(await call(`/pending/${value.workItemId}/observe`, { bindingDigest: digest, expectedEventSequence }));
}
async function pendingRows() { return database.query('SELECT * FROM dispatcher_pending_work ORDER BY work_item_id'); }
async function ready(id = template.id, scope: Scope = template.scope, beforeLock?: (sql: SqlConnection) => Promise<void>) {
  // Synthetic metadata fixtures exercise bookkeeping only. Actual run admission
  // retains its separate source/condition/budget checks; no execution is invoked.
  return database.transaction(async (sql) => {
    await beforeLock?.(sql);
    await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [scope.engagementId]);
    const old = await getEntity<WorkItem>(sql, 'work', id) ?? template;
    const work = { ...old, id, scope, revision: old.revision + 1, status: 'ready' as const };
    await putEntity(sql, 'work', work);
    return appendEvent(sql, { type: 'work.ready', scope, aggregateId: id, payload: { workItem: work } });
  });
}
async function changeWork(value: Partial<WorkItem>) {
  await database.transaction(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [template.scope.engagementId]);
    const work = (await getEntity<WorkItem>(sql, 'work', template.id))!;
    await putEntity(sql, 'work', { ...work, ...value });
  });
}
beforeAll(async () => {
  database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {});
  digest = await dispatcherBindingDigest(binding);
}, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE dispatcher_pending_work,dispatcher_consumers,entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp(options());
  template = (await getEntity<WorkItem>(database, 'work', 'work-discovery'))!;
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('binds explicit configured consumers immutably and denies browser/wrong-service/unknown access', async () => {
  const original = await state(); expect(original).toMatchObject({ binding, bindingDigest: digest, cursor: '0' });
  app = await createApp(options()); expect(await state()).toEqual(original);
  await expect(createApp({ ...options(), dispatcherBindings: [{ ...binding, namespace: 'changed-target' }] })).rejects.toMatchObject({ code: 'DISPATCHER_BINDING_MISMATCH' });
  expect(await state()).toEqual(original);
  expect((await call('', undefined, 'wrong-service-token')).status).toBe(401);
  const login = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'dispatcher-human-token' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  expect((await app.request(`/api/internal/dispatchers/${binding.consumerId}`, { headers: { Cookie: cookie, Origin: origin } })).status).toBe(401);
  expect((await app.request('/api/internal/dispatchers/unknown', { headers: { Authorization: `Bearer ${serviceToken}` } })).status).toBe(404);
  expect((await call('/poll', { bindingDigest: 'f'.repeat(64) })).status).toBe(409);
  expect(await pendingRows()).toEqual([]);
});

test('default empty configuration creates no consumer and missing retained state does not reset during requests', async () => {
  await database.query('DELETE FROM dispatcher_consumers');
  app = await createApp({ ...options(), dispatcherBindings: [] });
  expect((await call()).status).toBe(404);
  expect(await database.query('SELECT * FROM dispatcher_consumers')).toEqual([]);
  app = await createApp(options());
  await database.query('DELETE FROM dispatcher_consumers');
  expect(await json(await call(), 503)).toMatchObject({ error: { code: 'DISPATCHER_INTEGRITY' } });
  expect(await database.query('SELECT * FROM dispatcher_consumers')).toEqual([]);
});

test('rejects noncanonical/overflow cursors and caller-selected destinations without mutation', async () => {
  for (const expectedCursor of ['01', '-1', '+1', ' 1', '1e2', '1.0', '9223372036854775808']) {
    expect((await call('/ingest', { bindingDigest: digest, expectedCursor })).status).toBe(400);
  }
  expect((await call('/ingest', { bindingDigest: digest, expectedCursor: '0', cursor: '999' })).status).toBe(400);
  expect((await call('/poll', { bindingDigest: digest, limit: 1000 })).status).toBe(400);
  expect((await state()).cursor).toBe('0'); expect(await pendingRows()).toEqual([]);
});

test('persists a complete 200-row irrelevant page and exact bigint Ready generation across restart', async () => {
  const start = 9007199254740992n;
  await database.query(`ALTER SEQUENCE outbox_sequence_seq RESTART WITH ${start}`);
  await database.transaction(async (sql) => {
    for (let index = 0; index < 200; index++) await appendEvent(sql, { type: 'metadata.updated', scope: { clientId: template.scope.clientId, engagementId: template.scope.engagementId }, aggregateId: `ignored-${index}`, payload: {} });
  });
  const generation = await ready();
  expect(await ingest('0')).toMatchObject({ cursor: String(start + 199n), scanned: 200, readyEvents: 0 });
  expect(await pendingRows()).toEqual([]);
  app = await createApp(options());
  expect(await ingest()).toMatchObject({ cursor: generation, scanned: 1, readyEvents: 1 });
  const selected = (await poll()).pending;
  expect(selected).toHaveLength(1); expect(selected[0]).toMatchObject({ scope: template.scope, newestEventSequence: String(start + 200n) });
  expect(await ingest()).toMatchObject({ previousCursor: generation, cursor: generation, scanned: 0, readyEvents: 0 });
});

test('rolls pending upserts back with a failed cursor commit and recovers committed response loss through CAS', async () => {
  await ready(); let inject = false;
  const broken: Database = { ...database, transaction: (action) => database.transaction((sql) => action({ query: async <T extends Row>(statement: string, parameters?: unknown[]): Promise<T[]> => {
    if (inject && statement.startsWith('UPDATE dispatcher_consumers SET cursor')) { inject = false; throw new Error('Controlled cursor-write failure'); }
    return sql.query<T>(statement, parameters);
  } })) };
  app = await createApp({ ...options(), database: broken }); inject = true;
  expect((await call('/ingest', { bindingDigest: digest, expectedCursor: '0' })).status).toBe(503);
  expect((await state()).cursor).toBe('0'); expect(await pendingRows()).toEqual([]);
  // Commit the next request but discard its response, as after transport loss.
  await call('/ingest', { bindingDigest: digest, expectedCursor: '0' });
  app = await createApp(options()); expect((await state()).cursor).toBe('1');
  expect((await call('/ingest', { bindingDigest: digest, expectedCursor: '0' })).status).toBe(409);
  expect(await pendingRows()).toHaveLength(1);
});

test('retains the exact PostgreSQL bigint maximum through ingestion, reopening and an empty tail', async () => {
  const maximum = '9223372036854775807';
  await database.query(`ALTER SEQUENCE outbox_sequence_seq RESTART WITH ${maximum}`);
  expect(await ready()).toBe(maximum);
  expect(await ingest('0')).toMatchObject({ cursor: maximum, scanned: 1, readyEvents: 1 });
  app = await createApp(options());
  expect((await state()).cursor).toBe(maximum);
  expect((await poll()).pending[0]!.newestEventSequence).toBe(maximum);
  expect(await ingest()).toMatchObject({ previousCursor: maximum, cursor: maximum, scanned: 0 });
});

test('serializes concurrent same-cursor ingest without skipping or duplicating the pending identity', async () => {
  await ready();
  const results = await Promise.all([call('/ingest', { bindingDigest: digest, expectedCursor: '0' }), call('/ingest', { bindingDigest: digest, expectedCursor: '0' })]);
  expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
  expect((await state()).cursor).toBe('1'); expect(await pendingRows()).toHaveLength(1);
});

test('polls at most25 with persisted rotation and preserves deferral when a newer Ready arrives', async () => {
  for (let index = 0; index < 27; index++) await ready(`pending-${String(index).padStart(2, '0')}`);
  await ingest();
  const first = (await poll()).pending; const second = (await poll()).pending;
  expect(first).toHaveLength(25); expect(second).toHaveLength(2);
  expect(new Set([...first, ...second].map((value) => value.workItemId)).size).toBe(27);
  expect((await poll()).pending).toEqual([]);
  const old = first[0]!; const newest = await ready(old.workItemId); await ingest();
  expect((await poll()).pending).toEqual([]);
  const row = (await pendingRows()).find((value) => value['work_item_id'] === old.workItemId)!;
  expect(String(row['newest_event_sequence'])).toBe(newest);
  const iso = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();
  expect(iso(row['last_considered_at'])).toBe(old.lastConsideredAt);
  expect(iso(row['next_eligible_at'])).toBe(old.nextEligibleAt);
  for (const value of [...first, ...second]) expect(Date.parse(value.nextEligibleAt) - Date.parse(value.lastConsideredAt!)).toBe(10_000);
});

test('orders the existing raw event API numerically through multi-digit cursor boundaries', async () => {
  await database.transaction(async (sql) => {
    for (let index = 0; index < 12; index++) await appendEvent(sql, { type: 'metadata.updated', scope: template.scope, aggregateId: `ordered-${index}`, payload: {} });
  });
  const read = async (after: string) => json<{ events: Array<{ id: string }> }>(await app.request(`/api/internal/events?after=${after}`, { headers: { Authorization: `Bearer ${serviceToken}` } }));
  expect((await read('0')).events.map((event) => event.id)).toEqual(Array.from({ length: 12 }, (_, index) => String(index + 1)));
  expect((await read('9')).events.map((event) => event.id)).toEqual(['10', '11', '12']);
  expect((await read('12')).events).toEqual([]);
});

test('observes only actual non-runnable metadata and preserves newer exact generations', async () => {
  await ready(); await ingest(); const original = (await poll()).pending[0]!;
  expect((await observe(original)).disposition).toBe('retained');
  const next = await ready(); await ingest();
  expect(await observe(original)).toMatchObject({ disposition: 'superseded', currentEventSequence: next });
  expect((await call(`/pending/${template.id}/observe`, { bindingDigest: digest, expectedEventSequence: String(BigInt(next) + 1n) })).status).toBe(409);
  await changeWork({ status: 'running' });
  expect((await observe(original, next)).disposition).toBe('removed');
  expect((await observe(original, next)).disposition).toBe('absent');
  expect(await pendingRows()).toEqual([]);
  expect(await database.query("SELECT id FROM entities WHERE kind IN ('run','grant','budget-reservation')")).toEqual([]);
});

test('retains pending work on malformed or mismatched full current-work identity', async () => {
  await ready(); await ingest(); const value = (await poll()).pending[0]!;
  const valid = (await getEntity<WorkItem>(database, 'work', template.id))!;
  for (const body of [{ ...valid, executionKind: 'unknown-mode' }, { ...valid, id: 'different-work' }, { ...valid, scope: { ...valid.scope, workspaceId: 'different-workspace' } }]) {
    await database.query("UPDATE entities SET body=$2::jsonb WHERE kind='work' AND id=$1", [template.id, JSON.stringify(body)]);
    expect((await call(`/pending/${template.id}/observe`, { bindingDigest: digest, expectedEventSequence: value.newestEventSequence })).status).toBe(503);
    expect(await pendingRows()).toHaveLength(1);
  }
  await database.query("DELETE FROM entities WHERE kind='work' AND id=$1", [template.id]);
  expect((await observe(value)).disposition).toBe('removed');
});

test('rolls back changed full-scope Ready generations and rejects a pending generation beyond its cursor', async () => {
  await ready(); await ingest(); const original = await pendingRows();
  await ready(template.id, { ...template.scope, workspaceId: 'changed-workspace' });
  expect((await call('/ingest', { bindingDigest: digest, expectedCursor: '1' })).status).toBe(503);
  expect((await state()).cursor).toBe('1'); expect(await pendingRows()).toEqual(original);
  await database.query('UPDATE dispatcher_pending_work SET newest_event_sequence=2');
  expect((await call()).status).toBe(503); expect((await call('/poll', { bindingDigest: digest })).status).toBe(503);
});

function gate() {
  let release!: () => void; const wait = new Promise<void>((resolve) => { release = resolve; }); return { wait, release };
}
async function waitForAdvisoryWait() {
  const until = Date.now() + 2000;
  while (Date.now() < until) {
    const rows = await database.query<{ present: boolean }>("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory' AND query LIKE 'SELECT pg_advisory_xact_lock(782815)%') AS present");
    if (rows[0]?.present) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('The second publication never reached its real PostgreSQL advisory wait');
}
test.skipIf(!process.env['TEST_DATABASE_URL']).each([false, true])('PostgreSQL keeps the committed prefix ordered across concurrent writers, first rollback=%s', async (rollback) => {
  const firstAllocated = gate(); const releaseFirst = gate();
  const first = database.transaction(async (sql) => {
    await appendEvent(sql, { type: 'metadata.updated', scope: template.scope, aggregateId: 'first', payload: {} });
    firstAllocated.release(); await releaseFirst.wait;
    if (rollback) throw new Error('Controlled first-writer rollback');
  }).then(() => 'committed', () => 'rolled-back');
  await firstAllocated.wait;
  const second = database.transaction((sql) => appendEvent(sql, { type: 'metadata.updated', scope: { clientId: 'other-client', engagementId: 'other-engagement' }, aggregateId: 'second', payload: {} }));
  try {
    await waitForAdvisoryWait();
    expect(await ingest()).toMatchObject({ cursor: '0', scanned: 0 });
  } finally { releaseFirst.release(); }
  expect(await first).toBe(rollback ? 'rolled-back' : 'committed'); expect(await second).toBe('2');
  expect(await ingest()).toMatchObject({ cursor: '2', scanned: rollback ? 1 : 2 });
});

test.skipIf(!process.env['TEST_DATABASE_URL'])('PostgreSQL pollers skip rows held by another claimant before any response', async () => {
  for (let index = 0; index < 27; index++) await ready(`concurrent-${index}`);
  await ingest(); const held = gate(); const release = gate(); let armed = false;
  const delayed: Database = { ...database, transaction: (action) => database.transaction((sql) => action({ query: async <T extends Row>(statement: string, parameters?: unknown[]): Promise<T[]> => {
    const rows = await sql.query<T>(statement, parameters);
    if (armed && statement.includes('LIMIT 25 FOR UPDATE SKIP LOCKED')) { armed = false; held.release(); await release.wait; }
    return rows;
  } })) };
  app = await createApp({ ...options(), database: delayed }); armed = true;
  const first = poll(); await held.wait;
  let second: DispatcherPollResponse;
  try { second = await poll(); expect(second.pending).toHaveLength(2); }
  finally { release.release(); }
  const firstResult = await first; expect(firstResult.pending).toHaveLength(25);
  expect(new Set([...firstResult.pending, ...second!.pending].map((value) => value.workItemId)).size).toBe(27);
});

test.skipIf(!process.env['TEST_DATABASE_URL'])('PostgreSQL cleanup cannot remove a newer generation ingested while its old scope observation is held', async () => {
  await ready(); await ingest(); const old = (await poll()).pending[0]!; await changeWork({ status: 'blocked' });
  const held = gate(); const release = gate(); let armed = false;
  const delayed: Database = { ...database, transaction: (action) => database.transaction((sql) => action({ query: async <T extends Row>(statement: string, parameters?: unknown[]): Promise<T[]> => {
    const rows = await sql.query<T>(statement, parameters);
    if (armed && statement.includes('FROM dispatcher_pending_work') && statement.includes('work_item_id=$2') && !statement.includes('FOR UPDATE')) { armed = false; held.release(); await release.wait; }
    return rows;
  } })) };
  app = await createApp({ ...options(), database: delayed }); armed = true;
  const observing = observe(old); await held.wait;
  let newest: string;
  try { newest = await ready(); await ingest(); }
  finally { release.release(); }
  expect(await observing).toMatchObject({ disposition: 'superseded', currentEventSequence: newest! });
  expect(await pendingRows()).toHaveLength(1);
});

test.skipIf(!process.env['TEST_DATABASE_URL'])('PostgreSQL recreates intent from a Ready event committed after locked cleanup and before later ingestion', async () => {
  await ready(); await ingest(); const old = (await poll()).pending[0]!;
  await changeWork({ status: 'blocked' });
  const held = gate(); const release = gate(); let armed = false;
  const delayed: Database = { ...database, transaction: (action) => database.transaction((sql) => action({ query: async <T extends Row>(statement: string, parameters?: unknown[]): Promise<T[]> => {
    if (armed && statement.startsWith('DELETE FROM dispatcher_pending_work')) {
      armed = false; held.release(); await release.wait;
    }
    return sql.query<T>(statement, parameters);
  } })) };
  app = await createApp({ ...options(), database: delayed }); armed = true;
  const observing = observe(old); await held.wait;
  const writerStarted = gate(); let writerPid = 0;
  const writing = ready(template.id, template.scope, async (sql) => {
    writerPid = (await sql.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]!.pid;
    writerStarted.release();
  });
  await writerStarted.wait;
  try {
    const deadline = Date.now() + 2000; let blocked = false;
    while (Date.now() < deadline) {
      const activity = await database.query<{ wait_event: string | null }>('SELECT wait_event FROM pg_stat_activity WHERE pid=$1', [writerPid]);
      if (activity[0]?.wait_event === 'advisory') { blocked = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(blocked, 'The exact Ready writer must wait for cleanup’s engagement lock').toBe(true);
  } finally {
    release.release();
    await Promise.allSettled([observing, writing]);
  }
  expect((await observing).disposition).toBe('removed');
  const newest = await writing;
  expect(await pendingRows()).toEqual([]);
  expect((await state()).cursor).toBe(old.newestEventSequence);
  expect((await getEntity<WorkItem>(database, 'work', template.id))!.status).toBe('ready');
  // The committed Ready row was not visible when cleanup observed the old work.
  // Advancing the later page must recreate its durable intent without a nudge.
  expect(await ingest()).toMatchObject({ cursor: newest, scanned: 1, readyEvents: 1 });
  expect(await observe(old)).toMatchObject({ disposition: 'superseded', currentEventSequence: newest });
  expect(await pendingRows()).toHaveLength(1);
});
