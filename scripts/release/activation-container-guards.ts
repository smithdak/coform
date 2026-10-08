import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { bounded, digest, type Limits } from './common.js';
import { readUpgradeRecord } from './upgrade-record.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/), time = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/);
export const ContainerEventCursorSchema = z.strictObject({ id: hash, action: z.string().regex(/^[a-z_-]+$/), timeNano: z.string().regex(/^\d+$/) });
export type ContainerEventCursor = z.infer<typeof ContainerEventCursorSchema>;
export const ContainerGuardProofSchema = z.strictObject({ version: z.literal(1), guardDigest: hash, cursor: ContainerEventCursorSchema, startedAt: time, targetStarts: z.array(z.string().regex(/^\d+$/)).max(1) });
export type ContainerGuardProof = z.infer<typeof ContainerGuardProofSchema>;
const guardPayload = z.strictObject({
  version: z.literal(1), sequence: z.number().int().min(1).max(64), planDigest: hash, containerId: hash, epochPlanDigest: hash.nullable(),
  previousGuardDigest: hash.nullable(), previousNoEffectProof: ContainerGuardProofSchema.nullable(),
  stateDigest: hash, createdAt: time, previousStartedAt: time, previousFinishedAt: time,
  observedAt: time, cursor: ContainerEventCursorSchema,
});
export const ContainerStartGuardSchema = guardPayload.extend({ digest: hash }).superRefine((value, context) => { const { digest: expected, ...payload } = value; if (digest(payload) !== expected || (value.sequence === 1) !== (value.previousGuardDigest === null && value.previousNoEffectProof === null) || value.sequence > 1 && (!value.previousGuardDigest || !value.previousNoEffectProof)) context.addIssue({ code: 'custom', message: 'Container start guard integrity or continuation lineage is invalid' }); });
export type ContainerStartGuard = z.infer<typeof ContainerStartGuardSchema>;
export const containerGuardRecordPattern = /^CONTAINER-(?:EPOCH-\d{4}-)?GUARD-\d{4}\.json$/;
export function guardPrefix(epoch?: number) { return epoch === undefined ? 'CONTAINER-GUARD-' : `CONTAINER-EPOCH-${String(epoch).padStart(4, '0')}-GUARD-`; }
export function guardPath(directory: string, sequence: number, epoch?: number) { return join(directory, `${guardPrefix(epoch)}${String(sequence).padStart(4, '0')}.json`); }
export function eventNanoseconds(value: string) { time.parse(value); const fraction = /\.(\d+)Z$/.exec(value)?.[1] ?? ''; return BigInt(Date.parse(value.replace(/\.\d+Z$/, 'Z'))) * 1_000_000n + BigInt(fraction.padEnd(9, '0')); }
export function eventSince(nanoseconds: string) { const value = BigInt(nanoseconds); return `${value / 1_000_000_000n}.${String(value % 1_000_000_000n).padStart(9, '0')}`; }

/** Query global retained events: a present exact cursor proves that subsequent
 * target events were not silently truncated by Docker's global bounded buffer.
 * No actor attributes or command arguments are retained in evidence. */
export async function readContainerEventInterval(execute: (args: string[]) => Promise<Buffer>, since: string, until = new Date().toISOString()) {
  const bytes = await execute(['events', '--since', since, '--until', until, '--filter', 'type=container', '--format', '{{index (split (printf "%s" .Action) ":") 0}}\t{{.Actor.ID}}\t{{.TimeNano}}']);
  const text = bytes.toString().trim();
  if (!text) return [];
  const events = text.split('\n').map(line => { const fields = line.split('\t'); if (fields.length !== 3) throw new Error('Docker event fields are malformed'); return ContainerEventCursorSchema.parse({ action: fields[0]!.split(':')[0], id: fields[1], timeNano: fields[2] }); });
  if (events.length > 256 || events.some((event, index) => index > 0 && BigInt(event.timeNano) < BigInt(events[index - 1]!.timeNano))) throw new Error('Docker retained event interval exceeds its bound or is unordered');
  return events;
}

/** A quiet daemon may retain its latest event for much longer than a minute.
 * Ask for the complete retained buffer; the same 256-event/parser and caller
 * command bounds still apply. Later proofs must retain this exact cursor. */
export async function readRetainedContainerEventCursor(execute: (args: string[]) => Promise<Buffer>) {
  const cursor = (await readContainerEventInterval(execute, '0')).at(-1);
  if (!cursor) throw new Error('Docker has no retained event cursor for a bounded start guard');
  return cursor;
}
export async function readContainerStartGuards(directory: string, expected: { planDigest: string; containerId: string; epochPlanDigest: string | null }, limits: Limits, epoch?: number) {
  bounded(limits); const prefix = guardPrefix(epoch), names = (await readdir(directory)).filter(name => name.startsWith(prefix)).sort();
  if (names.length > 64 || names.some((name, index) => name !== `${prefix}${String(index + 1).padStart(4, '0')}.json`)) throw new Error('Container start guards are unclassified, gapped or excessive');
  const guards: ContainerStartGuard[] = [];
  for (const name of names) {
    const guard = ContainerStartGuardSchema.parse(JSON.parse((await readUpgradeRecord(join(directory, name), 100_000, limits)).toString()));
    const previous = guards.at(-1);
    if (BigInt(guard.cursor.timeNano) > eventNanoseconds(guard.observedAt) || guard.sequence !== guards.length + 1 || guard.planDigest !== expected.planDigest || guard.containerId !== expected.containerId || guard.epochPlanDigest !== expected.epochPlanDigest || guard.previousGuardDigest !== (previous?.digest ?? null) || previous && (eventNanoseconds(guard.observedAt) < eventNanoseconds(previous.observedAt) || BigInt(guard.cursor.timeNano) < BigInt(previous.cursor.timeNano) || guard.previousNoEffectProof?.guardDigest !== previous.digest || digest(guard.previousNoEffectProof.cursor) !== digest(previous.cursor) || guard.previousNoEffectProof.targetStarts.length !== 0 || guard.previousNoEffectProof.startedAt !== previous.previousStartedAt || guard.stateDigest !== previous.stateDigest || guard.createdAt !== previous.createdAt || guard.previousStartedAt !== previous.previousStartedAt || guard.previousFinishedAt !== previous.previousFinishedAt)) throw new Error('Container start guard belongs to another execution or forks its continuation');
    guards.push(guard);
  }
  return guards;
}
export function proveGuardedContainerStart(guard: ContainerStartGuard, startedAt: string, events: ContainerEventCursor[], expectedStarts: 0 | 1): ContainerGuardProof {
  ContainerStartGuardSchema.parse(guard);
  if (events.length > 256 || events.some((event, index) => !ContainerEventCursorSchema.safeParse(event).success || index > 0 && BigInt(event.timeNano) < BigInt(events[index - 1]!.timeNano)) || BigInt(guard.cursor.timeNano) > eventNanoseconds(guard.observedAt)) throw new Error('Guarded lifecycle interval is malformed, unordered or outside its accepted window');
  const matches = events.flatMap((event, index) => digest(event) === digest(guard.cursor) ? [index] : []);
  if (matches.length !== 1) throw new Error('The exact pre-start event cursor is no longer retained; execution remains uncertain');
  const interval = events.slice(matches[0]! + 1), own = interval.filter(event => event.id === guard.containerId);
  const lifecycle = own.filter(event => ['create', 'start', 'die', 'restart', 'destroy', 'pause', 'unpause'].includes(event.action));
  const actions = lifecycle.map(event => event.action).join(',');
  if (expectedStarts === 0 ? actions !== '' : actions !== 'start' && actions !== 'start,die') throw new Error('Guarded execution contains missing or extra target lifecycle effects');
  const starts = lifecycle.filter(event => event.action === 'start');
  if (expectedStarts === 0 && startedAt !== guard.previousStartedAt) throw new Error('A supposed unstarted continuation changed its execution timestamp');
  if (expectedStarts === 1) {
    const started = eventNanoseconds(startedAt), observed = BigInt(starts[0]!.timeNano);
    if (startedAt === guard.previousStartedAt || started < eventNanoseconds(guard.observedAt) || observed < started || observed - started > 30_000_000_000n) throw new Error('Guarded start differs from the exact accepted observation window');
  }
  return ContainerGuardProofSchema.parse({ version: 1, guardDigest: guard.digest, cursor: guard.cursor, startedAt, targetStarts: starts.map(event => event.timeNano) });
}

/** Validate retained proof without asking Docker to reproduce an interval that
 * may legitimately have been evicted after this immutable observation. */
export function assertGuardedStartProof(guard: ContainerStartGuard, proof: ContainerGuardProof, startedAt: string) {
  ContainerGuardProofSchema.parse(proof);
  const started = eventNanoseconds(startedAt), observed = proof.targetStarts[0];
  if (proof.guardDigest !== guard.digest || digest(proof.cursor) !== digest(guard.cursor) || proof.startedAt !== startedAt || proof.targetStarts.length !== 1 || !observed || startedAt === guard.previousStartedAt || started < eventNanoseconds(guard.observedAt) || BigInt(observed) < started || BigInt(observed) - started > 30_000_000_000n) throw new Error('Published start observation differs from the exact guarded execution');
}
