import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HarnessProviderSchema, HarnessSessionSchema, HarnessWorkUpdateSchema, ScopeSchema, WorkItemSchema, type ActorRef, type HarnessProvider, type HarnessSession, type HarnessWorkProgress, type Scope, type WorkItem } from '@coform/contracts';
import { assertScope } from '@coform/domain';
import { appendEvent, getEntity, putEntity, type SqlConnection } from '@coform/persistence';

const id = z.string().min(1).max(128);
export class HarnessApiError extends Error {
  constructor(readonly status: 403 | 404 | 409 | 413 | 503, readonly code: string, message: string) { super(message); }
}
const denied = () => new HarnessApiError(403, 'HARNESS_WORK_ACCESS_DENIED', 'This task link is outside the current session owner or authorized task sources.');
const conflict = (message: string) => new HarnessApiError(409, 'HARNESS_WORK_CONFLICT', message);

export const StoredHarnessWorkLinkSchema = z.strictObject({
  id, sessionId: id, ownerId: id, scope: ScopeSchema, workItemId: id.nullable(), shareResults: z.boolean(), revision: z.number().int().positive(), sourceWork: WorkItemSchema.optional(),
}).refine(value => value.id === value.sessionId && (value.workItemId === null ? !value.shareResults && value.sourceWork === undefined : value.sourceWork?.id === value.workItemId));
export type StoredHarnessWorkLink = z.infer<typeof StoredHarnessWorkLinkSchema>;
export const StoredHarnessWorkUpdateSchema = HarnessWorkUpdateSchema.extend({
  sourceWork: WorkItemSchema, attemptId: id, turnId: id.optional(), sessionId: id, linkRevision: z.number().int().positive(), deadlineAt: z.iso.datetime(), reportDigest: z.string().optional(),
});
type Attempt = { attemptId: string; sessionId: string; ownerId: string; scope: Scope; deadlineAt: string; createdAt: string; provider?: HarnessProvider | undefined; workLink?: StoredHarnessWorkLink | undefined };
type Services = {
  entity: <T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean) => Promise<T>;
  authorizeWorkSnapshot: (sql: SqlConnection, sourceWork: WorkItem, actor: ActorRef, write: boolean) => Promise<void>;
};
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const updateId = (attemptId: string) => digest(`native-work:${attemptId}`);

export function createHarnessWork(services: Services) {
  async function load(sql: SqlConnection, session: Pick<HarnessSession, 'id' | 'ownerId' | 'scope'>): Promise<StoredHarnessWorkLink | undefined> {
    const raw = await getEntity(sql, 'harness-work-link', session.id);
    if (!raw) return undefined;
    const link = StoredHarnessWorkLinkSchema.parse(raw);
    assertScope(session.scope, link.scope);
    if (link.sessionId !== session.id || link.ownerId !== session.ownerId) throw denied();
    return link;
  }
  async function authorize(sql: SqlConnection, link: StoredHarnessWorkLink, actor: ActorRef) {
    if (actor.kind !== 'human' || actor.id !== link.ownerId || !link.workItemId || !link.sourceWork) throw denied();
    const current = await services.entity<WorkItem>(sql, 'work', link.workItemId, actor, true);
    assertScope(link.scope, current.scope); assertScope(link.scope, link.sourceWork.scope);
    await services.authorizeWorkSnapshot(sql, link.sourceWork, actor, true);
  }
  async function current(sql: SqlConnection, attempt: Attempt): Promise<StoredHarnessWorkLink> {
    const captured = attempt.workLink;
    if (!captured?.workItemId || captured.sessionId !== attempt.sessionId || captured.ownerId !== attempt.ownerId) throw denied();
    assertScope(attempt.scope, captured.scope);
    const latest = await load(sql, { id: attempt.sessionId, ownerId: attempt.ownerId, scope: attempt.scope });
    if (!latest || JSON.stringify(latest) !== JSON.stringify(captured)) throw conflict('The session task link changed. An earlier attempt cannot publish through a replacement link.');
    await authorize(sql, captured, { id: attempt.ownerId, kind: 'human' });
    return captured;
  }
  async function source(sql: SqlConnection, scope: Scope, ownerId: string, workItemId: string, expectedWorkRevision: number | undefined) {
    if (expectedWorkRevision === undefined) throw conflict('Review the exact task revision before linking this session.');
    const actor = { id: ownerId, kind: 'human' as const };
    const work = WorkItemSchema.parse(await services.entity<WorkItem>(sql, 'work', workItemId, actor, true));
    assertScope(scope, work.scope);
    if (work.revision !== expectedWorkRevision) throw conflict('The task changed. Review its current revision before linking this session.');
    await services.authorizeWorkSnapshot(sql, work, actor, true);
    return work;
  }
  async function save(sql: SqlConnection, session: HarnessSession, input: { workItemId: string | null; expectedWorkRevision?: number | undefined; shareResults: boolean; expectedLinkRevision: number }): Promise<StoredHarnessWorkLink> {
    const previous = await load(sql, session);
    if ((previous?.revision ?? 0) !== input.expectedLinkRevision) throw conflict('The task link changed. Review the current sharing choice before saving.');
    if (input.workItemId === null && (input.shareResults || input.expectedWorkRevision !== undefined)) throw conflict('An unlinked session cannot share results or select a task revision.');
    const sourceWork = input.workItemId ? await source(sql, session.scope, session.ownerId, input.workItemId, input.expectedWorkRevision) : undefined;
    const link = StoredHarnessWorkLinkSchema.parse({ id: session.id, sessionId: session.id, ownerId: session.ownerId, scope: session.scope, workItemId: input.workItemId, shareResults: input.shareResults, revision: (previous?.revision ?? 0) + 1, ...(sourceWork ? { sourceWork } : {}) });
    await putEntity(sql, 'harness-work-link', link);
    return link;
  }
  async function enrich(sql: SqlConnection, session: HarnessSession): Promise<HarnessSession> {
    // The bridge cannot supply API-owned task sharing metadata.
    const { workLink: _bridgeLink, ...privateSession } = session;
    const link = await load(sql, session);
    return HarnessSessionSchema.parse({ ...privateSession, ...(link ? { workLink: { workItemId: link.workItemId, shareResults: link.shareResults, revision: link.revision } } : {}) });
  }
  async function start(sql: SqlConnection, attempt: Attempt) {
    if (!attempt.workLink?.workItemId) return;
    const link = await current(sql, attempt);
    const provider = HarnessProviderSchema.parse(attempt.provider);
    const update = StoredHarnessWorkUpdateSchema.parse({ id: updateId(attempt.attemptId), scope: attempt.scope, workItemId: link.workItemId, actor: { id: attempt.ownerId, kind: 'human' }, provider, phase: 'starting', sequence: 0, createdAt: attempt.createdAt, updatedAt: attempt.createdAt, sourceWork: link.sourceWork, attemptId: attempt.attemptId, sessionId: attempt.sessionId, linkRevision: link.revision, deadlineAt: attempt.deadlineAt });
    await putEntity(sql, 'harness-work-update', update, true);
    await appendEvent(sql, { type: 'work.native-progress', scope: attempt.scope, aggregateId: update.workItemId, payload: { updateId: update.id, workItemId: update.workItemId } });
  }
  async function progress(sql: SqlConnection, attempt: Attempt, report: HarnessWorkProgress, stoppedAt?: string) {
    const link = await current(sql, attempt);
    if (report.attemptId !== attempt.attemptId || report.sessionId !== attempt.sessionId || report.deadlineAt !== attempt.deadlineAt) throw conflict('The report does not match this original attempt, session and deadline.');
    if (report.result && report.resultUnavailable) throw conflict('A result cannot be both available and unavailable.');
    if ((report.result || report.resultUnavailable) && (report.phase !== 'completed' || !link.shareResults)) throw conflict('Only an explicitly shared completed result may include final response content.');
    if (report.phase === 'completed' && link.shareResults && !report.result && !report.resultUnavailable) throw conflict('A completed shared response must include its final text or an explicit unavailable outcome.');
    if (report.result && new Set(report.result.sourceEventIds).size !== report.result.sourceEventIds.length) throw conflict('Final response event identities must be distinct.');
    const raw = await getEntity(sql, 'harness-work-update', updateId(attempt.attemptId));
    if (!raw) throw denied();
    const previous = StoredHarnessWorkUpdateSchema.parse(raw);
    assertScope(previous.scope, attempt.scope);
    if (previous.attemptId !== attempt.attemptId || previous.sessionId !== attempt.sessionId || previous.deadlineAt !== attempt.deadlineAt || previous.workItemId !== link.workItemId || previous.linkRevision !== link.revision || JSON.stringify(previous.sourceWork) !== JSON.stringify(link.sourceWork) || (previous.turnId && previous.turnId !== report.turnId)) throw denied();
    const reportDigest = digest(JSON.stringify(report));
    if (report.sequence === previous.sequence && reportDigest === previous.reportDigest) return { recorded: true, updateId: previous.id };
    if (report.sequence <= previous.sequence) throw conflict('A newer progress report is already recorded for this attempt.');
    if (['completed', 'failed', 'interrupted'].includes(previous.phase)) throw conflict('The recorded terminal outcome and shared result are immutable.');
    if (['completed', 'failed', 'interrupted'].includes(report.phase) && !stoppedAt) throw conflict('A terminal outcome requires the matching confirmed stop receipt.');
    if (report.phase === 'completed' && stoppedAt && Date.parse(stoppedAt) > Date.parse(attempt.deadlineAt)) throw conflict('A completed shared result must stop within the original admitted deadline.');
    const now = new Date().toISOString();
    const update = StoredHarnessWorkUpdateSchema.parse({ ...previous, turnId: report.turnId, phase: report.phase, sequence: report.sequence, updatedAt: now, reportDigest,
      ...(report.result ? { result: { body: report.result.body, mediaType: 'text/markdown', digest: digest(report.result.body), sourceEventIds: report.result.sourceEventIds, completedAt: stoppedAt } } : {}),
      ...(report.resultUnavailable ? { resultUnavailable: report.resultUnavailable } : {}),
    });
    await putEntity(sql, 'harness-work-update', update);
    await appendEvent(sql, { type: 'work.native-progress', scope: attempt.scope, aggregateId: update.workItemId, payload: { updateId: update.id, workItemId: update.workItemId } });
    return { recorded: true, updateId: update.id };
  }
  return { load, authorize, current, source, save, enrich, start, progress };
}
