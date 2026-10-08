import {
  ArtifactVersionSchema, BudgetReservationSchema, BudgetSchema, ContextBundleSchema, ContextManifestSchema,
  EngineeringAttemptSchema, EngineeringBrokerActionSchema, EngineeringBrokerRequestSchema,
  EngineeringFileSchema, EngineeringManifestSchema, EngineeringPathPolicySchema, EngineeringSpecSchema,
  ExecutionGrantSchema, RepositoryCandidateReceiptSchema, RuntimeConformanceSchema, RuntimeConformanceEvidenceSchema, RuntimeRegistrationSchema,
  WorkspaceCheckpointSchema, engineeringCheckpointPayload, engineeringManifestPayload, engineeringSpecPayload, runtimeConformanceCheckIds,
  samePrerequisiteBinding, sameDependencyPlanBinding,
  type AcceptedRequirementRecords, type ActorRef, type ArtifactVersion, type Budget, type BudgetReservation, type ContextBundle,
  type EngineeringAttempt, type EngineeringBrokerAction, type EngineeringBrokerRequest, type EngineeringFile,
  type EngineeringPathPolicy, type EngineeringSpec, type ExecutionGrant, type Membership,
  type RepositoryCandidateReceipt, type RuntimeCapabilities, type RuntimeConformance, type RuntimeRegistration,
  type Scope, type WorkItem, type WorkspaceCheckpoint,
} from '@coform/contracts';
import { assertGrant, assertMembership, assertPublishAudience, assertScope, sameActor } from './authorization.js';
import { assertReservationAuthority } from './budget.js';
import { assertRevision, instant, invariant } from './errors.js';
import { assertCurrentBusinessBinding, assertRequirementContext, verifyRequirementRecords } from './requirements.js';
import { assertPrerequisiteReference } from './reviewed-plans.js';

/** Deterministic hashing only: no filesystem, process, provider, or network access. */
export async function engineeringDigest(body: string): Promise<string> {
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  return [...new Uint8Array(result)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
const sameDigest = (left: string, right: string) => left.replace(/^sha256:/, '') === right.replace(/^sha256:/, '');
const sameValues = (left: readonly string[], right: readonly string[]) => [...left].sort().join('\0') === [...right].sort().join('\0');
const actors = (values: readonly ActorRef[]) => values.map((actor) => `${actor.kind}:${actor.id}`);
const sameCapabilities = (left: RuntimeCapabilities, right: RuntimeCapabilities) =>
  left.structuredOutput === right.structuredOutput && left.interrupt === right.interrupt && left.resume === right.resume &&
  left.toolAuthorization === right.toolAuthorization && left.usage === right.usage && sameValues(left.isolationProfiles, right.isolationProfiles);

export interface EngineeringSourceAuthority {
  kind: 'artifact' | 'message'; id: string; revision: number; digest: string; scope: Scope; audience: readonly string[];
}
export interface EngineeringEligibilityInput {
  spec: EngineeringSpec;
  currentWork: WorkItem;
  acceptedRequirements: readonly AcceptedRequirementRecords[];
  runtime: RuntimeRegistration;
  conformance: RuntimeConformance;
  conformanceEvidence: readonly ArtifactVersion[];
  contextBundle: ContextBundle;
  repository: { id: string; scope: Scope; revision: number; baseCommit: string; pathPolicy: EngineeringPathPolicy };
  memberships: readonly Membership[];
  dependencies: readonly WorkItem[];
  sources: readonly EngineeringSourceAuthority[];
  budget: Budget;
  reservation: BudgetReservation;
  grant: ExecutionGrant;
  now: string;
}

/** Arguments describing configuration/evidence must come from trusted current records, never the runtime. */
export async function assertEngineeringEligibility(input: EngineeringEligibilityInput): Promise<void> {
  const spec = EngineeringSpecSchema.parse(input.spec);
  const runtime = RuntimeRegistrationSchema.parse(input.runtime);
  const conformance = RuntimeConformanceSchema.parse(input.conformance);
  const bundle = ContextBundleSchema.parse(input.contextBundle);
  const grant = ExecutionGrantSchema.parse(input.grant);
  const reservation = BudgetReservationSchema.parse(input.reservation);
  BudgetSchema.parse(input.budget);
  for (const scoped of [spec.work, input.currentWork, runtime, conformance, bundle, grant, reservation, input.budget, input.repository]) assertScope(spec.scope, scoped.scope);
  invariant(sameDigest(spec.digest, await engineeringDigest(engineeringSpecPayload(spec))), 'IMMUTABLE_VERSION', 'The engineering specification digest changed');
  assertRevision(input.currentWork.revision, spec.work.revision);
  invariant(input.currentWork.id === spec.work.id && input.currentWork.executionKind === 'engineering' && ['ready', 'running'].includes(input.currentWork.status) &&
    sameActor(spec.work.assignee, input.currentWork.assignee) && sameActor(spec.work.accountableOwner, input.currentWork.accountableOwner) &&
    spec.work.objective === input.currentWork.objective && spec.work.planRevision === input.currentWork.planRevision && spec.work.policyVersion === input.currentWork.policyVersion &&
    (spec.work.origin === undefined ? input.currentWork.origin === undefined : input.currentWork.origin !== undefined &&
      spec.work.origin.channelId === input.currentWork.origin.channelId && spec.work.origin.threadId === input.currentWork.origin.threadId &&
      spec.work.origin.messageId === input.currentWork.origin.messageId && spec.work.origin.messageRevision === input.currentWork.origin.messageRevision) &&
    sameValues(spec.work.acceptanceRequirementVersions, input.currentWork.acceptanceRequirementVersions) && sameValues(spec.work.dependencyIds, input.currentWork.dependencyIds),
  'REVISION_CONFLICT', 'The engineering specification no longer matches current work and policy');
  const acceptedRequirements = await Promise.all((input.acceptedRequirements ?? []).map(verifyRequirementRecords));
  assertCurrentBusinessBinding(input.currentWork, spec.work.businessBinding, acceptedRequirements);
  assertPrerequisiteReference(input.currentWork, spec.work.prerequisiteBinding);
  invariant(sameDependencyPlanBinding(spec.work.dependencyPlanBinding, input.currentWork.dependencyPlanBinding) &&
    samePrerequisiteBinding(bundle.prerequisiteBinding, spec.work.prerequisiteBinding),
  'IMMUTABLE_VERSION', 'The engineering work, specification, and immutable context must retain the same prerequisite selection');
  assertRequirementContext(input.currentWork, bundle, acceptedRequirements);
  invariant(spec.work.assignee.kind === 'agent', 'GRANT_DENIED', 'Engineering execution requires the explicitly assigned agent identity');
  assertMembership(spec.work.assignee, [...input.memberships], spec.scope, spec.work.origin?.channelId);
  assertMembership(spec.work.accountableOwner, [...input.memberships], spec.scope, spec.work.origin?.channelId);
  for (const id of spec.work.dependencyIds) {
    const dependency = input.dependencies.find((work) => work.id === id);
    invariant(dependency && dependency.id !== spec.work.id, 'DEPENDENCY_MISSING', 'An engineering dependency is absent or refers to itself');
    assertScope(spec.scope, dependency.scope);
    invariant(dependency.status === 'completed', 'DEPENDENCY_NOT_READY', 'Engineering dependencies must be complete');
  }
  invariant(runtime.enabled && runtime.id === spec.runtimeId && runtime.revision === spec.runtimeRevision &&
    spec.work.capabilityVersion === runtime.profileVersion &&
    runtime.conformanceId === conformance.id && conformance.runtimeId === runtime.id && conformance.adapterVersion === runtime.adapterVersion &&
    conformance.mode === runtime.mode && conformance.profileVersion === runtime.profileVersion && sameCapabilities(runtime.capabilities, conformance.testedCapabilities) &&
    JSON.stringify(conformance.provider) === JSON.stringify(runtime.provider),
  'GRANT_DENIED', 'The runtime lacks current operator-approved conformance for its declared profile');
  invariant(instant(conformance.observedAt) <= instant(input.now) && instant(conformance.expiresAt) > instant(input.now) &&
    runtimeConformanceCheckIds.every((id) => conformance.checks.some((check) => check.id === id && check.result === 'passed')),
  'GRANT_DENIED', 'Required runtime conformance checks are absent, failed, or expired');
  invariant(input.conformanceEvidence.length === conformance.evidenceArtifactIds.length && sameValues(input.conformanceEvidence.map((artifact) => artifact.id), conformance.evidenceArtifactIds),
    'GRANT_DENIED', 'Conformance requires its exact durable evidence artifacts');
  for (const raw of input.conformanceEvidence) {
    const artifact = ArtifactVersionSchema.parse(raw); assertScope(spec.scope, artifact.scope);
    invariant(artifact.createdBy.kind !== 'agent' && sameDigest(artifact.digest, await engineeringDigest(artifact.body)), 'GRANT_DENIED', 'Runtime self-reporting or changed evidence cannot establish conformance');
    const report = RuntimeConformanceEvidenceSchema.parse(JSON.parse(artifact.body));
    invariant(report.runtimeId === runtime.id && report.adapterVersion === runtime.adapterVersion && report.mode === runtime.mode &&
      report.evidenceKind === conformance.evidenceKind && report.profileVersion === runtime.profileVersion && JSON.stringify(report.provider) === JSON.stringify(runtime.provider) &&
      runtimeConformanceCheckIds.every((id) => report.checks.filter((check) => check.id === id && check.result === 'passed').length === 1),
    'GRANT_DENIED', 'The durable conformance report does not establish these exact runtime claims');
  }
  const required = spec.requiredCapabilities; const actual = runtime.capabilities;
  const subscriptionProvider = runtime.mode === 'provider' && runtime.provider && 'authentication' in runtime.provider && runtime.provider.authentication === 'chatgpt-plan';
  invariant(runtime.mode === 'fixture' || subscriptionProvider ? reservation.moneyStatus === 'not-applicable' && reservation.costMinor === 0 : reservation.moneyStatus !== 'not-applicable',
    'BUDGET_EXHAUSTED', 'Fixture and provider execution require distinct explicit monetary accounting');
  invariant(runtime.mode !== 'provider' || subscriptionProvider || runtime.provider && 'reservationMinor' in runtime.provider && reservation.costMinor === runtime.provider.reservationMinor && reservation.costMinor > 0,
    'BUDGET_EXHAUSTED', 'Provider execution requires its exact positive operator-configured monetary reservation');
  invariant(Boolean(reservation.subscription) === Boolean(subscriptionProvider) && (!reservation.subscription || reservation.subscription.purpose === 'engineering' && reservation.subscription.agentId === spec.work.assignee.id && reservation.subscription.model === runtime.provider?.model),
    'GRANT_DENIED', 'Subscription engineering requires its exact owner consent, agent and model binding');
  invariant(!subscriptionProvider || runtime.provider && 'connection' in runtime.provider && JSON.stringify(runtime.provider.connection) === JSON.stringify(reservation.subscription?.connection),
    'GRANT_DENIED', 'Subscription conformance belongs to the exact admitted account connection');
  invariant((!required.structuredOutput || actual.structuredOutput) && actual.interrupt && (!required.interrupt || actual.interrupt) &&
    actual.toolAuthorization !== 'none' && (required.toolAuthorization === 'none' || actual.toolAuthorization === required.toolAuthorization) &&
    (required.resume === 'none' || actual.resume === required.resume) && (required.usage === 'unavailable' || actual.usage === required.usage) &&
    actual.isolationProfiles.includes(runtime.profileVersion) && required.isolationProfiles.every((profile) => actual.isolationProfiles.includes(profile)),
  'GRANT_DENIED', 'The selected runtime cannot satisfy the mandatory engineering capabilities');
  const configured = EngineeringPathPolicySchema.parse(input.repository.pathPolicy);
  invariant(input.repository.id === spec.repositoryId && input.repository.revision === spec.repositoryRevision && input.repository.baseCommit === spec.baseCommit &&
    configured.version === spec.pathPolicy.version && sameValues(configured.protectedPaths, spec.pathPolicy.protectedPaths) &&
    spec.pathPolicy.allowedPaths.every((path) => configured.allowedPaths.includes(path)),
  'GRANT_DENIED', 'The repository revision, base, or configured path permissions changed');
  const { digest: _digest, ...contextManifest } = bundle;
  invariant(sameDigest(bundle.digest, await engineeringDigest(JSON.stringify(ContextManifestSchema.parse(contextManifest)))) &&
    bundle.id === spec.contextBundleId && sameDigest(bundle.digest, spec.contextBundleDigest) && bundle.runId === reservation.executionId &&
    bundle.workItemId === spec.work.id && bundle.workRevision === spec.work.revision && bundle.objective === spec.work.objective &&
    sameActor(bundle.actor, spec.work.assignee) && sameActor(bundle.issuedBy, spec.work.accountableOwner),
  'IMMUTABLE_VERSION', 'The exact engineering context no longer matches its work and attempt');
  const declared = [...bundle.sources, ...bundle.omissions];
  invariant(input.sources.length === declared.length && new Set(input.sources.map((source) => `${source.kind}:${source.id}`)).size === input.sources.length,
    'AUDIENCE_MISMATCH', 'Every included or omitted source requires unique current authority');
  for (const source of declared) {
    const proof = input.sources.find((candidate) => candidate.kind === source.kind && candidate.id === source.id && candidate.revision === source.revision);
    invariant(proof, 'AUDIENCE_MISMATCH', 'Current source authority is missing');
    assertPublishAudience(spec.scope, [...new Set([...spec.outputAudience, spec.work.assignee.id, spec.work.accountableOwner.id])], [proof]);
    if ('digest' in source) invariant(sameDigest(source.digest, proof.digest) && sameDigest(source.digest, await engineeringDigest(source.body)), 'IMMUTABLE_VERSION', 'Engineering source content changed');
  }
  invariant(sameValues(input.sources.filter((source) => source.kind === 'artifact').map((source) => source.digest.replace(/^sha256:/, '')), spec.work.inputArtifactDigests.map((digest) => digest.replace(/^sha256:/, ''))),
    'IMMUTABLE_VERSION', 'The specification must bind all included and omitted input artifact digests');
  const expectedArtifactIds = [...new Set([...(input.currentWork.inputArtifactIds ?? []),
    ...acceptedRequirements.flatMap((record) => [record.artifact.id, record.sourceArtifact.id])])];
  invariant(sameValues(input.sources.filter((source) => source.kind === 'artifact').map((source) => source.id), expectedArtifactIds),
    'IMMUTABLE_VERSION', 'Current work input selection differs from the engineering context');
  if (spec.work.origin) {
    const origin = spec.work.origin;
    const source = bundle.sources.find((entry) => entry.kind === 'message' && entry.id === origin.messageId);
    const omitted = bundle.omissions.some((entry) => entry.kind === 'message' && entry.id === origin.messageId && entry.revision === origin.messageRevision);
    invariant(omitted || source && source.revision === origin.messageRevision && source.channelId === origin.channelId && source.threadId === origin.threadId,
      'IMMUTABLE_VERSION', 'The engineering context lost its exact conversation origin');
  }
  invariant(reservation.executionKind === 'engineering' && reservation.workItemId === spec.work.id && reservation.id === spec.work.budgetReservationId &&
    reservation.budgetId === input.budget.id && grant.id === spec.work.executionGrantId && sameActor(grant.issuedBy, spec.work.accountableOwner),
  'GRANT_DENIED', 'Engineering requires its own reserved attempt and current mandate');
  assertGrant(grant, { scope: spec.scope, actor: spec.work.assignee, operation: 'repository.readFiles', targetId: spec.repositoryId,
    environment: 'development', grantGeneration: grant.revocationGeneration, estimatedCostMinor: reservation.costMinor, estimatedRuntimeSeconds: reservation.runtimeSeconds }, input.now);
}

const bindingKeys = ['subscription', 'scope', 'specId', 'specDigest', 'workItemId', 'workRevision', 'runId', 'attemptId', 'actor', 'runtimeId', 'runtimeRevision', 'adapterVersion', 'mode', 'conformanceId', 'repositoryId', 'repositoryRevision', 'baseCommit', 'baseAdoption', 'contextBundleId', 'contextBundleDigest', 'budgetReservationId', 'grantId', 'grantGeneration', 'workspaceId', 'workerId', 'fencingGeneration', 'deadlineAt'] as const;
function assertBinding(attempt: EngineeringAttempt, record: Pick<EngineeringAttempt, typeof bindingKeys[number]>): void {
  for (const key of bindingKeys) invariant(JSON.stringify(attempt[key]) === JSON.stringify(record[key]), 'STALE_FENCE', `The engineering ${key} binding changed`);
}
function assertSpecAttempt(spec: EngineeringSpec, attempt: EngineeringAttempt): void {
  assertScope(spec.scope, attempt.scope);
  invariant(attempt.specId === spec.id && sameDigest(attempt.specDigest, spec.digest) && attempt.workItemId === spec.work.id && attempt.workRevision === spec.work.revision &&
    sameActor(attempt.actor, spec.work.assignee) && attempt.runtimeId === spec.runtimeId && attempt.runtimeRevision === spec.runtimeRevision &&
    attempt.repositoryId === spec.repositoryId && attempt.repositoryRevision === spec.repositoryRevision && attempt.baseCommit === spec.baseCommit && JSON.stringify(attempt.baseAdoption) === JSON.stringify(spec.baseAdoption) &&
    attempt.contextBundleId === spec.contextBundleId && sameDigest(attempt.contextBundleDigest, spec.contextBundleDigest) &&
    attempt.grantId === spec.work.executionGrantId && attempt.budgetReservationId === spec.work.budgetReservationId,
  'STALE_FENCE', 'The engineering attempt does not match its immutable specification');
}
export interface EngineeringAuthorityInput extends EngineeringEligibilityInput {
  attempt: EngineeringAttempt;
  request: EngineeringBrokerRequest;
  action: EngineeringBrokerAction;
}
/** Called before effects, with current server records. This does not inspect a real filesystem. */
export async function assertEngineeringAttemptAuthority(input: EngineeringAuthorityInput): Promise<void> {
  await assertEngineeringEligibility(input);
  const attempt = EngineeringAttemptSchema.parse(input.attempt);
  const request = EngineeringBrokerRequestSchema.parse(input.request);
  const action = EngineeringBrokerActionSchema.parse(input.action);
  assertSpecAttempt(input.spec, attempt); assertBinding(attempt, request);
  invariant(JSON.stringify(attempt.subscription) === JSON.stringify(BudgetReservationSchema.parse(input.reservation).subscription), 'STALE_FENCE', 'The attempt lost its exact admitted subscription authority');
  invariant(attempt.status === 'dispatched' && attempt.mode === input.runtime.mode && attempt.adapterVersion === input.runtime.adapterVersion && attempt.conformanceId === input.conformance.id &&
    attempt.attemptId === input.reservation.attemptId && attempt.grantGeneration === input.grant.revocationGeneration && attempt.deadlineAt === input.reservation.deadlineAt,
  'STALE_FENCE', 'The attempt no longer owns its exact runtime, grant, reservation, and deadline');
  assertReservationAuthority(input.budget, input.reservation, { executionId: attempt.runId, attemptId: attempt.attemptId, workerId: attempt.workerId, fencingGeneration: attempt.fencingGeneration, now: input.now });
  invariant(request.operation === action.operation && sameDigest(request.bodyDigest, await engineeringDigest(JSON.stringify(action))) &&
    request.expectedCheckpointDigest === (attempt.checkpointDigest ?? null), 'IMMUTABLE_VERSION', 'The broker action or checkpoint anchor changed');
  const paths = action.operation === 'repository.readFiles' ? action.paths : action.operation === 'workspace.applyChanges' ? action.edits.map((edit) => edit.path) : [];
  invariant(paths.every((path) => input.spec.pathPolicy.allowedPaths.includes(path)), 'GRANT_DENIED', 'The broker request contains a path outside the exact file allowlist');
  assertGrant(input.grant, { scope: attempt.scope, actor: attempt.actor, operation: action.operation,
    targetId: action.operation === 'repository.readFiles' ? input.spec.repositoryId : attempt.workspaceId,
    environment: 'development', grantGeneration: attempt.grantGeneration, estimatedCostMinor: 0, estimatedRuntimeSeconds: 0 }, input.now);
}

export async function engineeringFileManifest(files: readonly EngineeringFile[]) {
  invariant(files.length > 0 && files.length <= 256, 'GRANT_DENIED', 'Engineering source must contain at most 256 regular files');
  const parsed = files.map((file) => EngineeringFileSchema.parse(file));
  const paths = parsed.map((file) => file.path).sort();
  invariant(new Set(paths).size === paths.length && !paths.some((path, index) => paths.slice(index + 1).some((next) => next.startsWith(`${path}/`))), 'GRANT_DENIED', 'Source paths must be unique files without directory collisions');
  let bytes = 0;
  const entries = [];
  for (const file of parsed.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)) {
    const byteLength = new TextEncoder().encode(file.body).byteLength; bytes += byteLength;
    invariant(bytes <= 5_000_000, 'GRANT_DENIED', 'Engineering source exceeds the 5 MB profile');
    entries.push({ path: file.path, digest: await engineeringDigest(file.body), byteLength });
  }
  return EngineeringManifestSchema.parse(entries);
}

/** Produces validated next bytes only. The future broker must independently lstat/no-follow real files. */
export async function validateEngineeringEdits(input: EngineeringAuthorityInput & { files: readonly EngineeringFile[] }): Promise<EngineeringFile[]> {
  await assertEngineeringAttemptAuthority(input);
  const action = EngineeringBrokerActionSchema.parse(input.action);
  invariant(action.operation === 'workspace.applyChanges', 'GRANT_DENIED', 'File changes require the applyChanges operation');
  const current = await engineeringFileManifest(input.files);
  const files = new Map(input.files.map((file) => [file.path, { ...file }]));
  for (const edit of action.edits) {
    const prior = current.find((file) => file.path === edit.path);
    invariant(prior ? edit.expectedDigest !== null && sameDigest(prior.digest, edit.expectedDigest) : edit.expectedDigest === null,
      'REVISION_CONFLICT', 'The edit anchor does not match the current file or explicit absence');
    files.set(edit.path, { path: edit.path, kind: 'regular', body: edit.content });
  }
  const next = [...files.values()].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  await engineeringFileManifest(next);
  return next;
}

/** Immutable binding/content validation; publication still needs current attempt authority. */
export async function assertEngineeringCheckpoint(input: {
  spec: EngineeringSpec; attempt: EngineeringAttempt; checkpoint: WorkspaceCheckpoint;
  patchArtifact: ArtifactVersion; files: readonly EngineeringFile[]; previous?: WorkspaceCheckpoint;
}): Promise<void> {
  const spec = EngineeringSpecSchema.parse(input.spec); const attempt = EngineeringAttemptSchema.parse(input.attempt);
  const checkpoint = WorkspaceCheckpointSchema.parse(input.checkpoint); const artifact = ArtifactVersionSchema.parse(input.patchArtifact);
  invariant(sameDigest(spec.digest, await engineeringDigest(engineeringSpecPayload(spec))), 'IMMUTABLE_VERSION', 'The checkpoint specification changed');
  assertSpecAttempt(spec, attempt); assertBinding(attempt, checkpoint); assertScope(spec.scope, artifact.scope);
  invariant(samePrerequisiteBinding(artifact.prerequisiteBinding, spec.work.prerequisiteBinding),
    'IMMUTABLE_VERSION', 'The engineering patch must retain the specification’s original prerequisite receipt');
  const files = await engineeringFileManifest(input.files);
  invariant(engineeringManifestPayload(checkpoint.files) === engineeringManifestPayload(files) && sameDigest(checkpoint.sourceDigest, await engineeringDigest(engineeringManifestPayload(files))) &&
    sameDigest(checkpoint.digest, await engineeringDigest(engineeringCheckpointPayload(checkpoint))), 'IMMUTABLE_VERSION', 'The workspace checkpoint or source bytes changed');
  invariant(checkpoint.patchArtifactId === artifact.id && sameDigest(checkpoint.patchDigest, artifact.digest) && sameDigest(artifact.digest, await engineeringDigest(artifact.body)) &&
    artifact.workItemId === spec.work.id && artifact.sourceRevision === spec.work.revision && artifact.contextBundleId === spec.contextBundleId && artifact.attributionComplete === true &&
    sameActor(checkpoint.createdBy, attempt.actor) && sameActor(artifact.createdBy, attempt.actor) && checkpoint.contributors.some((actor) => sameActor(actor, attempt.actor)) &&
    sameValues(actors(checkpoint.contributors), actors(artifact.contributors ?? [])), 'IMMUTABLE_VERSION', 'The checkpoint requires exact durable patch attribution and context');
  invariant(sameValues(checkpoint.audience, spec.outputAudience) && sameValues(artifact.audience, spec.outputAudience), 'AUDIENCE_MISMATCH', 'The checkpoint cannot alter the approved output audience');
  invariant(checkpoint.previousDigest === (input.previous?.digest ?? null) && checkpoint.previousDigest === (attempt.checkpointDigest ?? null), 'REVISION_CONFLICT', 'The prior durable checkpoint anchor changed');
  if (input.previous) {
    const previous = WorkspaceCheckpointSchema.parse(input.previous); assertBinding(attempt, previous);
    invariant(attempt.checkpointId === previous.id && sameDigest(previous.digest, await engineeringDigest(engineeringCheckpointPayload(previous))) &&
      previous.contributors.every((actor) => checkpoint.contributors.some((current) => sameActor(actor, current))),
    'IMMUTABLE_VERSION', 'Earlier checkpoint identity or contributor history was lost');
  }
}

/** Validates a receipt against supervisor-observed immutable operation intent, never raw caller Git refs. */
export async function assertEngineeringCandidateReceipt(input: {
  spec: EngineeringSpec; attempt: EngineeringAttempt; checkpoint: WorkspaceCheckpoint; receipt: RepositoryCandidateReceipt;
  expectedOperationId: string; expectedCandidateCommit: string; expectedCandidateRefId: string;
}): Promise<void> {
  const spec = EngineeringSpecSchema.parse(input.spec); const attempt = EngineeringAttemptSchema.parse(input.attempt);
  const checkpoint = WorkspaceCheckpointSchema.parse(input.checkpoint); const receipt = RepositoryCandidateReceiptSchema.parse(input.receipt);
  invariant(sameDigest(spec.digest, await engineeringDigest(engineeringSpecPayload(spec))), 'IMMUTABLE_VERSION', 'The candidate specification changed');
  assertSpecAttempt(spec, attempt); assertBinding(attempt, checkpoint); assertBinding(attempt, receipt);
  invariant(sameDigest(checkpoint.digest, await engineeringDigest(engineeringCheckpointPayload(checkpoint))) && receipt.checkpointId === checkpoint.id && sameDigest(receipt.checkpointDigest, checkpoint.digest) &&
    receipt.operationId === input.expectedOperationId && receipt.candidateCommit === input.expectedCandidateCommit && receipt.candidateRefId === input.expectedCandidateRefId &&
    sameDigest(receipt.sourceDigest, checkpoint.sourceDigest) && engineeringManifestPayload(receipt.files) === engineeringManifestPayload(checkpoint.files) &&
    sameValues(actors(receipt.contributors), actors(checkpoint.contributors)) && sameValues(receipt.audience, checkpoint.audience),
  'IMMUTABLE_VERSION', 'The candidate receipt differs from its exact checkpoint, operation, or attribution');
}
