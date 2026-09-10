import {
  ArtifactVersionSchema, RequirementAcceptanceSchema, RequirementBodySchema, RequirementVersionSchema,
  requirementDigest, requirementMediaType, requirementPayload, requirementBodyDigest,
  type ActorRef, type Scope,
} from '@coform/contracts';
import { verifyRequirementRecords } from './requirements.js';

/** Explicit human-reviewed condition protocol fixture; no native, provider, or verification claim. */
export async function requirementFixture(input: {
  scope: Scope; author: ActorRef; audience: string[]; createdAt: string;
  id?: string; requirementId?: string; condition?: string; sourceBody?: string;
}) {
  const id = input.id ?? 'keyboard-navigation@1';
  const sourceBody = input.sourceBody ?? '<p>The campaign call to action must be operable using the keyboard.</p>';
  const sourceArtifact = ArtifactVersionSchema.parse({
    id: `${id}:source`, scope: input.scope, documentId: `${id}:document`, revision: 1, sourceRevision: 1,
    digest: await requirementBodyDigest(sourceBody), body: sourceBody, mediaType: 'text/html',
    createdBy: input.author, contributors: [input.author], attributionComplete: true,
    createdAt: input.createdAt, audience: input.audience, durable: true,
  });
  const body = RequirementBodySchema.parse({
    schemaVersion: 1, id, requirementId: input.requirementId ?? 'keyboard-navigation', revision: 1,
    scope: input.scope, title: 'Keyboard operation', condition: input.condition ?? 'A keyboard user can focus and activate the campaign call to action.',
    source: { artifactVersionId: sourceArtifact.id, artifactDigest: sourceArtifact.digest },
    verification: { kind: 'human-review', profileVersion: 'human-review@1' }, createdBy: input.author, createdAt: input.createdAt,
  });
  const version = RequirementVersionSchema.parse({ ...body, artifactVersionId: `${id}:artifact`, digest: await requirementDigest(body) });
  const artifact = ArtifactVersionSchema.parse({
    id: version.artifactVersionId, scope: input.scope, revision: 1, sourceRevision: 1, digest: version.digest,
    body: requirementPayload(version), mediaType: requirementMediaType, createdBy: input.author,
    contributors: [input.author], attributionComplete: true, createdAt: input.createdAt, audience: input.audience, durable: true,
  });
  const acceptance = RequirementAcceptanceSchema.parse({ id: `${id}:acceptance`, scope: input.scope,
    requirementVersionId: id, requirementDigest: version.digest, actor: input.author, outcome: 'accepted',
    reason: 'Explicit deterministic fixture: the human accepts this test condition.', createdAt: input.createdAt });
  return verifyRequirementRecords({ version, artifact, acceptance, sourceArtifact, sourceAcceptance: {
    id: `${id}:source-acceptance`, scope: input.scope, documentId: sourceArtifact.documentId!,
    artifactVersionId: sourceArtifact.id, artifactDigest: sourceArtifact.digest, documentRevision: 1,
    actor: input.author, createdAt: input.createdAt,
  } });
}
