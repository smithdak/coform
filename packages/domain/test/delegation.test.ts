import { expect, test } from 'vitest';
import {
  DelegationAllocationSchema, DelegationMandateSchema, DelegationProposalSchema,
  delegationMandatePayload, delegationProposalPayload, planningDigest, type BudgetReservation,
} from '@coform/contracts';
import { assertDelegationCapacity, assertDelegationChildSelection, assertDelegationMandate, delegatedExecutionGrant, delegationUsage } from '../src/delegation.js';
import { dispatchBudget, markBudgetUncertain, reconcileBudget, releaseBudget, reserveBudget } from '../src/budget.js';
import { agent, budget, human, now, scope, work } from './fixtures.js';

async function fixture() {
  const limits = { costMinor: 100, runtimeSeconds: 240, generations: 2, concurrency: 2 };
  let proposal = DelegationProposalSchema.parse({ version: 1, id: 'proposal', scope, parent: work, inputArtifacts: [], children: [1, 2].map(index => ({ nodeId: `node-${index}`, workItemId: `child-${index}`, title: `Specialist ${index}`, objective: 'Prepare a bounded specialist review.', assignee: { id: `specialist-${index}`, kind: 'agent' }, documentProfile: index === 1 ? 'discovery@1' : 'architecture@1' })), limits, currency: 'USD', expiresAt: '2026-09-09T13:00:00.000Z', reason: 'Review parallel specialist work.', createdBy: human, createdAt: now, digest: '0'.repeat(64) });
  proposal = { ...proposal, digest: await planningDigest(delegationProposalPayload(proposal)) };
  let mandate = DelegationMandateSchema.parse({ version: 1, id: 'mandate', scope, proposalId: proposal.id, proposalDigest: proposal.digest, allocationId: 'allocation', actor: human, reason: 'Approved bounded work.', createdAt: now, rootGrant: { id: 'root-grant', scope, actor: agent, issuedBy: human, operations: ['prepare-document'], targetIds: proposal.children.map(child => child.workItemId), environments: ['shared'], maxCostMinor: limits.costMinor, maxRuntimeSeconds: limits.runtimeSeconds, expiresAt: proposal.expiresAt, revocationGeneration: 0, delegationDepth: 0, maxDelegationDepth: 1 }, digest: '0'.repeat(64) });
  mandate = { ...mandate, digest: await planningDigest(delegationMandatePayload(mandate)) };
  const allocation = DelegationAllocationSchema.parse({ id: mandate.allocationId, scope, mandateId: mandate.id, mandateDigest: mandate.digest, limits, currency: 'USD', createdAt: now });
  const account = { ...budget, runtimeLimitSeconds: 1000, limitMinor: 1000 };
  const first = reserveBudget(account, { parentAllocationId: allocation.id, id: 'reservation-1', workItemId: 'child-1', executionKind: 'document', executionId: 'run-1', attemptId: 'attempt-1', fencingGeneration: 1, runtimeSeconds: 120, costMinor: 50, moneyApplies: true, now });
  const second = reserveBudget(first.budget, { parentAllocationId: allocation.id, id: 'reservation-2', workItemId: 'child-2', executionKind: 'document', executionId: 'run-2', attemptId: 'attempt-2', fencingGeneration: 1, runtimeSeconds: 120, costMinor: 50, moneyApplies: true, now });
  return { proposal, mandate, allocation, first, second, ids: proposal.children.map(child => child.workItemId) };
}

test('reviewed root authorizes only child subsets and never reserves a second global hold', async () => {
  const f = await fixture(); await assertDelegationMandate(f.proposal, f.mandate, f.allocation, now);
  const usage = assertDelegationCapacity(f.allocation, f.ids, [f.first.reservation, f.second.reservation]);
  expect(usage).toEqual({ costMinor: 100, runtimeSeconds: 240, generations: 2, concurrency: 2, unknownMoney: 0 });
  expect(f.second.budget).toMatchObject({ reservedMinor: 100, reservedRuntimeSeconds: 240, activeReservations: 2 });
  const grant = delegatedExecutionGrant(f.mandate, f.proposal.children[0]!, f.first.reservation, { id: 'child-grant', generation: 1, expiresAt: '2026-09-09T14:00:00.000Z', now });
  expect(grant).toMatchObject({ parentGrantId: f.mandate.rootGrant.id, delegationDepth: 1, maxDelegationDepth: 1, expiresAt: f.proposal.expiresAt, maxCostMinor: 50, maxRuntimeSeconds: 120, targetIds: ['child-1'], operations: ['prepare-document'] });
});
test.each(['costMinor', 'runtimeSeconds', 'generations', 'concurrency'] as const)('whole-tree %s cap includes every leaf reservation', async field => {
  const f = await fixture(); const allocation = structuredClone(f.allocation);
  allocation.limits[field] -= field === 'runtimeSeconds' ? 120 : 1;
  expect(() => assertDelegationCapacity(allocation, f.ids, [f.first.reservation, f.second.reservation])).toThrow('aggregate');
});
test('uncertain and settled work retains consumed allowance; only unused release frees allocation', async () => {
  const f = await fixture();
  const dispatched = dispatchBudget(f.first.budget, f.first.reservation, { workerId: 'worker', fencingGeneration: 1, now });
  const uncertain = markBudgetUncertain(dispatched.budget, dispatched.reservation, { now });
  expect(delegationUsage([uncertain.reservation])).toEqual({ costMinor: 50, runtimeSeconds: 120, generations: 1, concurrency: 1, unknownMoney: 1 });
  const done = reconcileBudget(dispatched.budget, dispatched.reservation, { now, executionStopped: true, observedMinor: 1, observedRuntimeSeconds: 0.2 });
  expect(delegationUsage([done.reservation])).toEqual({ costMinor: 50, runtimeSeconds: 120, generations: 1, concurrency: 0, unknownMoney: 0 });
  const overage = { ...done.reservation, observedMinor: 101 };
  expect(() => assertDelegationCapacity(f.allocation, f.ids, [overage])).toThrow('aggregate');
  const released = releaseBudget(f.first.budget, f.first.reservation);
  expect(delegationUsage([released.reservation])).toEqual({ costMinor: 0, runtimeSeconds: 0, generations: 0, concurrency: 0, unknownMoney: 0 });
});
test('foreign allocations, duplicate attempts and repeated consumed child invocations fail closed', async () => {
  const f = await fixture();
  for (const changed of [{ ...f.first.reservation, parentAllocationId: 'another' }, { ...f.first.reservation, workItemId: 'unreviewed' }, { ...f.first.reservation, scope: { ...scope, engagementId: 'foreign' } }]) expect(() => assertDelegationCapacity(f.allocation, f.ids, [changed])).toThrow();
  expect(() => assertDelegationCapacity(f.allocation, f.ids, [f.first.reservation, f.first.reservation])).toThrow('multiple');
  expect(() => assertDelegationCapacity(f.allocation, f.ids, [f.first.reservation, { ...f.first.reservation, id: 'retry', attemptId: 'retry-attempt' }])).toThrow('one dispatched attempt');
  expect(() => delegatedExecutionGrant(f.mandate, f.proposal.children[0]!, f.second.reservation, { id: 'wrong', generation: 1, expiresAt: f.proposal.expiresAt, now })).toThrow('exact parent');
});
test('expired, tampered and recursively nested mandates cannot issue child authority', async () => {
  const f = await fixture();
  await expect(assertDelegationMandate(f.proposal, f.mandate, f.allocation, f.proposal.expiresAt)).rejects.toThrow('expiry');
  await expect(assertDelegationMandate({ ...f.proposal, reason: 'Mutated after review' }, f.mandate, f.allocation, now)).rejects.toThrow('digest');
  const proposal = { ...f.proposal, parent: { ...f.proposal.parent, delegationBinding: { mandateId: 'ancestor', mandateDigest: 'a'.repeat(64), allocationId: 'ancestor-allocation', nodeId: 'ancestor-node' } } };
  await expect(assertDelegationMandate(proposal, f.mandate, f.allocation, now)).rejects.toThrow('one level');
  const reservation = { ...f.first.reservation, costMinor: 101 } satisfies BudgetReservation;
  expect(() => delegatedExecutionGrant(f.mandate, f.proposal.children[0]!, reservation, { id: 'too-large', generation: 1, expiresAt: f.proposal.expiresAt, now })).toThrow('resource');
});
test('child progress preserves the mandate while changing its specialist or sources requires review', async () => {
  const f = await fixture(); const node = f.proposal.children[0]!;
  const child = { ...work, id: node.workItemId, title: node.title, objective: node.objective, assignee: node.assignee, executionKind: 'document' as const, documentProfile: node.documentProfile, delegationBinding: { mandateId: f.mandate.id, mandateDigest: f.mandate.digest, allocationId: f.allocation.id, nodeId: node.nodeId } };
  expect(() => assertDelegationChildSelection(f.proposal, f.mandate, node, { ...child, status: 'running', revision: 3 })).not.toThrow();
  for (const changed of [{ ...child, assignee: agent }, { ...child, inputArtifactIds: ['different-source'] }, { ...child, policyVersion: 'changed-policy' }, { ...child, dependencyIds: ['new-dependency'] }, { ...child, objective: 'Unreviewed objective' }, { ...child, documentProfile: 'strategy@1' as const }]) expect(() => assertDelegationChildSelection(f.proposal, f.mandate, node, changed)).toThrow();
});
