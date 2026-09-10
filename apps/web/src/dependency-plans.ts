import { businessBindingPayload, type ReviewedDependencyPlanNode, type WorkItem } from '@coform/contracts';
import type { EngagementData } from './api';
import { currentConditions } from './Conditions';

export const mayProposeDependencies = (work: WorkItem, data: EngagementData) => ['proposed', 'blocked', 'rework'].includes(work.status) && currentConditions(work, data).length > 0;

export interface DependencyDraftNode { work: WorkItem; dependencyIds: string[]; reaffirmOrdering?: boolean }
export function dependencyDiff(previous: readonly string[], proposed: readonly string[]) {
  const before = new Set(previous);
  const after = new Set(proposed);
  return { added: [...after].filter((id) => !before.has(id)).sort(), removed: [...before].filter((id) => !after.has(id)).sort(), unchanged: [...after].filter((id) => before.has(id)).sort() };
}

export function dependencyDraftChanged(nodes: readonly DependencyDraftNode[]) {
  return nodes.some(({ work, dependencyIds }) => { const diff = dependencyDiff(work.dependencyIds, dependencyIds); return diff.added.length > 0 || diff.removed.length > 0; });
}

/** A same-edge revision is intentional only after the human explicitly selects reaffirmation. */
export function dependencyDraftSelection(nodes: readonly DependencyDraftNode[]) {
  return nodes.filter((node) => node.reaffirmOrdering === true || dependencyDraftChanged([node]));
}

export function dependencyPlanReviewNode(work: WorkItem, node: ReviewedDependencyPlanNode): DependencyDraftNode {
  if (work.id !== node.workItemId) throw new Error('This work does not match the retained plan node.');
  return { work: { ...work, revision: node.expectedWorkRevision, planRevision: node.expectedPlanRevision, policyVersion: node.businessBinding.policyVersion, dependencyIds: node.previousDependencyIds, businessBinding: node.businessBinding, acceptanceRequirementVersions: node.businessBinding.requirements.map((ref) => ref.versionId) }, dependencyIds: node.dependencyIds };
}

export function dependencyDraftStale(nodes: readonly DependencyDraftNode[], current: readonly WorkItem[]) {
  return nodes.some(({ work }) => {
    const latest = current.find((item) => item.id === work.id);
    return !latest || latest.revision !== work.revision || latest.planRevision !== work.planRevision || latest.status !== work.status || latest.assignee.id !== work.assignee.id || latest.assignee.kind !== work.assignee.kind || !latest.businessBinding || !work.businessBinding || businessBindingPayload(latest.businessBinding) !== businessBindingPayload(work.businessBinding);
  });
}

/** Local feedback only. The locked server validates the complete authorized closure. */
export function dependencyDraftIssue(nodes: readonly DependencyDraftNode[], visibleWork: readonly WorkItem[]): string | undefined {
  if (!nodes.length) return 'Choose at least one affected work item.';
  if (nodes.length > 32) return 'A plan can change at most 32 work items.';
  if (new Set(nodes.map(({ work }) => work.id)).size !== nodes.length) return 'Each affected work item must appear once.';
  if (nodes.some(({ work, dependencyIds }) => !visibleWork.some((item) => item.id === work.id) || [...work.dependencyIds, ...dependencyIds].some((id) => !visibleWork.some((item) => item.id === id)))) return 'Required work is unavailable. Refresh authorized work before proposing a plan.';
  if (nodes.some(({ work }) => !['proposed', 'blocked', 'rework'].includes(work.status))) return 'Only proposed, blocked, or rework items can change ordering. Ready work needs an explicit move to Blocked first.';
  if (nodes.some(({ dependencyIds }) => dependencyIds.length > 8 || new Set(dependencyIds).size !== dependencyIds.length)) return 'Choose at most eight distinct prerequisites for each work item.';
  if (nodes.some(({ work, dependencyIds }) => dependencyIds.includes(work.id))) return 'A work item cannot depend on itself.';
  const graph = new Map(visibleWork.map((work) => [work.id, work.dependencyIds]));
  for (const node of nodes) graph.set(node.work.id, node.dependencyIds);
  const done = new Set<string>();
  const visiting = new Set<string>();
  let examined = 0;
  const visit = (id: string): 'cycle' | 'limit' | undefined => {
    if (visiting.has(id)) return 'cycle';
    if (done.has(id)) return;
    if (++examined > 256) return 'limit';
    visiting.add(id);
    for (const predecessor of graph.get(id) ?? []) { const issue = visit(predecessor); if (issue) return issue; }
    visiting.delete(id); done.add(id);
  };
  for (const { work } of nodes) {
    const issue = visit(work.id);
    if (issue === 'cycle') return 'These changes introduce a dependency cycle, including existing edges. Review the ordering.';
    if (issue === 'limit') return 'This dependency closure exceeds the 256-work review limit.';
  }
  if (!dependencyDraftSelection(nodes).length) return 'Change at least one prerequisite or explicitly reaffirm the current ordering before proposing a plan.';
  return undefined;
}
