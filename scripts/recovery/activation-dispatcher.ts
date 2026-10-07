import { z } from 'zod';
import { DispatcherBindingSchema, dispatcherBindingDigest, dispatcherBindingPayload, type DispatcherBinding } from '../../packages/contracts/src/index.js';
import { getEntity, putEntity, type Database } from '../../packages/persistence/src/index.js';
import { activationDigest, captureActivationTransactionSnapshot, DatabaseActivationPlanSchema, type ActivationLimits, type DatabaseActivationPlan } from './activation-state.js';

export function replacementDispatcher(previous: DispatcherBinding, generationId: string): DispatcherBinding {
  z.string().uuid().parse(generationId);
  return DispatcherBindingSchema.parse({ ...DispatcherBindingSchema.parse(previous), consumerId: `dispatcher-recovery-${generationId}`, logicalTemporalTargetId: `temporal-recovery-${generationId}`, namespace: `coform-recovery-${generationId}` });
}
type Receipt = { id: string; databasePlanDigest: string; generationId: string; binding: DispatcherBinding; bindingDigest: string; initialCursor: string; postStateDigest: string };

/** Prepare a new consumer above every restored/current event. The API must be
 * configured with this sole new binding; old consumers remain historical data. */
export async function prepareRecoveryDispatcher(input: { database: Database; databasePlan: DatabaseActivationPlan; previousBinding: DispatcherBinding; generationId: string; limits: ActivationLimits }): Promise<Receipt> {
  const plan = DatabaseActivationPlanSchema.parse(input.databasePlan);
  const databasePlanDigest = activationDigest(plan);
  const binding = replacementDispatcher(input.previousBinding, input.generationId);
  const bindingDigest = await dispatcherBindingDigest(binding);
  const id = `dispatcher:${plan.operationId}`;
  function bounded() { input.limits.signal?.throwIfAborted(); if (Date.now() >= input.limits.deadline) throw new Error('Dispatcher recovery deadline expired'); }
  bounded();
  if (input.database.kind !== 'postgres') throw new Error('Dispatcher recovery requires PostgreSQL');
  return input.database.transaction(async sql => {
    await sql.query("SET LOCAL statement_timeout='10s'"); await sql.query("SET LOCAL lock_timeout='2s'");
    await sql.query('SELECT pg_advisory_xact_lock(782818)');
    const physical = (await sql.query<{ oid: string; name: string; systemIdentifier: string }>('SELECT (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,current_database() AS name,(SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier"'))[0]!;
    if (physical.oid !== plan.targetDatabase.oid || physical.name !== plan.targetDatabase.name || physical.systemIdentifier !== plan.targetDatabase.systemIdentifier) throw new Error('Dispatcher target differs from the reviewed replacement database');
    const activation = await getEntity<{ planDigest: string; postStateDigest: string }>(sql, 'recovery-activation', plan.operationId);
    if (activation?.planDigest !== databasePlanDigest) throw new Error('Database reconciliation must commit before preparing the replacement dispatcher');
    await sql.query('LOCK TABLE public.dispatcher_consumers,public.dispatcher_pending_work,public.outbox IN EXCLUSIVE MODE');
    const prior = await getEntity<Receipt>(sql, 'recovery-dispatcher', id);
    const existing = (await sql.query<{ binding: unknown; binding_digest: string; cursor: string }>('SELECT binding,binding_digest,cursor::text FROM public.dispatcher_consumers WHERE id=$1', [binding.consumerId]))[0];
    if (prior) {
      if (prior.databasePlanDigest !== databasePlanDigest || prior.generationId !== input.generationId || prior.bindingDigest !== bindingDigest || dispatcherBindingPayload(prior.binding) !== dispatcherBindingPayload(binding) || !existing || existing.binding_digest !== bindingDigest || dispatcherBindingPayload(DispatcherBindingSchema.parse(existing.binding)) !== dispatcherBindingPayload(binding) || BigInt(existing.cursor) < BigInt(prior.initialCursor)) throw new Error('Replacement dispatcher receipt or retained progress differs');
      if (activationDigest(await captureActivationTransactionSnapshot(sql, input.limits)) !== prior.postStateDigest) throw new Error('Prepared replacement database changed before installation activation');
      bounded(); return prior;
    }
    if (activationDigest(await captureActivationTransactionSnapshot(sql, input.limits)) !== activation.postStateDigest) throw new Error('Replacement database changed after authority reconciliation');
    if (existing) throw new Error('An existing dispatcher cannot be adopted by installation recovery');
    const cursor = (await sql.query<{ value: string }>('SELECT GREATEST(last_value,(SELECT COALESCE(max(sequence),0) FROM public.outbox))::text AS value FROM public.outbox_sequence_seq'))[0]!.value;
    if (BigInt(cursor) < BigInt(plan.outboxFrontier)) throw new Error('Replacement outbox frontier regressed after database reconciliation');
    await sql.query('INSERT INTO public.dispatcher_consumers(id,binding,binding_digest,cursor) VALUES ($1,$2::jsonb,$3,$4::bigint)', [binding.consumerId, dispatcherBindingPayload(binding), bindingDigest, cursor]);
    const receipt: Receipt = { id, databasePlanDigest, generationId: input.generationId, binding, bindingDigest, initialCursor: cursor, postStateDigest: activationDigest(await captureActivationTransactionSnapshot(sql, input.limits)) };
    await putEntity(sql, 'recovery-dispatcher', receipt, true);
    bounded(); return receipt;
  });
}
