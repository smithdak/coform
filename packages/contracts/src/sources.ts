import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';

export const GitHubCommitSchema = z.string().regex(/^[a-f0-9]{40}$/, 'Select an exact full Git commit identity');
export const MarkdownSourcePathSchema = z.string().min(4).max(240).refine(path => /\.md$/i.test(path) && path.split('/').length <= 8 && path.split('/').every(part => /^[A-Za-z0-9._ -]+$/.test(part) && part !== '.' && part !== '..' && part.trim() === part), 'Use a relative Markdown file path with at most eight regular path segments');
const audience = z.array(IdSchema).min(1).max(100).refine(ids => new Set(ids).size === ids.length, 'Source audience identities must be unique');
/** Operator configuration; never accepted as a browser command. Credentials are referenced, never persisted here. */
export const GitHubSourceBindingSchema = z.strictObject({
  id: IdSchema, name: z.string().trim().min(1).max(160), scope: ScopeSchema, revision: RevisionSchema,
  owner: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/), repository: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/).refine(value => value !== '.' && value !== '..'),
  repositoryId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  paths: z.array(MarkdownSourcePathSchema).min(1).max(100).refine(paths => new Set(paths).size === paths.length, 'Select each allowed source path once'),
  audience, credentialEnv: z.string().regex(/^COFORM_GITHUB_TOKEN_[A-Z0-9_]{1,80}$/), enabled: z.boolean(),
});
export type GitHubSourceBinding = z.infer<typeof GitHubSourceBindingSchema>;
export const GitHubSourceConfigurationSchema = z.strictObject({ bindings: z.array(GitHubSourceBindingSchema).max(100) }).refine(config => new Set(config.bindings.map(binding => binding.id)).size === config.bindings.length, 'Source binding identities must be unique');
export type GitHubSourceConfiguration = z.infer<typeof GitHubSourceConfigurationSchema>;

export const SourceImportSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, format: z.literal('github-markdown@1'), bindingId: IdSchema, bindingRevision: RevisionSchema,
  repositoryId: z.number().int().positive(), owner: GitHubSourceBindingSchema.shape.owner, repository: GitHubSourceBindingSchema.shape.repository,
  path: MarkdownSourcePathSchema, commit: GitHubCommitSchema, tree: GitHubCommitSchema, blob: GitHubCommitSchema,
  artifactVersionId: IdSchema, digest: DigestSchema, byteLength: z.number().int().min(1).max(128_000), audience,
  importedBy: ActorRefSchema.refine(actor => actor.kind === 'human'), importedAt: TimestampSchema,
});
export type SourceImport = z.infer<typeof SourceImportSchema>;
export const SourceRevocationSchema = z.strictObject({ id: IdSchema, scope: ScopeSchema, sourceImportId: IdSchema, revokedBy: ActorRefSchema.refine(actor => actor.kind === 'human'), revokedAt: TimestampSchema, reason: z.string().trim().min(1).max(1000) });
export const SourceBindingRevocationSchema = z.strictObject({ id: IdSchema, scope: ScopeSchema, bindingId: IdSchema, bindingRevision: RevisionSchema, revokedBy: ActorRefSchema.refine(actor => actor.kind === 'human'), revokedAt: TimestampSchema, reason: z.string().trim().min(1).max(1000) });
