import { resolve } from 'node:path';
import { z } from 'zod';
import { EngineeringCommitSchema, EngineeringOpaqueRefSchema, EngineeringPathSchema, EngineeringTextSchema, EngineeringProviderSchema, ScopeSchema } from '@coform/contracts';
import { EngineeringCommitMetadataSchema } from '@coform/delivery';

const path = z.string().min(1).refine((value) => resolve(value) === value, 'A canonical absolute operator path is required');
export const EngineeringWorkerConfigSchema = z.strictObject({
  version: z.literal(1), installationId: EngineeringOpaqueRefSchema, dataRoot: path, candidateJournalRoot: path,
  committer: EngineeringCommitMetadataSchema.pick({ committerName: true, committerEmail: true }),
  repositories: z.array(z.strictObject({ id: EngineeringOpaqueRefSchema, scope: ScopeSchema, rootPath: path, ref: z.string().regex(/^refs\/heads\//), revision: z.number().int().positive(), baseCommit: EngineeringCommitSchema, effectLockPath: path })).min(1).max(100),
  fixtures: z.array(z.strictObject({ runtimeId: EngineeringOpaqueRefSchema, runtimeRevision: z.number().int().positive(), adapterVersion: z.string().min(1).max(128), repositoryId: EngineeringOpaqueRefSchema,
    replacements: z.array(z.strictObject({ path: EngineeringPathSchema, content: EngineeringTextSchema })).min(1).max(256),
  })).max(100),
  providers: z.array(z.strictObject({ runtimeId: EngineeringOpaqueRefSchema, runtimeRevision: z.number().int().positive(), adapterVersion: z.string().min(1).max(128), repositoryId: EngineeringOpaqueRefSchema, provider: EngineeringProviderSchema })).max(100).optional(),
}).superRefine((config, context) => {
  const runtimes = [...config.fixtures, ...(config.providers ?? [])];
  if (!runtimes.length || new Set(runtimes.map((entry) => `${entry.repositoryId}:${entry.runtimeId}`)).size !== runtimes.length) context.addIssue({ code: 'custom', message: 'At least one distinct fixture or provider runtime binding is required' });
  for (const provider of config.providers ?? []) if (!config.repositories.some((repository) => repository.id === provider.repositoryId)) context.addIssue({ code: 'custom', message: 'Each provider requires a registered repository' });
  if (new Set(config.repositories.map((entry) => entry.id)).size !== config.repositories.length || new Set(config.repositories.map((entry) => entry.rootPath)).size !== config.repositories.length || new Set(config.repositories.map((entry) => entry.effectLockPath)).size !== config.repositories.length) context.addIssue({ code: 'custom', message: 'Repository identities, physical roots and effect locks must be distinct' });
  if (new Set(config.fixtures.map((entry) => `${entry.repositoryId}:${entry.runtimeId}`)).size !== config.fixtures.length) context.addIssue({ code: 'custom', message: 'Fixture registrations must be unique per repository and runtime' });
  for (const fixture of config.fixtures) {
    if (!config.repositories.some((repository) => repository.id === fixture.repositoryId)) context.addIssue({ code: 'custom', message: 'Each fixture requires a registered repository' });
    if (new Set(fixture.replacements.map((entry) => entry.path)).size !== fixture.replacements.length || fixture.replacements.reduce((total, entry) => total + Buffer.byteLength(entry.content), 0) > 5_000_000) context.addIssue({ code: 'custom', message: 'Fixture replacements must be unique and fit the source limit' });
  }
  for (const repository of config.repositories) {
    if ([config.dataRoot, config.candidateJournalRoot, repository.effectLockPath].some((path) => path === repository.rootPath || path.startsWith(`${repository.rootPath}/`))) context.addIssue({ code: 'custom', message: 'Worker state and locks must be outside operator source repositories' });
  }
});
export type EngineeringWorkerConfig = z.infer<typeof EngineeringWorkerConfigSchema>;
