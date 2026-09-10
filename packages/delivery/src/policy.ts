import { BuildRecordSchema, CandidateSchema, ReleaseAuthorizationSchema, VerificationRecordSchema, type BuildRecord, type Candidate, type ReleaseAuthorization, type StagingEnvironment, type VerificationRecord } from './contracts.js';
import { assertScope, requireCondition } from './shared.js';

export function assertReleaseEligible(input: {
  candidate: Candidate; build: BuildRecord; verification: VerificationRecord;
  authorization: ReleaseAuthorization; environment: StagingEnvironment; now: string;
}): void {
  const candidate = CandidateSchema.parse(input.candidate);
  const build = BuildRecordSchema.parse(input.build);
  const verification = VerificationRecordSchema.parse(input.verification);
  const authority = ReleaseAuthorizationSchema.parse(input.authorization);
  requireCondition(authority.businessBinding && authority.workItemId && authority.reviewedWorkRevision, 'BUSINESS_BINDING_REQUIRED', 'A new release requires explicit accepted business conditions and the human-reviewed work revision');
  for (const other of [build, verification, authority, input.environment]) assertScope(candidate.scope, other.scope);
  requireCondition(Date.parse(authority.expiresAt) > Date.parse(input.now), 'AUTHORITY_EXPIRED', 'The release authorization expired');
  requireCondition(
    build.candidateId === candidate.id && build.sourceDigest === candidate.sourceDigest &&
    verification.buildId === build.id && verification.candidateId === candidate.id &&
    verification.sourceDigest === candidate.sourceDigest && verification.artifactDigest === build.artifactDigest &&
    authority.candidateId === candidate.id && authority.repositoryId === candidate.repositoryId &&
    authority.baseCommit === candidate.baseCommit && authority.candidateCommit === candidate.candidateCommit &&
    authority.sourceDigest === candidate.sourceDigest && authority.artifactDigest === build.artifactDigest &&
    authority.verificationId === verification.id && authority.verificationProfileVersion === verification.profileVersion &&
    authority.verificationProfileDigest === verification.profileDigest && verification.profileDigest === input.environment.verificationProfileDigest,
    'STALE_AUTHORIZATION', 'Release authority must bind this exact source, build, and protected verification',
  );
  const environment = input.environment;
  requireCondition(authority.environmentId === environment.id && authority.environmentRevision === environment.revision && authority.planRevision === environment.planRevision && authority.policyVersion === environment.policyVersion, 'STALE_AUTHORIZATION', 'The target environment, plan, or policy binding changed');
  requireCondition(environment.requirementVersions.length > 0 && new Set(authority.requirementVersions).size === environment.requirementVersions.length && environment.requirementVersions.every((version) => authority.requirementVersions.includes(version) && verification.checks.some((check) => check.requirementVersion === version && check.result === 'passed')), 'EVIDENCE_REQUIRED', 'Every required environment check needs independent passing evidence');
}
