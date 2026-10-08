import { resolve } from 'node:path';
import { z } from 'zod';
import { EngineeringConfigurationSchema, EngineeringOpaqueRefSchema, EngineeringSubscriptionProviderSchema, MembershipSchema, ScopeSchema, RuntimeConformanceSchema, ArtifactVersionSchema, RuntimeRegistrationSchema } from '../../packages/contracts/src/index.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { digest, sha } from './plan.js';
import { SubscriptionEngineeringRequestSchema } from './subscription-plan.js';

const path = z.string().max(4096).refine(value => resolve(value) === value && value !== '/' && !/[\x00-\x1f]/.test(value));
const files = z.array(path).min(1).max(100).refine(value => new Set(value).size === value.length);
export const SubscriptionRecoveryEngineeringRequestSchema = z.strictObject({
  version: z.literal(1), recovery: z.strictObject({ directory: path, acceptedPlanDigest: sha }),
  scope: ScopeSchema, ownerId: EngineeringOpaqueRefSchema, agentId: EngineeringOpaqueRefSchema,
  repositoryId: EngineeringOpaqueRefSchema, previousRuntimeId: EngineeringOpaqueRefSchema, runtimeId: EngineeringOpaqueRefSchema,
  environmentFiles: z.strictObject({ api: files, engineering: files }), preparedSubscriptionDirectory: path,
  conformanceAllowance: SubscriptionEngineeringRequestSchema.shape.conformanceAllowance,
}).refine(value => value.previousRuntimeId !== value.runtimeId, 'Recovered engineering requires a fresh runtime identity');
export type SubscriptionRecoveryEngineeringRequest = z.infer<typeof SubscriptionRecoveryEngineeringRequestSchema>;
export const SubscriptionRecoveryEngineeringAuthoritySchema = z.strictObject({
  contextDigest: sha, sourceSnapshotDigest: sha, owner: MembershipSchema, agent: MembershipSchema,
});
const prepared = z.strictObject({ configurationDigest: sha, manifestDigest: sha, credentialDirectory: path });
const repository = z.strictObject({ sourceIdentityDigest: sha, restoredIdentityDigest: sha, configurationDigest: sha, pristineInventoryDigest: sha });
export const SubscriptionRecoveryEngineeringPlanBodySchema = z.strictObject({
  version: z.literal(1), kind: z.literal('subscription-recovery-engineering'), operationId: z.uuid(), createdAt: z.iso.datetime(), expiresAt: z.iso.datetime(),
  request: SubscriptionRecoveryEngineeringRequestSchema, authority: SubscriptionRecoveryEngineeringAuthoritySchema,
  prepared, provider: EngineeringSubscriptionProviderSchema, sourceConfiguration: EngineeringConfigurationSchema, sourceWorker: EngineeringWorkerConfigSchema,
  sourceEnvironmentDigest: sha, repository, sourceFingerprint: sha, authorityObservation: z.enum(['actual-recovery', 'injected-recovery']),
});
export const SubscriptionRecoveryEngineeringPlanSchema = SubscriptionRecoveryEngineeringPlanBodySchema.extend({ digest: sha }).refine(value => { const { digest: expected, ...body } = value; return digest(body) === expected; }, 'Recovered engineering preparation digest differs');
export type SubscriptionRecoveryEngineeringPlan = z.infer<typeof SubscriptionRecoveryEngineeringPlanSchema>;
export const SubscriptionRecoveryEngineeringCertificateBodySchema = z.strictObject({
  version: z.literal(1), kind: z.literal('subscription-recovery-engineering-certificate'), operationId: z.uuid(), planDigest: sha,
  contextDigest: sha, sourceSnapshotDigest: sha, sourceFingerprint: sha, sourceConfigurationDigest: sha, sourceWorkerDigest: sha,
  repositoryId: EngineeringOpaqueRefSchema, previousRuntimeId: EngineeringOpaqueRefSchema, prepared,
  repository, accountDigest: sha, protocolDigest: sha, attributionDigest: sha, provider: EngineeringSubscriptionProviderSchema,
  runtime: RuntimeRegistrationSchema, conformance: z.strictObject({ record: RuntimeConformanceSchema, evidence: z.array(ArtifactVersionSchema).min(1).max(16) }),
  allowance: z.literal('unreported'), costMinor: z.null(), ordinaryConsent: z.literal('fresh-owner-consent-required'),
});
export const SubscriptionRecoveryEngineeringCertificateSchema = SubscriptionRecoveryEngineeringCertificateBodySchema.extend({ digest: sha }).refine(value => { const { digest: expected, ...body } = value; return digest(body) === expected; }, 'Recovered engineering certificate digest differs');
export type SubscriptionRecoveryEngineeringCertificate = z.infer<typeof SubscriptionRecoveryEngineeringCertificateSchema>;

/** Exact additive transformation only. It never installs configuration, rewrites
 * evidence or changes repository/base authority, jobs, reservations or intents. */
export function applySubscriptionRecoveryEngineeringCertificate(input: {
  certificate: SubscriptionRecoveryEngineeringCertificate; configuration: z.infer<typeof EngineeringConfigurationSchema>; worker: z.infer<typeof EngineeringWorkerConfigSchema>;
}) {
  const certificate = SubscriptionRecoveryEngineeringCertificateSchema.parse(input.certificate);
  const configuration = EngineeringConfigurationSchema.parse(input.configuration), worker = EngineeringWorkerConfigSchema.parse(input.worker);
  if (digest(configuration) !== certificate.sourceConfigurationDigest || digest(worker) !== certificate.sourceWorkerDigest) throw new Error('Recovered engineering certificate belongs to another exact source configuration');
  const previous = configuration.runtimes.find(value => value.id === certificate.previousRuntimeId);
  const selected = worker.providers?.find(value => value.runtimeId === certificate.previousRuntimeId && value.repositoryId === certificate.repositoryId);
  if (!previous || !selected || !previous.provider || !('authentication' in previous.provider)
    || digest(previous.provider) !== digest(selected.provider) || previous.revision !== selected.runtimeRevision
    || worker.providers!.filter(value => value.runtimeId === previous.id).length !== 1
    || certificate.provider.connection.id !== previous.provider.connection.id || certificate.provider.connection.ownerId !== previous.provider.connection.ownerId
    || certificate.provider.connection.revision <= previous.provider.connection.revision
    || configuration.runtimes.some(value => value.id === certificate.runtime.id)
    || configuration.conformance.some(value => value.record.id === certificate.conformance.record.id)
    || worker.providers?.some(value => value.runtimeId === certificate.runtime.id)
    || previous.adapterVersion !== certificate.runtime.adapterVersion || previous.profileVersion !== certificate.runtime.profileVersion
    || digest(previous.scope) !== digest(certificate.runtime.scope)
    || digest({ ...previous.provider, connection: certificate.provider.connection }) !== digest(certificate.provider)) throw new Error('Recovered engineering must add a fresh account-bound runtime without changing its prior profile');
  const record = certificate.conformance.record;
  if (!certificate.runtime.enabled || certificate.runtime.revision !== 1 || certificate.runtime.conformanceId !== record.id || record.runtimeId !== certificate.runtime.id
    || record.adapterVersion !== certificate.runtime.adapterVersion || record.profileVersion !== certificate.runtime.profileVersion
    || digest(record.provider) !== digest(certificate.provider) || digest(certificate.runtime.provider) !== digest(certificate.provider)) throw new Error('Recovered engineering conformance differs from the exact fresh runtime');
  return {
    configuration: EngineeringConfigurationSchema.parse({ ...configuration,
      runtimes: [...configuration.runtimes.map(value => value.id === previous.id ? { ...value, enabled: false } : value), certificate.runtime],
      conformance: [...configuration.conformance, certificate.conformance],
    }),
    worker: EngineeringWorkerConfigSchema.parse({ ...worker, providers: worker.providers!.map(value => value === selected
      ? { ...value, runtimeId: certificate.runtime.id, runtimeRevision: certificate.runtime.revision, adapterVersion: certificate.runtime.adapterVersion, provider: certificate.provider } : value) }),
  };
}
