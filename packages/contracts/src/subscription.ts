import { z } from 'zod';
import { DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';

/** Nonsecret authority identity. Refreshing an unchanged token does not change it. */
export const SubscriptionConnectionRefSchema = z.strictObject({
  id: IdSchema, ownerId: IdSchema, revision: RevisionSchema, digest: DigestSchema,
});
export type SubscriptionConnectionRef = z.infer<typeof SubscriptionConnectionRefSchema>;
export const SubscriptionPurposeSchema = z.enum(['document', 'suggestion', 'participation', 'engineering']);
export type SubscriptionPurpose = z.infer<typeof SubscriptionPurposeSchema>;
export const SubscriptionModelSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
/** Local admission limits, not a statement about remaining ChatGPT plan allowance. */
export const SubscriptionLimitsSchema = z.strictObject({
  runtimeSeconds: z.number().int().min(1).max(120),
  attempts: z.number().int().min(1).max(100),
  concurrency: z.number().int().min(1).max(4),
});
export const SubscriptionConnectionObservationSchema = z.strictObject({
  connection: SubscriptionConnectionRefSchema,
  status: z.enum(['disconnected', 'ready', 'plan-disabled', 'reauthorization-required', 'refresh-uncertain']),
  label: z.string().min(1).max(200).optional(), planUsageEnabled: z.boolean(),
});
export type SubscriptionConnectionObservation = z.infer<typeof SubscriptionConnectionObservationSchema>;
export const SubscriptionModelChoiceSchema = z.strictObject({ id: SubscriptionModelSchema, label: z.string().min(1).max(200) });
/** An owner's declaration is not a credential or live account certification. */
export const SubscriptionConnectionRegistrationSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, connection: SubscriptionConnectionRefSchema,
  label: z.string().min(1).max(200), revision: RevisionSchema,
  models: z.array(SubscriptionModelChoiceSchema).min(1).max(100).refine(values => new Set(values.map(value => value.id)).size === values.length),
  createdAt: TimestampSchema, updatedAt: TimestampSchema,
});
export type SubscriptionConnectionRegistration = z.infer<typeof SubscriptionConnectionRegistrationSchema>;
export const SubscriptionConsentBodySchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, revision: RevisionSchema,
  connection: SubscriptionConnectionRefSchema, agentId: IdSchema,
  purpose: SubscriptionPurposeSchema, model: SubscriptionModelSchema,
  limits: SubscriptionLimitsSchema, expiresAt: TimestampSchema, enabled: z.boolean(),
  createdAt: TimestampSchema, updatedAt: TimestampSchema,
});
export const SubscriptionConsentSchema = SubscriptionConsentBodySchema.extend({ digest: DigestSchema });
export type SubscriptionConsent = z.infer<typeof SubscriptionConsentSchema>;
export const SubscriptionConsentVersionSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, consentId: IdSchema, consent: SubscriptionConsentSchema,
});
/** Exact consent snapshot, carried through admission, dispatch, tools and publication. */
export const SubscriptionExecutionBindingSchema = z.strictObject({
  version: z.literal(1), provider: z.literal('openai'), authentication: z.literal('chatgpt-plan'),
  connection: SubscriptionConnectionRefSchema,
  consentId: IdSchema, consentRevision: RevisionSchema, consentDigest: DigestSchema,
  scope: ScopeSchema, agentId: IdSchema, purpose: SubscriptionPurposeSchema,
  model: SubscriptionModelSchema, limits: SubscriptionLimitsSchema, expiresAt: TimestampSchema,
});
export type SubscriptionExecutionBinding = z.infer<typeof SubscriptionExecutionBindingSchema>;
export const SubscriptionAdmissionSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, binding: SubscriptionExecutionBindingSchema,
  createdAt: TimestampSchema,
});
export type SubscriptionAdmission = z.infer<typeof SubscriptionAdmissionSchema>;
export function subscriptionRuntimeName(model: string): string { return `openai-chatgpt-plan:${SubscriptionModelSchema.parse(model)}`; }
export function subscriptionConsentPayload(value: SubscriptionConsent | z.infer<typeof SubscriptionConsentBodySchema>): string {
  const { digest: _digest, ...body } = value as SubscriptionConsent;
  return JSON.stringify(SubscriptionConsentBodySchema.parse(body));
}
