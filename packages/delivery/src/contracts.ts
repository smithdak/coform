import { z } from 'zod';
import { ActorRefSchema, BusinessBindingSchema, DigestSchema, IdSchema, PrerequisiteAcceptanceBindingRefSchema, ScopeSchema, TimestampSchema } from '@coform/contracts';

export const FileEntrySchema = z.strictObject({ path: z.string().min(1), digest: DigestSchema, byteLength: z.number().int().nonnegative() });
export type FileEntry = z.infer<typeof FileEntrySchema>;
export const CandidateSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, repositoryId: IdSchema,
  baseCommit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/), candidateCommit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/),
  sourceDigest: DigestSchema, files: z.array(FileEntrySchema).min(1), snapshotRef: z.string().min(1),
});
export type Candidate = z.infer<typeof CandidateSchema>;
export const BuildRecordSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, candidateId: IdSchema, sourceDigest: DigestSchema,
  profileVersion: z.literal('offline-node-build@1'), imageDigest: DigestSchema,
  artifactDigest: DigestSchema, files: z.array(FileEntrySchema).min(1), exitCode: z.literal(0), logDigest: DigestSchema,
});
export type BuildRecord = z.infer<typeof BuildRecordSchema>;
export const VerificationRecordSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, buildId: IdSchema, candidateId: IdSchema,
  artifactDigest: DigestSchema, sourceDigest: DigestSchema, profileVersion: z.enum(['static-campaign-verifier@1', 'browser-application-verifier@1']), profileDigest: DigestSchema,
  verifier: ActorRefSchema.refine((actor) => actor.kind === 'service', 'Verification requires the trusted verifier service'),
  checks: z.array(z.strictObject({ requirementVersion: z.string().min(1), result: z.literal('passed') })).min(1),
  logDigest: DigestSchema, protectedLog: z.string().max(250_000).optional(),
}).refine(record => record.profileVersion !== 'browser-application-verifier@1' || Boolean(record.protectedLog), 'Independent browser verification requires its retained protected log');
export type VerificationRecord = z.infer<typeof VerificationRecordSchema>;
export const ReleaseAuthorizationSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, actor: ActorRefSchema.refine((actor) => actor.kind === 'human', 'Release authority requires a human'),
  candidateId: IdSchema, repositoryId: IdSchema, baseCommit: z.string(), candidateCommit: z.string(),
  sourceDigest: DigestSchema, artifactDigest: DigestSchema, verificationId: IdSchema,
  verificationProfileVersion: z.enum(['static-campaign-verifier@1', 'browser-application-verifier@1']),
  verificationProfileDigest: DigestSchema,
  environmentId: IdSchema, environmentRevision: z.number().int().positive(),
  requirementVersions: z.array(z.string().min(1)).min(1), planRevision: z.number().int().positive(),
  policyVersion: z.string().min(1), expiresAt: TimestampSchema,
  // Optional only for historical intents. Fresh effects require all three.
  businessBinding: BusinessBindingSchema.optional(), workItemId: IdSchema.optional(), reviewedWorkRevision: z.number().int().positive().optional(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
});
export type ReleaseAuthorization = z.infer<typeof ReleaseAuthorizationSchema>;
export const DeploymentReceiptSchema = z.strictObject({
  operationId: IdSchema, scope: ScopeSchema, environmentId: IdSchema, environmentRevision: z.number().int().positive(),
  artifactDigest: DigestSchema, authorizationId: IdSchema, previousReleaseId: IdSchema.nullable(),
  status: z.literal('confirmed'), health: z.literal('filesystem-integrity-passed'), observedAt: TimestampSchema,
});
export type DeploymentReceipt = z.infer<typeof DeploymentReceiptSchema>;
export interface BuiltFile { path: string; body: string }
export interface BuildOutput { record: BuildRecord; files: BuiltFile[]; log: string }
export interface RepositoryBinding { id: string; scope: Candidate['scope']; rootPath: string; ref: string }
export interface CandidateSnapshot { candidate: Candidate; directory: string }
export interface StagingEnvironment {
  id: string; scope: Candidate['scope']; rootPath: string; revision: number;
  requirementVersions: string[]; planRevision: number; policyVersion: string; verificationProfileDigest: string;
}
export const requiredStaticChecks = ['served-files@1', 'required-content@1', 'local-navigation@1'] as const;
