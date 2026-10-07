import { z } from 'zod';
import { DigestSchema, IdSchema, RevisionSchema, ScopeSchema } from './core.js';

/** Operator declaration, not live-account certification or execution authority. */
export const DocumentProviderConfigurationSchema = z.strictObject({
  version: z.literal(1), id: IdSchema, revision: RevisionSchema, enabled: z.boolean(),
  provider: z.literal('openai'), model: z.string().trim().min(1).max(190).regex(/^[\x21-\x7e]+$/),
  reservationMinor: z.number().int().positive().max(1_000_000), currency: z.string().regex(/^[A-Z]{3}$/),
  bindings: z.array(z.strictObject({ scope: ScopeSchema, agentIds: z.array(IdSchema).min(1).max(16).refine(ids => new Set(ids).size === ids.length) })).min(1).max(8)
    .refine(bindings => new Set(bindings.map(binding => binding.scope.engagementId)).size === bindings.length),
});
export type DocumentProviderConfiguration = z.infer<typeof DocumentProviderConfigurationSchema>;
/** Immutable admission snapshot: a later declaration cannot reinterpret an old attempt. */
export const DocumentProviderBindingSchema = z.strictObject({
  configurationId: IdSchema, configurationRevision: RevisionSchema, configurationDigest: DigestSchema,
  provider: z.literal('openai'), model: DocumentProviderConfigurationSchema.shape.model,
  reservationMinor: DocumentProviderConfigurationSchema.shape.reservationMinor,
  currency: DocumentProviderConfigurationSchema.shape.currency,
  scope: ScopeSchema, agentId: IdSchema,
});
export type DocumentProviderBinding = z.infer<typeof DocumentProviderBindingSchema>;
