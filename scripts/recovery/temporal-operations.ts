import { randomUUID } from 'node:crypto';
import { lstat, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { readPrivateRecoveryRecord, recoverInterruptedRecoveryPublication, writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { inspectRecordedContainerActivation } from '../release/activation-container.js';
import { ContainerStartGuardSchema, eventSince, proveGuardedContainerStart, readContainerEventInterval, type ContainerEventCursor } from '../release/activation-container-guards.js';
import { bounded, digest, privateDirectory, type Limits } from '../release/common.js';
import { validatedActivationAuthority } from './activation-service.js';
import { temporalContainerBinding } from './activation.js';
import { restoredPath } from './activation-inventory.js';
import { withRecoveryLocks } from './authorize-targets.js';
import { InventoryPathSchema } from './inventory-common.js';
import { assertNoOpenSourceFiles } from './postgres.js';
import { inspectTemporalOperationContainer, temporalDocker, type TemporalContainerObservation } from './temporal-operation-container.js';
import { inspectReopenedNamespace, type ReopenedNamespace } from './temporal-operation-namespace.js';
import { readTemporalJournal, TemporalJournalBindingSchema, TemporalJournalSelectionSchema, TemporalOperationIntentSchema, TemporalOperationNoEffectSchema, TemporalOperationObservationSchema, TemporalOperationPlanSchema, TemporalOperationReceiptSchema, temporalRecordName, type TemporalJournalBinding, type TemporalOperationPlan } from './temporal-operation-records.js';

export const TemporalOperationRequestSchema = z.strictObject({ version: z.literal(1), staged: InventoryPathSchema, directory: InventoryPathSchema, action: z.enum(['stop', 'reopen']), reviewer: z.string().trim().min(1).max(200) });
export const TemporalJournalInitializationSchema = TemporalOperationRequestSchema.omit({ action: true });
export type TemporalOperationRequest = z.infer<typeof TemporalOperationRequestSchema>;
type Authority = Awaited<ReturnType<typeof validatedActivationAuthority>>;
/** Fault injection is private to programmatic fixture callers, never accepted
 * by the CLI or a durable operator request. */
export type TemporalOperationDependencies = {
  authority?: typeof validatedActivationAuthority;
  inspect?: (authority: Authority, limits: Limits) => Promise<TemporalContainerObservation>;
  writers?: (authority: Authority, limits: Limits, stopped: boolean) => Promise<void>;
  inspectProcesses?: typeof assertNoOpenSourceFiles;
  namespace?: (authority: Authority, limits: Limits) => Promise<ReopenedNamespace>;
  events?: (since: string, limits: Limits) => Promise<ContainerEventCursor[]>;
  effect?: (action: 'stop' | 'reopen', id: string, limits: Limits) => Promise<void>;
  afterIntent?: () => Promise<void>;
  afterEffect?: () => Promise<void>;
  afterObservation?: () => Promise<void>;
};
const selectionPath = (staged: string) => join(staged, 'TEMPORAL-SELECTED.json');
const inside = (parent: string, value: string) => value === parent || value.startsWith(parent + '/');
async function optionalRecord(path: string) {
  await recoverInterruptedRecoveryPublication(path); const value = await readPrivateRecoveryRecord(path); return value ? JSON.parse(value.toString()) as unknown : undefined;
}
const selection = (binding: TemporalJournalBinding) => TemporalJournalSelectionSchema.parse({ version: 1, directory: binding.directory, bindingDigest: binding.digest, activationPlanDigest: binding.activationPlanDigest, generationId: binding.generationId, containerId: binding.containerId });
async function observe(authority: Authority, limits: Limits, deps: TemporalOperationDependencies) {
  return (deps.inspect ?? (async ({ plan, planDigest, evidence }, bounds) => inspectTemporalOperationContainer(temporalContainerBinding(plan, planDigest), evidence.temporal, bounds)))(authority, limits);
}
async function namespace(authority: Authority, limits: Limits, deps: TemporalOperationDependencies) {
  return (deps.namespace ?? (async ({ plan, planDigest, evidence }, bounds) => inspectReopenedNamespace({ address: plan.request.temporalAddress, previousNamespace: plan.previousDispatcher.namespace, namespace: plan.configuration.dispatcher.namespace, generationId: plan.replacement.generationId, operationId: plan.operationId, planDigest }, evidence.temporal.namespaceId, bounds)))(authority, limits);
}
async function writers(authority: Authority, limits: Limits, temporalStopped: boolean, deps: TemporalOperationDependencies) {
  if (deps.writers) return deps.writers(authority, limits, temporalStopped);
  const { plan, planDigest } = authority;
  // Existing container plans remain the only authority to launch core workers.
  // An unlaunched core is covered by the complete Linux process inspection.
  for (const role of ['api', 'runner', 'realtime', 'workflow']) {
    const selected = await optionalRecord(join(plan.request.staged, `CONTAINER-SELECTED-${role}.json`));
    if (!selected) continue;
    const pointer = z.object({ directory: InventoryPathSchema }).parse(selected);
    const launched = await inspectRecordedContainerActivation(pointer.directory, limits);
    if (launched.plan.activationPlanDigest !== planDigest || launched.plan.service !== role || launched.actual.State.Status !== 'exited' && launched.actual.State.Status !== 'created') throw new Error('Stop every recovered core service before controlling Temporal');
  }
  const roots = plan.sourceConfiguration.roots.filter(root => temporalStopped || !root.components.includes('temporal')).map(root => restoredPath(plan.sourceConfiguration, plan.request.staged, root.path));
  await (deps.inspectProcesses ?? assertNoOpenSourceFiles)([...roots, plan.application.directory], limits);
}
function assertBound(binding: TemporalJournalBinding, authority: Authority, observation: TemporalContainerObservation) {
  if (binding.activationPlanDigest !== authority.planDigest || binding.activationEvidenceDigest !== digest(authority.evidence) || binding.generationId !== authority.plan.replacement.generationId || binding.containerId !== authority.evidence.temporal.containerId || binding.imageId !== authority.evidence.temporal.imageId || binding.namespace.namespaceId !== authority.evidence.temporal.namespaceId || observation.execution.containerId !== binding.containerId || observation.execution.createdAt !== binding.initialExecution.createdAt || observation.imageId !== binding.imageId || observation.authorityDigest !== binding.authorityDigest || digest(observation.sqlite) !== digest(binding.sqlite)) throw new Error('Recovered Temporal authority, execution object or SQLite identity changed');
}
async function currentJournal(staged: string, directory: string, limits: Limits) {
  const journal = await readTemporalJournal(directory, limits), selected = await optionalRecord(selectionPath(staged));
  if (journal.binding.staged !== staged || digest(TemporalJournalSelectionSchema.parse(selected)) !== digest(selection(journal.binding))) throw new Error('This generation selected a different Temporal operator journal');
  return journal;
}
async function authority(staged: string, requireActive: boolean, limits: Limits, deps: TemporalOperationDependencies) {
  return (deps.authority ?? validatedActivationAuthority)(staged, limits, { requireActive });
}
/** Lock both selection publication and every already selected launcher. Read
 * before locking only to determine the globally sorted lock set; re-read under
 * all locks so a concurrent newly selected service cannot escape the barrier. */
export async function withTemporalWriterBarrier<T>(staged: string, directory: string, limits: Limits, action: (held: () => void) => Promise<T>) {
  const paths = ['api', 'runner', 'realtime', 'workflow'].map(role => join(staged, `CONTAINER-SELECTED-${role}.json`));
  const selected = await Promise.all(paths.map(optionalRecord));
  const serviceLocks = selected.flatMap(value => value ? [join(z.object({ directory: InventoryPathSchema }).parse(value).directory, 'container.lock')] : []);
  return withRecoveryLocks([join(staged, '.temporal-operations.lock'), join(directory, 'temporal.lock'), ...['api', 'runner', 'realtime', 'workflow'].map(role => join(staged, `container-${role}.lock`)), ...serviceLocks], async held => {
    if (digest(await Promise.all(paths.map(optionalRecord))) !== digest(selected)) throw new Error('Recovered service selection changed while acquiring the Temporal writer barrier; retry review');
    return action(held);
  }, limits);
}
function assertDirectory(request: TemporalOperationRequest, current: Authority) {
  const excluded = [request.staged, current.plan.replacement.controlDirectory, current.plan.application.directory, ...current.plan.sourceConfiguration.roots.map(root => root.path)];
  if (excluded.some(path => inside(path, request.directory) || inside(request.directory, path)) || request.directory.split('/').includes('node_modules')) throw new Error('Temporal receipts require a separate private directory outside stores, control and runtime');
}

/** Establish the captured journal before observing live optional supervisors.
 * This records the original activated execution only; it authorizes no effect.
 * It may run while services are active so a new inventory need not fabricate
 * credentials for already stopped processes. */
export async function initializeTemporalJournal(raw: z.infer<typeof TemporalJournalInitializationSchema>, limits: Limits, deps: TemporalOperationDependencies = {}) {
  const request = TemporalJournalInitializationSchema.parse(raw), current = await authority(request.staged, true, limits, deps);
  assertDirectory({ ...request, action: 'stop' }, current); await privateDirectory(dirname(request.directory));
  try { await mkdir(request.directory, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  await privateDirectory(request.directory);
  return withTemporalWriterBarrier(request.staged, request.directory, limits, async held => {
    const observed = await observe(current, limits, deps), existing = await optionalRecord(join(request.directory, 'TEMPORAL-BINDING.json'));
    if (existing) {
      const binding = TemporalJournalBindingSchema.parse(existing); assertBound(binding, current, observed);
      held(); await writeImmutableRecoveryRecord(selectionPath(request.staged), selection(binding));
      await inspectTemporalOperationJournal(request.staged, limits, deps); return binding;
    }
    if (await optionalRecord(selectionPath(request.staged))) throw new Error('This generation already selected a Temporal journal');
    const verified = await lstat(join(request.staged, 'ACTIVATION-VERIFIED.json'));
    if (observed.execution.state.Status !== 'running' || Date.parse(observed.execution.state.StartedAt) > verified.mtimeMs) throw new Error('Initialization requires the original running activated Temporal execution');
    const retainedNamespace = await namespace(current, limits, deps);
    const payload = { version: 1, staged: request.staged, directory: request.directory, activationPlanDigest: current.planDigest, activationEvidenceDigest: digest(current.evidence), generationId: current.plan.replacement.generationId, containerId: current.evidence.temporal.containerId, imageId: current.evidence.temporal.imageId, authorityDigest: observed.authorityDigest, sqlite: observed.sqlite, initialExecution: observed.execution, namespace: retainedNamespace, reviewer: request.reviewer, recordedAt: new Date().toISOString() };
    const binding = TemporalJournalBindingSchema.parse({ ...payload, digest: digest(payload) });
    await authority(request.staged, true, limits, deps);
    if (digest(await observe(current, limits, deps)) !== digest(observed)) throw new Error('Temporal changed during journal initialization');
    held(); await writeImmutableRecoveryRecord(join(request.directory, 'TEMPORAL-BINDING.json'), binding);
    held(); await writeImmutableRecoveryRecord(selectionPath(request.staged), selection(binding)); return binding;
  });
}

/** No effect is authorized by preparing a plan. All subsequent operations share
 * one generation-selected append-only journal and never invent a new container. */
export async function prepareTemporalOperation(raw: TemporalOperationRequest, limits: Limits, deps: TemporalOperationDependencies = {}) {
  const request = TemporalOperationRequestSchema.parse(raw); bounded(limits);
  const initial = await authority(request.staged, request.action === 'reopen', limits, deps); assertDirectory(request, initial);
  await privateDirectory(dirname(request.directory));
  try { await mkdir(request.directory, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  await privateDirectory(request.directory);
  return withTemporalWriterBarrier(request.staged, request.directory, limits, async held => {
    let bound = await optionalRecord(join(request.directory, 'TEMPORAL-BINDING.json'));
    const observed = await observe(initial, limits, deps);
    if (!bound) {
      if (await optionalRecord(selectionPath(request.staged))) throw new Error('This generation already selected a Temporal journal');
      if (request.action !== 'stop' || observed.execution.state.Status !== 'running') throw new Error('Adopt the original running activated Temporal execution with a reviewed stop first');
      const verified = await lstat(join(request.staged, 'ACTIVATION-VERIFIED.json'));
      if (Date.parse(observed.execution.state.StartedAt) > verified.mtimeMs) throw new Error('Temporal restarted after activation without a retained reviewed execution');
      await writers(initial, limits, false, deps);
      const retainedNamespace = await namespace(initial, limits, deps);
      const payload = { version: 1, staged: request.staged, directory: request.directory, activationPlanDigest: initial.planDigest, activationEvidenceDigest: digest(initial.evidence), generationId: initial.plan.replacement.generationId, containerId: initial.evidence.temporal.containerId, imageId: initial.evidence.temporal.imageId, authorityDigest: observed.authorityDigest, sqlite: observed.sqlite, initialExecution: observed.execution, namespace: retainedNamespace, reviewer: request.reviewer, recordedAt: new Date().toISOString() };
      bound = TemporalJournalBindingSchema.parse({ ...payload, digest: digest(payload) });
      if (digest(await observe(initial, limits, deps)) !== digest(observed)) throw new Error('Temporal changed while its original execution was reviewed');
      held(); await writeImmutableRecoveryRecord(join(request.directory, 'TEMPORAL-BINDING.json'), bound);
    }
    const binding = TemporalJournalBindingSchema.parse(bound); assertBound(binding, initial, observed);
    held(); await writeImmutableRecoveryRecord(selectionPath(request.staged), selection(binding));
    const journal = await currentJournal(request.staged, request.directory, limits), previous = journal.current;
    if (previous && !previous.receipt) {
      if (previous.plan.action !== request.action || previous.plan.reviewer !== request.reviewer) throw new Error('Resolve the existing reviewed Temporal operation before preparing another');
      return previous.plan;
    }
    const expected = previous?.receipt?.execution ?? binding.initialExecution;
    if (digest(observed.execution) !== digest(expected) || observed.execution.state.Status !== (request.action === 'stop' ? 'running' : 'exited')) throw new Error('Temporal differs from its last recorded execution; do not adopt an unreviewed restart');
    await writers(initial, limits, request.action === 'reopen', deps);
    if (request.action === 'stop') await namespace(initial, limits, deps);
    const payload = { version: 1, operationId: randomUUID(), sequence: (previous?.plan.sequence ?? 0) + 1, bindingDigest: binding.digest, previousReceiptDigest: previous?.receipt?.digest ?? null, action: request.action, execution: observed.execution, reviewer: request.reviewer, createdAt: new Date().toISOString(), decision: 'same-container-and-namespace; no-workers-started; no-workflow-or-budget-mutation' };
    const planned = TemporalOperationPlanSchema.parse({ ...payload, digest: digest(payload) });
    await authority(request.staged, request.action === 'reopen', limits, deps);
    if (digest(await observe(initial, limits, deps)) !== digest(observed)) throw new Error('Temporal changed before its operation plan could be published');
    held(); await writeImmutableRecoveryRecord(join(request.directory, temporalRecordName(planned.sequence, 'PLAN')), planned); return planned;
  });
}

export async function readTemporalOperation(directory: string, limits: Limits) {
  const journal = await readTemporalJournal(directory, limits); await currentJournal(journal.binding.staged, directory, limits);
  if (!journal.current) throw new Error('No reviewed Temporal operation exists'); return journal.current.plan;
}
type ApplyInput = { directory: string; acceptedPlanDigest: string; quiesced: boolean };
/** On any intent retry this only observes. It never repeats an uncertain Docker
 * start/stop, and it never starts a core or optional worker. */
export async function applyTemporalOperation(input: ApplyInput, limits: Limits, deps: TemporalOperationDependencies = {}) {
  if (!input.quiesced || !/^[a-f0-9]{64}$/.test(input.acceptedPlanDigest)) throw new Error('Temporal operations require exact plan acceptance and stopped-writer attestation');
  const initial = await readTemporalJournal(input.directory, limits);
  return withTemporalWriterBarrier(initial.binding.staged, input.directory, limits, async held => {
    const journal = await currentJournal(initial.binding.staged, input.directory, limits), operation = journal.current;
    if (!operation || operation.plan.digest !== input.acceptedPlanDigest) throw new Error('Operator acceptance differs from the current Temporal operation');
    const { plan, intent } = operation;
    // Capture an uncertain start's bounded event interval BEFORE expensive source
    // validation can evict Docker's globally retained event cursor.
    let capturedEvents: ContainerEventCursor[] | undefined;
    if (intent?.guard && !operation.observation) capturedEvents = await events(eventSince(intent.guard.cursor.timeNano), limits, deps);
    const current = await authority(journal.binding.staged, plan.action === 'reopen', limits, deps);
    let observed = await observe(current, limits, deps); assertBound(journal.binding, current, observed);
    if (operation.receipt) {
      if (digest(observed.execution) !== digest(operation.receipt.execution)) throw new Error('Completed Temporal operation no longer matches its exact execution');
      return operation.receipt;
    }
    if (operation.noEffect) throw new Error('Finish the recorded no-effect closure; this operation cannot execute');
    await writers(current, limits, observed.execution.state.Status === 'exited', deps);
    let accepted = intent;
    if (!accepted) {
      if (digest(observed.execution) !== digest(plan.execution)) throw new Error('Temporal changed after review and before effect');
      if (plan.action === 'stop') await namespace(current, limits, deps);
      await authority(journal.binding.staged, plan.action === 'reopen', limits, deps);
      let guard = null;
      if (plan.action === 'reopen') {
        const cursor = (await events('0', limits, deps)).at(-1);
        if (!cursor) throw new Error('Docker has no retained event cursor for the reviewed reopen');
        const payload = { version: 1, sequence: 1, planDigest: plan.digest, containerId: plan.execution.containerId, epochPlanDigest: null, previousGuardDigest: null, previousNoEffectProof: null, stateDigest: digest(plan.execution.state), createdAt: plan.execution.createdAt, previousStartedAt: plan.execution.state.StartedAt, previousFinishedAt: plan.execution.state.FinishedAt, observedAt: new Date().toISOString(), cursor };
        guard = ContainerStartGuardSchema.parse({ ...payload, digest: digest(payload) });
      }
      accepted = TemporalOperationIntentSchema.parse({ version: 1, planDigest: plan.digest, action: plan.action, acceptedAt: new Date().toISOString(), guard });
      if (digest(await observe(current, limits, deps)) !== digest(observed)) throw new Error('Temporal changed immediately before the accepted effect');
      held(); await writeImmutableRecoveryRecord(join(input.directory, temporalRecordName(plan.sequence, 'INTENT')), accepted);
      await deps.afterIntent?.(); bounded(limits); held();
      await authority(journal.binding.staged, plan.action === 'reopen', limits, deps);
      if (digest(await observe(current, limits, deps)) !== digest(observed)) throw new Error('Temporal authority or execution changed after intent publication');
      bounded(limits); held();
      // This is the only effect site. An existing INTENT can never reach it.
      await (deps.effect ?? (async (action, id, bounds) => { await temporalDocker(action === 'stop' ? ['stop', '--time', '5', id] : ['start', id], bounds); }))(plan.action, journal.binding.containerId, limits);
      await deps.afterEffect?.();
      if (accepted.guard) capturedEvents = await events(eventSince(accepted.guard.cursor.timeNano), limits, deps);
      observed = await observe(current, limits, deps); assertBound(journal.binding, current, observed);
    }
    let observation = operation.observation;
    if (!observation) {
      if (observed.execution.state.Status !== (plan.action === 'stop' ? 'exited' : 'running')) throw new Error('Temporal effect remains uncertain; observe this same plan, never repeat its effect');
      const proof = accepted.guard ? proveGuardedContainerStart(accepted.guard, observed.execution.state.StartedAt, capturedEvents ?? await events(eventSince(accepted.guard.cursor.timeNano), limits, deps), 1) : null;
      if (plan.action === 'stop' && (observed.execution.state.StartedAt !== plan.execution.state.StartedAt || Date.parse(observed.execution.state.FinishedAt) < Date.parse(accepted.acceptedAt))) throw new Error('Stopped Temporal execution differs from the accepted operation');
      observation = TemporalOperationObservationSchema.parse({ version: 1, planDigest: plan.digest, execution: observed.execution, proof });
      if (digest(await observe(current, limits, deps)) !== digest(observed)) throw new Error('Temporal changed while the effect was observed');
      held(); await writeImmutableRecoveryRecord(join(input.directory, temporalRecordName(plan.sequence, 'OBSERVED')), observation); await deps.afterObservation?.();
    }
    if (digest(observation.execution) !== digest(observed.execution)) throw new Error('Temporal differs from its immutable effect observation');
    const ready = plan.action === 'reopen' ? await namespace(current, limits, deps) : null;
    await authority(journal.binding.staged, plan.action === 'reopen', limits, deps);
    await writers(current, limits, plan.action === 'stop', deps);
    if (digest(await observe(current, limits, deps)) !== digest(observed)) throw new Error('Temporal changed before completion could be recorded');
    const payload = { version: 1, planDigest: plan.digest, bindingDigest: journal.binding.digest, sequence: plan.sequence, action: plan.action, outcome: 'applied', observationDigest: digest(observation), execution: observation.execution, namespace: ready, completedAt: new Date().toISOString() };
    const receipt = TemporalOperationReceiptSchema.parse({ ...payload, digest: digest(payload) });
    held(); await writeImmutableRecoveryRecord(join(input.directory, temporalRecordName(plan.sequence, 'RECEIPT')), receipt); return receipt;
  });
}
function events(since: string, limits: Limits, deps: TemporalOperationDependencies) {
  return deps.events ? deps.events(since, limits) : readContainerEventInterval(args => temporalDocker(args, limits), since);
}

/** Explicitly close an unaccepted plan, or an accepted reopen proven to have
 * made zero starts. This issues no Docker effect; a later effect needs a NEW
 * reviewable plan. Missing retained history leaves the original intent pending. */
export async function resolveTemporalNoEffect(input: ApplyInput, limits: Limits, deps: TemporalOperationDependencies = {}) {
  if (!input.quiesced) throw new Error('No-effect resolution requires stopped-writer attestation');
  const initial = await readTemporalJournal(input.directory, limits);
  return withTemporalWriterBarrier(initial.binding.staged, input.directory, limits, async held => {
    const journal = await currentJournal(initial.binding.staged, input.directory, limits), operation = journal.current;
    if (!operation || operation.plan.digest !== input.acceptedPlanDigest || operation.observation || operation.receipt?.outcome === 'applied') throw new Error('Choose the exact unresolved Temporal plan without a completed effect');
    const { plan, intent } = operation;
    if (intent && (!intent.guard || plan.action !== 'reopen')) throw new Error('An uncertain stop must be observed stopped; it cannot be declared unperformed');
    const captured = intent?.guard && !operation.noEffect ? await events(eventSince(intent.guard.cursor.timeNano), limits, deps) : undefined;
    const current = await authority(journal.binding.staged, plan.action === 'reopen', limits, deps), observed = await observe(current, limits, deps);
    assertBound(journal.binding, current, observed);
    if (digest(observed.execution) !== digest(plan.execution)) throw new Error('Temporal changed; no-effect resolution is unavailable');
    if (operation.receipt) return operation.receipt;
    await writers(current, limits, observed.execution.state.Status === 'exited', deps);
    const noEffect = operation.noEffect ?? TemporalOperationNoEffectSchema.parse({ version: 1, planDigest: plan.digest, execution: observed.execution, proof: intent?.guard ? proveGuardedContainerStart(intent.guard, observed.execution.state.StartedAt, captured!, 0) : null });
    if (digest(await observe(current, limits, deps)) !== digest(observed)) throw new Error('Temporal changed during no-effect observation');
    held(); await writeImmutableRecoveryRecord(join(input.directory, temporalRecordName(plan.sequence, 'NO-EFFECT')), noEffect);
    const payload = { version: 1, planDigest: plan.digest, bindingDigest: journal.binding.digest, sequence: plan.sequence, action: plan.action, outcome: 'not-performed', observationDigest: digest(noEffect), execution: observed.execution, namespace: null, completedAt: new Date().toISOString() };
    const receipt = TemporalOperationReceiptSchema.parse({ ...payload, digest: digest(payload) });
    await authority(journal.binding.staged, plan.action === 'reopen', limits, deps); bounded(limits); held();
    await writeImmutableRecoveryRecord(join(input.directory, temporalRecordName(plan.sequence, 'RECEIPT')), receipt); return receipt;
  });
}

/** Inventory accepts only a fully settled journal. Retirement does not prevent
 * inspection of the exact historical stopped service, and never grants reopen. */
export async function inspectTemporalOperationJournal(staged: string, limits: Limits, deps: TemporalOperationDependencies = {}) {
  const selected = await optionalRecord(selectionPath(staged)); if (!selected) return undefined;
  const pointer = TemporalJournalSelectionSchema.parse(selected), journal = await currentJournal(staged, pointer.directory, limits);
  if (journal.current && !journal.current.receipt) throw new Error('Temporal has a pending reviewed operation; resolve it before inventory or another operation');
  const current = await authority(staged, false, limits, deps), observed = await observe(current, limits, deps);
  assertBound(journal.binding, current, observed);
  if (digest(observed.execution) !== digest(journal.current?.receipt?.execution ?? journal.binding.initialExecution)) throw new Error('Temporal changed outside its reviewed operator journal');
  return { directory: pointer.directory, files: [...journal.files, selectionPath(staged)], execution: observed.execution, bindingDigest: journal.binding.digest, receiptDigest: journal.current?.receipt?.digest ?? null };
}
