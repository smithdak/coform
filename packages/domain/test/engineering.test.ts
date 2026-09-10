import { beforeEach, describe, expect, it } from 'vitest';
import {
  EngineeringBrokerRequestSchema, EngineeringEditsSchema, EngineeringFileSchema, EngineeringPathPolicySchema, EngineeringPathSchema,
  RepositoryCandidateReceiptSchema, RuntimeConformanceSchema, RuntimeRegistrationSchema,
  ContextManifestSchema, engineeringCheckpointPayload, engineeringSpecPayload,
} from '@coform/contracts';
import {
  assertEngineeringAttemptAuthority, assertEngineeringCandidateReceipt, assertEngineeringCheckpoint, assertEngineeringEligibility,
  engineeringDigest, engineeringFileManifest, reserveBudget, validateEngineeringEdits,
} from '../src/index.js';
import { engineeringCheckpoint, engineeringFixture, engineeringRequest, type EngineeringFixture } from '../src/engineering-fixture.js';

let fixture: EngineeringFixture;
beforeEach(async () => { fixture = await engineeringFixture(); });
const edit = async () => ({ operation: 'workspace.applyChanges' as const, edits: [{ path: 'src/client.js', expectedDigest: await engineeringDigest(fixture.files[1]!.body), content: 'export const label = "Accessible new page";' }] });

describe('engineering runtime admission and actual authority', () => {
  it('requires the same captured prerequisite in work, spec, context and published patch', async () => {
    const binding = { id: 'accepted-prerequisites', digest: 'a'.repeat(64) };
    const dependencyPlanBinding = { revisionId: 'plan', revisionDigest: 'b'.repeat(64), decisionId: 'plan-decision', decisionDigest: 'c'.repeat(64) };
    fixture.currentWork.prerequisiteBinding = binding; fixture.currentWork.dependencyPlanBinding = dependencyPlanBinding;
    fixture.spec.work.prerequisiteBinding = binding; fixture.spec.work.dependencyPlanBinding = dependencyPlanBinding;
    fixture.spec.digest = await engineeringDigest(engineeringSpecPayload(fixture.spec));
    await expect(assertEngineeringEligibility(fixture)).rejects.toThrow('same prerequisite');
    const { digest: _digest, ...oldContext } = fixture.contextBundle;
    const manifest = ContextManifestSchema.parse({ ...oldContext, prerequisiteBinding: binding });
    fixture.contextBundle = { ...manifest, digest: await engineeringDigest(JSON.stringify(manifest)) };
    fixture.spec.contextBundleDigest = fixture.contextBundle.digest;
    fixture.spec.digest = await engineeringDigest(engineeringSpecPayload(fixture.spec));
    fixture.attempt.specDigest = fixture.spec.digest; fixture.attempt.contextBundleDigest = fixture.contextBundle.digest;
    // JSONB preserves values but may reorder nested keys relative to Zod output.
    fixture.currentWork.dependencyPlanBinding = { decisionDigest: dependencyPlanBinding.decisionDigest, decisionId: dependencyPlanBinding.decisionId, revisionDigest: dependencyPlanBinding.revisionDigest, revisionId: dependencyPlanBinding.revisionId };
    await expect(assertEngineeringEligibility(fixture)).resolves.toBeUndefined();
    const checkpoint = await engineeringCheckpoint(fixture);
    await expect(assertEngineeringCheckpoint(checkpoint)).resolves.toBeUndefined();
    await expect(assertEngineeringCheckpoint({ ...checkpoint, patchArtifact: { ...checkpoint.patchArtifact, prerequisiteBinding: undefined } })).rejects.toThrow('original prerequisite');
  });

  it('compares pinned conversation origin values independently of JSONB key order', async () => {
    const body = 'An exact pinned conversation requirement.';
    const origin = { channelId: 'channel-1', threadId: 'thread-1', messageId: 'message-1', messageRevision: 1 };
    fixture.currentWork.origin = { messageRevision: 1, messageId: 'message-1', threadId: 'thread-1', channelId: 'channel-1' };
    fixture.spec.work.origin = origin;
    const { digest: _digest, ...previous } = fixture.contextBundle;
    const manifest = ContextManifestSchema.parse({ ...previous, sources: [...previous.sources, { kind: 'message', id: origin.messageId, revision: 1, digest: await engineeringDigest(body), mediaType: 'text/plain', body, channelId: origin.channelId, threadId: origin.threadId }] });
    fixture.contextBundle = { ...manifest, digest: await engineeringDigest(JSON.stringify(manifest)) };
    fixture.spec.contextBundleDigest = fixture.contextBundle.digest;
    fixture.spec.digest = await engineeringDigest(engineeringSpecPayload(fixture.spec));
    fixture.sources = [...fixture.sources, { kind: 'message', id: origin.messageId, revision: 1, digest: await engineeringDigest(body), scope: fixture.spec.scope, audience: fixture.spec.outputAudience }];
    await expect(assertEngineeringEligibility(fixture)).resolves.toBeUndefined();
    await expect(assertEngineeringEligibility({ ...fixture, currentWork: { ...fixture.currentWork, origin: { ...origin, messageRevision: 2 } } })).rejects.toThrow('no longer matches');
  });

  it('admits the declared deterministic mode and charges the shared engineering attempt', async () => {
    await expect(assertEngineeringEligibility(fixture)).resolves.toBeUndefined();
    expect(fixture.runtime.mode).toBe('fixture');
    expect(fixture.budget).toMatchObject({ consumedGenerations: 1, consumedRuntimeSeconds: 60, activeReservations: 1 });
    expect(() => reserveBudget({ ...fixture.budget, generationLimit: 1 }, { id: 'sibling', workItemId: 'other-work', executionKind: 'delivery-build', executionId: 'build-1', attemptId: 'build-attempt', fencingGeneration: 1, runtimeSeconds: 1, costMinor: 0, moneyApplies: false, now: fixture.now })).toThrow('attempt');
  });

  it('cannot relabel fixture capabilities or fixture evidence as native account conformance', async () => {
    expect(RuntimeConformanceSchema.safeParse({ ...fixture.conformance, mode: 'native' }).success).toBe(false);
    await expect(assertEngineeringEligibility({ ...fixture, runtime: { ...fixture.runtime, mode: 'native' }, conformance: { ...fixture.conformance, mode: 'native', evidenceKind: 'native-account' } })).rejects.toThrow('durable conformance');
    expect(RuntimeRegistrationSchema.parse({ ...fixture.runtime, capabilities: { ...fixture.runtime.capabilities, resume: 'native' } }).mode).toBe('fixture');
  });

  it.each(['missing-check', 'failed-check', 'expired', 'different-version', 'runtime-self-report'] as const)('rejects unsupported conformance: %s', async (kind) => {
    const changed = structuredClone(fixture);
    if (kind === 'missing-check') changed.conformance.checks.pop();
    if (kind === 'failed-check') changed.conformance.checks[0]!.result = 'failed';
    if (kind === 'expired') changed.now = changed.conformance.expiresAt;
    if (kind === 'different-version') changed.runtime.adapterVersion = 'uncertified@2';
    if (kind === 'runtime-self-report') changed.conformance.recordedBy = changed.attempt.actor;
    await expect(assertEngineeringEligibility(changed)).rejects.toThrow();
  });

  it('rejects a capability downgrade even when its conformance report is otherwise present', async () => {
    const changed = structuredClone(fixture);
    changed.runtime.capabilities.toolAuthorization = 'none';
    changed.conformance.testedCapabilities.toolAuthorization = 'none';
    await expect(assertEngineeringEligibility(changed)).rejects.toThrow('mandatory');
  });

  it.each(['work-revision', 'context-bytes', 'repository-base', 'repository-policy', 'membership', 'grant-target', 'reservation-kind'] as const)('revalidates current records before tools: %s', async (kind) => {
    const changed = structuredClone(fixture);
    if (kind === 'work-revision') changed.currentWork.revision += 1;
    if (kind === 'context-bytes') changed.contextBundle.objective = 'Unapproved objective';
    if (kind === 'repository-base') changed.repository.baseCommit = 'b'.repeat(40);
    if (kind === 'repository-policy') changed.repository.pathPolicy.allowedPaths = ['build.mjs'];
    if (kind === 'membership') changed.memberships = [];
    if (kind === 'grant-target') changed.grant.targetIds = [changed.attempt.workspaceId];
    if (kind === 'reservation-kind') changed.reservation.executionKind = 'document';
    await expect(assertEngineeringEligibility(changed)).rejects.toThrow();
  });

  it('does not trust matching IDs when the actual grant, budget reservation, or worker is stale', async () => {
    const input = await engineeringRequest(fixture, await edit());
    await expect(assertEngineeringAttemptAuthority(input)).resolves.toBeUndefined();
    for (const change of [
      { reservation: { ...input.reservation, workerId: 'other-worker' } },
      { reservation: { ...input.reservation, attemptId: 'other-attempt' } },
      { reservation: { ...input.reservation, executionId: 'other-run' } },
      { budget: { ...input.budget, activeReservations: 0 } },
      { grant: { ...input.grant, revokedAt: input.now } },
      { grant: { ...input.grant, operations: ['repository.readFiles'] } },
      { now: input.attempt.deadlineAt },
      { attempt: { ...input.attempt, status: 'uncertain' as const } },
    ]) await expect(assertEngineeringAttemptAuthority({ ...input, ...change })).rejects.toThrow();
  });

  it('binds broker payload and prior checkpoint independently of a reused operation ID', async () => {
    const input = await engineeringRequest(fixture, await edit());
    await expect(assertEngineeringAttemptAuthority({ ...input, request: { ...input.request, bodyDigest: '0'.repeat(64) } })).rejects.toThrow('action');
    await expect(assertEngineeringAttemptAuthority({ ...input, request: { ...input.request, expectedCheckpointDigest: 'a'.repeat(64) } })).rejects.toThrow('anchor');
    await expect(assertEngineeringAttemptAuthority({ ...input, request: { ...input.request, fencingGeneration: 4 } })).rejects.toThrow('fencingGeneration');
    await expect(assertEngineeringAttemptAuthority({ ...input, request: { ...input.request, scope: { ...input.request.scope, clientId: 'another-client' } } })).rejects.toThrow('scope');
  });

  it.each([false, true])('keeps included and omitted source audiences authoritative (omitted=%s)', async (omitted) => {
    const body = 'Private accepted engineering requirements';
    const digest = await engineeringDigest(body);
    const reference = { kind: 'artifact' as const, id: 'accepted-requirements', revision: 1 };
    const { digest: _old, ...prior } = fixture.contextBundle;
    const manifest = ContextManifestSchema.parse({ ...prior, sources: [...prior.sources, ...(omitted ? [] : [{ ...reference, digest, body, mediaType: 'text/plain' }])], omissions: omitted ? [{ ...reference, reason: 'character-budget' }] : [] });
    fixture.contextBundle = { ...manifest, digest: await engineeringDigest(JSON.stringify(manifest)) };
    fixture.spec = { ...fixture.spec, contextBundleDigest: fixture.contextBundle.digest, work: { ...fixture.spec.work, inputArtifactDigests: [...fixture.spec.work.inputArtifactDigests, digest] } };
    fixture.spec.digest = await engineeringDigest(engineeringSpecPayload(fixture.spec));
    fixture.currentWork.inputArtifactIds = [...fixture.currentWork.inputArtifactIds!, reference.id];
    fixture.sources = [...fixture.sources, { ...reference, digest, scope: fixture.spec.scope, audience: fixture.spec.outputAudience }];
    await expect(assertEngineeringEligibility(fixture)).resolves.toBeUndefined();
    await expect(assertEngineeringEligibility({ ...fixture, sources: fixture.sources.map((source) => ({ ...source, audience: [fixture.attempt.actor.id] })) })).rejects.toThrow('restricted');
    await expect(assertEngineeringEligibility({ ...fixture, sources: fixture.sources.map((source) => ({ ...source, scope: { ...source.scope, clientId: 'other-client' } })) })).rejects.toThrow('different');
    await expect(assertEngineeringEligibility({ ...fixture, currentWork: { ...fixture.currentWork, inputArtifactIds: [] } })).rejects.toThrow('input selection');
  });
});

describe('bounded digest-anchored source changes', () => {
  it('returns actual changed regular UTF-8 source while preserving the prior input snapshot', async () => {
    const input = await engineeringRequest(fixture, await edit());
    const next = await validateEngineeringEdits(input);
    expect(next.find((file) => file.path === 'src/client.js')?.body).toContain('Accessible new page');
    expect(fixture.files[1]!.body).toContain('Old');
  });

  it('requires exact old digest or explicit absence, including newly permitted files', async () => {
    const wrong = await engineeringRequest(fixture, { operation: 'workspace.applyChanges', edits: [{ path: 'src/client.js', expectedDigest: null, content: 'changed' }] });
    await expect(validateEngineeringEdits(wrong)).rejects.toThrow('anchor');
    const fresh = await engineeringRequest(fixture, { operation: 'workspace.applyChanges', edits: [{ path: 'src/new.js', expectedDigest: null, content: 'export const newFile = true;' }] });
    const next = await validateEngineeringEdits(fresh);
    expect(next).toHaveLength(3);
    await expect(validateEngineeringEdits({ ...fresh, files: next })).rejects.toThrow('anchor');
    const outside = await engineeringRequest(fixture, { operation: 'workspace.applyChanges', edits: [{ path: 'unlisted.js', expectedDigest: null, content: 'changed' }] });
    await expect(validateEngineeringEdits(outside)).rejects.toThrow('allowlist');
  });

  it.each(['/tmp/client.js', '../client.js', 'src/../client.js', 'src//client.js', 'C:\\client.js', 'src\\client.js', '.git/config', '.GiT/hooks/pre-commit', '.coform/authority.json', '.operator/token', '.protected/check.js', '.gitconfig', '.gitattributes'])('rejects unsafe path before any effect: %s', (path) => {
    expect(EngineeringPathSchema.safeParse(path).success).toBe(false);
  });

  it('rejects protected subtrees, duplicate edits, unknown shell/Git fields, and nonregular source claims', async () => {
    expect(EngineeringPathPolicySchema.safeParse({ version: 'paths@1', allowedPaths: ['verification/check.js'], protectedPaths: ['verification'] }).success).toBe(false);
    const change = (await edit()).edits[0]!;
    expect(EngineeringEditsSchema.safeParse([change, change]).success).toBe(false);
    const request = (await engineeringRequest(fixture, await edit())).request;
    expect(EngineeringBrokerRequestSchema.safeParse({ ...request, shell: 'rm -rf /', candidateRef: 'refs/heads/main' }).success).toBe(false);
    expect(EngineeringFileSchema.safeParse({ path: 'src/client.js', body: 'secret', kind: 'symlink' }).success).toBe(false);
    await expect(engineeringFileManifest([{ path: 'src', body: 'file', kind: 'regular' }, { path: 'src/client.js', body: 'child', kind: 'regular' }])).rejects.toThrow('collisions');
  });

  it('bounds UTF-8 bytes and file count, and rejects replacement of malformed surrogate input', async () => {
    expect(EngineeringFileSchema.safeParse({ path: 'src/client.js', body: '\ud800', kind: 'regular' }).success).toBe(false);
    expect(EngineeringFileSchema.safeParse({ path: 'src/client.js', body: '\udc00', kind: 'regular' }).success).toBe(false);
    expect(EngineeringFileSchema.safeParse({ path: 'src/client.js', body: 'valid😀', kind: 'regular' }).success).toBe(true);
    await expect(engineeringFileManifest(Array.from({ length: 257 }, (_, i) => ({ path: `${i}.js`, kind: 'regular' as const, body: 'a' })))).rejects.toThrow('256');
    await expect(engineeringFileManifest([{ path: 'a.js', kind: 'regular', body: 'é'.repeat(1_500_000) }, { path: 'b.js', kind: 'regular', body: 'é'.repeat(1_500_000) }])).rejects.toThrow('5 MB');
    expect(EngineeringEditsSchema.safeParse([{ path: 'a.js', expectedDigest: null, content: 'a'.repeat(3_000_000) }, { path: 'b.js', expectedDigest: null, content: 'b'.repeat(3_000_000) }]).success).toBe(false);
  });
});

describe('immutable engineering provenance', () => {
  it('binds the durable checkpoint to actual bytes, patch digest, audience, and contributors', async () => {
    const snapshot = await engineeringCheckpoint(fixture);
    await expect(assertEngineeringCheckpoint(snapshot)).resolves.toBeUndefined();
    await expect(assertEngineeringCheckpoint({ ...snapshot, files: snapshot.files.map((file) => ({ ...file, body: `${file.body} changed` })) })).rejects.toThrow('source bytes');
    await expect(assertEngineeringCheckpoint({ ...snapshot, patchArtifact: { ...snapshot.patchArtifact, body: 'forged' } })).rejects.toThrow('attribution');
    await expect(assertEngineeringCheckpoint({ ...snapshot, patchArtifact: { ...snapshot.patchArtifact, audience: ['another-actor'] } })).rejects.toThrow('audience');
    await expect(assertEngineeringCheckpoint({ ...snapshot, patchArtifact: { ...snapshot.patchArtifact, contributors: [fixture.attempt.actor] } })).rejects.toThrow('attribution');
  });

  it('requires the exact earlier checkpoint and retains prior human contributors', async () => {
    const previous = await engineeringCheckpoint(fixture);
    fixture.attempt = { ...fixture.attempt, checkpointId: previous.checkpoint.id, checkpointDigest: previous.checkpoint.digest };
    const current = await engineeringCheckpoint(fixture, fixture.files, previous.checkpoint);
    await expect(assertEngineeringCheckpoint(current)).resolves.toBeUndefined();
    const changed = { ...current, checkpoint: { ...current.checkpoint, contributors: [fixture.attempt.actor] }, patchArtifact: { ...current.patchArtifact, contributors: [fixture.attempt.actor] } };
    changed.checkpoint.digest = await engineeringDigest(engineeringCheckpointPayload(changed.checkpoint));
    await expect(assertEngineeringCheckpoint(changed)).rejects.toThrow('contributor history');
  });

  it('binds candidate receipt to supervisor operation intent without accepting caller Git refs', async () => {
    const { checkpoint } = await engineeringCheckpoint(fixture);
    const { id: _id, status: _status, ...binding } = fixture.attempt;
    const receipt = RepositoryCandidateReceiptSchema.parse({ id: 'candidate-receipt', ...binding, operationId: 'publish-1', checkpointId: checkpoint.id, checkpointDigest: checkpoint.digest, candidateCommit: 'b'.repeat(40), candidateRefId: 'candidate-opaque-id', sourceDigest: checkpoint.sourceDigest, files: checkpoint.files, contributors: checkpoint.contributors, audience: checkpoint.audience, status: 'confirmed', createdBy: { id: 'trusted-engineering-service', kind: 'service' }, observedAt: fixture.now });
    const input = { spec: fixture.spec, attempt: fixture.attempt, checkpoint, receipt, expectedOperationId: receipt.operationId, expectedCandidateCommit: receipt.candidateCommit, expectedCandidateRefId: receipt.candidateRefId };
    await expect(assertEngineeringCandidateReceipt(input)).resolves.toBeUndefined();
    await expect(assertEngineeringCandidateReceipt({ ...input, receipt: { ...receipt, candidateCommit: 'c'.repeat(40) } })).rejects.toThrow('operation');
    await expect(assertEngineeringCandidateReceipt({ ...input, receipt: { ...receipt, repositoryRevision: 2 } })).rejects.toThrow('repositoryRevision');
    expect(RepositoryCandidateReceiptSchema.safeParse({ ...receipt, candidateRefId: 'refs/heads/main' }).success).toBe(false);
    expect(RepositoryCandidateReceiptSchema.safeParse({ ...receipt, createdBy: fixture.attempt.actor }).success).toBe(false);
  });

  it('detects an altered immutable specification even when its IDs are retained', async () => {
    const altered = { ...fixture.spec, baseCommit: 'c'.repeat(40) };
    expect(await engineeringDigest(engineeringSpecPayload(altered))).not.toBe(fixture.spec.digest);
    await expect(assertEngineeringEligibility({ ...fixture, spec: altered })).rejects.toThrow('digest');
  });
});
