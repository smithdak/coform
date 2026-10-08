import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readPrivateRecoveryRecord, recoverInterruptedRecoveryPublication } from '../../packages/delivery/src/restore-authority.js';
import { z } from 'zod';
import { bounded, digest, privateDirectory, type Limits } from '../release/common.js';
import { ContainerStartGuardSchema, ContainerGuardProofSchema, assertGuardedStartProof } from '../release/activation-container-guards.js';
import { readUpgradeRecord } from '../release/upgrade-record.js';
import { InventoryPathSchema } from './inventory-common.js';
import { TemporalExecutionSchema, TemporalSqliteIdentitySchema } from './temporal-operation-container.js';
import { ReopenedNamespaceSchema } from './temporal-operation-namespace.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/), reviewer = z.string().trim().min(1).max(200), when = z.iso.datetime();
const bindingPayload = z.strictObject({ version: z.literal(1), staged: InventoryPathSchema, directory: InventoryPathSchema, activationPlanDigest: hash, activationEvidenceDigest: hash, generationId: z.uuid(), containerId: hash, imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/), authorityDigest: hash, sqlite: TemporalSqliteIdentitySchema, initialExecution: TemporalExecutionSchema, namespace: ReopenedNamespaceSchema, reviewer, recordedAt: when });
export const TemporalJournalBindingSchema = bindingPayload.extend({ digest: hash }).refine(({ digest: expected, ...payload }) => digest(payload) === expected, 'Temporal journal integrity changed');
export type TemporalJournalBinding = z.infer<typeof TemporalJournalBindingSchema>;
export const TemporalJournalSelectionSchema = z.strictObject({ version: z.literal(1), directory: InventoryPathSchema, bindingDigest: hash, activationPlanDigest: hash, generationId: z.uuid(), containerId: hash });
const planPayload = z.strictObject({ version: z.literal(1), operationId: z.uuid(), sequence: z.number().int().min(1).max(64), bindingDigest: hash, previousReceiptDigest: hash.nullable(), action: z.enum(['stop', 'reopen']), execution: TemporalExecutionSchema, reviewer, createdAt: when, decision: z.literal('same-container-and-namespace; no-workers-started; no-workflow-or-budget-mutation') });
export const TemporalOperationPlanSchema = planPayload.extend({ digest: hash }).refine(({ digest: expected, ...payload }) => digest(payload) === expected, 'Temporal operation plan integrity changed');
export type TemporalOperationPlan = z.infer<typeof TemporalOperationPlanSchema>;
export const TemporalOperationIntentSchema = z.strictObject({ version: z.literal(1), planDigest: hash, action: z.enum(['stop', 'reopen']), acceptedAt: when, guard: ContainerStartGuardSchema.nullable() });
export const TemporalOperationObservationSchema = z.strictObject({ version: z.literal(1), planDigest: hash, execution: TemporalExecutionSchema, proof: ContainerGuardProofSchema.nullable() });
export const TemporalOperationNoEffectSchema = z.strictObject({ version: z.literal(1), planDigest: hash, execution: TemporalExecutionSchema, proof: ContainerGuardProofSchema.nullable() });
const receiptPayload = z.strictObject({ version: z.literal(1), planDigest: hash, bindingDigest: hash, sequence: z.number().int().min(1).max(64), action: z.enum(['stop', 'reopen']), outcome: z.enum(['applied', 'not-performed']), observationDigest: hash, execution: TemporalExecutionSchema, namespace: ReopenedNamespaceSchema.nullable(), completedAt: when });
export const TemporalOperationReceiptSchema = receiptPayload.extend({ digest: hash }).refine(({ digest: expected, ...payload }) => digest(payload) === expected, 'Temporal operation receipt integrity changed');
export type TemporalOperationReceipt = z.infer<typeof TemporalOperationReceiptSchema>;
export const temporalRecordName = (sequence: number, phase: 'PLAN' | 'INTENT' | 'OBSERVED' | 'NO-EFFECT' | 'RECEIPT') => `TEMPORAL-${String(sequence).padStart(4, '0')}-${phase}.json`;
export async function readTemporalJournal(directory: string, limits: Limits) {
  bounded(limits); await privateDirectory(directory);
  for (const name of await readdir(directory)) if (/^TEMPORAL-(?:BINDING|\d{4}-(?:PLAN|INTENT|OBSERVED|NO-EFFECT|RECEIPT))\.json$/.test(name)) await recoverInterruptedRecoveryPublication(join(directory, name));
  const names = (await readdir(directory)).sort();
  if (names.length > 322 || names.some(name => name !== 'temporal.lock' && name !== 'TEMPORAL-BINDING.json' && !/^TEMPORAL-\d{4}-(PLAN|INTENT|OBSERVED|NO-EFFECT|RECEIPT)\.json$/.test(name))) throw new Error('Temporal journal contains interrupted or unclassified publication state');
  const files = names.filter(name => name !== 'temporal.lock').map(name => join(directory, name));
  let bytes = 0;
  async function record<T>(name: string, schema: z.ZodType<T>) {
    const value = await readUpgradeRecord(join(directory, name), 100_000, limits); bytes += value.length;
    if (bytes > 4_000_000) throw new Error('Temporal journal exceeds its bounded receipt inventory');
    return schema.parse(JSON.parse(value.toString()));
  }
  const binding = await record('TEMPORAL-BINDING.json', TemporalJournalBindingSchema);
  if (binding.directory !== directory || binding.initialExecution.containerId !== binding.containerId || binding.initialExecution.state.Status !== 'running' || binding.namespace.planDigest !== binding.activationPlanDigest) throw new Error('Temporal journal belongs to another activated execution');
  const operations: { plan: TemporalOperationPlan; intent?: z.infer<typeof TemporalOperationIntentSchema>; observation?: z.infer<typeof TemporalOperationObservationSchema>; noEffect?: z.infer<typeof TemporalOperationNoEffectSchema>; receipt?: TemporalOperationReceipt }[] = [];
  for (let sequence = 1; sequence <= 64; sequence++) {
    const planName = temporalRecordName(sequence, 'PLAN'); if (!names.includes(planName)) break;
    const previous = operations.at(-1), plan = await record(planName, TemporalOperationPlanSchema);
    if (previous && !previous.receipt || plan.sequence !== sequence || plan.bindingDigest !== binding.digest || plan.previousReceiptDigest !== (previous?.receipt?.digest ?? null) || digest(plan.execution) !== digest(previous?.receipt?.execution ?? binding.initialExecution) || plan.action !== (plan.execution.state.Status === 'running' ? 'stop' : 'reopen')) throw new Error('Temporal operations fork a prior execution or unresolved review');
    const intentName = temporalRecordName(sequence, 'INTENT'), observationName = temporalRecordName(sequence, 'OBSERVED'), receiptName = temporalRecordName(sequence, 'RECEIPT'), noEffectName = temporalRecordName(sequence, 'NO-EFFECT');
    const intent = names.includes(intentName) ? await record(intentName, TemporalOperationIntentSchema) : undefined;
    const observation = names.includes(observationName) ? await record(observationName, TemporalOperationObservationSchema) : undefined;
    const noEffect = names.includes(noEffectName) ? await record(noEffectName, TemporalOperationNoEffectSchema) : undefined;
    const receipt = names.includes(receiptName) ? await record(receiptName, TemporalOperationReceiptSchema) : undefined;
    if (intent && (intent.planDigest !== plan.digest || intent.action !== plan.action || (intent.guard !== null) !== (plan.action === 'reopen'))) throw new Error('Temporal intent differs from its accepted plan');
    if (observation) {
      if (!intent || observation.planDigest !== plan.digest || observation.execution.containerId !== binding.containerId || observation.execution.createdAt !== plan.execution.createdAt || observation.execution.state.Status !== (plan.action === 'stop' ? 'exited' : 'running')) throw new Error('Temporal observation differs from its accepted effect');
      if (plan.action === 'reopen') {
        if (!intent.guard || !observation.proof || intent.guard.planDigest !== plan.digest || intent.guard.containerId !== binding.containerId || intent.guard.stateDigest !== digest(plan.execution.state) || intent.guard.createdAt !== plan.execution.createdAt || intent.guard.previousStartedAt !== plan.execution.state.StartedAt || intent.guard.previousFinishedAt !== plan.execution.state.FinishedAt || intent.guard.sequence !== 1 || intent.guard.epochPlanDigest !== null) throw new Error('Temporal reopen lacks its exact stopped-state guard');
        assertGuardedStartProof(intent.guard, observation.proof, observation.execution.state.StartedAt);
      } else if (observation.proof || observation.execution.state.StartedAt !== plan.execution.state.StartedAt || Date.parse(observation.execution.state.FinishedAt) < Date.parse(intent.acceptedAt)) throw new Error('Temporal stop observation changed the reviewed execution');
    }
    if (noEffect) {
      if (observation || noEffect.planDigest !== plan.digest || digest(noEffect.execution) !== digest(plan.execution)) throw new Error('Temporal no-effect closure differs from the reviewed stopped execution');
      if (intent) {
        const guard = intent.guard, proof = noEffect.proof;
        if (plan.action !== 'reopen' || !guard || !proof || guard.planDigest !== plan.digest || guard.containerId !== binding.containerId || guard.stateDigest !== digest(plan.execution.state) || proof.guardDigest !== guard.digest || digest(proof.cursor) !== digest(guard.cursor) || proof.startedAt !== plan.execution.state.StartedAt || proof.targetStarts.length !== 0) throw new Error('An uncertain Temporal intent has no exact zero-effect proof');
      } else if (noEffect.proof) throw new Error('An unaccepted Temporal plan cannot carry effect evidence');
    }
    const conclusion = observation ?? noEffect;
    if (receipt && (!conclusion || receipt.planDigest !== plan.digest || receipt.bindingDigest !== binding.digest || receipt.sequence !== sequence || receipt.action !== plan.action || receipt.outcome !== (noEffect ? 'not-performed' : 'applied') || receipt.observationDigest !== digest(conclusion) || digest(receipt.execution) !== digest(conclusion.execution) || (receipt.namespace !== null) !== (!noEffect && plan.action === 'reopen') || receipt.namespace && (receipt.namespace.namespaceId !== binding.namespace.namespaceId || receipt.namespace.namespace !== binding.namespace.namespace || receipt.namespace.planDigest !== binding.activationPlanDigest))) throw new Error('Temporal completion lacks exact observed effect and readiness');
    operations.push({ plan, ...(intent ? { intent } : {}), ...(observation ? { observation } : {}), ...(noEffect ? { noEffect } : {}), ...(receipt ? { receipt } : {}) });
  }
  const expected = ['TEMPORAL-BINDING.json', ...operations.flatMap(({ plan, intent, observation, noEffect, receipt }) => [temporalRecordName(plan.sequence, 'PLAN'), ...(intent ? [temporalRecordName(plan.sequence, 'INTENT')] : []), ...(observation ? [temporalRecordName(plan.sequence, 'OBSERVED')] : []), ...(noEffect ? [temporalRecordName(plan.sequence, 'NO-EFFECT')] : []), ...(receipt ? [temporalRecordName(plan.sequence, 'RECEIPT')] : [])])];
  if (digest(expected.sort()) !== digest(names.filter(name => name !== 'temporal.lock'))) throw new Error('Temporal journal has gapped, excessive or orphaned operation records');
  return { binding, operations, current: operations.at(-1), files };
}

/** Startup gate only: inventory must still inspect a settled stopped journal.
 * Historical installations without this selected operator journal are unchanged. */
export async function assertTemporalServiceLaunchAllowed(staged: string, limits: Limits) {
  bounded(limits); const path = join(staged, 'TEMPORAL-SELECTED.json');
  await recoverInterruptedRecoveryPublication(path);
  const bytes = await readPrivateRecoveryRecord(path); if (!bytes) return;
  const selected = TemporalJournalSelectionSchema.parse(JSON.parse(bytes.toString())), journal = await readTemporalJournal(selected.directory, limits);
  if (journal.binding.staged !== staged || selected.bindingDigest !== journal.binding.digest || selected.activationPlanDigest !== journal.binding.activationPlanDigest || selected.generationId !== journal.binding.generationId || selected.containerId !== journal.binding.containerId || journal.current && !journal.current.receipt || (journal.current?.receipt?.execution ?? journal.binding.initialExecution).state.Status !== 'running') throw new Error('Recovered Temporal is pending or stopped; complete its reviewed reopen before starting services');
}
