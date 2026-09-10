import type { ActorRef, ArtifactVersion, DocumentProposal, SharedDocument } from '@coform/contracts';
import { assertScope } from './authorization.js';
import { assertRevision, instant, invariant } from './errors.js';

function contributors(document: SharedDocument, additional?: ActorRef): ActorRef[] {
  const actors = [...document.contributors ?? [], document.updatedBy, ...(additional ? [additional] : [])];
  return [...new Map(actors.map((actor) => [`${actor.kind}:${actor.id}`, { ...actor }])).values()];
}

export function applyDocumentProposal(document: SharedDocument, proposal: DocumentProposal, now: string): SharedDocument {
  assertScope(document.scope, proposal.scope);
  invariant(proposal.documentId === document.id && proposal.status === 'proposed', 'REVISION_CONFLICT', 'This proposal is unavailable for the document');
  assertRevision(document.revision, proposal.baseRevision);
  invariant(instant(now) >= instant(document.updatedAt), 'REVISION_CONFLICT', 'Document timestamps must not move backwards');
  const { start, end, expectedText } = proposal.anchor;
  invariant(
    Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start && end <= document.content.length &&
    document.content.slice(start, end) === expectedText,
    'REVISION_CONFLICT', 'The proposal anchor changed; rebase it against the current draft',
  );
  return {
    // A new attributed edit cannot establish missing historical authorship.
    ...document,
    content: document.content.slice(0, start) + proposal.replacement + document.content.slice(end),
    revision: document.revision + 1,
    updatedAt: now,
    updatedBy: proposal.author,
    contributors: contributors(document, proposal.author),
  };
}

export interface MaterializeArtifactInput {
  id: string;
  digest: string;
  createdBy: ActorRef;
  now: string;
  audience: string[];
  mediaType?: string;
  workItemId?: string;
}

/** The trusted artifact service computes the digest from this exact UTF-8 content. */
export function materializeArtifact(document: SharedDocument, input: MaterializeArtifactInput): ArtifactVersion {
  invariant(document.durableRevision === document.revision, 'NOT_DURABLE', 'Wait for durable save confirmation before accepting this document');
  invariant(input.audience.length > 0, 'AUDIENCE_MISMATCH', 'An immutable artifact requires an explicit audience');
  invariant(/^(?:sha256:)?[a-f0-9]{64}$/.test(input.digest), 'IMMUTABLE_VERSION', 'An immutable artifact requires a SHA-256 digest');
  return {
    id: input.id,
    scope: document.scope,
    documentId: document.id,
    revision: document.revision,
    sourceRevision: document.revision,
    digest: input.digest,
    mediaType: input.mediaType ?? 'text/markdown',
    body: document.content,
    createdBy: input.createdBy,
    contributors: contributors(document),
    attributionComplete: document.attributionComplete === true,
    createdAt: input.now,
    audience: [...input.audience],
    durable: true,
    ...(input.workItemId === undefined ? {} : { workItemId: input.workItemId }),
    ...(document.contextBundleId === undefined ? {} : { contextBundleId: document.contextBundleId }),
    ...(document.appliedProposalIds === undefined ? {} : { appliedProposalIds: [...document.appliedProposalIds] }),
    ...(document.prerequisiteBinding === undefined ? {} : { prerequisiteBinding: { ...document.prerequisiteBinding } }),
  };
}

export function assertImmutableArtifact(current: ArtifactVersion, candidate: ArtifactVersion): void {
  assertScope(current.scope, candidate.scope);
  const keys = Object.keys(current) as (keyof ArtifactVersion)[];
  invariant(
    Object.keys(candidate).length === keys.length &&
    keys.every((key) => JSON.stringify(current[key]) === JSON.stringify(candidate[key])),
    'IMMUTABLE_VERSION', 'Accepted artifact versions cannot be changed; create a new version',
  );
}
