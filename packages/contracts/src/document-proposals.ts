import { z } from 'zod';
import { PrerequisiteAcceptanceBindingRefSchema } from './planning-refs.js';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { ConversationOriginSchema } from './collaboration.js';
import { BusinessBindingSchema } from './requirements.js';
import { MAX_APPLIED_DOCUMENT_PROPOSALS } from './artifacts.js';

export const ANCHOR_PROFILE = 'yjs-span-v1' as const;
export const MAX_ANCHOR_UNITS = 2_048;
export const MAX_ANCHOR_BYTES = 8_192;
export const MAX_ANCHOR_TEXT_UNITS = 16_384;
export const MAX_ANCHOR_DEPTH = 64;
const utf8 = new TextEncoder();
export const isProposalScalarText = (value: string): boolean => !value.includes('\0') && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
const hexDigest = z.string().regex(/^[a-f0-9]{64}$/);
const reason = z.string().min(1).max(20_000).refine((value) => value.trim().length > 0 && isProposalScalarText(value), 'A nonempty UTF-8 reason is required.');
const human = ActorRefSchema.extend({ kind: z.literal('human') });

export const AnchorItemIdSchema = z.strictObject({
  client: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  clock: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export type AnchorItemId = z.infer<typeof AnchorItemIdSchema>;
export const AnchorStartPositionSchema = z.strictObject({ type: AnchorItemIdSchema, item: AnchorItemIdSchema, assoc: z.literal(0) });
export const AnchorEndPositionSchema = z.strictObject({ type: AnchorItemIdSchema, item: AnchorItemIdSchema, assoc: z.literal(-1) });
export const DocumentProposalReplacementSchema = z.string().max(MAX_ANCHOR_UNITS)
  .refine(isProposalScalarText, 'Only complete Unicode scalars without NUL are supported.')
  .refine((value) => utf8.encode(value).byteLength <= MAX_ANCHOR_BYTES, 'The text exceeds the UTF-8 byte limit.');

/** Selection DTO only; the authorized server captures all trusted provenance. */
export const AnchorRequestSchema = z.strictObject({
  profile: z.literal(ANCHOR_PROFILE), start: AnchorStartPositionSchema, end: AnchorEndPositionSchema,
  expectedText: DocumentProposalReplacementSchema.refine((value) => value.length > 0, 'Select a nonempty text span.'),
});
export type AnchorRequest = z.infer<typeof AnchorRequestSchema>;

const attributeValue = z.union([z.string().max(MAX_ANCHOR_BYTES), z.number().finite(), z.boolean(), z.null()]);
const attributes = z.record(z.string().min(1).max(100), attributeValue)
  .refine((value) => Object.keys(value).length <= 16 && utf8.encode(JSON.stringify(value)).byteLength <= MAX_ANCHOR_BYTES, 'The attribute set exceeds this profile.');
const emptyMark = z.strictObject({});
const linkMark = z.strictObject({
  href: z.string().min(1).max(MAX_ANCHOR_BYTES).regex(/^(https?:|mailto:|tel:|\/|#)/i),
  target: z.string().max(240).nullable().optional(), rel: z.string().max(1_024).nullable().optional(),
  class: z.string().max(1_024).nullable().optional(), title: z.string().max(1_024).nullable().optional(),
});
const markName = /^(bold|italic|strike|underline|code|link)(?:--[A-Za-z0-9+/=]{8})?$/;
export const AnchorMarksSchema = z.record(z.string().min(1).max(64), attributes).superRefine((value, ctx) => {
  const seen = new Set<string>();
  for (const [key, attrs] of Object.entries(value)) {
    const name = markName.exec(key)?.[1];
    if (!name || seen.has(name) || !(name === 'link' ? linkMark : emptyMark).safeParse(attrs).success) {
      ctx.addIssue({ code: 'custom', message: 'Only one supported mark of each kind is allowed.', path: [key] });
    }
    if (name) seen.add(name);
  }
});
export type AnchorMarks = z.infer<typeof AnchorMarksSchema>;
export const AnchorAncestorSchema = z.strictObject({
  id: AnchorItemIdSchema,
  nodeName: z.enum(['paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'listItem', 'codeBlock']), attributes,
});
export const AnchorRecordSchema = AnchorRequestSchema.extend({
  textType: AnchorItemIdSchema, textDigest: hexDigest, identityDigest: hexDigest,
  marks: AnchorMarksSchema, ancestors: z.array(AnchorAncestorSchema).min(1).max(MAX_ANCHOR_DEPTH),
});
export type AnchorRecord = z.infer<typeof AnchorRecordSchema>;

const uniqueAudience = z.array(IdSchema).min(1).max(10_000).refine((ids) => new Set(ids).size === ids.length, 'Audience identities must be unique.');
const inputArtifacts = z.array(z.strictObject({ id: IdSchema, digest: DigestSchema })).max(12)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Retained artifact identities must be unique.');

/** Captured from authorized records; missing audience means engagement-dynamic access. */
export const DocumentProposalExecutionBindingSchema = z.strictObject({
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  runId: IdSchema, attemptId: IdSchema, fencingGeneration: z.number().int().positive(),
  targetId: IdSchema, targetDigest: DigestSchema,
  contextBundle: z.strictObject({ id: IdSchema, digest: DigestSchema }),
  businessBinding: BusinessBindingSchema,
});
export type DocumentProposalExecutionBinding = z.infer<typeof DocumentProposalExecutionBindingSchema>;

export const DocumentProposalSourceBindingSchema = z.strictObject({
  documentAudience: uniqueAudience.optional(),
  appliedProposalIds: z.array(IdSchema).max(MAX_APPLIED_DOCUMENT_PROPOSALS)
    .refine((ids) => new Set(ids).size === ids.length, 'Inherited proposal identities must be unique.').optional(),
  contextBundle: z.strictObject({ id: IdSchema, digest: DigestSchema }).optional(),
  execution: DocumentProposalExecutionBindingSchema.optional(),
  work: z.strictObject({
    prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
    id: IdSchema, revision: RevisionSchema, origin: ConversationOriginSchema.optional(),
    inputArtifacts, businessBinding: BusinessBindingSchema.optional(),
  }).optional(),
});
export type DocumentProposalSourceBinding = z.infer<typeof DocumentProposalSourceBindingSchema>;

export const CreateDocumentProposalSchema = z.strictObject({
  baseRevision: RevisionSchema, baseStateDigest: hexDigest, anchor: AnchorRequestSchema,
  replacement: DocumentProposalReplacementSchema, reason,
});
export type CreateDocumentProposal = z.infer<typeof CreateDocumentProposalSchema>;
export const DecideDocumentProposalSchema = z.strictObject({ expectedProposalDigest: hexDigest, outcome: z.enum(['apply', 'reject']), reason });
export type DecideDocumentProposal = z.infer<typeof DecideDocumentProposalSchema>;

const proposalBody = z.strictObject({
  id: IdSchema, scope: ScopeSchema, profile: z.literal(ANCHOR_PROFILE), documentId: IdSchema,
  baseRevision: RevisionSchema, baseStateDigest: hexDigest, baseUpdateDigest: hexDigest,
  anchor: AnchorRecordSchema, replacement: DocumentProposalReplacementSchema, reason,
  author: ActorRefSchema, sourceBinding: DocumentProposalSourceBindingSchema, createdAt: TimestampSchema,
});
export const LiveDocumentProposalSchema = proposalBody.extend({ digest: hexDigest });
export type LiveDocumentProposal = z.infer<typeof LiveDocumentProposalSchema>;

const decisionBody = z.strictObject({
  id: IdSchema, scope: ScopeSchema, documentId: IdSchema, proposalId: IdSchema, proposalDigest: hexDigest,
  intent: z.enum(['apply', 'reject']), actor: human, reason,
  outcome: z.enum(['applied', 'rejected', 'stale']), observedRevision: RevisionSchema, observedStateDigest: hexDigest,
  applicationId: IdSchema.optional(), createdAt: TimestampSchema,
});
const coherentDecision = (value: z.infer<typeof decisionBody>) =>
  (value.intent === 'reject' ? value.outcome === 'rejected' : value.outcome === 'applied' || value.outcome === 'stale') &&
  (value.outcome === 'applied' ? value.applicationId !== undefined : value.applicationId === undefined);
export const DocumentProposalDecisionSchema = decisionBody.extend({ digest: hexDigest }).refine(coherentDecision, 'Only an applied decision may identify an application; intent and outcome must agree.');
export type DocumentProposalDecision = z.infer<typeof DocumentProposalDecisionSchema>;

const applicationState = z.strictObject({ revision: RevisionSchema, stateDigest: hexDigest, updateDigest: hexDigest, contentDigest: hexDigest });
const applicationBody = z.strictObject({
  id: IdSchema, scope: ScopeSchema, documentId: IdSchema, proposalId: IdSchema, proposalDigest: hexDigest,
  decisionId: IdSchema, author: ActorRefSchema, appliedBy: human,
  before: applicationState, after: applicationState, sourceBindingDigest: hexDigest,
  durable: z.literal(true), createdAt: TimestampSchema,
});
const coherentApplication = (value: z.infer<typeof applicationBody>) => value.after.revision === value.before.revision + 1 &&
  value.after.stateDigest !== value.before.stateDigest && value.after.updateDigest !== value.before.updateDigest;
export const DocumentProposalApplicationSchema = applicationBody.extend({ digest: hexDigest }).refine(coherentApplication, 'A durable application must advance exactly one revision and the CRDT state.');
export type DocumentProposalApplication = z.infer<typeof DocumentProposalApplicationSchema>;

export const DocumentProposalDetailSchema = z.strictObject({
  proposal: LiveDocumentProposalSchema,
  decision: DocumentProposalDecisionSchema.optional(),
  application: DocumentProposalApplicationSchema.optional(),
}).refine(({ proposal, decision, application }) => {
  if (!decision) return application === undefined;
  if (decision.documentId !== proposal.documentId || decision.proposalId !== proposal.id || decision.proposalDigest !== proposal.digest || canonical(decision.scope) !== canonical(proposal.scope) || decision.observedRevision < proposal.baseRevision) return false;
  if (decision.outcome !== 'applied') return application === undefined;
  return application !== undefined && application.id === decision.applicationId && application.decisionId === decision.id &&
    application.documentId === proposal.documentId && application.proposalId === proposal.id && application.proposalDigest === proposal.digest &&
    canonical(application.scope) === canonical(proposal.scope) && canonical(application.author) === canonical(proposal.author) &&
    canonical(application.appliedBy) === canonical(decision.actor) && application.before.revision === decision.observedRevision && application.before.stateDigest === decision.observedStateDigest;
}, 'Proposal, decision, and application must refer to the same immutable operation.');
export type DocumentProposalDetail = z.infer<typeof DocumentProposalDetailSchema>;
export const DocumentProposalListSchema = z.strictObject({ proposals: z.array(DocumentProposalDetailSchema) })
  .refine(({ proposals }) => new Set(proposals.map((item) => item.proposal.id)).size === proposals.length, 'Each proposal appears once.');
export type DocumentProposalList = z.infer<typeof DocumentProposalListSchema>;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
  return JSON.stringify(value);
}
const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
function normalizedSource(value: DocumentProposalSourceBinding): DocumentProposalSourceBinding {
  const source = DocumentProposalSourceBindingSchema.parse(value);
  if (source.documentAudience) source.documentAudience.sort(compareId);
  if (source.appliedProposalIds) source.appliedProposalIds.sort(compareId);
  source.execution?.businessBinding.requirements.sort((a, b) => compareId(a.requirementId, b.requirementId));
  if (source.work) {
    source.work.inputArtifacts.sort((a, b) => compareId(a.id, b.id));
    source.work.businessBinding?.requirements.sort((a, b) => compareId(a.requirementId, b.requirementId));
  }
  return source;
}

/** Stable UTF-8 JSON payloads; the trusted server hashes these exact strings. */
export function sourceBindingPayload(input: DocumentProposalSourceBinding): string { return canonical(normalizedSource(input)); }
export function proposalPayload(input: Omit<LiveDocumentProposal, 'digest'> | LiveDocumentProposal): string {
  const { digest: _digest, ...rest } = input as LiveDocumentProposal;
  const value = proposalBody.parse(rest);
  return canonical({ ...value, sourceBinding: normalizedSource(value.sourceBinding) });
}
export function decisionPayload(input: Omit<DocumentProposalDecision, 'digest'> | DocumentProposalDecision): string {
  const { digest: _digest, ...rest } = input as DocumentProposalDecision;
  return canonical(decisionBody.refine(coherentDecision).parse(rest));
}
export function applicationPayload(input: Omit<DocumentProposalApplication, 'digest'> | DocumentProposalApplication): string {
  const { digest: _digest, ...rest } = input as DocumentProposalApplication;
  return canonical(applicationBody.refine(coherentApplication).parse(rest));
}
