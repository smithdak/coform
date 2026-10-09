import { createHash, randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { ArtifactVersionSchema, BudgetReservationSchema, BudgetSchema, ContextBundleSchema, DecisionSchema, DocumentRunSchema, EffortEntrySchema, EffortRevisionSchema, EffortValuesSchema, EffortViewSchema, EngagementReportSchema, EngineeringJobSchema, EngineeringSpecSchema, ParticipationJobSchema, WorkItemSchema, canonicalReviewPayload, sameReviewPolicy, engineeringSpecPayload, type AcceptedRequirementRecords, type Actor, type ActorRef, type ArtifactVersion, type BusinessBinding, type Channel, type Decision, type EffortEntry, type EffortRevision, type EffortView, type EngagementReport, type Evidence, type Membership, type Scope, type WorkItem } from '@coform/contracts';
import { assertRevision, assertScope, DomainError, prerequisiteAcceptance } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import { SourceIngestionError } from './github-source.js';
import { entitySnapshotReader } from './snapshot.js';

type Environment = { Variables: { actor: Actor } }; type ApiContext = Context<Environment>;
type Services = {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<T>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean): Promise<Membership>;
  channel(sql: SqlConnection, id: string, actor: ActorRef, write?: boolean): Promise<Channel>;
  authorizeWorkSnapshot(sql: SqlConnection, work: WorkItem, actor: ActorRef, write?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<void>;
  authorizeContextSources(sql: SqlConnection, id: string, scope: Scope, actor: ActorRef, trail: ReadonlySet<string>, verified: Set<string>): Promise<void>;
  recordsFor(sql: SqlConnection, scope: Scope, binding: BusinessBinding, actor: ActorRef, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<AcceptedRequirementRecords[]>;
  readArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
};
export class ReportingError extends Error { constructor(readonly status: 400 | 403 | 404 | 409 | 503, readonly code: string, message: string) { super(message); } }
const fail = (status: ReportingError['status'], code: string, message: string): never => { throw new ReportingError(status, code, message); };
const ref = ({ id, kind }: ActorRef): ActorRef => ({ id, kind });
const now = () => new Date().toISOString();
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invisible = (error: unknown) => error instanceof SourceIngestionError && [403, 404].includes(error.status) || error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH', 'ACCEPTANCE_REQUIRED', 'STALE_ACCEPTANCE', 'IMMUTABLE_VERSION'].includes(error.code) || Boolean(error && typeof error === 'object' && 'status' in error && [403, 404].includes(Number(error.status)));
const querySchema = z.strictObject({ days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)])).default(30), outcomePage: z.coerce.number().int().min(0).max(49).default(0), reworkPage: z.coerce.number().int().min(0).max(49).default(0), effortPage: z.coerce.number().int().min(0).max(49).default(0) });
const page = <T>(values: T[], number: number) => ({ page: number, pageSize: 20 as const, total: values.length, rows: values.slice(number * 20, (number + 1) * 20) });
const effortValues = ({ date, minutes, category, note }: z.infer<typeof EffortValuesSchema>) => ({ date, minutes, category, note });

export function registerReporting(app: Hono<Environment>, services: Services) {
  const { database, entity, command, parse } = services;
  async function internal(sql: SqlConnection, actor: ActorRef, scope: Scope, write = false) {
    const membership = await services.membership(sql, actor, scope, write);
    if (actor.kind !== 'human' || !['admin', 'member'].includes(membership.role)) return fail(403, 'REPORT_ACCESS_DENIED', 'Engagement reporting is available to internal human members.');
  }
  async function authorizeEffort(sql: SqlConnection, entry: EffortEntry, actor: ActorRef, write = false, verified: Set<string> = new Set()) {
    await internal(sql, actor, entry.scope, write); assertScope(entry.scope, entry.sourceWork.scope);
    await services.authorizeWorkSnapshot(sql, entry.sourceWork, actor, write, new Set(), verified);
    if (entry.sourceArtifact) {
      const artifact = await entity<ArtifactVersion>(sql, 'artifact', entry.sourceArtifact.id, actor, false, false, new Set(), verified);
      assertScope(entry.scope, artifact.scope);
      if (artifact.digest !== entry.sourceArtifact.digest) return fail(403, 'EFFORT_SOURCE_UNAVAILABLE', 'The original effort source version is unavailable.');
    }
    if (write && (entry.author.id !== actor.id || entry.author.kind !== actor.kind)) return fail(403, 'EFFORT_AUTHOR_REQUIRED', 'Only the person who recorded this effort can correct or void it.');
  }
  async function entry(sql: SqlConnection, id: string, actor: ActorRef, write = false) {
    const raw = await getEntity(sql, 'effort', id); if (!raw) return fail(404, 'EFFORT_UNAVAILABLE', 'This effort entry is unavailable.');
    const result = EffortEntrySchema.parse(raw); await authorizeEffort(sql, result, actor, write); return result;
  }
  async function version(sql: SqlConnection, entry: EffortEntry): Promise<EffortRevision> {
    const result = EffortRevisionSchema.parse(await getEntity(sql, 'effort-revision', entry.currentVersionId)); assertScope(entry.scope, result.scope);
    if (result.entryId !== entry.id || result.revision !== entry.revision) return fail(503, 'EFFORT_HISTORY_INVALID', 'The effort correction history is incomplete.');
    return result;
  }
  async function view(sql: SqlConnection, entry: EffortEntry, actor: ActorRef, current?: EffortRevision): Promise<EffortView> {
    const author = await getEntity<Actor>(sql, 'actor', entry.author.id);
    return EffortViewSchema.parse({ id: entry.id, workItemId: entry.sourceWork.id, workTitle: entry.sourceWork.title, authorId: entry.author.id, authorName: author?.name ?? 'Former member', canEdit: entry.author.id === actor.id, version: current ?? await version(sql, entry) });
  }
  function effortDate(date: string) {
    const day = Date.parse(`${date}T00:00:00.000Z`); const today = Date.parse(`${now().slice(0, 10)}T00:00:00.000Z`);
    if (day > today || day < today - 365 * 86_400_000) return fail(400, 'EFFORT_DATE_INVALID', 'Record effort on a date within the past year, including today (UTC).');
  }
  app.post('/api/work-items/:id/effort', async context => {
    const work = await entity<WorkItem>(database, 'work', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, EffortValuesSchema.extend({ expectedWorkRevision: z.number().int().positive() }), 10_000); effortDate(input.date);
    return context.json(await command(context, work.scope, input, async (sql, actor) => {
      await internal(sql, actor, work.scope, true); const current = WorkItemSchema.parse(await entity(sql, 'work', work.id, actor, true, true)); assertRevision(current.revision, input.expectedWorkRevision);
      const sourceArtifact = current.artifactVersionId ? await entity<ArtifactVersion>(sql, 'artifact', current.artifactVersionId, actor) : undefined;
      const id = randomUUID(); const versionId = randomUUID(); const createdAt = now();
      const record = EffortEntrySchema.parse({ id, scope: current.scope, revision: 1, currentVersionId: versionId, author: ref(actor), sourceWork: current, ...(sourceArtifact ? { sourceArtifact: { id: sourceArtifact.id, digest: sourceArtifact.digest } } : {}), createdAt });
      await authorizeEffort(sql, record, actor, true);
      const revision = EffortRevisionSchema.parse({ ...effortValues(input), id: versionId, entryId: id, scope: current.scope, revision: 1, status: 'recorded', createdAt });
      await putEntity(sql, 'effort', record, true); await putEntity(sql, 'effort-revision', revision, true);
      await appendEvent(sql, { type: 'effort.recorded', scope: current.scope, aggregateId: id, payload: { entryId: id } });
      return { entry: await view(sql, record, actor, revision) };
    }, async sql => { await internal(sql, context.get('actor'), work.scope, true); await entity(sql, 'work', work.id, context.get('actor'), true); }), 201);
  });
  app.post('/api/effort/:id/revisions', async context => {
    const original = await entry(database, context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, EffortValuesSchema.extend({ expectedRevision: z.number().int().positive(), status: z.enum(['recorded', 'voided']), changeReason: z.string().trim().min(1).max(500) }), 10_000);
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      const current = await entry(sql, original.id, actor, true); assertRevision(current.revision, input.expectedRevision);
      if (current.revision >= 100) return fail(409, 'EFFORT_HISTORY_LIMIT', 'This entry reached its correction limit. Keep its history and record a separate entry.');
      const previous = await version(sql, current);
      if (previous.status === 'voided') return fail(409, 'EFFORT_VOIDED', 'This entry was voided. Its history remains available; record a separate entry for new effort.');
      // Aging does not remove the author's ability to correct or void an existing date.
      if (input.date !== previous.date) effortDate(input.date);
      const revision = EffortRevisionSchema.parse({ ...effortValues(input), id: randomUUID(), entryId: current.id, scope: current.scope, revision: current.revision + 1, previousVersionId: previous.id, status: input.status, changeReason: input.changeReason, createdAt: now() });
      const changed = EffortEntrySchema.parse({ ...current, revision: revision.revision, currentVersionId: revision.id });
      await putEntity(sql, 'effort-revision', revision, true); await putEntity(sql, 'effort', changed);
      await appendEvent(sql, { type: 'effort.revised', scope: current.scope, aggregateId: current.id, payload: { entryId: current.id } });
      return { entry: await view(sql, changed, actor, revision) };
    }, async sql => { await entry(sql, original.id, context.get('actor'), true); }), 201);
  });
  app.get('/api/effort/:id', context => database.transaction(async connection => {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); const sql = entitySnapshotReader(connection); const actor = context.get('actor');
    const current = await entry(sql, context.req.param('id'), actor); const versions: EffortRevision[] = []; let id: string | undefined = current.currentVersionId;
    while (id && versions.length < 100) {
      const revision = EffortRevisionSchema.parse(await getEntity(sql, 'effort-revision', id)); assertScope(current.scope, revision.scope);
      if (revision.entryId !== current.id || revision.revision !== current.revision - versions.length) return fail(503, 'EFFORT_HISTORY_INVALID', 'The effort correction history is incomplete.');
      versions.push(revision); id = revision.previousVersionId;
    }
    if (id || versions.at(-1)?.revision !== 1) return fail(503, 'EFFORT_HISTORY_INVALID', 'The effort correction history is incomplete.');
    return context.json({ entry: await view(sql, current, actor, versions[0]), versions });
  }));
  app.get('/api/engagements/:id/report', context => database.transaction(async connection => {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); const sql = entitySnapshotReader(connection); const actor = context.get('actor');
    const engagement = await entity<{ scope: Scope }>(sql, 'engagement', context.req.param('id'), actor); await internal(sql, actor, engagement.scope);
    const options = querySchema.parse(context.req.query()); const generatedAt = now(); const since = new Date(Date.parse(generatedAt) - options.days * 86_400_000).toISOString(); const scope = engagement.scope;
    const deadline = Date.now() + 10_000; const verified = new Set<string>(); let bytes = 0; let examined = 0;
    function bounded() { if (++examined > 3000 || Date.now() >= deadline) return fail(503, 'REPORT_LIMIT', 'This report exceeds its supported inspection limit. Choose a shorter period or ask your operator to review engagement size.'); }
    async function records(kind: string, timestamp?: string): Promise<unknown[]> {
      const predicate = timestamp ? ` AND body->>'${timestamp}' >= $3 AND body->>'${timestamp}' <= $4` : '';
      const parameters = [scope.engagementId, kind, ...(timestamp ? [since, generatedAt] : [])];
      const totals = await sql.query<{ count: number; bytes: string }>(`SELECT count(*)::int AS count,COALESCE(sum(octet_length(body::text)),0)::text AS bytes FROM entities WHERE engagement_id=$1 AND kind=$2${predicate}`, parameters);
      bytes += Number(totals[0]?.bytes ?? 0); if ((totals[0]?.count ?? 0) > 1000 || bytes > 20_000_000) return fail(503, 'REPORT_LIMIT', 'This report exceeds its supported record limit. Choose a shorter period or ask your operator to review engagement size.');
      const result = await sql.query<{ body: unknown }>(`SELECT body FROM entities WHERE engagement_id=$1 AND kind=$2${predicate} ORDER BY created_at,id LIMIT 1000`, parameters); return result.map(row => row.body);
    }
    const read = <T extends { scope: Scope }>(kind: string, id: string) => entity<T>(sql, kind, id, actor, false, false, new Set(), verified);
    const outcomes: EngagementReport['outcomes']['rows'] = []; const rework: EngagementReport['rework']['rows'] = []; let currentReworkTasks = 0;
    for (const raw of await records('work')) {
      bounded(); const work = WorkItemSchema.parse(raw);
      try {
        await read('work', work.id); if (work.status === 'rework') currentReworkTasks++;
        if (work.status !== 'completed' || work.customerAcceptance !== 'accepted' || !work.artifactVersionId || !work.businessBinding) continue;
        const decisions = await sql.query<{ body: unknown }>("SELECT body FROM entities WHERE kind='decision' AND engagement_id=$1 AND body->>'workItemId'=$2 AND body->>'outcome'='accepted' AND body->>'workRevision'=$3 LIMIT 2", [scope.engagementId, work.id, String(work.revision - 1)]);
        if (decisions.length !== 1) continue;
        const decision = DecisionSchema.parse(decisions[0]!.body); if (decision.createdAt < since || decision.createdAt > generatedAt) continue;
        await read('decision', decision.id); const artifact = await services.readArtifact(ArtifactVersionSchema.parse(await read('artifact', work.artifactVersionId)));
        const evidence: Evidence[] = []; for (const id of decision.evidenceIds) evidence.push(await read<Evidence>('evidence', id));
        const requirements = await services.recordsFor(sql, work.scope, work.businessBinding, actor, new Set(), verified);
        await prerequisiteAcceptance({ work, artifact, decision, evidence, requirements });
        outcomes.push({ workItemId: work.id, workTitle: work.title, artifactVersionId: artifact.id, artifactDigest: artifact.digest, decisionId: decision.id, acceptedAt: decision.createdAt, decidedBy: decision.actor.id, decisionActor: decision.actor, ...(decision.reviewPolicy ? { reviewPolicy: decision.reviewPolicy } : {}), evidenceIds: decision.evidenceIds, requirementVersions: decision.requirementVersions });
      } catch (error) { if (!invisible(error) && !(error instanceof DomainError)) throw error; }
    }
    // Rejection events retain the exact work/source snapshot that the mutable current work cannot replace.
    const rejectionEvents = await sql.query<{ body: { payload: unknown } }>("SELECT body FROM outbox WHERE engagement_id=$1 AND event_type='work.decision' AND created_at >= $2 AND created_at <= $3 AND body->'payload'->'decision'->>'outcome'='rejected' ORDER BY sequence LIMIT 1001", [scope.engagementId, since, generatedAt]);
    if (rejectionEvents.length > 1000) return fail(503, 'REPORT_LIMIT', 'Choose a shorter report period to inspect retained rework history.');
    for (const event of rejectionEvents) {
      bounded(); const payload = z.object({ workItem: WorkItemSchema, decision: DecisionSchema }).parse(event.body.payload); const { decision, workItem: work } = payload;
      try {
        await services.authorizeWorkSnapshot(sql, work, actor, false, new Set(), verified);
        const retained = DecisionSchema.parse(await read('decision', decision.id));
        if (canonicalReviewPayload(retained) !== canonicalReviewPayload(decision)) return fail(503, 'REPORT_DECISION_INVALID', 'The retained rework event differs from its immutable decision.');
        if (!work.artifactVersionId) continue;
        const artifact = await read<ArtifactVersion>('artifact', work.artifactVersionId);
        if (artifact.digest !== decision.artifactDigest || work.id !== decision.workItemId || decision.workRevision !== work.revision - 1 || !sameReviewPolicy(work.reviewPolicy, decision.reviewPolicy) || (decision.artifactVersionId && decision.artifactVersionId !== artifact.id) || !['human', 'agent'].includes(decision.actor.kind)) continue;
        rework.push({ workItemId: work.id, workTitle: work.title, decisionId: decision.id, artifactVersionId: artifact.id, artifactDigest: artifact.digest, rejectedAt: decision.createdAt, decisionActor: decision.actor, ...(decision.reviewPolicy ? { reviewPolicy: decision.reviewPolicy } : {}) });
      } catch (error) { if (!invisible(error)) throw error; }
    }
    const budget = (await listEntities(sql, 'execution-budget', scope.engagementId))[0]; const parsedBudget = budget ? BudgetSchema.parse(budget) : undefined;
    const provider: EngagementReport['provider'] = { attempts: 0, subscriptionAttempts: 0, inputTokens: null, outputTokens: null, inputReportedAttempts: 0, outputReportedAttempts: 0, currency: parsedBudget?.currency ?? null, observedMinor: null, reportedChargeAttempts: 0, unknownChargeAttempts: 0, pendingChargeAttempts: 0, historicalUsage: parsedBudget?.historicalUsage ?? 'unavailable' };
    for (const raw of await records('budget-reservation', 'dispatchedAt')) {
      bounded(); const reservation = BudgetReservationSchema.parse(raw);
      if (!['document', 'engineering', 'participation'].includes(reservation.executionKind) || reservation.moneyStatus === 'not-applicable' && !reservation.subscription) continue;
      try {
        let usage: { inputTokens?: number | undefined; outputTokens?: number | undefined } | undefined;
        if (reservation.executionKind === 'document') {
          const run = DocumentRunSchema.parse(await read('run', reservation.executionId));
          if (JSON.stringify(run.subscription) !== JSON.stringify(reservation.subscription) || run.budgetReservationId !== reservation.id || run.attemptId !== reservation.attemptId || !run.contextBundleId) continue;
          const bundle = ContextBundleSchema.parse(await getEntity(sql, 'context-bundle', run.contextBundleId)); assertScope(scope, bundle.scope);
          if (bundle.digest !== run.contextBundleDigest || bundle.runId !== run.id || bundle.workItemId !== run.workItemId || bundle.workRevision !== run.workRevision || bundle.actor.id !== run.actor.id || bundle.actor.kind !== run.actor.kind) return fail(503, 'REPORT_CONTEXT_INVALID', 'The recorded document context is unavailable.');
          await services.authorizeContextSources(sql, bundle.id, scope, actor, new Set(), verified); usage = run.usage;
        } else if (reservation.executionKind === 'engineering') {
          const job = EngineeringJobSchema.parse(await read('engineering-job', reservation.executionId));
          if (JSON.stringify(job.subscription) !== JSON.stringify(reservation.subscription) || job.budgetReservationId !== reservation.id || job.attemptId !== reservation.attemptId || job.mode !== 'provider') continue;
          const spec = EngineeringSpecSchema.parse(await getEntity(sql, 'engineering-spec', job.specId)); assertScope(scope, spec.scope);
          if (createHash('sha256').update(engineeringSpecPayload(spec)).digest('hex') !== spec.digest || spec.work.id !== job.workItemId) return fail(503, 'REPORT_CONTEXT_INVALID', 'The recorded engineering context is unavailable.');
          const bundle = ContextBundleSchema.parse(await getEntity(sql, 'context-bundle', spec.contextBundleId)); assertScope(scope, bundle.scope);
          if (bundle.digest !== spec.contextBundleDigest || bundle.runId !== job.id || bundle.workItemId !== job.workItemId || bundle.workRevision !== job.workRevision || bundle.actor.id !== spec.work.assignee.id || bundle.actor.kind !== spec.work.assignee.kind) return fail(503, 'REPORT_CONTEXT_INVALID', 'The recorded engineering context is unavailable.');
          await services.authorizeContextSources(sql, bundle.id, scope, actor, new Set(), verified); usage = job.providerUsage;
        } else {
          const job = ParticipationJobSchema.parse(await getEntity(sql, 'participation-job', reservation.executionId)); assertScope(scope, job.scope);
          if (JSON.stringify(job.subscription) !== JSON.stringify(reservation.subscription) || job.budgetReservationId !== reservation.id || job.attemptId !== reservation.attemptId || digest(job.context) !== job.contextDigest) continue;
          await services.channel(sql, job.channelId, actor); await read('message', job.source.messageId);
          for (const message of job.context.messages) await read('message', message.id);
          if (job.source.kind === 'assignment') {
            const work = await read<WorkItem>('work', job.source.workItemId);
            // Assignment contexts lack a complete immutable work-source graph; do not infer historical access after it changes.
            if (work.revision !== job.source.workRevision) continue;
          }
          usage = job.usage;
        }
        const account = BudgetSchema.parse(await getEntity(sql, 'execution-budget', reservation.budgetId)); assertScope(scope, account.scope);
        if (provider.currency !== account.currency) return fail(503, 'REPORT_CURRENCY_INVALID', 'The visible execution accounts use different currencies.');
        provider.attempts++;
        if (usage?.inputTokens !== undefined) { provider.inputTokens = (provider.inputTokens ?? 0) + usage.inputTokens; provider.inputReportedAttempts++; }
        if (usage?.outputTokens !== undefined) { provider.outputTokens = (provider.outputTokens ?? 0) + usage.outputTokens; provider.outputReportedAttempts++; }
        if (reservation.subscription) provider.subscriptionAttempts++;
        else if (reservation.moneyStatus === 'reported') { provider.observedMinor = (provider.observedMinor ?? 0) + reservation.observedMinor!; provider.reportedChargeAttempts++; }
        else if (reservation.moneyStatus === 'unknown') provider.unknownChargeAttempts++; else provider.pendingChargeAttempts++;
      } catch (error) { if (!invisible(error)) throw error; }
    }
    const efforts: EffortView[] = []; let recordedMinutes: number | null = null; let recordedEntries = 0; let voidedEntries = 0;
    for (const raw of await records('effort')) {
      bounded(); const record = EffortEntrySchema.parse(raw);
      try {
        await authorizeEffort(sql, record, actor, false, verified); const current = await version(sql, record);
        if (current.date < since.slice(0, 10) || current.date > generatedAt.slice(0, 10)) continue;
        efforts.push(await view(sql, record, actor, current));
        if (current.status === 'recorded') { recordedMinutes = (recordedMinutes ?? 0) + current.minutes; recordedEntries++; } else voidedEntries++;
      } catch (error) { if (!invisible(error)) throw error; }
    }
    outcomes.sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt) || a.decisionId.localeCompare(b.decisionId)); rework.sort((a, b) => b.rejectedAt.localeCompare(a.rejectedAt) || a.decisionId.localeCompare(b.decisionId)); efforts.sort((a, b) => b.version.date.localeCompare(a.version.date) || b.version.createdAt.localeCompare(a.version.createdAt) || a.id.localeCompare(b.id));
    bounded();
    return context.json(EngagementReportSchema.parse({ schemaVersion: 1, scope, generatedAt, window: { days: options.days, since, until: generatedAt }, coverage: 'currently-authorized-shared-records', provider, outcomes: page(outcomes, options.outcomePage), rework: page(rework, options.reworkPage), currentReworkTasks, effort: { ...page(efforts, options.effortPage), recordedMinutes, recordedEntries, voidedEntries, measurement: 'explicit-self-report' } }));
  }));
  return { authorizeEffort, async authorizeRevision(sql: SqlConnection, record: EffortRevision, actor: ActorRef) { const parent = await entry(sql, record.entryId, actor); assertScope(parent.scope, record.scope); } };
}
