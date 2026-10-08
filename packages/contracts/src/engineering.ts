import { z } from 'zod';
import { PrerequisiteAcceptanceBindingRefSchema } from './planning-refs.js';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { RuntimeCapabilitiesSchema } from './execution.js';
import { WorkSpecSchema } from './work.js';
import { ArtifactVersionSchema } from './artifacts.js';
import { BusinessBindingSchema } from './requirements.js';
import { EngineeringBaseAdoptionRefSchema } from './engineering-base.js';
import { SubscriptionConnectionRefSchema, SubscriptionExecutionBindingSchema, SubscriptionModelSchema } from './subscription.js';

export const EngineeringModeSchema = z.enum(['fixture', 'provider', 'native']);
export const EngineeringProfileSchema = z.literal('brokered-files@1');
/** Operator-pinned provider settings. Pricing is not inferred from token counts. */
export const EngineeringApiKeyProviderSchema = z.strictObject({
  provider: z.literal('openai'), model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
  maxSteps: z.number().int().min(1).max(12), maxOutputTokens: z.number().int().min(128).max(8192),
  reservationMinor: z.number().int().positive().max(1_000_000),
});
export type EngineeringApiKeyProvider = z.infer<typeof EngineeringApiKeyProviderSchema>;
export const EngineeringSubscriptionProviderSchema = z.strictObject({
  provider: z.literal('openai'), authentication: z.literal('chatgpt-plan'), model: SubscriptionModelSchema,
  connection: SubscriptionConnectionRefSchema,
  maxSteps: z.number().int().min(1).max(12), maxResponseBytes: z.number().int().min(1024).max(5_000_000),
});
export type EngineeringSubscriptionProvider = z.infer<typeof EngineeringSubscriptionProviderSchema>;
export const EngineeringProviderSchema = z.union([EngineeringApiKeyProviderSchema, EngineeringSubscriptionProviderSchema]);
export type EngineeringProvider = z.infer<typeof EngineeringProviderSchema>;
export const EngineeringOpaqueRefSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
export const EngineeringCommitSchema = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
export const EngineeringPathSchema = z.string().min(1).max(240).refine((path) => {
  const parts = path.split('/');
  const reserved = new Set(['.git', '.gitconfig', '.gitmodules', '.gitattributes', '.coform', '.operator', '.protected']);
  return /^[A-Za-z0-9._/-]+$/.test(path) && parts.length <= 20 && parts.every((part) => part && part !== '.' && part !== '..' && !reserved.has(part.toLowerCase()));
}, 'Only bounded relative source paths outside protected operator/Git metadata are permitted');
export const EngineeringTextSchema = z.string().max(5_000_000).refine((body) =>
  !body.includes('\0') && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(body) && new TextEncoder().encode(body).byteLength <= 5_000_000,
'Source must round-trip UTF-8 without NUL or replacement of lone surrogates');
export const EngineeringPathPolicySchema = z.strictObject({
  version: z.string().min(1).max(128), allowedPaths: z.array(EngineeringPathSchema).min(1).max(256),
  protectedPaths: z.array(EngineeringPathSchema).max(256),
}).refine((policy) => new Set(policy.allowedPaths).size === policy.allowedPaths.length && new Set(policy.protectedPaths).size === policy.protectedPaths.length && !policy.allowedPaths.some((path) => policy.protectedPaths.some((protectedPath) => path === protectedPath || path.startsWith(`${protectedPath}/`))), 'Path policy must contain unique allowed files outside protected paths');
export type EngineeringPathPolicy = z.infer<typeof EngineeringPathPolicySchema>;
export const EngineeringFileSchema = z.strictObject({ path: EngineeringPathSchema, kind: z.literal('regular'), body: EngineeringTextSchema });
export type EngineeringFile = z.infer<typeof EngineeringFileSchema>;
export const EngineeringFileEntrySchema = z.strictObject({ path: EngineeringPathSchema, digest: DigestSchema, byteLength: z.number().int().nonnegative().max(5_000_000) });
export const EngineeringManifestSchema = z.array(EngineeringFileEntrySchema).min(1).max(256).refine((files) =>
  new Set(files.map((file) => file.path)).size === files.length && files.reduce((size, file) => size + file.byteLength, 0) <= 5_000_000,
'A source manifest must have unique files and fit the 5 MB profile');
const audience = z.array(IdSchema).min(1).max(256).refine((ids) => new Set(ids).size === ids.length, 'Audience IDs must be unique');
const contributors = z.array(ActorRefSchema).min(1).max(256).refine((actors) => new Set(actors.map((actor) => `${actor.kind}:${actor.id}`)).size === actors.length, 'Contributors must be unique');

export const runtimeConformanceCheckIds = ['deny-before-effect', 'filesystem-boundary', 'network-boundary', 'cancellation', 'session-reconciliation', 'usage-semantics'] as const;
export const RuntimeRegistrationSchema = z.strictObject({
  id: EngineeringOpaqueRefSchema, scope: ScopeSchema, revision: RevisionSchema,
  adapterId: EngineeringOpaqueRefSchema, adapterVersion: z.string().min(1).max(128),
  mode: EngineeringModeSchema, enabled: z.boolean(), capabilities: RuntimeCapabilitiesSchema,
  conformanceId: EngineeringOpaqueRefSchema, profileVersion: EngineeringProfileSchema,
  provider: EngineeringProviderSchema.optional(),
}).refine((runtime) => (runtime.mode === 'provider') === Boolean(runtime.provider), 'Only provider runtimes require pinned provider settings');
export type RuntimeRegistration = z.infer<typeof RuntimeRegistrationSchema>;
/** Loaded from operator-controlled records; a runtime's own assertion is not certification. */
export const RuntimeConformanceSchema = z.strictObject({
  id: EngineeringOpaqueRefSchema, scope: ScopeSchema, runtimeId: EngineeringOpaqueRefSchema,
  adapterVersion: z.string().min(1).max(128), mode: EngineeringModeSchema,
  evidenceKind: z.enum(['fixture-protocol', 'provider-account', 'native-account']), profileVersion: EngineeringProfileSchema,
  provider: EngineeringProviderSchema.optional(),
  testedCapabilities: RuntimeCapabilitiesSchema,
  checks: z.array(z.strictObject({ id: z.enum(runtimeConformanceCheckIds), result: z.enum(['passed', 'failed', 'unavailable']) })).max(6),
  evidenceArtifactIds: z.array(IdSchema).min(1).max(32),
  observedAt: TimestampSchema, expiresAt: TimestampSchema,
  recordedBy: ActorRefSchema.refine((actor) => actor.kind !== 'agent', 'Conformance evidence requires an operator or trusted service'),
}).refine((record) => record.evidenceKind === ({ fixture: 'fixture-protocol', provider: 'provider-account', native: 'native-account' } as const)[record.mode] && (record.mode === 'provider') === Boolean(record.provider), 'Conformance must identify the exact execution mode and provider settings')
  .refine((record) => new Set(record.checks.map((check) => check.id)).size === record.checks.length && new Set(record.evidenceArtifactIds).size === record.evidenceArtifactIds.length, 'Conformance checks and evidence references must be unique')
  .refine((record) => Date.parse(record.expiresAt) > Date.parse(record.observedAt), 'Conformance expiry must follow observation');
export type RuntimeConformance = z.infer<typeof RuntimeConformanceSchema>;
export const RuntimeConformanceEvidenceSchema = z.strictObject({
  runtimeId: EngineeringOpaqueRefSchema, adapterVersion: z.string().min(1).max(128),
  mode: EngineeringModeSchema, evidenceKind: z.enum(['fixture-protocol', 'provider-account', 'native-account']), profileVersion: EngineeringProfileSchema,
  provider: EngineeringProviderSchema.optional(),
  executionSource: z.enum(['deterministic-fixture', 'actual-provider-session', 'actual-native-session']), sessionRef: EngineeringOpaqueRefSchema.optional(),
  checks: z.array(z.strictObject({ id: z.enum(runtimeConformanceCheckIds), result: z.enum(['passed', 'failed', 'unavailable']) })).max(6),
}).refine((evidence) => evidence.mode === 'fixture'
  ? evidence.evidenceKind === 'fixture-protocol' && evidence.executionSource === 'deterministic-fixture' && evidence.sessionRef === undefined && !evidence.provider
  : evidence.mode === 'provider' ? evidence.evidenceKind === 'provider-account' && evidence.executionSource === 'actual-provider-session' && Boolean(evidence.sessionRef) && Boolean(evidence.provider)
  : evidence.evidenceKind === 'native-account' && evidence.executionSource === 'actual-native-session' && Boolean(evidence.sessionRef) && !evidence.provider,
'A native conformance report must identify its actual session; fixture reports remain fixture evidence');
export type RuntimeConformanceEvidence = z.infer<typeof RuntimeConformanceEvidenceSchema>;

export const EngineeringSpecManifestSchema = z.strictObject({
  id: EngineeringOpaqueRefSchema, scope: ScopeSchema, work: WorkSpecSchema,
  contextBundleId: IdSchema, contextBundleDigest: DigestSchema,
  repositoryId: EngineeringOpaqueRefSchema, repositoryRevision: RevisionSchema, baseCommit: EngineeringCommitSchema,
  baseAdoption: EngineeringBaseAdoptionRefSchema.optional(),
  pathPolicy: EngineeringPathPolicySchema, runtimeId: EngineeringOpaqueRefSchema, runtimeRevision: RevisionSchema,
  requiredCapabilities: RuntimeCapabilitiesSchema, outputAudience: audience,
});
export const EngineeringSpecSchema = EngineeringSpecManifestSchema.extend({ digest: DigestSchema });
export type EngineeringSpec = z.infer<typeof EngineeringSpecSchema>;

const executionBinding = {
  subscription: SubscriptionExecutionBindingSchema.optional(),
  scope: ScopeSchema, specId: EngineeringOpaqueRefSchema, specDigest: DigestSchema,
  workItemId: IdSchema, workRevision: RevisionSchema, runId: IdSchema, attemptId: IdSchema,
  actor: ActorRefSchema, runtimeId: EngineeringOpaqueRefSchema, runtimeRevision: RevisionSchema,
  adapterVersion: z.string().min(1).max(128), mode: EngineeringModeSchema, conformanceId: EngineeringOpaqueRefSchema,
  repositoryId: EngineeringOpaqueRefSchema, repositoryRevision: RevisionSchema, baseCommit: EngineeringCommitSchema,
  baseAdoption: EngineeringBaseAdoptionRefSchema.optional(),
  contextBundleId: IdSchema, contextBundleDigest: DigestSchema,
  budgetReservationId: IdSchema, grantId: IdSchema, grantGeneration: z.number().int().nonnegative(),
  workspaceId: EngineeringOpaqueRefSchema, workerId: EngineeringOpaqueRefSchema,
  fencingGeneration: z.number().int().positive(), deadlineAt: TimestampSchema,
};
export const EngineeringAttemptSchema = z.strictObject({
  id: IdSchema, ...executionBinding, status: z.enum(['dispatched', 'uncertain', 'stopped']),
  sessionRef: EngineeringOpaqueRefSchema.optional(), checkpointId: EngineeringOpaqueRefSchema.optional(),
  checkpointDigest: DigestSchema.optional(),
}).refine((attempt) => Boolean(attempt.checkpointId) === Boolean(attempt.checkpointDigest), 'Checkpoint identity and digest must be recorded together');
export type EngineeringAttempt = z.infer<typeof EngineeringAttemptSchema>;

export const EngineeringBrokerRequestSchema = z.strictObject({
  id: EngineeringOpaqueRefSchema, ...executionBinding,
  operation: z.enum(['repository.readFiles', 'workspace.applyChanges', 'workspace.checkpoint']),
  expectedCheckpointDigest: DigestSchema.nullable(), bodyDigest: DigestSchema,
});
export type EngineeringBrokerRequest = z.infer<typeof EngineeringBrokerRequestSchema>;
export const EngineeringEditSchema = z.strictObject({
  path: EngineeringPathSchema, expectedDigest: DigestSchema.nullable(), content: EngineeringTextSchema,
});
export const EngineeringEditsSchema = z.array(EngineeringEditSchema).min(1).max(256)
  .refine((edits) => new Set(edits.map((edit) => edit.path)).size === edits.length, 'A request cannot edit the same path twice')
  .refine((edits) => edits.reduce((size, edit) => size + new TextEncoder().encode(edit.content).byteLength, 0) <= 5_000_000, 'Edit content exceeds the 5 MB profile');
export type EngineeringEdit = z.infer<typeof EngineeringEditSchema>;
export const EngineeringBrokerActionSchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('repository.readFiles'), paths: z.array(EngineeringPathSchema).min(1).max(256).refine((paths) => new Set(paths).size === paths.length, 'Read paths must be unique') }),
  z.strictObject({ operation: z.literal('workspace.applyChanges'), edits: EngineeringEditsSchema }),
  z.strictObject({ operation: z.literal('workspace.checkpoint'), sourceDigest: DigestSchema }),
]);
export type EngineeringBrokerAction = z.infer<typeof EngineeringBrokerActionSchema>;

export const WorkspaceCheckpointManifestSchema = z.strictObject({
  id: EngineeringOpaqueRefSchema, ...executionBinding, previousDigest: DigestSchema.nullable(),
  files: EngineeringManifestSchema, sourceDigest: DigestSchema,
  patchArtifactId: IdSchema, patchDigest: DigestSchema,
  contributors, audience, durable: z.literal(true), createdBy: ActorRefSchema, createdAt: TimestampSchema,
});
export const WorkspaceCheckpointSchema = WorkspaceCheckpointManifestSchema.extend({ digest: DigestSchema });
export type WorkspaceCheckpoint = z.infer<typeof WorkspaceCheckpointSchema>;
export const RepositoryCandidateReceiptSchema = z.strictObject({
  id: EngineeringOpaqueRefSchema, ...executionBinding, operationId: EngineeringOpaqueRefSchema,
  checkpointId: EngineeringOpaqueRefSchema, checkpointDigest: DigestSchema,
  candidateCommit: EngineeringCommitSchema, candidateRefId: EngineeringOpaqueRefSchema,
  sourceDigest: DigestSchema, files: EngineeringManifestSchema, contributors, audience,
  status: z.literal('confirmed'), createdBy: ActorRefSchema.refine((actor) => actor.kind === 'service', 'Candidate publication belongs to the trusted supervisor'),
  observedAt: TimestampSchema,
});
export type RepositoryCandidateReceipt = z.infer<typeof RepositoryCandidateReceiptSchema>;

/** Canonical payloads; hash their UTF-8 bytes with SHA-256 outside the schema package. */
export const engineeringSpecPayload = (spec: unknown): string => {
  const { digest: _digest, ...manifest } = EngineeringSpecSchema.parse(spec);
  return JSON.stringify(EngineeringSpecManifestSchema.parse(manifest));
};
export const engineeringCheckpointPayload = (checkpoint: unknown): string => {
  const { digest: _digest, ...manifest } = WorkspaceCheckpointSchema.parse(checkpoint);
  return JSON.stringify(WorkspaceCheckpointManifestSchema.parse(manifest));
};
export const engineeringManifestPayload = (files: unknown): string => JSON.stringify(
  EngineeringManifestSchema.parse(files).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0),
);

export const EngineeringRepositoryConfigurationSchema = z.strictObject({
  id: EngineeringOpaqueRefSchema, name: z.string().min(1).max(200), scope: ScopeSchema, revision: RevisionSchema,
  baseCommit: EngineeringCommitSchema, pathPolicy: EngineeringPathPolicySchema,
});
export const EngineeringConfigurationSchema = z.strictObject({
  repositories: z.array(EngineeringRepositoryConfigurationSchema).max(100),
  runtimes: z.array(RuntimeRegistrationSchema.refine((runtime) => runtime.mode !== 'native', 'Native execution is unavailable in this API profile')).max(100),
  conformance: z.array(z.strictObject({ record: RuntimeConformanceSchema, evidence: z.array(ArtifactVersionSchema).min(1).max(32) })).max(100),
});
export type EngineeringConfiguration = z.infer<typeof EngineeringConfigurationSchema>;
export const EngineeringProviderUsageSchema = z.strictObject({
  provider: EngineeringProviderSchema, steps: z.number().int().min(1).max(12),
  inputTokens: z.number().int().nonnegative().optional(), outputTokens: z.number().int().nonnegative().optional(),
  costMinor: z.null(),
});
export type EngineeringProviderUsage = z.infer<typeof EngineeringProviderUsageSchema>;
export const EngineeringJobSchema = z.strictObject({
  subscription: SubscriptionExecutionBindingSchema.optional(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  id: IdSchema, scope: ScopeSchema, revision: RevisionSchema,
  workItemId: IdSchema, workRevision: RevisionSchema, requestedBy: ActorRefSchema,
  specId: EngineeringOpaqueRefSchema, runtimeId: EngineeringOpaqueRefSchema, repositoryId: EngineeringOpaqueRefSchema,
  mode: EngineeringModeSchema.optional(), provider: EngineeringProviderSchema.optional(),
  requirementsArtifactId: IdSchema, requirementsDigest: DigestSchema,
  businessBinding: BusinessBindingSchema.optional(),
  status: z.enum(['queued', 'running', 'verifying', 'blocked', 'cancelled']), summary: z.string().min(1).max(20_000),
  providerUsage: EngineeringProviderUsageSchema.optional(),
  budgetReservationId: IdSchema, attemptId: IdSchema, grantId: IdSchema, workspaceId: EngineeringOpaqueRefSchema,
  fencingGeneration: z.number().int().positive(), workerId: EngineeringOpaqueRefSchema.optional(),
  leaseExpiresAt: TimestampSchema.optional(), executionDeadlineAt: TimestampSchema.optional(),
  checkpointId: EngineeringOpaqueRefSchema.optional(), checkpointDigest: DigestSchema.optional(), artifactVersionId: IdSchema.optional(),
  candidateOperationId: EngineeringOpaqueRefSchema.optional(), candidateOutcome: z.enum(['confirmed', 'not-published']).optional(), candidateReceiptId: IdSchema.optional(), candidateCommit: EngineeringCommitSchema.optional(), reconciliationId: IdSchema.optional(),
  resultWorkRevision: RevisionSchema.optional(), createdAt: TimestampSchema, updatedAt: TimestampSchema,
});
export type EngineeringJob = z.infer<typeof EngineeringJobSchema>;
/** A dispatch transaction rolled back and the exact reservation remains unused. */
export const EngineeringAdmissionRejectionSchema = z.strictObject({
  version: z.literal(1), status: z.literal('not-dispatched'),
  jobId: IdSchema, attemptId: IdSchema, workerId: EngineeringOpaqueRefSchema,
  fencingGeneration: z.number().int().positive(), queuedJobDigest: DigestSchema,
  sourceCode: z.string().min(1).max(100),
});
export type EngineeringAdmissionRejection = z.infer<typeof EngineeringAdmissionRejectionSchema>;
export const EngineeringObservationSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, revision: RevisionSchema, jobId: IdSchema, workItemId: IdSchema,
  operationId: EngineeringOpaqueRefSchema, status: z.enum(['running', 'succeeded', 'blocked']),
  budgetReservationId: IdSchema, attemptId: IdSchema, grantId: IdSchema,
  workerId: EngineeringOpaqueRefSchema, fencingGeneration: z.number().int().positive(), executionDeadlineAt: TimestampSchema,
  createdAt: TimestampSchema, updatedAt: TimestampSchema,
});
export type EngineeringObservation = z.infer<typeof EngineeringObservationSchema>;
