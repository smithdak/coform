import { describe, expect, it } from 'vitest';
import {
  ContextManifestSchema, CreateDependencyPlanSchema, DependencyPlanBindingSchema,
  PrerequisiteAcceptedWorkSchema, PrerequisiteSelectionSchema, WorkReadinessSchema,
  planningDigest, prerequisiteSelectionPayload, type PrerequisiteSelection,
} from '../src/index.js';

const hash = 'a'.repeat(64);
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const human = { id: 'human', kind: 'human' as const };
const agent = { id: 'agent', kind: 'agent' as const };
const businessBinding = { schemaVersion: 1 as const, planRevision: 2, policyVersion: 'business@1', requirements: [
  { requirementId: 'condition-b', versionId: 'condition-b@1', artifactVersionId: 'condition-body-b', digest: hash, acceptanceId: 'accepted-b' },
  { requirementId: 'condition-a', versionId: 'condition-a@1', artifactVersionId: 'condition-body-a', digest: hash, acceptanceId: 'accepted-a' },
] };
const dependencyPlanBinding = { revisionId: 'plan@1', revisionDigest: hash, decisionId: 'review@1', decisionDigest: hash };
const selection: PrerequisiteSelection = { schemaVersion: 1, scope, work: { id: 'downstream', planRevision: 2, accountableOwner: human, assignee: agent,
  inputArtifacts: [{ id: 'b', digest: hash }, { id: 'a', digest: hash }], businessBinding, dependencyPlanBinding }, prerequisites: [] };

describe('reviewed plan transport and immutable identity', () => {
  it('rejects caller authority, duplicate work changes and duplicated or oversized predecessor sets', () => {
    const body = { expectedAcceptedRevisionId: null, changes: [{ workItemId: 'work', expectedWorkRevision: 2, dependencyIds: ['first'] }], reason: 'Review this ordering' };
    expect(CreateDependencyPlanSchema.parse(body)).toEqual(body);
    expect(CreateDependencyPlanSchema.safeParse({ ...body, accepted: true }).success).toBe(false);
    expect(CreateDependencyPlanSchema.safeParse({ ...body, changes: [body.changes[0], body.changes[0]] }).success).toBe(false);
    for (const ids of [['same', 'same'], Array.from({ length: 9 }, (_, i) => `dependency-${i}`)]) {
      expect(CreateDependencyPlanSchema.safeParse({ ...body, changes: [{ ...body.changes[0], dependencyIds: ids }] }).success).toBe(false);
    }
  });

  it('normalizes only unordered identity sets and omits undefined fields from stable payloads', async () => {
    const reordered = structuredClone(selection);
    reordered.work.inputArtifacts.reverse(); reordered.work.businessBinding.requirements.reverse();
    reordered.work.origin = undefined;
    expect(prerequisiteSelectionPayload(reordered)).toBe(prerequisiteSelectionPayload(selection));
    expect(prerequisiteSelectionPayload(reordered)).not.toContain('undefined');
    expect(await planningDigest(prerequisiteSelectionPayload(JSON.parse(JSON.stringify(selection))))).toBe(await planningDigest(prerequisiteSelectionPayload(selection)));
    expect(selection.work.inputArtifacts[0]!.id).toBe('b');
    expect(selection.work.businessBinding.requirements[0]!.requirementId).toBe('condition-b');
  });

  it('preserves reviewed empty selection identity and requires an exact decision ref', () => {
    expect(PrerequisiteSelectionSchema.parse(selection).prerequisites).toEqual([]);
    expect(DependencyPlanBindingSchema.safeParse({ revisionId: 'plan@1', revisionDigest: hash }).success).toBe(false);
    expect(PrerequisiteSelectionSchema.safeParse({ ...selection, work: { ...selection.work, dependencyPlanBinding: undefined } }).success).toBe(false);
  });

  it('does not display ready or accepted predecessors without their immutable proof', () => {
    const ready = { workItemId: 'work', workRevision: 2, dependencyPlanBinding, requiresBinding: true, status: 'ready', prerequisites: [], selectionDigest: hash };
    expect(WorkReadinessSchema.parse(ready).status).toBe('ready');
    expect(WorkReadinessSchema.safeParse({ ...ready, selectionDigest: undefined }).success).toBe(false);
    expect(WorkReadinessSchema.safeParse({ ...ready, prerequisites: [{ workItemId: 'first', status: 'accepted' }] }).success).toBe(false);
    expect(WorkReadinessSchema.safeParse({ ...ready, status: 'unplanned', selectionDigest: undefined }).success).toBe(false);
    expect(WorkReadinessSchema.parse({ workItemId: 'legacy', workRevision: 1, requiresBinding: false, status: 'unplanned', prerequisites: [] }).status).toBe('unplanned');
  });

  it('retains the actual original assignee and completed-minus-one validation snapshot', () => {
    const snapshot = { id: 'upstream', completedWorkRevision: 4, decisionWorkRevision: 3, assignee: agent, businessBinding, dependencyIds: [] };
    expect(PrerequisiteAcceptedWorkSchema.parse(snapshot).assignee).toEqual(agent);
    expect(PrerequisiteAcceptedWorkSchema.safeParse({ ...snapshot, assignee: undefined }).success).toBe(false);
    expect(PrerequisiteAcceptedWorkSchema.safeParse({ ...snapshot, decisionWorkRevision: 2 }).success).toBe(false);
  });

  it('preserves legacy context serialization and includes a new retained ref in the actual hashed input', async () => {
    const legacy = { id: 'context', scope, runId: 'run', workItemId: 'work', workRevision: 1, actor: agent, issuedBy: human, objective: 'Review the exact inputs', sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: '2026-09-09T12:00:00.000Z' };
    const parsed = ContextManifestSchema.parse(legacy);
    expect(parsed).not.toHaveProperty('prerequisiteBinding');
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(legacy));
    const planned = ContextManifestSchema.parse({ ...legacy, prerequisiteBinding: { id: 'receipt', digest: hash } });
    expect(await planningDigest(JSON.stringify(planned))).not.toBe(await planningDigest(JSON.stringify(parsed)));
  });
});
