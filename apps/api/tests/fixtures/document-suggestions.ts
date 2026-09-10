import type { DocumentSuggestionRequestReceipt, SharedDocument, WorkItem } from '@coform/contracts';
import type { CanonicalDocumentState } from '../../src/document-state.js';
import { selectAcceptedRequirement, type RequirementFixtureRequest } from './requirements.js';
import { proposalInput } from './proposals.js';

/** Explicit synthetic provider-accounting policy, for isolated injected-runtime tests only. */
export const SUGGESTION_TEST_LIMITS = { runtimeLimitSeconds: 600, generationLimit: 5, concurrencyLimit: 2, limitMinor: 5_000, providerReservationMinor: 250 };
async function response<T>(pending: Promise<Response> | Response, status: number): Promise<T> {
  const result = await pending; const body: unknown = await result.json();
  if (result.status !== status) throw new Error(`Suggestion fixture expected ${status}, received ${result.status}: ${JSON.stringify(body)}`);
  return body as T;
}
/** Actual public commands and service initialization; no agent session or fabricated target/run rows. */
export async function createDocumentSuggestionFixture(input: {
  human: RequirementFixtureRequest; internal: RequirementFixtureRequest; sessionToken: string;
  instruction?: string; additionalInputArtifactIds?: string[];
}) {
  const { workItem: created } = await response<{ workItem: WorkItem }>(input.human('/api/engagements/eng-northstar/work-items', 'POST', {
    title: 'Scoped document suggestion fixture', objective: 'Propose a bounded improvement to the selected draft text.', assigneeId: 'agent-analyst', executionKind: 'document', ...(input.additionalInputArtifactIds ? { inputArtifactIds: input.additionalInputArtifactIds } : {}),
  }), 201);
  // The accepted business source is deliberately separate from the target draft.
  const condition = await selectAcceptedRequirement(input.human, created);
  const { document } = await response<{ document: SharedDocument }>(input.human('/api/engagements/eng-northstar/documents', 'POST', { title: 'Live suggestion target', content: '<p>Before selected text after.</p>' }), 201);
  const base = await response<CanonicalDocumentState>(input.internal(`/api/internal/documents/${document.id}/state/initialize`, 'POST', { sessionToken: input.sessionToken }), 200);
  const selection = proposalInput(base, 7, 20, 'Fixture selection only');
  const requestBody = { workItemId: condition.workItem.id, expectedWorkRevision: condition.workItem.revision, baseRevision: base.revision, baseStateDigest: base.stateDigest, anchor: selection.anchor, instruction: input.instruction ?? 'Make this selection concise while preserving its meaning and the accepted conditions.' };
  const receipt = await response<DocumentSuggestionRequestReceipt>(input.human(`/api/documents/${document.id}/suggestion-requests`, 'POST', requestBody), 201);
  return { ...receipt, document, base, condition, requestBody };
}
