import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';

const commit = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
export const MAXIMUM_ENGINEERING_BASE_ADOPTIONS = 256;
export const EngineeringBaseAdoptionRefSchema = z.strictObject({ id: IdSchema, digest: DigestSchema });
export type EngineeringBaseAdoptionRef = z.infer<typeof EngineeringBaseAdoptionRefSchema>;
/** A human decision selects a confirmed integration, never an arbitrary branch head. */
export const EngineeringBaseAdoptionManifestSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, repositoryId: IdSchema, repositoryRevision: RevisionSchema,
  sequence: z.number().int().min(1).max(MAXIMUM_ENGINEERING_BASE_ADOPTIONS),
  operatorBaseCommit: commit, previousCommit: commit, baseCommit: commit,
  previous: EngineeringBaseAdoptionRefSchema.optional(),
  integrationJobId: IdSchema, integrationReceiptDigest: DigestSchema,
  actor: ActorRefSchema.refine(actor => actor.kind === 'human', 'A human must review the next engineering base'),
  reason: z.string().trim().min(1).max(2000), createdAt: TimestampSchema,
});
export const EngineeringBaseAdoptionSchema = EngineeringBaseAdoptionManifestSchema.extend({ digest: DigestSchema })
  .refine(value => (value.sequence === 1) === !value.previous && value.previousCommit !== value.baseCommit &&
    (value.sequence !== 1 || value.previousCommit === value.operatorBaseCommit), 'A base adoption must advance its exact preceding base');
export type EngineeringBaseAdoption = z.infer<typeof EngineeringBaseAdoptionSchema>;
export const engineeringBaseAdoptionPayload = (value: unknown): string => {
  const { digest: _digest, ...manifest } = EngineeringBaseAdoptionSchema.parse(value);
  return JSON.stringify(EngineeringBaseAdoptionManifestSchema.parse(manifest));
};
