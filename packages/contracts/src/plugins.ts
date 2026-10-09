import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { AgencyTeamDefinitionSchema } from './agency-team.js';
import { DocumentProfileSchema } from './disciplines.js';

export const PluginIdSchema = z.string().regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/).max(80);
export const PluginWorkflowSchema = z.strictObject({
  id: PluginIdSchema, name: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(240), objective: z.string().trim().min(1).max(18_000),
  documentProfile: DocumentProfileSchema.optional(),
});
/** Declarative packages extend supported product capabilities, never host code or credentials. */
export const PluginManifestSchema = z.strictObject({
  format: z.literal('coform-plugin@1'), id: PluginIdSchema,
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/).max(60),
  name: z.string().trim().min(1).max(120), description: z.string().trim().min(1).max(2000),
  publisher: z.string().trim().min(1).max(120),
  team: AgencyTeamDefinitionSchema.optional(),
  workflows: z.array(PluginWorkflowSchema).max(20),
  integrations: z.array(z.strictObject({
    id: PluginIdSchema, kind: z.literal('github-markdown'), name: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(1000),
  })).max(10),
}).superRefine((value, context) => {
  if (!value.team && !value.workflows.length && !value.integrations.length) context.addIssue({ code: 'custom', message: 'Include an agency team, workflow, or supported integration.' });
  for (const key of ['workflows', 'integrations'] as const) if (new Set(value[key].map(item => item.id)).size !== value[key].length) context.addIssue({ code: 'custom', path: [key], message: 'Use unique component IDs.' });
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;
export const PluginVersionSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, manifest: PluginManifestSchema, digest: DigestSchema,
  installedBy: ActorRefSchema.refine(actor => actor.kind === 'human'), installedAt: TimestampSchema,
});
export const PluginInstallationSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, pluginId: PluginIdSchema, revision: RevisionSchema,
  versionId: IdSchema, digest: DigestSchema, enabled: z.boolean(),
  changedBy: ActorRefSchema.refine(actor => actor.kind === 'human'), changedAt: TimestampSchema,
});
export type PluginVersion = z.infer<typeof PluginVersionSchema>;
export type PluginInstallation = z.infer<typeof PluginInstallationSchema>;
export const PluginEntrySchema = z.strictObject({ installation: PluginInstallationSchema, version: PluginVersionSchema });
export type PluginEntry = z.infer<typeof PluginEntrySchema>;
export const PluginCatalogSchema = z.strictObject({
  canManage: z.boolean(), catalog: z.array(PluginManifestSchema), installed: z.array(PluginEntrySchema),
});
export type PluginCatalog = z.infer<typeof PluginCatalogSchema>;
export const InstallPluginSchema = z.strictObject({ manifest: PluginManifestSchema, expectedDigest: DigestSchema, expectedRevision: z.number().int().nonnegative() });
export const ConfigurePluginSchema = z.strictObject({ expectedRevision: RevisionSchema, enabled: z.boolean() });
