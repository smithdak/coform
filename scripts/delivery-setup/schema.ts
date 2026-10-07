import { z } from 'zod';
import { ActorSchema, EngineeringConfigurationSchema, EngineeringOpaqueRefSchema, MembershipSchema, ScopeSchema } from '../../packages/contracts/src/index.js';
import { InstallationBindingSchema } from '../../packages/installation/src/index.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { InventoryPathSchema, inventoryObjectDigest } from '../recovery/inventory-common.js';

export const digest = inventoryObjectDigest;
export const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const buildImage = 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e';
export const DeliverySetupRequestSchema = z.strictObject({
  version: z.literal(1), apiOrigin: z.url().refine(value => {
    const url = new URL(value); return url.origin === value && !url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname));
  }), scope: ScopeSchema, ownerId: EngineeringOpaqueRefSchema, agentId: EngineeringOpaqueRefSchema,
  recoveryInventoryFile: InventoryPathSchema, repositoryId: EngineeringOpaqueRefSchema, runtimeId: EngineeringOpaqueRefSchema,
  previewOrigin: z.url(),
  environment: z.strictObject({ id: EngineeringOpaqueRefSchema, name: z.string().trim().min(1).max(200), rootPath: InventoryPathSchema }),
  worker: z.strictObject({ id: z.string().min(1).max(100), dataRoot: InventoryPathSchema, previewPort: z.number().int().min(1024).max(65535) }),
  profile: z.literal('protected-issue-tracker@1'),
}).superRefine((value, context) => {
  const app = new URL(value.apiOrigin), preview = new URL(value.previewOrigin);
  const local = app.protocol === 'http:' && preview.protocol === 'http:' && preview.hostname === '127.0.0.2' && Number(preview.port || 80) === value.worker.previewPort;
  if (preview.origin !== value.previewOrigin || preview.username || preview.password || preview.hostname === app.hostname || !(preview.protocol === 'https:' || local)) context.addIssue({ code: 'custom', message: 'Preview requires an explicit HTTPS origin on a separate hostname; loopback HTTP is local-rehearsal-only' });
});
export type DeliverySetupRequest = z.infer<typeof DeliverySetupRequestSchema>;
export const AuthoritySchema = z.strictObject({ owner: MembershipSchema, agent: MembershipSchema });
export const InstallationSchema = z.strictObject({
  configurationDigest: sha, inspectionDigest: sha, apiContainerId: z.string(), engineeringWorkerDigest: sha,
  binding: InstallationBindingSchema, bindingFile: InventoryPathSchema, hostApiUrl: z.url(), observation: z.enum(['actual-containers', 'injected-containers']),
  repository: EngineeringConfigurationSchema.shape.repositories.element,
  runtime: EngineeringConfigurationSchema.shape.runtimes.element,
  workerRepository: EngineeringWorkerConfigSchema.shape.repositories.element,
  engineeringJournalRoot: InventoryPathSchema,
});
export const PhysicalSchema = z.strictObject({ repositoryIdentityDigest: sha, repositoryManifestDigest: sha, dataRootIdentity: z.string(), stagingRootIdentity: z.string(), journalIdentity: z.string() });
const body = z.strictObject({ version: z.literal(1), operationId: z.uuid(), createdAt: z.iso.datetime(), expiresAt: z.iso.datetime(), request: DeliverySetupRequestSchema, authority: AuthoritySchema, installation: InstallationSchema, physical: PhysicalSchema, sourceFingerprint: sha });
export const DeliverySetupPlanSchema = body.extend({ digest: sha }).refine(value => { const { digest: expected, ...rest } = value; return digest(rest) === expected; }, 'Plan digest differs');
export type DeliverySetupPlan = z.infer<typeof DeliverySetupPlanSchema>;
export const ProductSessionSchema = z.object({ actor: ActorSchema, memberships: z.array(MembershipSchema) });
