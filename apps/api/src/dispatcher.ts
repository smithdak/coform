// This module neither admits execution nor invokes Temporal. Every mutation is
// bookkeeping under its own short SQL boundary, never command(dummyScope,...).
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import {
  DispatcherBindingsSchema, DispatcherConsumerSchema, PendingDispatchSchema,
  DispatcherStateResponseSchema, DispatcherIngestRequestSchema, DispatcherIngestResponseSchema,
  DispatcherPollRequestSchema, DispatcherPollResponseSchema,
  DispatcherObserveRequestSchema, DispatcherObserveResponseSchema,
  IdSchema, WorkItemSchema,
  dispatcherBindingDigest, dispatcherBindingPayload,
  type DispatcherBinding, type DispatcherConsumer, type PendingDispatch, type Scope, type Actor,
} from '@coform/contracts';
import { assertOutboxPage, readyEventIdentity, classifyDispatchWork } from '@coform/domain';
import type { Database, SqlConnection, StoredEntity } from '@coform/persistence';
import {
  loadDispatcherConsumer, hasOrphanDispatcherPending, insertDispatcherConsumer,
  dispatcherPage, retainReadyGeneration, advanceDispatcherCursor,
  lockDueDispatches, deferDispatch, loadPendingDispatch, removePendingDispatch,
  dispatcherClock,
  type PendingDispatchRow,
} from '@coform/persistence/dispatcher';

export class DispatcherError extends Error {
  constructor(readonly status: 403 | 404 | 409 | 503, readonly code: string, message: string) {
    super(message); this.name = 'DispatcherError';
  }
}
function integrity(message: string): never { throw new DispatcherError(503, 'DISPATCHER_INTEGRITY', message); }
function stored<T>(action: () => T): T {
  try { return action(); }
  catch (error) { if (error instanceof DispatcherError) throw error; return integrity('Retained dispatcher metadata is malformed.'); }
}
function pending(row: PendingDispatchRow): PendingDispatch {
  const value = stored(() => PendingDispatchSchema.parse({
    consumerId: row.consumer_id, workItemId: row.work_item_id,
    scope: row.scope,
    newestEventSequence: row.newest_event_sequence,
    nextEligibleAt: new Date(row.next_eligible_at).toISOString(),
    ...(row.last_considered_at === null ? {} : { lastConsideredAt: new Date(row.last_considered_at).toISOString() }),
  }));
  if (value.scope.clientId !== row.client_id || value.scope.engagementId !== row.engagement_id) return integrity('Pending full scope disagrees with its indexed scope.');
  return value;
}
function sameScope(a: Scope, b: Scope): boolean {
  return a.organizationId === b.organizationId && a.workspaceId === b.workspaceId && a.clientId === b.clientId
    && a.clientSpaceId === b.clientSpaceId && a.engagementId === b.engagementId;
}

export async function createDispatcherStore(database: Database, input: readonly DispatcherBinding[]) {
  const configured = new Map<string, { binding: DispatcherBinding; payload: string; digest: string }>();
  for (const binding of DispatcherBindingsSchema.parse(input)) {
    if (configured.has(binding.consumerId)) throw new DispatcherError(409, 'DISPATCHER_BINDING_MISMATCH', 'Consumer IDs must be unique in operator configuration.');
    configured.set(binding.consumerId, { binding, payload: dispatcherBindingPayload(binding), digest: await dispatcherBindingDigest(binding) });
  }
  function configuration(id: string) {
    const value = configured.get(id);
    if (!value) throw new DispatcherError(404, 'DISPATCHER_NOT_CONFIGURED', 'This dispatcher consumer is not configured.');
    return value;
  }
  async function boundary<T>(action: (sql: SqlConnection) => Promise<T>): Promise<T> {
    try {
      return await database.transaction(async (sql) => {
        // Bound waiting too. A busy engagement leaves pending state intact.
        await sql.query("SET LOCAL lock_timeout='2s'");
        await sql.query("SET LOCAL statement_timeout='5s'");
        return action(sql);
      });
    } catch (error) {
      if (error instanceof DispatcherError) throw error;
      throw new DispatcherError(503, 'DISPATCHER_UNAVAILABLE', 'Dispatcher bookkeeping could not be completed; retain the pending intent and retry.');
    }
  }
  async function consumer(sql: SqlConnection, id: string, expectedDigest?: string, lock = false): Promise<DispatcherConsumer> {
    const allowed = configuration(id);
    if (expectedDigest !== undefined && expectedDigest !== allowed.digest) throw new DispatcherError(409, 'DISPATCHER_BINDING_MISMATCH', 'The configured dispatcher binding does not match this request.');
    const row = await loadDispatcherConsumer(sql, id, lock);
    if (!row) return integrity('The configured consumer record is missing; restore its progress rather than reinitialize during a request.');
    const value = stored(() => DispatcherConsumerSchema.parse({
      binding: row.binding, bindingDigest: row.binding_digest, cursor: row.cursor,
      createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
    }));
    if (row.id !== id || value.binding.consumerId !== id || row.invalid_pending) return integrity('The consumer or its pending generations have inconsistent identity.');
    if (await dispatcherBindingDigest(value.binding) !== value.bindingDigest) return integrity('The retained consumer binding digest is invalid.');
    if (dispatcherBindingPayload(value.binding) !== allowed.payload || value.bindingDigest !== allowed.digest) throw new DispatcherError(409, 'DISPATCHER_BINDING_MISMATCH', 'The retained consumer belongs to a different configured target or profile.');
    return value;
  }
  // Startup registration only. There is deliberately no remote reset/create
  // endpoint and request-time absence never starts a new zero cursor.
  if (configured.size) await boundary(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock(782816)');
    for (const [id, allowed] of configured) {
      const existing = await loadDispatcherConsumer(sql, id);
      if (!existing) {
        if (await hasOrphanDispatcherPending(sql, id)) return integrity('Pending dispatcher work survived without its consumer; restore the consumer.');
        await insertDispatcherConsumer(sql, id, allowed.binding, allowed.digest);
      }
      await consumer(sql, id);
    }
  });

  return {
    async state(id: string) {
      return boundary(async (sql) => DispatcherStateResponseSchema.parse({ consumer: await consumer(sql, id) }));
    },
    async ingest(id: string, request: z.infer<typeof DispatcherIngestRequestSchema>) {
      const input = DispatcherIngestRequestSchema.parse(request);
      return boundary(async (sql) => {
        const before = await consumer(sql, id, input.bindingDigest, true);
        if (before.cursor !== input.expectedCursor) throw new DispatcherError(409, 'DISPATCHER_CURSOR_CONFLICT', 'The cursor advanced; read the current consumer before ingesting another page.');
        const page = (await dispatcherPage(sql, before.cursor)).map((row) => ({
          sequence: row.sequence, eventType: row.event_type, aggregateId: row.aggregate_id,
          clientId: row.client_id, engagementId: row.engagement_id, body: row.body,
        }));
        stored(() => assertOutboxPage(before.cursor, page));
        let cursor = before.cursor; let readyEvents = 0;
        for (const row of page) {
          const sequence = row.sequence;
          const ready = stored(() => readyEventIdentity(id, row));
          if (ready) {
            if (!await retainReadyGeneration(sql, { consumerId: id, workItemId: ready.workItemId, clientId: ready.scope.clientId, engagementId: ready.scope.engagementId, scope: ready.scope, sequence })) return integrity('A pending work generation has changed scope or regressed.');
            readyEvents += 1;
          }
          cursor = sequence;
        }
        if (cursor !== before.cursor && !await advanceDispatcherCursor(sql, id, before.cursor, cursor)) return integrity('The locked consumer cursor changed unexpectedly.');
        // Cursor and all pending generations become visible at the same commit.
        return DispatcherIngestResponseSchema.parse({ consumerId: id, bindingDigest: input.bindingDigest, previousCursor: before.cursor, cursor, scanned: page.length, readyEvents });
      });
    },
    async poll(id: string, request: z.infer<typeof DispatcherPollRequestSchema>) {
      const input = DispatcherPollRequestSchema.parse(request);
      return boundary(async (sql) => {
        await consumer(sql, id, input.bindingDigest);
        const due = await lockDueDispatches(sql, id);
        // No consumer lock is taken after pending locks. Read it again now so a
        // newer pending row followed by READ COMMITTED locking is compared with
        // a cursor snapshot taken after that row was locked, not an older join.
        const current = await consumer(sql, id, input.bindingDigest);
        const consideredAt = await dispatcherClock(sql);
        const claimed: PendingDispatch[] = [];
        for (const row of due) {
          const value = pending(row);
          if (value.consumerId !== id || BigInt(value.newestEventSequence) > BigInt(current.cursor)) return integrity('A due pending generation is outside its consumed prefix.');
          const updated = await deferDispatch(sql, row, consideredAt);
          if (!updated) return integrity('A locked pending generation changed during polling.');
          claimed.push(pending(updated));
        }
        // Deferral is durable before the caller can perform external I/O. A lost
        // response delays these rows ten seconds, not indefinitely or forever.
        return DispatcherPollResponseSchema.parse({ consumerId: id, bindingDigest: input.bindingDigest, pending: claimed });
      });
    },
    async observe(id: string, workItemId: string, request: z.infer<typeof DispatcherObserveRequestSchema>) {
      const input = DispatcherObserveRequestSchema.parse(request); IdSchema.parse(workItemId);
      return boundary(async (sql) => {
        await consumer(sql, id, input.bindingDigest);
        const response = (disposition: 'retained' | 'removed' | 'superseded' | 'absent', currentEventSequence?: string) => DispatcherObserveResponseSchema.parse({
          consumerId: id, bindingDigest: input.bindingDigest, workItemId, expectedEventSequence: input.expectedEventSequence, disposition,
          ...(currentEventSequence === undefined ? {} : { currentEventSequence }),
        });
        const peek = await loadPendingDispatch(sql, id, workItemId);
        if (!peek) return response('absent');
        const original = pending(peek);
        await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [original.scope.engagementId]);
        const row = await loadPendingDispatch(sql, id, workItemId, true);
        if (!row) return response('absent');
        const actual = pending(row);
        if (actual.consumerId !== id || actual.workItemId !== workItemId || !sameScope(actual.scope, original.scope)) return integrity('The pending work identity changed during observation.');
        const current = await consumer(sql, id, input.bindingDigest);
        if (BigInt(actual.newestEventSequence) > BigInt(current.cursor)) return integrity('The pending generation is outside its consumed prefix.');
        if (BigInt(actual.newestEventSequence) < BigInt(input.expectedEventSequence)) throw new DispatcherError(409, 'DISPATCHER_GENERATION_CONFLICT', 'The requested generation is ahead of retained pending work.');
        if (actual.newestEventSequence !== input.expectedEventSequence) return response('superseded', actual.newestEventSequence);
        const rows = await sql.query<StoredEntity>("SELECT * FROM entities WHERE kind='work' AND id=$1", [workItemId]);
        let runnable = false;
        if (rows[0]) {
          const raw = rows[0]; const work = stored(() => WorkItemSchema.parse(raw.body));
          if (raw.kind !== 'work' || raw.id !== workItemId || work.id !== workItemId || raw.client_id !== actual.scope.clientId || raw.engagement_id !== actual.scope.engagementId || !sameScope(work.scope, actual.scope) || raw.revision !== work.revision) return integrity('Observed work metadata has the wrong identity, scope or revision.');
          // Full schema parsing rejects unknown documentTask/execution modes.
          // Source/condition/budget checks are still solely API run admission.
          runnable = stored(() => classifyDispatchWork(actual, work)).kind === 'start';
        }
        if (runnable) return response('retained', actual.newestEventSequence);
        if (!await removePendingDispatch(sql, row)) return integrity('The locked pending generation changed during cleanup.');
        return response('removed');
      });
    },
  };
}

export type DispatcherStore = Awaited<ReturnType<typeof createDispatcherStore>>;

// Register only after the existing /api/internal/* bearer middleware. The
// explicit actor check additionally prevents accidental public-only mounting.
type DispatcherEnvironment = { Variables: { actor: Actor } };
export function registerDispatcherRoutes(app: Hono<DispatcherEnvironment>, services: {
  store: DispatcherStore;
  parse: <T>(context: Context<DispatcherEnvironment>, schema: z.ZodType<T>) => Promise<T>;
}) {
  function service(context: Context<DispatcherEnvironment>) {
    const actor = context.get('actor');
    if (actor.kind !== 'service' || actor.id !== 'service-worker') throw new DispatcherError(403, 'DISPATCHER_SERVICE_REQUIRED', 'The configured workflow service must perform dispatcher bookkeeping.');
  }
  app.get('/api/internal/dispatchers/:id', async (context) => {
    service(context); return context.json(await services.store.state(IdSchema.parse(context.req.param('id'))));
  });
  app.post('/api/internal/dispatchers/:id/ingest', async (context) => {
    service(context); return context.json(await services.store.ingest(IdSchema.parse(context.req.param('id')), await services.parse(context, DispatcherIngestRequestSchema)));
  });
  app.post('/api/internal/dispatchers/:id/poll', async (context) => {
    service(context); return context.json(await services.store.poll(IdSchema.parse(context.req.param('id')), await services.parse(context, DispatcherPollRequestSchema)));
  });
  app.post('/api/internal/dispatchers/:id/pending/:workId/observe', async (context) => {
    service(context); return context.json(await services.store.observe(IdSchema.parse(context.req.param('id')), IdSchema.parse(context.req.param('workId')), await services.parse(context, DispatcherObserveRequestSchema)));
  });
}
