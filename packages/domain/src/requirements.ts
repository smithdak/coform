import {
  AcceptedRequirementRecordsSchema, BusinessBindingSchema, ContextBundleSchema, EvidenceSchema,
  businessBindingPayload, requirementBodyDigest, requirementMediaType, requirementPayload, disciplineReviewValid, disciplineMediaType, parseDisciplineDeliverable,
  type AcceptedRequirementRecords, type ArtifactVersion, type BusinessBinding, type ContextBundle,
  type Evidence, type RequirementRef, type Scope, type WorkItem,
} from '@coform/contracts';
import { assertPublishAudience, assertScope, sameActor } from './authorization.js';
import { instant, invariant } from './errors.js';
import { assertCandidatePrerequisites } from './prerequisite-references.js';

type BusinessWork = Pick<WorkItem, 'scope' | 'businessBinding' | 'acceptanceRequirementVersions' | 'planRevision' | 'policyVersion'>;
const sameDigest = (left: string, right: string) => left.replace(/^sha256:/, '') === right.replace(/^sha256:/, '');
const sameValues = (left: readonly string[], right: readonly string[]) => left.length === right.length && [...left].sort().every((value, i) => value === [...right].sort()[i]);

/** The trusted loader computes these observations from actual artifact bodies on every load. */
export async function verifyRequirementRecords(
  records: Omit<AcceptedRequirementRecords, 'bodyDigests'>,
): Promise<AcceptedRequirementRecords> {
  const checked = AcceptedRequirementRecordsSchema.parse({ ...records, bodyDigests: {
    artifact: await requirementBodyDigest(records.artifact.body),
    sourceArtifact: await requirementBodyDigest(records.sourceArtifact.body),
  } });
  assertAcceptedRequirement(checked, checked.version.scope);
  return checked;
}

/** Membership and current entity access are loaded outside pure policy; all immutable proofs are explicit. */
export function assertAcceptedRequirement(raw: AcceptedRequirementRecords, scope: Scope): RequirementRef {
  const { version, artifact, acceptance, sourceArtifact, sourceAcceptance, bodyDigests } = AcceptedRequirementRecordsSchema.parse(raw);
  for (const item of [version, artifact, acceptance, sourceArtifact, sourceAcceptance]) assertScope(scope, item.scope);
  invariant(artifact.id === version.artifactVersionId && artifact.mediaType === requirementMediaType &&
    artifact.revision === version.revision && artifact.sourceRevision === version.revision &&
    artifact.body === requirementPayload(version) && sameDigest(version.digest, artifact.digest) &&
    sameDigest(artifact.digest, bodyDigests.artifact) && sameActor(artifact.createdBy, version.createdBy) &&
    artifact.createdAt === version.createdAt && artifact.documentId === undefined,
  'IMMUTABLE_VERSION', 'The condition artifact must contain its exact canonical version body, digest, and attribution');
  invariant(sourceArtifact.id === version.source.artifactVersionId && sourceArtifact.id !== artifact.id &&
    sameDigest(sourceArtifact.digest, version.source.artifactDigest) && sameDigest(sourceArtifact.digest, bodyDigests.sourceArtifact) &&
    sourceArtifact.documentId !== undefined && sourceArtifact.mediaType === 'text/html' &&
    sourceAcceptance.documentId === sourceArtifact.documentId && sourceAcceptance.artifactVersionId === sourceArtifact.id &&
    sourceAcceptance.documentRevision === sourceArtifact.sourceRevision && sameDigest(sourceAcceptance.artifactDigest, sourceArtifact.digest),
  'ACCEPTANCE_REQUIRED', 'A condition requires the exact accepted source document artifact and digest');
  invariant(instant(sourceAcceptance.createdAt) >= instant(sourceArtifact.createdAt) &&
    instant(version.createdAt) >= instant(sourceAcceptance.createdAt),
  'ACCEPTANCE_REQUIRED', 'Source document acceptance must precede the proposed condition version');
  invariant(acceptance.outcome === 'accepted' && acceptance.requirementVersionId === version.id &&
    sameDigest(acceptance.requirementDigest, version.digest) && instant(acceptance.createdAt) >= instant(version.createdAt),
  'ACCEPTANCE_REQUIRED', 'An authorized human must accept this exact condition version and digest');
  assertPublishAudience(scope, artifact.audience, [sourceArtifact]);
  return { requirementId: version.requirementId, versionId: version.id, artifactVersionId: artifact.id, digest: version.digest, acceptanceId: acceptance.id };
}

/** Construct a new proposed work selection from accepted records; this does not mutate work or grant execution. */
export function createBusinessBinding(
  work: Pick<BusinessWork, 'scope' | 'planRevision' | 'policyVersion'>,
  records: readonly AcceptedRequirementRecords[],
): BusinessBinding {
  invariant(records.length > 0 && records.length <= 6, 'ACCEPTANCE_REQUIRED', 'Load the actual accepted business condition records before creating a binding');
  const requirements = records.map((record) => assertAcceptedRequirement(record, work.scope))
    .sort((a, b) => a.requirementId < b.requirementId ? -1 : a.requirementId > b.requirementId ? 1 : 0);
  return BusinessBindingSchema.parse({ schemaVersion: 1, requirements, planRevision: work.planRevision, policyVersion: work.policyVersion });
}

/** Legacy records still parse, but a stored string list cannot authorize fresh execution or acceptance. */
export function assertAcceptedRequirements(work: BusinessWork, records: readonly AcceptedRequirementRecords[]): BusinessBinding {
  invariant(work.businessBinding, 'ACCEPTANCE_REQUIRED', 'Select explicitly accepted business conditions; legacy work has no business binding');
  const actual = createBusinessBinding(work, records);
  invariant(sameValues(work.acceptanceRequirementVersions, actual.requirements.map((ref) => ref.versionId)) &&
    businessBindingPayload(work.businessBinding) === businessBindingPayload(actual),
  'STALE_ACCEPTANCE', 'The current work conditions, acceptance decisions, plan, or business policy changed');
  return actual;
}

export function assertCurrentBusinessBinding(work: BusinessWork, binding: BusinessBinding | undefined, records: readonly AcceptedRequirementRecords[]): void {
  invariant(binding, 'ACCEPTANCE_REQUIRED', 'Fresh execution requires an explicit accepted business binding');
  const actual = assertAcceptedRequirements(work, records);
  invariant(businessBindingPayload(binding) === businessBindingPayload(actual), 'STALE_ACCEPTANCE', 'The execution business binding differs from current accepted work conditions');
}

/** Historical observation validates immutable original records without demanding the current selected set. */
export function assertHistoricalBusinessBinding(scope: Scope, binding: BusinessBinding, records: readonly AcceptedRequirementRecords[]): void {
  const expected = createBusinessBinding({ scope, planRevision: binding.planRevision, policyVersion: binding.policyVersion }, records);
  invariant(businessBindingPayload(expected) === businessBindingPayload(binding), 'STALE_ACCEPTANCE', 'Historical observation must retain the exact original business records');
}

export function assertRequirementContext(
  work: BusinessWork & Pick<WorkItem, 'id' | 'revision'>,
  rawBundle: ContextBundle,
  records: readonly AcceptedRequirementRecords[],
): void {
  assertAcceptedRequirements(work, records);
  const bundle = ContextBundleSchema.parse(rawBundle);
  assertScope(work.scope, bundle.scope);
  invariant(bundle.workItemId === work.id && bundle.workRevision === work.revision,
    'IMMUTABLE_VERSION', 'Required condition context must belong to this exact work revision');
  invariant(new Set(bundle.sources.map((source) => `${source.kind}:${source.id}`)).size === bundle.sources.length,
    'IMMUTABLE_VERSION', 'Context source references must be unique');
  const required = records.flatMap((record) => [record.artifact, record.sourceArtifact]);
  assertPublishAudience(work.scope, [...new Set([bundle.actor.id, bundle.issuedBy.id])], required);
  for (const artifact of required) {
    const source = bundle.sources.find((entry) => entry.kind === 'artifact' && entry.id === artifact.id);
    invariant(source && source.revision === artifact.revision && sameDigest(source.digest, artifact.digest) &&
      source.body === artifact.body && source.mediaType === artifact.mediaType &&
      !bundle.omissions.some((entry) => entry.kind === 'artifact' && entry.id === artifact.id),
    'ACCEPTANCE_REQUIRED', 'Execution context must include the complete accepted condition and original source bodies; mandatory inputs cannot be omitted');
  }
}

export function assertBusinessEvidence(
  work: BusinessWork & Pick<WorkItem, 'id' | 'assignee'> & Partial<Pick<WorkItem, 'dependencyIds' | 'dependencyPlanBinding' | 'prerequisiteBinding' | 'documentProfile'>>,
  artifact: ArtifactVersion,
  record: AcceptedRequirementRecords,
  raw: Evidence,
): void {
  assertCandidatePrerequisites(work, artifact);
  const ref = assertAcceptedRequirement(record, work.scope);
  const bound = work.businessBinding?.requirements.find((item) => item.versionId === ref.versionId);
  invariant(bound && Object.entries(ref).every(([key, value]) => bound[key as keyof RequirementRef] === value) && work.businessBinding?.planRevision === work.planRevision &&
    work.businessBinding.policyVersion === work.policyVersion, 'STALE_ACCEPTANCE', 'Evidence requires the exact current accepted business binding');
  const evidence = EvidenceSchema.parse(raw);
  if (work.documentProfile) {
    let matching = false;
    try { matching = artifact.mediaType.split(';')[0]!.trim().toLowerCase() === disciplineMediaType && parseDisciplineDeliverable(artifact.body, work.documentProfile).profile === work.documentProfile; } catch { /* An invalid profile cannot establish business evidence. */ }
    invariant(matching, 'IMMUTABLE_VERSION', 'Discipline evidence requires the selected profile and exact structured deliverable.');
    invariant(disciplineReviewValid(work.documentProfile, evidence.result, evidence.disciplineReview), 'ACCEPTANCE_REQUIRED', 'Record every discipline review check; passing evidence requires each check to pass.');
  } else invariant(evidence.disciplineReview === undefined, 'IMMUTABLE_VERSION', 'This task has no selected discipline review profile.');
  assertScope(work.scope, artifact.scope); assertScope(work.scope, evidence.scope);
  assertPublishAudience(work.scope, artifact.audience, [record.artifact, record.sourceArtifact]);
  invariant(evidence.purpose === 'business-acceptance' && evidence.requirementDigest !== undefined &&
    evidence.acceptanceId === ref.acceptanceId && sameDigest(evidence.requirementDigest, ref.digest) && evidence.requirementVersion === ref.versionId &&
    work.acceptanceRequirementVersions.includes(ref.versionId) &&
    evidence.workItemId === work.id && evidence.artifactVersionId === artifact.id && sameDigest(evidence.artifactDigest, artifact.digest),
  'STALE_ACCEPTANCE', 'Business evidence must bind this accepted condition, acceptance decision, and exact deliverable; protected or legacy evidence does not qualify');
  invariant(!sameActor(evidence.createdBy, artifact.createdBy) && !sameActor(evidence.createdBy, work.assignee) &&
    !(artifact.contributors ?? []).some((contributor) => sameActor(contributor, evidence.createdBy)),
  'INDEPENDENCE_REQUIRED', 'An implementation author, contributor, or assignee cannot independently verify their own work');
  invariant(artifact.attributionComplete === true,
    'INDEPENDENCE_REQUIRED', 'Independent verification requires complete implementation authorship history');
  invariant(evidence.createdBy.kind === 'human' && evidence.evaluatorVersion === record.version.verification.profileVersion &&
    instant(evidence.createdAt) >= instant(record.acceptance.createdAt) && instant(evidence.createdAt) >= instant(artifact.createdAt),
  'ACCEPTANCE_REQUIRED', 'The initial business verification profile requires an actual attributed human review after condition acceptance and artifact creation');
}
