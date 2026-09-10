// Neutral SQL primitives: schema validation and policy live in the API module.
import type { Row, SqlConnection } from './index.js';

export interface DispatcherConsumerRow extends Row {
  id: string; binding: unknown; binding_digest: string; cursor: string;
  created_at: Date | string; updated_at: Date | string; invalid_pending: boolean;
}
export interface PendingDispatchRow extends Row {
  consumer_id: string; work_item_id: string; client_id: string; engagement_id: string;
  scope: unknown;
  newest_event_sequence: string; next_eligible_at: Date | string;
  last_considered_at: Date | string | null;
}
export interface DispatcherOutboxRow extends Row {
  sequence: string; client_id: string; engagement_id: string;
  event_type: string; aggregate_id: string; body: unknown;
}

const pendingColumns = `consumer_id,work_item_id,client_id,engagement_id,scope,
  newest_event_sequence::text,next_eligible_at,last_considered_at`;

export async function loadDispatcherConsumer(sql: SqlConnection, id: string, lock = false) {
  const rows = await sql.query<DispatcherConsumerRow>(`SELECT c.id,c.binding,c.binding_digest,c.cursor::text,c.created_at,c.updated_at,
    EXISTS (SELECT 1 FROM dispatcher_pending_work p WHERE p.consumer_id=c.id AND p.newest_event_sequence>c.cursor) AS invalid_pending
    FROM dispatcher_consumers c WHERE c.id=$1${lock ? ' FOR UPDATE OF c' : ''}`, [id]);
  return rows[0];
}
export async function hasOrphanDispatcherPending(sql: SqlConnection, id: string): Promise<boolean> {
  return (await sql.query<{ present: boolean }>('SELECT EXISTS (SELECT 1 FROM dispatcher_pending_work WHERE consumer_id=$1) AS present', [id]))[0]!.present;
}
export async function insertDispatcherConsumer(sql: SqlConnection, id: string, binding: unknown, digest: string): Promise<void> {
  await sql.query('INSERT INTO dispatcher_consumers (id,binding,binding_digest) VALUES ($1,$2::jsonb,$3) ON CONFLICT (id) DO NOTHING', [id, JSON.stringify(binding), digest]);
}
export async function dispatcherPage(sql: SqlConnection, cursor: string): Promise<DispatcherOutboxRow[]> {
  return sql.query<DispatcherOutboxRow>(`SELECT o.sequence::text,o.client_id,o.engagement_id,o.event_type,o.aggregate_id,o.body
    FROM outbox o WHERE o.sequence>$1::bigint ORDER BY o.sequence LIMIT 200`, [cursor]);
}
export async function retainReadyGeneration(sql: SqlConnection, value: {
  consumerId: string; workItemId: string; clientId: string; engagementId: string; sequence: string; scope: unknown;
}): Promise<boolean> {
  const rows = await sql.query<{ work_item_id: string }>(`INSERT INTO dispatcher_pending_work
    (consumer_id,work_item_id,client_id,engagement_id,newest_event_sequence,scope)
    VALUES ($1,$2,$3,$4,$5::bigint,$6::jsonb)
    ON CONFLICT (consumer_id,work_item_id) DO UPDATE
      SET newest_event_sequence=EXCLUDED.newest_event_sequence,updated_at=clock_timestamp()
      WHERE dispatcher_pending_work.client_id=EXCLUDED.client_id
        AND dispatcher_pending_work.engagement_id=EXCLUDED.engagement_id
        AND dispatcher_pending_work.scope=EXCLUDED.scope
        AND dispatcher_pending_work.newest_event_sequence<EXCLUDED.newest_event_sequence
    RETURNING work_item_id`, [value.consumerId,value.workItemId,value.clientId,value.engagementId,value.sequence,JSON.stringify(value.scope)]);
  // Conflict with changed scope or an impossible non-increasing generation must
  // fail the entire page. Never reset next_eligible_at/last_considered_at here.
  return rows.length === 1;
}
export async function advanceDispatcherCursor(sql: SqlConnection, id: string, previous: string, next: string): Promise<boolean> {
  return (await sql.query<{ id: string }>(`UPDATE dispatcher_consumers SET cursor=$3::bigint,updated_at=clock_timestamp()
    WHERE id=$1 AND cursor=$2::bigint RETURNING id`, [id,previous,next])).length === 1;
}
export async function lockDueDispatches(sql: SqlConnection, consumerId: string): Promise<PendingDispatchRow[]> {
  return sql.query<PendingDispatchRow>(`SELECT ${pendingColumns} FROM dispatcher_pending_work
    WHERE consumer_id=$1 AND next_eligible_at<=clock_timestamp()
    ORDER BY next_eligible_at,last_considered_at NULLS FIRST,work_item_id
    LIMIT 25 FOR UPDATE SKIP LOCKED`, [consumerId]);
}
export async function deferDispatch(sql: SqlConnection, value: PendingDispatchRow, consideredAt: string): Promise<PendingDispatchRow | undefined> {
  const rows = await sql.query<PendingDispatchRow>(`UPDATE dispatcher_pending_work
    SET last_considered_at=$4::timestamptz,next_eligible_at=$4::timestamptz+interval '10 seconds',updated_at=$4::timestamptz
    WHERE consumer_id=$1 AND work_item_id=$2 AND newest_event_sequence=$3::bigint
    RETURNING ${pendingColumns}`, [value.consumer_id,value.work_item_id,value.newest_event_sequence,consideredAt]);
  return rows[0];
}
export async function loadPendingDispatch(sql: SqlConnection, consumerId: string, workItemId: string, lock = false): Promise<PendingDispatchRow | undefined> {
  const rows = await sql.query<PendingDispatchRow>(`SELECT ${pendingColumns} FROM dispatcher_pending_work
    WHERE consumer_id=$1 AND work_item_id=$2${lock ? ' FOR UPDATE' : ''}`, [consumerId,workItemId]);
  return rows[0];
}
export async function removePendingDispatch(sql: SqlConnection, value: PendingDispatchRow): Promise<boolean> {
  return (await sql.query<{ work_item_id: string }>(`DELETE FROM dispatcher_pending_work
    WHERE consumer_id=$1 AND work_item_id=$2 AND newest_event_sequence=$3::bigint
    RETURNING work_item_id`, [value.consumer_id,value.work_item_id,value.newest_event_sequence])).length === 1;
}
export async function dispatcherClock(sql: SqlConnection): Promise<string> {
  const value = (await sql.query<{ now: Date | string }>('SELECT clock_timestamp() AS now'))[0]!.now;
  return new Date(value).toISOString();
}
