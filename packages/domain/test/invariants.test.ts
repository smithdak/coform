import { describe, expect, it } from 'vitest';
import type { DocumentProposal, ExecutionGrant, Operation, ParticipationPolicy, ParticipationTrigger } from '@coform/contracts';
import {
  applyDocumentProposal, assertAcceptance, assertChannelAccess, assertDelegatedGrant,
  assertGrant, assertImmutableArtifact, assertLease, assertMembership, assertPublishAudience,
  assertValidDag, authorizeParticipation, handoffWorkItem, materializeArtifact,
  dispatchBudget, reconcileBudget, reserveBudget, runnableWork, settleUnknownUsage, transitionOperation,
  transitionWorkItem,
} from '../src/index.js';
import {
  agent, artifact, budget, decision, digest, document, evidence, grant, human,
  invocation, later, lease, membership, now, requirements, scope, verifier, work,
} from './fixtures.js';

describe('scope and current authorization', () => {
  it('denies a human administrator across client boundaries', () => {
    expect(() => assertMembership(human, [membership], { ...scope, clientId: 'other-client' })).toThrow('membership');
  });

  it('rejects stale live subscriptions after membership is revoked', () => {
    expect(() => assertMembership(human, [{ ...membership, revokedAt: now }], scope, 'channel-1')).toThrow('membership');
  });

  it('does not let an agent reuse human membership or access an unlisted room', () => {
    expect(() => assertMembership({ ...human, kind: 'agent' }, [membership], scope)).toThrow('actor kind');
    expect(() => assertMembership(human, [membership], scope, 'private-channel')).toThrow('membership');
  });

  it('keeps an explicitly scoped guest outside internal conversation', () => {
    expect(() => assertChannelAccess(human, [{ ...membership, role: 'guest' }], {
      id: 'channel-1', scope, name: 'internal', description: '', visibility: 'internal', memberIds: [human.id], createdAt: now,
    })).toThrow('internal');
  });

  it('rejects a shared answer derived from private or cross-client context', () => {
    expect(() => assertPublishAudience(scope, [human.id, agent.id], [{ scope, audience: [agent.id] }])).toThrow('restricted');
    expect(() => assertPublishAudience(scope, [human.id], [{ scope: { ...scope, clientId: 'other' }, audience: [human.id] }])).toThrow('different');
  });
});

describe('bounded tool grants', () => {
  it('permits an explicit operation inside the current grant', () => {
    expect(() => assertGrant(grant, invocation, now)).not.toThrow();
  });

  it.each([
    { ...invocation, scope: { ...scope, clientId: 'other-client' } },
    { ...invocation, actor: human },
    { ...invocation, operation: 'release.publish' },
    { ...invocation, targetId: 'private-document' },
    { ...invocation, environment: 'production' },
    { ...invocation, grantGeneration: 0 },
    { ...invocation, estimatedCostMinor: 101 },
    { ...invocation, estimatedCostMinor: -1 },
  ])('denies authority escalation %#', (attempt) => {
    expect(() => assertGrant(grant, attempt, now)).toThrow();
  });

  it('enforces expiry at the boundary and current revocation', () => {
    expect(() => assertGrant(grant, invocation, grant.expiresAt)).toThrow('expired');
    expect(() => assertGrant({ ...grant, revokedAt: now }, invocation, now)).toThrow('revoked');
  });

  it('requires delegated grants to be subsets issued by the mandate authority', () => {
    const child: ExecutionGrant = {
      ...grant, id: 'grant-2', actor: verifier, parentGrantId: grant.id,
      delegationDepth: 1, maxCostMinor: 30,
    };
    expect(() => assertDelegatedGrant(grant, child, human, now)).not.toThrow();
    expect(() => assertDelegatedGrant(grant, { ...child, operations: ['release.publish'] }, human, now)).toThrow('expand');
    expect(() => assertDelegatedGrant(grant, child, agent, now)).toThrow('issuer');
    expect(() => assertDelegatedGrant(grant, { ...child, delegationDepth: 3 }, human, now)).toThrow('depth');
  });
});

describe('revision-bound delivery and evidence', () => {
  const acceptance = { artifact, evidence: [evidence], decision, requirements };

  it('completes only with evidence and a decision for the current candidate', () => {
    const complete = transitionWorkItem(work, 'completed', 1, later, acceptance);
    expect(complete.status).toBe('completed');
    expect(complete.customerAcceptance).toBe('accepted');
    expect(complete.revision).toBe(2);
    expect(work.status).toBe('verifying');
  });

  it('does not equate a process exit or board drag with acceptance', () => {
    expect(() => transitionWorkItem(work, 'completed', 1, later)).toThrow('decision');
    expect(() => transitionWorkItem({ ...work, status: 'running' }, 'completed', 1, later, acceptance)).toThrow('Cannot move');
  });

  it('rejects stale writes and stale decisions after another participant edits work', () => {
    expect(() => transitionWorkItem({ ...work, revision: 2 }, 'completed', 1, later, acceptance)).toThrow('revision');
    expect(() => assertAcceptance({ ...work, revision: 2 }, acceptance)).toThrow('current work');
  });

  it.each([
    { ...decision, artifactDigest: 'b'.repeat(64) },
    { ...decision, requirementVersions: ['keyboard-navigation@0'] },
    { ...decision, policyVersion: 'review@0' },
    { ...decision, planRevision: 2 },
  ])('rejects changed version binding %#', (stale) => {
    expect(() => assertAcceptance(work, { ...acceptance, decision: stale })).toThrow('current work');
  });

  it('does not use evidence from an obsolete build or another work item', () => {
    expect(() => assertAcceptance(work, {
      ...acceptance, evidence: [{ ...evidence, artifactDigest: 'b'.repeat(64) }],
    })).toThrow('current candidate');
    expect(() => assertAcceptance(work, {
      ...acceptance, evidence: [{ ...evidence, workItemId: 'other-work' }],
    })).toThrow('current candidate');
  });

  it('requires every acceptance condition to pass independently', () => {
    expect(() => assertAcceptance(work, { ...acceptance, evidence: [{ ...evidence, result: 'failed' }] })).toThrow('Failed');
    expect(() => assertAcceptance(work, { ...acceptance, evidence: [{ ...evidence, createdBy: agent }] })).toThrow('own work');
    expect(() => assertAcceptance(work, { ...acceptance, decision: { ...decision, actor: agent } })).toThrow('human');
    expect(() => assertAcceptance({ ...work, acceptanceRequirementVersions: ['keyboard-navigation@1', 'design@1'] }, {
      ...acceptance, decision: { ...decision, requirementVersions: ['keyboard-navigation@1', 'design@1'] },
    })).toThrow('business policy changed');
  });

  it('preserves the accepted conversation revision across status changes', () => {
    const result = transitionWorkItem({ ...work, status: 'proposed' }, 'ready', 1, later);
    expect(result.origin?.messageRevision).toBe(1);
  });
});

describe('plan dependency safety', () => {
  it('rejects cycles, self-dependencies, and absent dependency records', () => {
    expect(() => assertValidDag([{ id: 'a', dependencyIds: ['b'] }, { id: 'b', dependencyIds: ['a'] }])).toThrow('cycle');
    expect(() => assertValidDag([{ id: 'a', dependencyIds: ['a'] }])).toThrow('cycle');
    expect(() => assertValidDag([{ id: 'a', dependencyIds: ['missing'] }])).toThrow('missing');
  });

  it('starts dependent work only after its predecessor is complete', () => {
    const dependent = { ...work, id: 'work-2', status: 'ready' as const, dependencyIds: [work.id] };
    expect(() => transitionWorkItem(dependent, 'running', 1, later, undefined, [work])).toThrow('not complete');
    expect(runnableWork([{ ...work, status: 'completed' }, dependent]).map((item) => item.id)).toEqual(['work-2']);
  });

  it('validates a large chain without recursive stack growth', () => {
    const chain = Array.from({ length: 15_000 }, (_, index) => ({
      id: String(index), dependencyIds: index === 0 ? [] : [String(index - 1)],
    }));
    expect(() => assertValidDag(chain)).not.toThrow();
  });
});

describe('handoffs and fenced runners', () => {
  it('revokes previous write authority before returning the new assignee', () => {
    const result = handoffWorkItem({ ...work, status: 'running' }, {
      id: 'handoff-1', to: human, initiatedBy: human, reason: 'Taking over the implementation',
      expectedRevision: 1, now: later, lease,
    });
    expect(result.workItem.assignee).toEqual(human);
    expect(result.workItem.status).toBe('ready');
    expect(result.handoff.fencingGeneration).toBe(6);
    expect(result.lease?.status).toBe('revoked');
    expect(() => assertLease(result.lease!, {
      runId: lease.runId, workItemId: work.id, scope, actor: agent, fencingGeneration: 5, now: later,
    })).toThrow('obsolete owner');
  });

  it('refuses an old generation even if the old runner remains alive', () => {
    expect(() => assertLease({ ...lease, fencingGeneration: 6 }, {
      runId: lease.runId, workItemId: work.id, scope, actor: agent, fencingGeneration: 5, now,
    })).toThrow('obsolete owner');
    expect(() => assertLease(lease, {
      runId: lease.runId, workItemId: work.id, scope, actor: agent, fencingGeneration: 5, now: lease.expiresAt,
    })).toThrow('expired');
  });
});

describe('durable drafts and immutable snapshots', () => {
  it('retains immutable applied-proposal and context provenance through later draft edits', () => {
    const source = { ...document, contextBundleId: 'context-original', appliedProposalIds: ['live-proposal-original'] };
    const snapshot = materializeArtifact(source, { id: 'snapshot-provenance', digest, createdBy: human, now, audience: [human.id, agent.id] });
    expect(snapshot.contextBundleId).toBe('context-original');
    expect(snapshot.appliedProposalIds).toEqual(['live-proposal-original']);
    source.appliedProposalIds.push('later-proposal');
    expect(snapshot.appliedProposalIds).toEqual(['live-proposal-original']);
    expect(() => assertImmutableArtifact(snapshot, { ...snapshot, appliedProposalIds: ['different-source'] })).toThrow('cannot be changed');
    const legacy = materializeArtifact(document, { id: 'legacy-provenance', digest, createdBy: human, now, audience: [human.id] });
    expect(legacy).not.toHaveProperty('appliedProposalIds');
    expect(legacy).not.toHaveProperty('contextBundleId');
  });

  it('does not accept a broadcast draft before persistence confirms its frontier', () => {
    expect(() => materializeArtifact({ ...document, revision: 2 }, {
      id: 'snapshot-1', digest, createdBy: human, now, audience: [human.id],
    })).toThrow('durable save');
  });

  it('anchors and attributes agent edits without changing the prior accepted snapshot', () => {
    const snapshot = materializeArtifact(document, { id: 'snapshot-1', digest, createdBy: human, now, audience: [human.id] });
    const proposal: DocumentProposal = {
      id: 'proposal-1', scope, documentId: document.id, baseRevision: 1, author: agent,
      anchor: { start: 7, end: 15, expectedText: 'the page' }, replacement: 'an accessible page',
      status: 'proposed', createdAt: now,
    };
    const updated = applyDocumentProposal(document, proposal, later);
    expect(updated.content).toBe('Launch an accessible page.');
    expect(updated.updatedBy).toEqual(agent);
    expect(updated.contributors).toEqual([human, agent]);
    expect(updated.attributionComplete).toBe(true);
    expect(updated.durableRevision).toBe(1);
    expect(snapshot.body).toBe('Launch the page.');
    expect(snapshot.attributionComplete).toBe(true);
    expect(() => applyDocumentProposal(updated, proposal, later)).toThrow('revision');
    expect(() => assertImmutableArtifact(snapshot, { ...snapshot, body: updated.content })).toThrow('cannot be changed');
  });

  it('retains prior coauthors through later edits so they cannot verify their own contributions', () => {
    const lastEditor = { id: 'human-final-editor', kind: 'human' as const };
    const reviewRequirements = structuredClone(requirements);
    for (const record of reviewRequirements) {
      record.artifact.audience.push(lastEditor.id);
      record.sourceArtifact.audience.push(lastEditor.id);
    }
    const proposed: DocumentProposal = {
      id: 'proposal-coauthor', scope, documentId: document.id, baseRevision: document.revision,
      author: lastEditor, anchor: { start: document.content.length - 1, end: document.content.length, expectedText: '.' },
      replacement: '!', status: 'proposed', createdAt: now,
    };
    const revised = applyDocumentProposal({ ...document, contributors: [agent, human] }, proposed, later);
    const snapshot = materializeArtifact({ ...revised, durableRevision: revised.revision }, {
      id: artifact.id, digest, createdBy: lastEditor, now: later, audience: [human.id, lastEditor.id, agent.id, verifier.id], workItemId: work.id,
    });
    expect(snapshot.createdBy).toEqual(lastEditor);
    expect(snapshot.contributors).toEqual([agent, human, lastEditor]);
    expect(() => assertAcceptance(work, {
      artifact: snapshot, evidence: [{ ...evidence, createdBy: human }], decision, requirements: reviewRequirements,
    })).toThrow('contributor');
    expect(() => assertAcceptance(work, {
      artifact: snapshot, evidence: [{ ...evidence, createdAt: later }], decision, requirements: reviewRequirements,
    })).not.toThrow();
    // A later author's edit cannot mutate the prior immutable contribution history.
    revised.contributors![0]!.id = 'changed-draft-author';
    expect(snapshot.contributors?.[0]).toEqual(agent);
  });

  it('deduplicates proposal contributors while retaining the draft author attribution', () => {
    const proposal: DocumentProposal = {
      id: 'proposal-repeat-author', scope, documentId: document.id, baseRevision: document.revision,
      author: human, anchor: { start: 0, end: 6, expectedText: 'Launch' }, replacement: 'Publish', status: 'proposed', createdAt: now,
    };
    const revised = applyDocumentProposal(document, proposal, later);
    expect(revised.contributors).toEqual([human]);
    const snapshot = materializeArtifact(document, { id: 'legacy-snapshot', digest, createdBy: agent, now, audience: [human.id, agent.id] });
    expect(snapshot.contributors).toEqual([human]);
  });

  it.each([undefined, false])('does not certify missing legacy authorship after a later edit (%s)', (attributionComplete) => {
    const legacy = { ...document, attributionComplete, contributors: [human] };
    const proposal: DocumentProposal = {
      id: 'proposal-legacy-history', scope, documentId: document.id, baseRevision: document.revision,
      author: agent, anchor: { start: 0, end: 6, expectedText: 'Launch' },
      replacement: 'Publish', status: 'proposed', createdAt: now,
    };
    const revised = applyDocumentProposal(legacy, proposal, later);
    expect(revised.contributors).toEqual([human, agent]);
    expect(revised.attributionComplete).toBe(attributionComplete);
    const snapshot = materializeArtifact({ ...revised, durableRevision: revised.revision }, {
      id: artifact.id, digest, createdBy: agent, now: later,
      audience: [human.id, agent.id, verifier.id], workItemId: work.id,
    });
    expect(snapshot.attributionComplete).toBe(false);
    // Even a reviewer absent from the known contributor list could be a missing earlier author.
    expect(() => assertAcceptance(work, { artifact: snapshot, evidence: [evidence], decision, requirements }))
      .toThrow('complete document authorship history');
    expect(() => assertAcceptance(work, {
      artifact: { ...snapshot, attributionComplete }, evidence: [evidence], decision, requirements,
    })).toThrow('complete document authorship history');
  });
});

describe('budget accounting', () => {
  const attempt = { executionKind: 'document' as const, executionId: 'run-1', attemptId: 'attempt-1', fencingGeneration: 1, moneyApplies: true };
  const dispatch = { workerId: 'worker-1', fencingGeneration: 1, now };
  const stop = { now, executionStopped: true, observedRuntimeSeconds: null };
  it('reserves aggregate cost across parallel children before either runs', () => {
    const first = reserveBudget(budget, { ...attempt, id: 'reservation-1', workItemId: 'work-1', costMinor: 60, runtimeSeconds: 30, now });
    expect(() => reserveBudget(first.budget, { ...attempt, id: 'reservation-2', workItemId: 'work-2', costMinor: 60, runtimeSeconds: 30, now })).toThrow('limit');
    expect(() => reserveBudget({ ...budget, concurrencyLimit: 0 }, { ...attempt, id: 'reservation-1', workItemId: 'work-1', costMinor: 0, runtimeSeconds: 1, now })).toThrow('limit');
  });

  it('keeps unavailable usage unknown and held instead of declaring zero spend', () => {
    const reserved = reserveBudget(budget, { ...attempt, id: 'reservation-1', workItemId: 'work-1', costMinor: 60, runtimeSeconds: 30, now });
    const dispatched = dispatchBudget(reserved.budget, reserved.reservation, dispatch);
    const unknown = reconcileBudget(dispatched.budget, dispatched.reservation, { ...stop, observedMinor: null });
    expect(unknown.budget.unknownUsage).toBe(true);
    expect(unknown.budget.reservedMinor).toBe(60);
    expect(unknown.reservation.observedMinor).toBeNull();
    expect(() => reserveBudget(unknown.budget, { ...attempt, id: 'reservation-2', workItemId: 'work-2', costMinor: 1, runtimeSeconds: 1, now })).toThrow('unreported');
    const settled = settleUnknownUsage(unknown.budget, unknown.reservation, 45, []);
    expect(settled.budget).toMatchObject({ observedMinor: 45, reservedMinor: 0, unknownUsage: false });
    expect(() => settleUnknownUsage(settled.budget, settled.reservation, 45, [])).toThrow('unresolved');
  });

  it('records provider overruns and prevents duplicate reconciliation or further spend', () => {
    const reserved = reserveBudget(budget, { ...attempt, id: 'reservation-1', workItemId: 'work-1', costMinor: 100, runtimeSeconds: 30, now });
    const dispatched = dispatchBudget(reserved.budget, reserved.reservation, dispatch);
    const reconciled = reconcileBudget(dispatched.budget, dispatched.reservation, { ...stop, observedMinor: 110 });
    expect(reconciled.budget.observedMinor).toBe(110);
    expect(() => reconcileBudget(reconciled.budget, reconciled.reservation, { ...stop, observedMinor: 110 })).toThrow();
    expect(() => reserveBudget(reconciled.budget, { ...attempt, id: 'reservation-2', workItemId: 'work-2', costMinor: 0, runtimeSeconds: 1, now })).toThrow('limit');
  });
});

describe('bounded agent participation and uncertain operations', () => {
  const policy: ParticipationPolicy = {
    agentId: agent.id, channelId: 'channel-1', enabled: true, respondToMentions: true,
    respondToAssignments: true, allowAgentTriggers: true, subscribedEventTypes: [],
    maxCausalDepth: 2, maxResponsesPerRun: 3,
  };
  const trigger: ParticipationTrigger = {
    channelId: 'channel-1', runId: 'request-1', source: human,
    mentionedActorIds: [agent.id], eventType: 'message.created', causalDepth: 0, priorResponseCount: 0,
  };

  it('permits a direct mention and stops reply loops at the causal or topic budget', () => {
    expect(() => authorizeParticipation(policy, trigger)).not.toThrow();
    expect(() => authorizeParticipation(policy, { ...trigger, causalDepth: 2 })).toThrow('budget');
    expect(() => authorizeParticipation(policy, { ...trigger, priorResponseCount: 3 })).toThrow('budget');
    expect(() => authorizeParticipation(policy, { ...trigger, source: agent })).toThrow('itself');
    expect(() => authorizeParticipation(policy, { ...trigger, mentionedActorIds: [] })).toThrow('mention');
    expect(() => authorizeParticipation(policy, { ...trigger, designatedResponderId: verifier.id })).toThrow('Another');
  });

  it('requires reconciliation after an uncertain external side effect', () => {
    const operation: Operation = {
      id: 'operation-1', scope, idempotencyKey: 'publish-candidate-1', type: 'release.publish',
      targetId: 'production', status: 'dispatched', createdAt: now, updatedAt: now,
    };
    const uncertain = transitionOperation(operation, 'uncertain', later);
    expect(() => transitionOperation(uncertain, 'dispatched', later)).toThrow('cannot move');
    expect(() => transitionOperation(uncertain, 'confirmed', later)).toThrow('receipt');
    expect(transitionOperation(uncertain, 'confirmed', later, 'deployments/deployment-123').status).toBe('confirmed');
  });
});
