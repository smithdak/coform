import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { WorkItemSchema } from './work.js';
import { ReviewPolicySchema } from './review-refs.js';

export const EffortCategorySchema = z.enum(['coordination', 'review', 'implementation', 'recovery']);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)) && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value, 'Use a valid calendar date');
export const EffortValuesSchema = z.strictObject({ date, minutes: z.number().int().min(1).max(480), category: EffortCategorySchema, note: z.string().trim().max(500) });
export const EffortEntrySchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, revision: RevisionSchema, currentVersionId: IdSchema,
  author: ActorRefSchema.refine(actor => actor.kind === 'human'), sourceWork: WorkItemSchema,
  sourceArtifact: z.strictObject({ id: IdSchema, digest: DigestSchema }).optional(), createdAt: TimestampSchema,
});
export type EffortEntry = z.infer<typeof EffortEntrySchema>;
export const EffortRevisionSchema = EffortValuesSchema.extend({
  id: IdSchema, scope: ScopeSchema, entryId: IdSchema, revision: RevisionSchema, previousVersionId: IdSchema.optional(),
  status: z.enum(['recorded', 'voided']), changeReason: z.string().trim().min(1).max(500).optional(), createdAt: TimestampSchema,
}).refine(value => value.revision === 1 ? !value.previousVersionId && !value.changeReason && value.status === 'recorded' : Boolean(value.previousVersionId && value.changeReason), 'Corrections retain their preceding version and reason');
export type EffortRevision = z.infer<typeof EffortRevisionSchema>;
export const EffortViewSchema = z.strictObject({ id: IdSchema, workItemId: IdSchema, workTitle: z.string(), authorId: IdSchema, authorName: z.string(), canEdit: z.boolean(), version: EffortRevisionSchema });
export type EffortView = z.infer<typeof EffortViewSchema>;
const page = <T extends z.ZodType>(row: T) => z.strictObject({ page: z.number().int().nonnegative(), pageSize: z.literal(20), total: z.number().int().nonnegative(), rows: z.array(row).max(20) });
const decisionProvenance = { decisionActor: ActorRefSchema.refine(actor => actor.kind === 'human' || actor.kind === 'agent'), reviewPolicy: ReviewPolicySchema.optional() };
export const ReportOutcomeSchema = z.strictObject({ ...decisionProvenance, workItemId: IdSchema, workTitle: z.string(), artifactVersionId: IdSchema, artifactDigest: DigestSchema, decisionId: IdSchema, acceptedAt: TimestampSchema, decidedBy: IdSchema, evidenceIds: z.array(IdSchema), requirementVersions: z.array(IdSchema) });
export const ReportReworkSchema = z.strictObject({ ...decisionProvenance, workItemId: IdSchema, workTitle: z.string(), decisionId: IdSchema, artifactVersionId: IdSchema, artifactDigest: DigestSchema, rejectedAt: TimestampSchema });
export const EngagementReportSchema = z.strictObject({
  schemaVersion: z.literal(1), scope: ScopeSchema, generatedAt: TimestampSchema,
  window: z.strictObject({ days: z.number().int().positive(), since: TimestampSchema, until: TimestampSchema }),
  coverage: z.literal('currently-authorized-shared-records'),
  provider: z.strictObject({
    attempts: z.number().int().nonnegative(), subscriptionAttempts: z.number().int().nonnegative().default(0), inputTokens: z.number().int().nonnegative().nullable(), outputTokens: z.number().int().nonnegative().nullable(), inputReportedAttempts: z.number().int().nonnegative(), outputReportedAttempts: z.number().int().nonnegative(),
    currency: z.string().regex(/^[A-Z]{3}$/).nullable(), observedMinor: z.number().int().nonnegative().nullable(), reportedChargeAttempts: z.number().int().nonnegative(), unknownChargeAttempts: z.number().int().nonnegative(), pendingChargeAttempts: z.number().int().nonnegative(), historicalUsage: z.enum(['none', 'unmetered', 'unavailable']),
  }).refine(value => value.inputReportedAttempts <= value.attempts && value.outputReportedAttempts <= value.attempts
    && (value.inputTokens === null) === (value.inputReportedAttempts === 0) && (value.outputTokens === null) === (value.outputReportedAttempts === 0)
    && value.reportedChargeAttempts + value.unknownChargeAttempts + value.pendingChargeAttempts + value.subscriptionAttempts === value.attempts
    && (value.observedMinor === null) === (value.reportedChargeAttempts === 0) && (value.observedMinor === null || value.currency !== null), 'Usage totals must preserve their reported coverage'),
  outcomes: page(ReportOutcomeSchema), rework: page(ReportReworkSchema), currentReworkTasks: z.number().int().nonnegative(),
  effort: page(EffortViewSchema).extend({ recordedMinutes: z.number().int().nonnegative().nullable(), recordedEntries: z.number().int().nonnegative(), voidedEntries: z.number().int().nonnegative(), measurement: z.literal('explicit-self-report') }).refine(value => value.recordedEntries + value.voidedEntries === value.total && (value.recordedMinutes === null) === (value.recordedEntries === 0), 'Effort totals must distinguish unrecorded time from explicit reports'),
});
export type EngagementReport = z.infer<typeof EngagementReportSchema>;
