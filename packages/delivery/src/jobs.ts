import { z } from 'zod';
import { ActorRefSchema, BusinessBindingSchema, DigestSchema, IdSchema, PrerequisiteAcceptanceBindingRefSchema, RepositoryCandidateReceiptSchema, ScopeSchema, TimestampSchema } from '@coform/contracts';
import { BuildRecordSchema, CandidateSchema, DeploymentReceiptSchema, ReleaseAuthorizationSchema, VerificationRecordSchema } from './contracts.js';
import { DevelopmentIntegrationAuthorizationSchema, DevelopmentIntegrationIntentSchema, DevelopmentIntegrationReceiptSchema } from './engineering-candidates.js';
import { IntegrationConflictSchema } from './integration-conflict.js';
import { IntegrationQueueTicketSchema } from './integration-queue.js';
import { ProtectedBrowserProfileSchema } from './browser-profile.js';

export const RepositoryRegistrationSchema = z.strictObject({
  id: IdSchema, name: z.string().min(1).max(240), scope: ScopeSchema,
  revision: z.number().int().positive(),
  baseCommit: CandidateSchema.shape.baseCommit.optional(), candidateCommit: CandidateSchema.shape.candidateCommit.optional(),
});
const EnvironmentRegistrationBaseSchema = z.strictObject({
  id: IdSchema, name: z.string().min(1).max(240), scope: ScopeSchema,
  revision: z.number().int().positive(), requirementVersions: z.array(z.string().min(1)).min(1),
  planRevision: z.number().int().positive(), policyVersion: z.string().min(1),
  verificationProfileDigest: DigestSchema, verifierActorId: IdSchema,
});
export const EnvironmentRegistrationSchema = z.union([
  EnvironmentRegistrationBaseSchema.extend({ requiredText: z.array(z.string().min(1)).min(1), navigationPath: z.string().min(1), browserProfile: z.undefined().optional() }),
  EnvironmentRegistrationBaseSchema.extend({ browserProfile: ProtectedBrowserProfileSchema, requiredText: z.never().optional(), navigationPath: z.never().optional() }),
]);
export const DeliveryConfigurationSchema = z.strictObject({
  repositories: z.array(RepositoryRegistrationSchema), environments: z.array(EnvironmentRegistrationSchema),
  previewOrigin: z.url().optional(),
});
export const BuildOutputSchema = z.strictObject({
  record: BuildRecordSchema,
  files: z.array(z.strictObject({ path: z.string().min(1).max(240), body: z.string().max(5_000_000) })).min(1).max(256),
  log: z.string().max(250_000),
});
export const DeliveryJobSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, revision: z.number().int().positive(),
  kind: z.enum(['build', 'integrate', 'release', 'reconcile']),
  status: z.enum(['queued', 'running', 'dispatched', 'succeeded', 'blocked', 'uncertain', 'cancelled']),
  phase: z.string().max(80).optional(), failureCode: z.string().max(100).optional(), summary: z.string().max(20_000),
  workItemId: IdSchema, workRevision: z.number().int().positive(), resultWorkRevision: z.number().int().positive().optional(),
  requestedBy: ActorRefSchema, repositoryId: IdSchema, repositoryRevision: z.number().int().positive(),
  environmentId: IdSchema, environmentRevision: z.number().int().positive(),
  verificationProfileDigest: DigestSchema, requirementVersions: z.array(z.string().min(1)).min(1),
  planRevision: z.number().int().positive(), policyVersion: z.string().min(1),
  businessBinding: BusinessBindingSchema.optional(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  requirementsArtifactId: IdSchema, requirementsDigest: DigestSchema,
  baseCommit: CandidateSchema.shape.baseCommit, candidateCommit: CandidateSchema.shape.candidateCommit,
  engineeringCandidate: RepositoryCandidateReceiptSchema.optional(), engineeringSourceJobId: IdSchema.optional(), engineeringPatchArtifactId: IdSchema.optional(),
  grantId: IdSchema, fencingGeneration: z.number().int().positive(), workerId: IdSchema.optional(), leaseExpiresAt: TimestampSchema.optional(),
  budgetReservationId: IdSchema.optional(), attemptId: IdSchema.optional(), executionDeadlineAt: TimestampSchema.optional(),
  createdAt: TimestampSchema, updatedAt: TimestampSchema,
  candidate: CandidateSchema.optional(), output: BuildOutputSchema.optional(), verification: VerificationRecordSchema.optional(),
  artifactVersionId: IdSchema.optional(), evidenceIds: z.array(IdSchema).optional(),
  sourceBuildJobId: IdSchema.optional(), sourceReleaseJobId: IdSchema.optional(), operationId: IdSchema.optional(),
  integrationQueue: IntegrationQueueTicketSchema.optional(), integrationConflict: IntegrationConflictSchema.optional(),
  sourceIntegrationJobId: IdSchema.optional(), integrationAuthorization: DevelopmentIntegrationAuthorizationSchema.optional(), integrationReceipt: DevelopmentIntegrationReceiptSchema.optional(),
  expectedPreviousReleaseId: IdSchema.nullable().optional(), authorization: ReleaseAuthorizationSchema.optional(),
  receipt: DeploymentReceiptSchema.optional(), reconciliation: z.enum(['confirmed', 'not-promoted', 'not-integrated']).optional(),
});
export type RepositoryRegistration = z.infer<typeof RepositoryRegistrationSchema>;
export type EnvironmentRegistration = z.infer<typeof EnvironmentRegistrationSchema>;
export type DeliveryConfiguration = z.infer<typeof DeliveryConfigurationSchema>;
export type DeliveryJob = z.infer<typeof DeliveryJobSchema>;

export const DeliveryFenceSchema = z.strictObject({ fencingGeneration: z.number().int().positive(), workerId: IdSchema });
export const DeliveryDispatchSchema = DeliveryFenceSchema.extend({ integrationIntent: DevelopmentIntegrationIntentSchema.optional() });
export const DeliveryCheckpointSchema = DeliveryFenceSchema.extend({
  integrationConflict: IntegrationConflictSchema.optional(),
  status: z.enum(['succeeded', 'blocked', 'uncertain']), summary: z.string().min(1).max(20_000),
  phase: z.string().max(80).optional(), failureCode: z.string().max(100).optional(),
  candidate: CandidateSchema.optional(), output: BuildOutputSchema.optional(), verification: VerificationRecordSchema.optional(),
  receipt: DeploymentReceiptSchema.optional(), integrationReceipt: DevelopmentIntegrationReceiptSchema.optional(), reconciliation: z.enum(['confirmed', 'not-promoted', 'not-integrated']).optional(),
});
