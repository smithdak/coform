import {
  ContextBundleSchema, ContextManifestSchema, DocumentRunSchema, DocumentSuggestionExecutionSchema, DocumentSuggestionTargetSchema,
  documentSuggestionTargetPayload, type WorkItem,
} from '@coform/contracts';
import { agent, human, now as fixtureNow, scope, budget as initialBudget, work as baselineWork } from '../test/fixtures.js';
import { requirementFixture } from './requirements-fixture.js';
import { createBusinessBinding } from './requirements.js';
import { dispatchBudget, reserveBudget } from './budget.js';
import { documentSuggestionDigest, type DocumentSuggestionAuthorityInput } from './document-suggestions.js';

/** Synthetic immutable-record fixture only; no Yjs capture, provider, or native runtime is invoked. */
export async function documentSuggestionFixture(now = fixtureNow) {
  const acceptedRequirements = [await requirementFixture({ scope, author: human, audience: [human.id, agent.id], createdAt: now })];
  const businessBinding = createBusinessBinding(baselineWork, acceptedRequirements);
  const original = { ...baselineWork, executionKind: 'document' as const, revision: 2, businessBinding,
    acceptanceRequirementVersions: businessBinding.requirements.map((entry) => entry.versionId), origin: undefined,
    inputArtifactIds: acceptedRequirements.flatMap((record) => [record.artifact.id, record.sourceArtifact.id]), createdAt: now, updatedAt: now };
  const expectedText = 'clear';
  let target = DocumentSuggestionTargetSchema.parse({
    id: 'suggestion-target', scope, documentId: 'draft-1', workItemId: original.id, workRevision: original.revision,
    requestedBy: human, assignee: agent, instruction: 'Make the selected wording more precise.', baseRevision: 4,
    baseStateDigest: await documentSuggestionDigest('synthetic state'), baseUpdateDigest: await documentSuggestionDigest('synthetic update'),
    baseContentDigest: await documentSuggestionDigest('<p>A clear plan.</p>'),
    anchor: { profile: 'yjs-span-v1', start: { type: { client: 1, clock: 1 }, item: { client: 1, clock: 2 }, assoc: 0 },
      end: { type: { client: 1, clock: 1 }, item: { client: 1, clock: 6 }, assoc: -1 }, expectedText, textType: { client: 1, clock: 1 },
      textDigest: await documentSuggestionDigest(expectedText), identityDigest: await documentSuggestionDigest('synthetic span identities'), marks: {},
      ancestors: [{ id: { client: 1, clock: 0 }, nodeName: 'paragraph', attributes: {} }] },
    sourceBinding: { documentAudience: [human.id, agent.id], work: { id: original.id, revision: original.revision, businessBinding,
      inputArtifacts: acceptedRequirements.flatMap((record) => [record.artifact, record.sourceArtifact]).map((artifact) => ({ id: artifact.id, digest: artifact.digest })) } },
    businessBinding, createdAt: now, digest: '0'.repeat(64),
  });
  target = { ...target, digest: await documentSuggestionDigest(documentSuggestionTargetPayload(target)) };
  const task = { kind: 'suggest-document' as const, targetId: target.id, targetDigest: target.digest };
  const readyWork: WorkItem = { ...original, status: 'ready', documentTask: task };
  const work: WorkItem = { ...readyWork, status: 'running', revision: readyWork.revision + 1 };
  const held = reserveBudget({ ...initialBudget, accountingStartedAt: now }, { id: 'suggestion-reservation', workItemId: work.id,
    executionKind: 'document', executionId: 'suggestion-run', attemptId: 'suggestion-attempt', fencingGeneration: 3,
    runtimeSeconds: 120, costMinor: 10, moneyApplies: true, now });
  const workerId = 'synthetic-worker';
  const dispatched = dispatchBudget(held.budget, held.reservation, { workerId, fencingGeneration: 3, now });
  const manifest = ContextManifestSchema.parse({ id: 'suggestion-context', scope, runId: held.reservation.executionId,
    workItemId: work.id, workRevision: readyWork.revision, actor: agent, issuedBy: human, objective: work.objective,
    sources: acceptedRequirements.flatMap((record) => [record.artifact, record.sourceArtifact]).map((artifact) => ({ kind: 'artifact', id: artifact.id,
      revision: artifact.revision, digest: artifact.digest, mediaType: artifact.mediaType, body: artifact.body })),
    omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: now });
  const contextBundle = ContextBundleSchema.parse({ ...manifest, digest: await documentSuggestionDigest(JSON.stringify(manifest)) });
  const execution = DocumentSuggestionExecutionSchema.parse({ id: held.reservation.executionId, scope, workItemId: work.id,
    workRevision: readyWork.revision, actor: agent, attemptId: held.reservation.attemptId, fencingGeneration: 3,
    documentTask: task, contextBundle: { id: contextBundle.id, digest: contextBundle.digest }, businessBinding });
  const grant = { id: 'suggestion-grant', scope, actor: agent, operations: ['document.propose'], targetIds: [work.id, target.documentId, target.id],
    generation: 3, expiresAt: new Date(Date.parse(now) + 600_000).toISOString() };
  const run = DocumentRunSchema.parse({ id: execution.id, scope, workItemId: work.id, workRevision: readyWork.revision, actor: agent,
    fencingGeneration: 3, grantId: grant.id, status: 'running', summary: 'Synthetic suggestion execution records.', createdAt: now, updatedAt: now,
    leaseExpiresAt: new Date(Date.parse(now) + 60_000).toISOString(), documentTask: task,
    contextBundleId: contextBundle.id, contextBundleDigest: contextBundle.digest, budgetReservationId: dispatched.reservation.id,
    attemptId: execution.attemptId, workerId, executionDeadlineAt: dispatched.reservation.deadlineAt, businessBinding });
  const authority: DocumentSuggestionAuthorityInput = { target, work, run, execution, grant, budget: dispatched.budget,
    reservation: dispatched.reservation, contextBundle, acceptedRequirements, workerId, now, phase: 'publish' };
  return structuredClone({ ...authority, readyWork, held, dependencies: [] as WorkItem[] });
}
export type DocumentSuggestionFixture = Awaited<ReturnType<typeof documentSuggestionFixture>>;
