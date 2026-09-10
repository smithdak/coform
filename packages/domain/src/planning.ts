import type { WorkItem } from '@coform/contracts';
import { invariant } from './errors.js';
import { assertScope } from './authorization.js';

export interface DependencyNode {
  id: string;
  dependencyIds: readonly string[];
}

/** Scheduling edges must form a closed DAG. Other graph edge types do not use this validator. */
export function assertValidDag(nodes: readonly DependencyNode[]): void {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  invariant(byId.size === nodes.length, 'DEPENDENCY_CYCLE', 'The plan contains duplicate work identifiers');
  const indegree = new Map<string, number>();
  const dependants = new Map<string, string[]>();
  for (const node of nodes) {
    const dependencies = new Set(node.dependencyIds);
    indegree.set(node.id, dependencies.size);
    for (const dependencyId of dependencies) {
      invariant(byId.has(dependencyId), 'DEPENDENCY_MISSING', `Dependency ${dependencyId} is missing from the plan`);
      const children = dependants.get(dependencyId) ?? [];
      children.push(node.id);
      dependants.set(dependencyId, children);
    }
  }
  const ready = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  let visited = 0;
  for (let cursor = 0; cursor < ready.length; cursor += 1) {
    const id = ready[cursor];
    if (id === undefined) continue;
    visited += 1;
    for (const child of dependants.get(id) ?? []) {
      const remaining = (indegree.get(child) ?? 0) - 1;
      indegree.set(child, remaining);
      if (remaining === 0) ready.push(child);
    }
  }
  invariant(visited === nodes.length, 'DEPENDENCY_CYCLE', 'Scheduling dependencies must not contain a cycle');
}

export function assertDependenciesReady(work: WorkItem, dependencies: readonly WorkItem[]): void {
  for (const id of new Set(work.dependencyIds)) {
    invariant(id !== work.id, 'DEPENDENCY_CYCLE', 'Work cannot depend on itself');
    const dependency = dependencies.find((candidate) => candidate.id === id);
    invariant(dependency, 'DEPENDENCY_MISSING', `Dependency ${id} is missing`);
    assertScope(work.scope, dependency.scope);
    invariant(dependency.status === 'completed', 'DEPENDENCY_NOT_READY', `Dependency ${id} is not complete`);
  }
}

export function runnableWork(items: readonly WorkItem[]): WorkItem[] {
  assertValidDag(items);
  return items.filter((work) => work.status === 'ready' && work.acceptanceRequirementVersions.length > 0 &&
    work.dependencyIds.every((id) => {
      const dependency = items.find((candidate) => candidate.id === id);
      if (!dependency) return false;
      assertScope(work.scope, dependency.scope);
      return dependency.status === 'completed';
    }),
  );
}
