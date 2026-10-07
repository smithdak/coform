import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { bounded, digest, type Limits } from './common.js';
import { readUpgradeRecord } from './upgrade-record.js';
import { ContainerGuardProofSchema, assertGuardedStartProof, containerGuardRecordPattern, readContainerStartGuards } from './activation-container-guards.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const ContainerStartTimestampSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/).refine(value => value !== '0001-01-01T00:00:00Z' && Number.isFinite(Date.parse(value)));
export const ContainerExecutionSchema = z.strictObject({ version: z.literal(1), planDigest: hash, containerId: hash, startedAt: ContainerStartTimestampSchema, guardDigest: hash.optional() });
export const ContainerVerificationSchema = z.strictObject({ version: z.literal(1), planDigest: hash, containerId: hash, imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/), activationPlanDigest: hash, activeGenerationId: z.uuid(), service: z.enum(['api', 'runner', 'realtime', 'workflow']), startedAt: ContainerStartTimestampSchema, health: z.enum(['active-health-and-new-service-authority', 'bound-ready-event-and-new-service-authority']), scope: z.literal('core-container-launch; current-inventory-required-for-repeat-recovery') });
const epochPayload = z.strictObject({
  version: z.literal(1), epoch: z.number().int().min(1).max(64), planDigest: hash, containerId: hash, service: z.enum(['api', 'runner', 'realtime', 'workflow']),
  previousExecutionDigest: hash, previousVerificationDigest: hash, previousStartedAt: ContainerStartTimestampSchema, previousFinishedAt: ContainerStartTimestampSchema,
  stoppedStateDigest: hash, reviewer: z.string().trim().min(1).max(300),
  decision: z.literal('restart-exact-stopped-service; preserve-data-and-authority; no-worker-replay'),
});
export const ContainerRestartPlanSchema = epochPayload.extend({ digest: hash }).superRefine((value, context) => {
  const { digest: expected, ...payload } = value;
  if (digest(payload) !== expected) context.addIssue({ code: 'custom', message: 'Container restart plan digest mismatch' });
});
export type ContainerRestartPlan = z.infer<typeof ContainerRestartPlanSchema>;
export const ContainerRestartIntentSchema = z.strictObject({ version: z.literal(1), epochPlanDigest: hash, acceptedAt: ContainerStartTimestampSchema, action: z.literal('start-exact-container-once') });
export const ContainerRestartLaunchedSchema = z.strictObject({ version: z.literal(1), epochPlanDigest: hash, execution: ContainerExecutionSchema });
export const ContainerRestartVerifiedSchema = z.strictObject({ version: z.literal(1), epochPlanDigest: hash, verification: ContainerVerificationSchema });
export const containerEpochRecordPattern = /^CONTAINER-EPOCH-(\d{4})-(PLAN|INTENT|CONTINUED|OBSERVED|LAUNCHED|VERIFIED|STOPPED)\.json$/;
export const containerEpochPath = (directory: string, epoch: number, kind: 'PLAN' | 'INTENT' | 'CONTINUED' | 'OBSERVED' | 'LAUNCHED' | 'VERIFIED' | 'STOPPED') => join(directory, `CONTAINER-EPOCH-${String(epoch).padStart(4, '0')}-${kind}.json`);
export async function containerRecordExists(path: string) { try { await lstat(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; } }
export async function readContainerRecord(path: string, limits: Limits) { return JSON.parse((await readUpgradeRecord(path, 100_000, limits)).toString()) as unknown; }
export function timestampNanoseconds(value: string): bigint {
  ContainerStartTimestampSchema.parse(value);
  const fraction = /\.(\d+)Z$/.exec(value)?.[1] ?? '';
  return BigInt(Date.parse(value.replace(/\.\d+Z$/, 'Z'))) * 1_000_000n + BigInt(fraction.padEnd(9, '0'));
}
type Epoch = { plan: ContainerRestartPlan; intent?: z.infer<typeof ContainerRestartIntentSchema>; launched?: z.infer<typeof ContainerRestartLaunchedSchema>; verified?: z.infer<typeof ContainerRestartVerifiedSchema> };
export type ContainerExecutionHistory = { initial: z.infer<typeof ContainerExecutionSchema>; current: z.infer<typeof ContainerExecutionSchema>; verification?: z.infer<typeof ContainerVerificationSchema>; epochs: Epoch[]; pending?: Epoch };

/** All prior execution records stay immutable. A reviewed but unfinished epoch
 * blocks current inventory; an old readiness receipt never certifies it. */
export async function readContainerExecutionHistory(directory: string, planDigest: string, limits: Limits): Promise<ContainerExecutionHistory> {
  bounded(limits);
  const initial = ContainerExecutionSchema.parse(await readContainerRecord(join(directory, 'CONTAINER-LAUNCHED.json'), limits));
  if (initial.planDigest !== planDigest) throw new Error('Container initial execution belongs to another launch plan');
  const initialGuards = await readContainerStartGuards(directory, { planDigest, containerId: initial.containerId, epochPlanDigest: null }, limits);
  if (initial.guardDigest !== initialGuards.at(-1)?.digest || initialGuards.length && timestampNanoseconds(initial.startedAt) < timestampNanoseconds(initialGuards.at(-1)!.observedAt)) throw new Error('Initial execution differs from its latest start guard');
  const initialObserved = await containerRecordExists(join(directory, 'CONTAINER-OBSERVED.json'));
  if (initialGuards.length && !initialObserved) throw new Error('Guarded initial execution is missing its immutable observation');
  if (initialObserved) {
    const observed = z.strictObject({ version: z.literal(1), planDigest: z.literal(planDigest), containerId: z.literal(initial.containerId), proof: ContainerGuardProofSchema }).parse(await readContainerRecord(join(directory, 'CONTAINER-OBSERVED.json'), limits));
    if (!initialGuards.length) throw new Error('Initial observation lacks a pre-start guard');
    assertGuardedStartProof(initialGuards.at(-1)!, observed.proof, initial.startedAt);
  }
  let current = initial, verification: z.infer<typeof ContainerVerificationSchema> | undefined;
  if (await containerRecordExists(join(directory, 'CONTAINER-VERIFIED.json'))) verification = ContainerVerificationSchema.parse(await readContainerRecord(join(directory, 'CONTAINER-VERIFIED.json'), limits));
  const names = (await readdir(directory)).filter(name => name.startsWith('CONTAINER-EPOCH-'));
  if (names.length > 64 * (7 + 64) || names.some(name => !containerEpochRecordPattern.test(name) && !containerGuardRecordPattern.test(name))) throw new Error('Container restart history contains unclassified or excessive records');
  const numbers = [...new Set(names.map(name => Number(/^CONTAINER-EPOCH-(\d{4})-/.exec(name)![1])))].sort((a, b) => a - b);
  if (numbers.some((number, index) => number !== index + 1)) throw new Error('Container restart history has a gap');
  const epochs: Epoch[] = [];
  for (const number of numbers) {
    bounded(limits);
    if (!verification || verification.planDigest !== planDigest || verification.containerId !== current.containerId || verification.startedAt !== current.startedAt) throw new Error('Every restart must extend a verified execution');
    const plan = ContainerRestartPlanSchema.parse(await readContainerRecord(containerEpochPath(directory, number, 'PLAN'), limits));
    if (plan.epoch !== number || plan.planDigest !== planDigest || plan.containerId !== current.containerId || plan.service !== verification.service || plan.previousExecutionDigest !== digest(current) || plan.previousVerificationDigest !== digest(verification) || plan.previousStartedAt !== current.startedAt) throw new Error('Container restart history forks or changes its prior execution');
    const epoch: Epoch = { plan }; epochs.push(epoch);
    const guards = await readContainerStartGuards(directory, { planDigest, containerId: current.containerId, epochPlanDigest: plan.digest }, limits, number), guard = guards.at(-1);
    if (await containerRecordExists(containerEpochPath(directory, number, 'INTENT'))) {
      epoch.intent = ContainerRestartIntentSchema.parse(await readContainerRecord(containerEpochPath(directory, number, 'INTENT'), limits));
      if (epoch.intent.epochPlanDigest !== plan.digest) throw new Error('Container restart intent differs from the accepted epoch');
    }
    if (guards.length && (!epoch.intent || timestampNanoseconds(guards[0]!.observedAt) < timestampNanoseconds(epoch.intent.acceptedAt))) throw new Error('Container start guard lacks its accepted epoch window');
    let observed: z.infer<typeof ContainerGuardProofSchema> | undefined;
    if (await containerRecordExists(containerEpochPath(directory, number, 'CONTINUED'))) {
      const continued = z.strictObject({ version: z.literal(1), epochPlanDigest: z.literal(plan.digest), decision: z.literal('explicit-complete-history-proof-of-no-start-effect') }).parse(await readContainerRecord(containerEpochPath(directory, number, 'CONTINUED'), limits));
      if (!epoch.intent || continued.epochPlanDigest !== epoch.intent.epochPlanDigest) throw new Error('Container continuation lacks an accepted intent');
    }
    if (await containerRecordExists(containerEpochPath(directory, number, 'OBSERVED'))) {
      const observation = z.strictObject({ version: z.literal(1), planDigest: z.literal(planDigest), containerId: z.literal(current.containerId), epochPlanDigest: z.literal(plan.digest), proof: ContainerGuardProofSchema }).parse(await readContainerRecord(containerEpochPath(directory, number, 'OBSERVED'), limits));
      if (!epoch.intent || !guard || observation.proof.guardDigest !== guard.digest || digest(observation.proof.cursor) !== digest(guard.cursor) || observation.proof.targetStarts.length !== 1 || timestampNanoseconds(observation.proof.startedAt) < timestampNanoseconds(epoch.intent.acceptedAt)) throw new Error('Container observation lacks its accepted execution window');
      assertGuardedStartProof(guard, observation.proof, observation.proof.startedAt); observed = observation.proof;
    }
    if (await containerRecordExists(containerEpochPath(directory, number, 'LAUNCHED'))) {
      if (!observed) throw new Error('Guarded restart execution is missing its immutable observation');
      epoch.launched = ContainerRestartLaunchedSchema.parse(await readContainerRecord(containerEpochPath(directory, number, 'LAUNCHED'), limits));
      const next = epoch.launched.execution;
      if (observed && observed.startedAt !== next.startedAt) throw new Error('Container launch differs from its immutable guarded observation');
      if (!epoch.intent || !guard || next.guardDigest !== guard.digest || guard.stateDigest !== plan.stoppedStateDigest || guard.previousStartedAt !== plan.previousStartedAt || guard.previousFinishedAt !== plan.previousFinishedAt || timestampNanoseconds(next.startedAt) < timestampNanoseconds(guard.observedAt) || epoch.launched.epochPlanDigest !== plan.digest || next.planDigest !== planDigest || next.containerId !== current.containerId || timestampNanoseconds(next.startedAt) <= timestampNanoseconds(current.startedAt) || timestampNanoseconds(next.startedAt) < timestampNanoseconds(epoch.intent.acceptedAt)) throw new Error('Container restart observation differs from its accepted epoch');
      current = next;
    }
    if (await containerRecordExists(containerEpochPath(directory, number, 'STOPPED'))) {
      const stopped = z.strictObject({ version: z.literal(1), planDigest: z.literal(planDigest), containerId: z.literal(current.containerId), epochPlanDigest: z.literal(plan.digest), stopped: z.literal(true), startedAt: ContainerStartTimestampSchema, execution: z.enum(['uncertain', 'observed']) }).parse(await readContainerRecord(containerEpochPath(directory, number, 'STOPPED'), limits));
      if (stopped.execution === 'observed' && (!epoch.launched || stopped.startedAt !== current.startedAt) || stopped.execution === 'uncertain' && !epoch.intent) throw new Error('Container stop record lacks its execution authority');
    }
    if (await containerRecordExists(containerEpochPath(directory, number, 'VERIFIED'))) {
      epoch.verified = ContainerRestartVerifiedSchema.parse(await readContainerRecord(containerEpochPath(directory, number, 'VERIFIED'), limits));
      const next = epoch.verified.verification;
      if (!epoch.launched || epoch.verified.epochPlanDigest !== plan.digest || next.planDigest !== planDigest || next.containerId !== current.containerId || next.startedAt !== current.startedAt || next.service !== plan.service) throw new Error('Container restart readiness differs from its execution');
      verification = next;
    } else {
      if (number !== numbers.at(-1)) throw new Error('An unfinished container restart cannot have a successor');
      return { initial, current, epochs, pending: epoch };
    }
  }
  return { initial, current, epochs, ...(verification ? { verification } : {}) };
}
