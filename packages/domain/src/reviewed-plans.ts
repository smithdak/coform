import {
  MAX_DEPENDENCY_CLOSURE, MAX_DEPENDENCY_DEPTH, MAX_DIRECT_PREREQUISITES,
  PrerequisiteAcceptanceBindingSchema, PrerequisiteAcceptanceRefSchema, PrerequisiteSelectionSchema,
  ReviewedDependencyPlanDecisionSchema, ReviewedDependencyPlanRevisionSchema,
  businessBindingPayload, planningDigest, prerequisiteBindingPayload, prerequisiteDecisionPayload,
  prerequisiteSelectionPayload, reviewedDependencyPlanDecisionPayload, reviewedDependencyPlanPayload, samePrerequisiteBinding,
  type AcceptedRequirementRecords, type ArtifactVersion, type Decision, type Evidence, type Scope,
  type PrerequisiteAcceptanceBinding, type PrerequisiteAcceptanceBindingRef, type PrerequisiteAcceptanceRef,
  type PrerequisiteAcceptedWork, type PrerequisiteSelection,
  type ReviewedDependencyPlanDecision, type ReviewedDependencyPlanRevision, type WorkItem,
} from '@coform/contracts';
import { assertAcceptance } from './acceptance.js';
import { assertScope } from './authorization.js';
import { instant, invariant } from './errors.js';
import { assertAcceptedRequirements, assertHistoricalBusinessBinding } from './requirements.js';

const sameDigest = (a: string, b: string) => a.replace(/^sha256:/, '') === b.replace(/^sha256:/, '');
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().every((id, index) => id === [...b].sort()[index]);
const refOf = (binding: PrerequisiteAcceptanceBinding): PrerequisiteAcceptanceBindingRef => ({ id: binding.id, digest: binding.digest });

export interface CurrentPrerequisiteRecords {
  work: WorkItem;
  artifact: ArtifactVersion;
  decision: Decision;
  evidence: readonly Evidence[];
  requirements: readonly AcceptedRequirementRecords[];
}
export interface RetainedPrerequisiteRecords extends Omit<CurrentPrerequisiteRecords, 'work'> { acceptedWork: PrerequisiteAcceptedWork }
export type PrerequisiteAcceptanceRecords = CurrentPrerequisiteRecords | RetainedPrerequisiteRecords;

/** Actual immutable rows and body bytes are required; a completed flag alone is never sufficient. */
export async function prerequisiteAcceptance(records: PrerequisiteAcceptanceRecords): Promise<PrerequisiteAcceptanceRef> {
  const { artifact, decision, evidence, requirements } = records;
  let accepted: PrerequisiteAcceptedWork;
  if ('work' in records) {
    const work = records.work;
    assertScope(work.scope, artifact.scope);
    invariant(work.status === 'completed' && work.customerAcceptance === 'accepted' && work.artifactVersionId === artifact.id && work.businessBinding,
      'DEPENDENCY_NOT_READY', 'The prerequisite requires an exact completed and customer-accepted candidate');
    invariant(work.revision === decision.workRevision + 1, 'STALE_ACCEPTANCE', 'The acceptance decision must immediately precede the completed work revision');
    accepted = {
      id: work.id, completedWorkRevision: work.revision, decisionWorkRevision: decision.workRevision,
      assignee: work.assignee, businessBinding: work.businessBinding, dependencyIds: work.dependencyIds,
      ...(work.reviewPolicy ? { reviewPolicy: work.reviewPolicy } : {}),
      ...(work.documentProfile ? { documentProfile: work.documentProfile } : {}),
      ...(work.dependencyPlanBinding ? { dependencyPlanBinding: work.dependencyPlanBinding } : {}),
      ...(work.prerequisiteBinding ? { prerequisiteBinding: work.prerequisiteBinding } : {}),
    };
  } else accepted = records.acceptedWork;
  invariant(sameDigest(await planningDigest(artifact.body), artifact.digest), 'IMMUTABLE_VERSION', 'The prerequisite artifact body differs from its immutable digest');
  const binding = accepted.businessBinding;
  assertAcceptance({
    id: accepted.id, scope: artifact.scope, revision: accepted.decisionWorkRevision, assignee: accepted.assignee,
    artifactVersionId: artifact.id, businessBinding: binding, acceptanceRequirementVersions: binding.requirements.map((ref) => ref.versionId),
    planRevision: binding.planRevision, policyVersion: binding.policyVersion, dependencyIds: accepted.dependencyIds,
    ...(accepted.reviewPolicy ? { reviewPolicy: accepted.reviewPolicy } : {}),
    ...(accepted.documentProfile ? { documentProfile: accepted.documentProfile } : {}),
    ...(accepted.dependencyPlanBinding ? { dependencyPlanBinding: accepted.dependencyPlanBinding } : {}),
    ...(accepted.prerequisiteBinding ? { prerequisiteBinding: accepted.prerequisiteBinding } : {}),
  }, { artifact, decision, evidence, requirements });
  return PrerequisiteAcceptanceRefSchema.parse({ work: accepted, decisionId: decision.id,
    decisionDigest: await planningDigest(prerequisiteDecisionPayload(decision)), artifactVersionId: artifact.id, artifactDigest: artifact.digest });
}

export async function assertReviewedDependencyPlan(plan: ReviewedDependencyPlanRevision, decision: ReviewedDependencyPlanDecision): Promise<void> {
  ReviewedDependencyPlanRevisionSchema.parse(plan); ReviewedDependencyPlanDecisionSchema.parse(decision);
  assertScope(plan.scope, decision.scope);
  invariant(sameDigest(plan.digest, await planningDigest(reviewedDependencyPlanPayload(plan))) &&
    sameDigest(decision.digest, await planningDigest(reviewedDependencyPlanDecisionPayload(decision))), 'IMMUTABLE_VERSION', 'The immutable dependency plan or its decision changed');
  invariant(decision.revisionId === plan.id && decision.revisionDigest === plan.digest && instant(decision.createdAt) >= instant(plan.createdAt),
    'STALE_ACCEPTANCE', 'The plan decision must bind this exact proposed revision');
  invariant(decision.outcome === 'accepted', 'ACCEPTANCE_REQUIRED', 'The dependency plan has not been accepted');
  invariant(sameIds(decision.applied.map((node) => node.workItemId), plan.nodes.map((node) => node.workItemId)),
    'STALE_ACCEPTANCE', 'Plan acceptance must apply every changed work item atomically');
  for (const node of plan.nodes) {
    const applied = decision.applied.find((entry) => entry.workItemId === node.workItemId)!;
    invariant(node.businessBinding.planRevision === node.expectedPlanRevision && applied.workRevision === node.expectedWorkRevision + 1 && applied.planRevision === node.expectedPlanRevision + 1,
      'STALE_ACCEPTANCE', 'A reviewed plan advances each affected work and business plan exactly once');
  }
}

export interface ReviewedPlanChangeInput {
  /** Complete reachable graph, including unchanged predecessors. */
  works: readonly WorkItem[];
  acceptedRequirements: readonly { workItemId: string; records: readonly AcceptedRequirementRecords[] }[];
}

/** Open predecessors may be planned; accepted outcomes are required only when capturing a start. */
export async function assertReviewedPlanChange(plan: ReviewedDependencyPlanRevision, input: ReviewedPlanChangeInput): Promise<void> {
  ReviewedDependencyPlanRevisionSchema.parse(plan);
  invariant(sameDigest(plan.digest, await planningDigest(reviewedDependencyPlanPayload(plan))), 'IMMUTABLE_VERSION', 'The proposed dependency plan digest changed');
  invariant(input.works.length <= MAX_DEPENDENCY_CLOSURE && new Set(input.works.map((work) => work.id)).size === input.works.length,
    'DEPENDENCY_CYCLE', 'The complete dependency graph must fit the bounded review profile');
  const works = new Map(input.works.map((work) => [work.id, work]));
  const changed = new Map(plan.nodes.map((node) => [node.workItemId, node]));
  for (const node of plan.nodes) {
    const work = works.get(node.workItemId);
    invariant(work, 'DEPENDENCY_MISSING', 'A changed work item is unavailable'); assertScope(plan.scope, work.scope);
    invariant(['proposed', 'blocked', 'rework'].includes(work.status), 'INVALID_TRANSITION', 'Only idle proposed, blocked, or rework items can receive a reviewed dependency change');
    invariant(work.revision === node.expectedWorkRevision && work.planRevision === node.expectedPlanRevision &&
      work.businessBinding !== undefined && businessBindingPayload(work.businessBinding) === businessBindingPayload(node.businessBinding) && sameIds(work.dependencyIds, node.previousDependencyIds),
    'REVISION_CONFLICT', 'The work or accepted business selection changed after plan proposal');
    const requirements = input.acceptedRequirements.find((item) => item.workItemId === work.id);
    assertAcceptedRequirements(work, requirements?.records ?? []);
  }
  const heights = new Map<string, number>();
  function visit(id: string, path: ReadonlySet<string>): number {
    invariant(!path.has(id), 'DEPENDENCY_CYCLE', 'The reviewed graph contains a cycle');
    const known = heights.get(id); if (known !== undefined) return known;
    const work = works.get(id); invariant(work, 'DEPENDENCY_MISSING', 'The complete reachable dependency graph is required'); assertScope(plan.scope, work.scope);
    const ids = changed.get(id)?.dependencyIds ?? work.dependencyIds;
    invariant(ids.length <= MAX_DIRECT_PREREQUISITES && new Set(ids).size === ids.length, 'DEPENDENCY_CYCLE', 'Dependency edges must be bounded and unique');
    const trail = new Set([...path, id]);
    let height = 0;
    for (const dependency of ids) height = Math.max(height, visit(dependency, trail) + 1);
    invariant(height <= MAX_DEPENDENCY_DEPTH, 'DEPENDENCY_CYCLE', 'The reviewed graph exceeds its bounded dependency depth');
    heights.set(id, height); return height;
  }
  for (const node of plan.nodes) visit(node.workItemId, new Set());
}

export interface PrerequisiteSelectionInput {
  plan: ReviewedDependencyPlanRevision;
  decision: ReviewedDependencyPlanDecision;
  prerequisites: readonly CurrentPrerequisiteRecords[];
  inputArtifacts: readonly ArtifactVersion[];
  requirements: readonly AcceptedRequirementRecords[];
}

async function inputRefs(scope: Scope, ids: readonly string[], artifacts: readonly ArtifactVersion[]): Promise<{ id: string; digest: string }[]> {
  invariant(sameIds(ids, artifacts.map((artifact) => artifact.id)) && new Set(ids).size === ids.length,
    'IMMUTABLE_VERSION', 'The original explicit input artifact selection must be exact');
  const refs: { id: string; digest: string }[] = [];
  for (const artifact of artifacts) {
    assertScope(scope, artifact.scope);
    invariant(sameDigest(artifact.digest, await planningDigest(artifact.body)), 'IMMUTABLE_VERSION', 'An explicit input artifact body differs from its digest');
    refs.push({ id: artifact.id, digest: artifact.digest });
  }
  return refs.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

async function assertSelectedPlan(work: Pick<WorkItem, 'id' | 'scope' | 'planRevision' | 'businessBinding' | 'dependencyIds' | 'dependencyPlanBinding'>,
  plan: ReviewedDependencyPlanRevision, decision: ReviewedDependencyPlanDecision): Promise<void> {
  await assertReviewedDependencyPlan(plan, decision); assertScope(work.scope, plan.scope);
  const ref = work.dependencyPlanBinding;
  invariant(ref && ref.revisionId === plan.id && ref.revisionDigest === plan.digest && ref.decisionId === decision.id && ref.decisionDigest === decision.digest,
    'STALE_ACCEPTANCE', 'The current work must retain its exact accepted dependency plan and decision');
  const node = plan.nodes.find((entry) => entry.workItemId === work.id);
  const applied = decision.applied.find((entry) => entry.workItemId === work.id);
  invariant(node && applied && applied.planRevision === work.planRevision && work.businessBinding && sameIds(node.dependencyIds, work.dependencyIds) &&
    businessBindingPayload({ ...node.businessBinding, planRevision: applied.planRevision }) === businessBindingPayload(work.businessBinding),
    'STALE_ACCEPTANCE', 'The selected dependencies or business plan differ from their accepted plan revision');
}

export async function createPrerequisiteSelection(work: WorkItem, input: PrerequisiteSelectionInput): Promise<PrerequisiteSelection> {
  await assertSelectedPlan(work, input.plan, input.decision);
  const businessBinding = assertAcceptedRequirements(work, input.requirements);
  invariant(sameIds(work.dependencyIds, input.prerequisites.map((records) => records.work.id)), 'DEPENDENCY_NOT_READY', 'Every selected prerequisite requires its actual accepted outcome');
  for (const records of input.prerequisites) assertScope(work.scope, records.work.scope);
  const prerequisites = await Promise.all(input.prerequisites.map(prerequisiteAcceptance));
  return PrerequisiteSelectionSchema.parse({ schemaVersion: 1, scope: work.scope, work: {
    id: work.id, planRevision: work.planRevision, accountableOwner: work.accountableOwner, assignee: work.assignee,
    ...(work.origin ? { origin: work.origin } : {}), inputArtifacts: await inputRefs(work.scope, work.inputArtifactIds ?? [], input.inputArtifacts),
    businessBinding, dependencyPlanBinding: work.dependencyPlanBinding,
  }, prerequisites });
}

export interface CurrentPrerequisitesInput extends PrerequisiteSelectionInput { binding: PrerequisiteAcceptanceBinding }
export interface RetainedPrerequisitesInput extends Omit<PrerequisiteSelectionInput, 'prerequisites'> {
  binding: PrerequisiteAcceptanceBinding;
  prerequisites: readonly RetainedPrerequisiteRecords[];
}

export async function assertPrerequisiteBindingIntegrity(binding: PrerequisiteAcceptanceBinding): Promise<void> {
  PrerequisiteAcceptanceBindingSchema.parse(binding); assertScope(binding.scope, binding.selection.scope);
  invariant(sameDigest(binding.selectionDigest, await planningDigest(prerequisiteSelectionPayload(binding.selection))) &&
    sameDigest(binding.digest, await planningDigest(prerequisiteBindingPayload(binding))), 'IMMUTABLE_VERSION', 'The captured prerequisite selection or immutable receipt changed');
}

export async function assertCurrentPrerequisites(work: WorkItem, input: CurrentPrerequisitesInput): Promise<void> {
  await assertPrerequisiteBindingIntegrity(input.binding); assertScope(work.scope, input.binding.scope);
  invariant(samePrerequisiteBinding(work.prerequisiteBinding, refOf(input.binding)), 'STALE_ACCEPTANCE', 'Execution must retain the current captured prerequisite receipt');
  invariant(work.revision >= input.binding.capturedWorkRevision && instant(input.binding.createdAt) >= instant(input.decision.createdAt) &&
    input.prerequisites.every((records) => instant(input.binding.createdAt) >= instant(records.decision.createdAt)),
  'IMMUTABLE_VERSION', 'A captured start cannot precede its reviewed plan or accepted prerequisites');
  const selection = await createPrerequisiteSelection(work, input);
  invariant(prerequisiteSelectionPayload(selection) === prerequisiteSelectionPayload(input.binding.selection),
    'STALE_ACCEPTANCE', 'The work owner, source selection, plan, or exact accepted prerequisites changed after capture');
}

/** Historical source access is authorized by the caller; no current predecessor assignment/status is consulted. */
export async function assertRetainedPrerequisites(scope: Scope, input: RetainedPrerequisitesInput): Promise<void> {
  const { binding } = input; await assertPrerequisiteBindingIntegrity(binding); assertScope(scope, binding.scope);
  const selection = binding.selection;
  const applied = input.decision.applied.find((node) => node.workItemId === selection.work.id);
  invariant(applied && binding.capturedWorkRevision >= applied.workRevision && instant(binding.createdAt) >= instant(input.decision.createdAt) &&
    input.prerequisites.every((records) => instant(binding.createdAt) >= instant(records.decision.createdAt)),
  'IMMUTABLE_VERSION', 'The retained start must follow its plan application and original prerequisite decisions');
  await assertSelectedPlan({ ...selection.work, scope, dependencyIds: selection.prerequisites.map((ref) => ref.work.id) }, input.plan, input.decision);
  assertHistoricalBusinessBinding(scope, selection.work.businessBinding, input.requirements);
  const actualInputs = await inputRefs(scope, selection.work.inputArtifacts.map((ref) => ref.id), input.inputArtifacts);
  invariant(JSON.stringify(actualInputs) === JSON.stringify([...selection.work.inputArtifacts].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    'IMMUTABLE_VERSION', 'Retained input artifact identities changed');
  invariant(sameIds(selection.prerequisites.map((ref) => ref.work.id), input.prerequisites.map((records) => records.acceptedWork.id)),
    'DEPENDENCY_NOT_READY', 'Original prerequisite acceptance records are required for retained observation');
  for (const records of input.prerequisites) assertScope(scope, records.artifact.scope);
  const refs = await Promise.all(input.prerequisites.map(prerequisiteAcceptance));
  invariant(prerequisiteSelectionPayload({ ...selection, prerequisites: refs }) === prerequisiteSelectionPayload(selection),
    'IMMUTABLE_VERSION', 'The retained prerequisite receipt or original acceptance independence changed');
}

export function requiresPrerequisiteBinding(work: Pick<WorkItem, 'dependencyIds' | 'dependencyPlanBinding' | 'prerequisiteBinding'>): boolean {
  return work.dependencyPlanBinding !== undefined || work.prerequisiteBinding !== undefined || work.dependencyIds.length > 0;
}

/** Use at admission identity boundaries in addition to actual-record Current/Retained validation. */
export function assertPrerequisiteReference(work: Pick<WorkItem, 'dependencyIds' | 'dependencyPlanBinding' | 'prerequisiteBinding'>, reference: PrerequisiteAcceptanceBindingRef | undefined): void {
  invariant(!requiresPrerequisiteBinding(work) || work.dependencyPlanBinding !== undefined && work.prerequisiteBinding !== undefined,
    'DEPENDENCY_NOT_READY', 'A reviewed plan, including a reviewed empty set, requires captured prerequisite acceptance');
  invariant(samePrerequisiteBinding(work.prerequisiteBinding, reference), 'STALE_ACCEPTANCE', 'The execution or candidate prerequisite receipt differs from current work');
}
