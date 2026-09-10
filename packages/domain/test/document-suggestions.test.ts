import { describe, expect, it } from 'vitest';
import { ContextManifestSchema, documentSuggestionTargetPayload, type DocumentRun, type WorkItem } from '@coform/contracts';
import {
  assertDocumentSuggestionAdmission, assertDocumentSuggestionAuthority, assertDocumentSuggestionContext,
  completeDocumentSuggestionWork, createDocumentProposalExecutionBinding, documentSuggestionDigest,
} from '../src/document-suggestions.js';
import { documentSuggestionFixture, type DocumentSuggestionFixture } from '../src/document-suggestions-fixture.js';
import { markBudgetUncertain, reconcileBudget, releaseBudget } from '../src/budget.js';

async function rehashBundle(fixture: DocumentSuggestionFixture) {
  const { digest: _digest, ...body } = fixture.contextBundle;
  fixture.contextBundle.digest = await documentSuggestionDigest(JSON.stringify(ContextManifestSchema.parse(body)));
  fixture.execution.contextBundle.digest = fixture.contextBundle.digest;
  fixture.run.contextBundleDigest = fixture.contextBundle.digest;
}
function undispatched(fixture: DocumentSuggestionFixture) {
  const { workerId: _worker, executionDeadlineAt: _deadline, ...run } = fixture.run;
  return { ...fixture, run, budget: fixture.held.budget, reservation: fixture.held.reservation, phase: 'dispatch' as const };
}

describe('fenced document suggestion policy', () => {
  it('admits the exact target and validates actual accepted condition/source bodies before dispatch', async () => {
    const fixture = await documentSuggestionFixture();
    await expect(assertDocumentSuggestionAdmission({ ...fixture, work: fixture.readyWork })).resolves.toBeUndefined();
    await expect(assertDocumentSuggestionAuthority(undispatched(fixture))).resolves.toBeUndefined();
    const input = await assertDocumentSuggestionContext(fixture);
    expect(input.selectedText).toBe(fixture.target.anchor.expectedText);
    expect(input.contextBundle.sources.map((source) => source.id)).toEqual(fixture.acceptedRequirements.flatMap((record) => [record.artifact.id, record.sourceArtifact.id]));
    expect(input).not.toHaveProperty('title');
    await expect(assertDocumentSuggestionAuthority(fixture)).resolves.toBeUndefined();
  });

  it.each(['revision', 'agent', 'task', 'legacy-conditions', 'engineering'] as const)('rejects %s changes instead of repurposing a queued target', async (change) => {
    const fixture = await documentSuggestionFixture(); const work = structuredClone(fixture.readyWork);
    if (change === 'revision') work.revision++;
    if (change === 'agent') work.assignee.id = 'another-agent';
    if (change === 'task') work.documentTask = { kind: 'prepare-document' };
    if (change === 'legacy-conditions') delete work.businessBinding;
    if (change === 'engineering') work.executionKind = 'engineering';
    await expect(assertDocumentSuggestionAdmission({ ...fixture, work })).rejects.toThrow();
  });

  it('does not bypass an unfinished work dependency for an otherwise valid suggestion', async () => {
    const fixture = await documentSuggestionFixture(); fixture.readyWork.dependencyIds = ['dependency'];
    const dependency: WorkItem = { ...fixture.readyWork, id: 'dependency', dependencyIds: [], status: 'verifying' };
    await expect(assertDocumentSuggestionAdmission({ ...fixture, work: fixture.readyWork, dependencies: [dependency] })).rejects.toMatchObject({ code: 'DEPENDENCY_NOT_READY' });
  });

  it('checks the immutable target body and selected text digest independently', async () => {
    const changed = await documentSuggestionFixture(); changed.target.instruction += ' Change the target.';
    await expect(assertDocumentSuggestionContext(changed)).rejects.toMatchObject({ code: 'IMMUTABLE_VERSION' });
    const altered = await documentSuggestionFixture(); altered.target.anchor.expectedText = 'other';
    altered.target.digest = await documentSuggestionDigest(documentSuggestionTargetPayload(altered.target));
    await expect(assertDocumentSuggestionContext(altered)).rejects.toMatchObject({ code: 'IMMUTABLE_VERSION' });
  });

  it('rejects a changed source body even when the enclosing bundle digest is recomputed', async () => {
    const fixture = await documentSuggestionFixture(); fixture.contextBundle.sources[0]!.body += ' forged body';
    await rehashBundle(fixture);
    await expect(assertDocumentSuggestionContext(fixture)).rejects.toMatchObject({ code: 'IMMUTABLE_VERSION' });
  });

  it('cannot omit the original accepted condition source to make room for an instruction', async () => {
    const fixture = await documentSuggestionFixture(); const originalId = fixture.acceptedRequirements[0]!.sourceArtifact.id;
    const source = fixture.contextBundle.sources.find((entry) => entry.id === originalId)!;
    fixture.contextBundle.sources = fixture.contextBundle.sources.filter((entry) => entry.id !== originalId);
    fixture.contextBundle.omissions.push({ kind: 'artifact', id: originalId, revision: source.revision, reason: 'character-budget' });
    await rehashBundle(fixture);
    await expect(assertDocumentSuggestionContext(fixture)).rejects.toMatchObject({ code: 'ACCEPTANCE_REQUIRED' });
  });

  it('requires original accepted decision identities, not only matching condition text', async () => {
    const fixture = await documentSuggestionFixture(); fixture.execution.businessBinding.requirements[0]!.acceptanceId = 'different-decision';
    await expect(assertDocumentSuggestionContext(fixture)).rejects.toMatchObject({ code: 'STALE_ACCEPTANCE' });
  });

  it.each(['operation', 'document', 'target', 'work', 'actor', 'scope'] as const)('enforces the actual grant %s binding', async (change) => {
    const fixture = await documentSuggestionFixture();
    if (change === 'operation') fixture.grant.operations = ['prepare-document'];
    if (change === 'document') fixture.grant.targetIds = fixture.grant.targetIds.filter((id) => id !== fixture.target.documentId);
    if (change === 'target') fixture.grant.targetIds = fixture.grant.targetIds.filter((id) => id !== fixture.target.id);
    if (change === 'work') fixture.grant.targetIds = fixture.grant.targetIds.filter((id) => id !== fixture.work.id);
    if (change === 'actor') fixture.grant.actor.id = 'other-agent';
    if (change === 'scope') fixture.grant.scope.clientId = 'another-client';
    await expect(assertDocumentSuggestionAuthority(fixture)).rejects.toThrow();
  });

  it.each(['worker', 'fence', 'attempt', 'reservation', 'context'] as const)('denies stale or substituted %s execution ownership', async (change) => {
    const fixture = await documentSuggestionFixture();
    if (change === 'worker') fixture.workerId = 'competing-process';
    if (change === 'fence') fixture.run.fencingGeneration++;
    if (change === 'attempt') fixture.run.attemptId = 'new-attempt';
    if (change === 'reservation') fixture.run.budgetReservationId = 'other-reservation';
    if (change === 'context') fixture.run.contextBundleId = 'other-context';
    await expect(assertDocumentSuggestionAuthority(fixture)).rejects.toThrow();
  });

  it('rejects new publication after the fixed deadline even when the lease was renewed', async () => {
    const fixture = await documentSuggestionFixture(); fixture.now = new Date(Date.parse(fixture.reservation.deadlineAt!) + 1).toISOString();
    fixture.run.leaseExpiresAt = new Date(Date.parse(fixture.now) + 60_000).toISOString();
    await expect(assertDocumentSuggestionAuthority(fixture)).rejects.toMatchObject({ code: 'STALE_FENCE' });
  });

  it('blocks dispatch when another attempt introduces unknown usage after this reservation', async () => {
    const fixture = undispatched(await documentSuggestionFixture()); fixture.budget.unknownUsage = true;
    await expect(assertDocumentSuggestionAuthority(fixture)).rejects.toMatchObject({ code: 'BUDGET_EXHAUSTED' });
  });

  it('does not turn a local/non-provider reservation into a free provider execution', async () => {
    const fixture = undispatched(await documentSuggestionFixture()); fixture.reservation.moneyStatus = 'not-applicable'; fixture.reservation.costMinor = 0;
    await expect(assertDocumentSuggestionAuthority(fixture)).rejects.toMatchObject({ code: 'BUDGET_EXHAUSTED' });
    const released = releaseBudget(fixture.budget, fixture.reservation);
    expect(released.budget.consumedRuntimeSeconds).toBe(0); expect(released.budget.consumedGenerations).toBe(0);
  });

  it('keeps immutable source provenance readable after live authority stops, without permitting publication', async () => {
    const fixture = await documentSuggestionFixture();
    fixture.run = { ...fixture.run, status: 'cancelled', fencingGeneration: fixture.run.fencingGeneration + 1 };
    fixture.grant = { ...fixture.grant, generation: fixture.grant.generation + 1 };
    fixture.work = { ...fixture.work, revision: fixture.work.revision + 1, status: 'rework', documentTask: { kind: 'prepare-document' } };
    const binding = await createDocumentProposalExecutionBinding(fixture);
    expect(binding.fencingGeneration).toBe(fixture.execution.fencingGeneration);
    expect(binding.targetId).toBe(fixture.target.id); expect(binding.businessBinding).toEqual(fixture.target.businessBinding);
    await expect(assertDocumentSuggestionAuthority(fixture)).rejects.toThrow();
  });

  it('does not release an uncertain invocation slot or authorize a second publication', async () => {
    const fixture = await documentSuggestionFixture(); const uncertain = markBudgetUncertain(fixture.budget, fixture.reservation, { now: fixture.now });
    expect(uncertain.budget.activeReservations).toBe(1); expect(uncertain.reservation.moneyStatus).toBe('unknown');
    await expect(assertDocumentSuggestionAuthority({ ...fixture, ...uncertain })).rejects.toMatchObject({ code: 'STALE_FENCE' });
    expect(uncertain.budget.consumedRuntimeSeconds).toBe(120); expect(uncertain.budget.consumedGenerations).toBe(1);
  });

  it('finishes a proposal as waiting for a decision without replacing its candidate or customer decision', async () => {
    const fixture = await documentSuggestionFixture(); const before = structuredClone(fixture.work);
    const result = completeDocumentSuggestionWork(fixture.work, fixture.work.revision, fixture.now);
    expect(result.status).toBe('waiting-for-decision'); expect(result.revision).toBe(before.revision + 1);
    expect(result.artifactVersionId).toBe(before.artifactVersionId); expect(result.customerAcceptance).toBe(before.customerAcceptance);
    expect(result.businessBinding).toEqual(before.businessBinding); expect(fixture.work).toEqual(before);
    expect(() => completeDocumentSuggestionWork({ ...fixture.work, documentTask: { kind: 'prepare-document' } }, fixture.work.revision, fixture.now)).toThrow();
    const settled = reconcileBudget(fixture.budget, fixture.reservation, { now: fixture.now, executionStopped: true, observedMinor: null, observedRuntimeSeconds: null });
    expect(settled.budget.activeReservations).toBe(0); expect(settled.budget.consumedRuntimeSeconds).toBe(120);
    expect(settled.budget.unknownUsage).toBe(true); expect(settled.budget.reservedMinor).toBe(10);
  });

  it('accepts a same-worker dispatched authority recheck but never a reserved publication', async () => {
    const fixture = await documentSuggestionFixture();
    await expect(assertDocumentSuggestionAuthority({ ...fixture, phase: 'dispatch' })).resolves.toBeUndefined();
    const pending = undispatched(fixture);
    await expect(assertDocumentSuggestionAuthority({ ...pending, phase: 'publish' })).rejects.toMatchObject({ code: 'STALE_FENCE' });
    const changed: DocumentRun = { ...fixture.run, executionDeadlineAt: new Date(Date.parse(fixture.run.executionDeadlineAt!) + 1_000).toISOString() };
    await expect(assertDocumentSuggestionAuthority({ ...fixture, run: changed })).rejects.toMatchObject({ code: 'STALE_FENCE' });
  });
});
