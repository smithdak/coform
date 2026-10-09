import { z } from 'zod';
import { DelegationBindingSchema } from './delegation-refs.js';
import { PrerequisiteAcceptanceBindingRefSchema } from './planning-refs.js';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { DocumentProfileSchema } from './disciplines.js';
import { AgencyContextSchema } from './agency-team.js';

export const ContextSourceSchema = z.strictObject({
  kind: z.enum(['artifact', 'message']),
  id: IdSchema,
  revision: RevisionSchema,
  digest: DigestSchema,
  mediaType: z.string().min(1),
  body: z.string().max(60_000),
  channelId: IdSchema.optional(),
  threadId: IdSchema.optional(),
});
export type ContextSource = z.infer<typeof ContextSourceSchema>;

/** A pinned input manifest, assembled by the application after scope/audience checks. */
export const ContextManifestSchema = z.strictObject({
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  delegationBinding: DelegationBindingSchema.optional(),
  id: IdSchema,
  scope: ScopeSchema,
  runId: IdSchema,
  workItemId: IdSchema,
  workRevision: RevisionSchema,
  actor: ActorRefSchema,
  agencyContext: AgencyContextSchema.optional(),
  issuedBy: ActorRefSchema,
  objective: z.string().min(1).max(20_000),
  documentProfile: DocumentProfileSchema.optional(),
  sources: z.array(ContextSourceSchema).max(13),
  omissions: z.array(z.strictObject({ kind: z.enum(['artifact', 'message']), id: IdSchema, revision: RevisionSchema, reason: z.literal('character-budget') })).max(13),
  retrieval: z.strictObject({ version: z.literal('explicit-sources-v1'), maxCharacters: z.literal(60_000) }),
  createdAt: TimestampSchema,
});
export const ContextBundleSchema = ContextManifestSchema.extend({ digest: DigestSchema }).refine(
  (bundle) => bundle.objective.length + (bundle.agencyContext ? JSON.stringify(bundle.agencyContext).length : 0) + bundle.sources.reduce((sum, source) => sum + source.body.length, 0) <= bundle.retrieval.maxCharacters,
  'The context bundle exceeds its recorded character budget',
);
export type ContextBundle = z.infer<typeof ContextBundleSchema>;
