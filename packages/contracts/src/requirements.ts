import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { ArtifactVersionSchema } from './artifacts.js';

export const requirementMediaType = 'application/vnd.coform.requirement+json';
const text = (max: number) => z.string().min(1).max(max).refine((value) =>
  !value.includes('\0') && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value),
'Requirement text must round-trip UTF-8');
export const RequirementBodySchema = z.strictObject({
  schemaVersion: z.literal(1), id: IdSchema, requirementId: IdSchema, revision: RevisionSchema,
  scope: ScopeSchema, title: text(240), condition: text(8_000),
  source: z.strictObject({ artifactVersionId: IdSchema, artifactDigest: DigestSchema }),
  verification: z.strictObject({ kind: z.literal('human-review'), profileVersion: z.literal('human-review@1') }),
  createdBy: ActorRefSchema, createdAt: TimestampSchema,
});
export type RequirementBody = z.infer<typeof RequirementBodySchema>;
export const RequirementVersionSchema = RequirementBodySchema.extend({ artifactVersionId: IdSchema, digest: DigestSchema });
export type RequirementVersion = z.infer<typeof RequirementVersionSchema>;
export const RequirementAcceptanceSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, requirementVersionId: IdSchema, requirementDigest: DigestSchema,
  actor: ActorRefSchema.refine((actor) => actor.kind === 'human', 'A human must accept or reject the condition'),
  outcome: z.enum(['accepted', 'rejected']), reason: text(20_000), createdAt: TimestampSchema,
});
export type RequirementAcceptance = z.infer<typeof RequirementAcceptanceSchema>;
export const RequirementRefSchema = z.strictObject({
  requirementId: IdSchema, versionId: IdSchema, artifactVersionId: IdSchema, digest: DigestSchema, acceptanceId: IdSchema,
});
export type RequirementRef = z.infer<typeof RequirementRefSchema>;
export const BusinessBindingSchema = z.strictObject({
  schemaVersion: z.literal(1), requirements: z.array(RequirementRefSchema).min(1).max(6),
  planRevision: RevisionSchema, policyVersion: text(128),
}).refine((binding) => ['requirementId', 'versionId', 'artifactVersionId', 'acceptanceId'].every((key) =>
  new Set(binding.requirements.map((ref) => ref[key as keyof RequirementRef])).size === binding.requirements.length),
'Select one unique accepted version per requirement');
export type BusinessBinding = z.infer<typeof BusinessBindingSchema>;

/** Actual immutable source acceptance, rather than a caller-provided accepted flag. */
export const DocumentAcceptanceSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, documentId: IdSchema, artifactVersionId: IdSchema, artifactDigest: DigestSchema,
  documentRevision: RevisionSchema, actor: ActorRefSchema.refine((actor) => actor.kind === 'human', 'Document acceptance requires a human'), createdAt: TimestampSchema,
});
export type DocumentAcceptance = z.infer<typeof DocumentAcceptanceSchema>;
export const AcceptedRequirementRecordsSchema = z.strictObject({
  version: RequirementVersionSchema, artifact: ArtifactVersionSchema, acceptance: RequirementAcceptanceSchema,
  sourceArtifact: ArtifactVersionSchema, sourceAcceptance: DocumentAcceptanceSchema,
  /** Fresh hash observations computed by the trusted loader, never a public command body. */
  bodyDigests: z.strictObject({ artifact: DigestSchema, sourceArtifact: DigestSchema }),
});
export type AcceptedRequirementRecords = z.infer<typeof AcceptedRequirementRecordsSchema>;

/** Stable schema ordering; artifact identity and acceptance are outside the hashed body. */
export function requirementPayload(input: RequirementBody | RequirementVersion): string {
  const { artifactVersionId: _artifact, digest: _digest, ...body } = input as RequirementVersion;
  return JSON.stringify(RequirementBodySchema.parse(body));
}
export async function requirementBodyDigest(body: string): Promise<string> {
  const bytes = new TextEncoder().encode(body);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
export const requirementDigest = (input: RequirementBody | RequirementVersion): Promise<string> => requirementBodyDigest(requirementPayload(input));
export function businessBindingPayload(input: BusinessBinding): string {
  const binding = BusinessBindingSchema.parse(input);
  return JSON.stringify({ ...binding, requirements: [...binding.requirements].sort((a, b) => a.requirementId < b.requirementId ? -1 : a.requirementId > b.requirementId ? 1 : 0) });
}
