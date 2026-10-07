import { z } from 'zod';
import { DocumentProviderConfigurationSchema, MembershipSchema, ScopeSchema } from '../../packages/contracts/src/index.js';
import { InstallationBindingSchema } from '../../packages/installation/src/index.js';
import { InventoryPathSchema, inventoryObjectDigest } from '../recovery/inventory-common.js';

export const digest = inventoryObjectDigest;
export const sha = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
export const DocumentProviderSetupRequestSchema = z.strictObject({
  version: z.literal(1), apiOrigin: z.url().refine(value => {
    const url = new URL(value);
    return url.origin === value && !url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname));
  }),
  recoveryInventoryFile: InventoryPathSchema, ownerId: id,
  bindings: z.array(z.strictObject({ scope: ScopeSchema, agentIds: z.array(id).min(1).max(16).refine(values => new Set(values).size === values.length) })).min(1).max(8)
    .refine(values => new Set(values.map(value => value.scope.engagementId)).size === values.length, 'Select each engagement once'),
  provider: DocumentProviderConfigurationSchema.pick({ provider: true, model: true, reservationMinor: true, currency: true }),
  credentialFile: InventoryPathSchema,
});
export type DocumentProviderSetupRequest = z.infer<typeof DocumentProviderSetupRequestSchema>;
export const SetupReadinessSchema = z.strictObject({
  scope: ScopeSchema, eligibleForFirstRegistration: z.boolean(), configured: z.boolean(),
  budget: z.strictObject({ revision: z.number().int().positive(), currency: z.string().regex(/^[A-Z]{3}$/), limitMinor: z.number().int().nonnegative(), activeReservations: z.number().int().nonnegative() }),
});
export const AuthoritySchema = z.array(z.strictObject({ owner: MembershipSchema, agents: z.array(MembershipSchema).min(1).max(16), readiness: SetupReadinessSchema })).min(1).max(8);
export const InstallationSchema = z.strictObject({
  configurationDigest: sha, inspectionDigest: sha, apiContainerId: sha, runnerContainerId: sha,
  binding: InstallationBindingSchema, bindingFile: InventoryPathSchema,
  observation: z.enum(['actual-containers', 'injected-containers']),
});
const body = z.strictObject({ version: z.literal(1), operationId: z.uuid(), createdAt: z.iso.datetime(), expiresAt: z.iso.datetime(), request: DocumentProviderSetupRequestSchema, authority: AuthoritySchema, installation: InstallationSchema, credentialDigest: sha, sourceFingerprint: sha });
export const DocumentProviderSetupPlanSchema = body.extend({ digest: sha }).refine(value => { const { digest: expected, ...rest } = value; return digest(rest) === expected; }, 'Document provider setup plan digest differs');
export type DocumentProviderSetupPlan = z.infer<typeof DocumentProviderSetupPlanSchema>;
