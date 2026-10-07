import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { ArtifactVersionSchema, GitHubCommitSchema, GitHubSourceConfigurationSchema, MarkdownSourcePathSchema, SourceBindingRevocationSchema, SourceImportSchema, SourceRevocationSchema,
  type Actor, type ActorRef, type ArtifactVersion, type GitHubSourceBinding, type GitHubSourceConfiguration, type Membership, type Scope, type SourceImport } from '@coform/contracts';
import { assertHumanAdministrator, assertScope, DomainError, sameScope } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import { createGitHubSourceReader, SourceIngestionError, type GitHubFetch } from './github-source.js';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
type Services = {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<T>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean): Promise<Membership>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  persistArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  readArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
};
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const actorRef = (actor: ActorRef): ActorRef => ({ id: actor.id, kind: actor.kind });
const fail = (status: SourceIngestionError['status'], code: string, message: string): never => { throw new SourceIngestionError(status, code, message); };
const bindingRevocationId = (binding: GitHubSourceBinding) => digest(`${binding.id}:${binding.revision}`);
const importId = (binding: GitHubSourceBinding, commit: string, path: string) => digest(JSON.stringify([binding.scope, binding.id, binding.revision, binding.repositoryId, commit, path]));
const sourceLabel = (source: Pick<SourceImport, 'owner' | 'repository' | 'path' | 'commit'>) => `${source.owner}/${source.repository} · ${source.path} · ${source.commit.slice(0, 12)}`;
const unavailable = (error: unknown) => error instanceof SourceIngestionError || error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH', 'SCOPE_MISMATCH'].includes(error.code) || error instanceof Error && 'status' in error && [403, 404].includes(Number(error.status));
const requestAccess = new AsyncLocalStorage<{ checks: Map<string, { pending: Promise<void>; refresh: () => Promise<void> }>; signal: AbortSignal }>();
export const withSourceRequest = <T>(action: () => Promise<T>): Promise<T> => requestAccess.run({ checks: new Map(), signal: AbortSignal.timeout(20_000) }, action);
/** A fresh source check after asynchronous mutation work, before a command result becomes durable or visible. */
export async function refreshSourcePublication() { for (const check of requestAccess.getStore()?.checks.values() ?? []) { await check.pending; await check.refresh(); } }

/** Read-only source admission. Importing reference material never accepts business conditions or executes it. */
export function registerSourceIngestion(app: Hono<{ Variables: { actor: Actor } }>, services: Services, options: { configuration?: GitHubSourceConfiguration; credentials?: (reference: string) => string | undefined; fetch?: GitHubFetch } = {}) {
  const { database, entity, membership, command, parse, persistArtifact, readArtifact } = services;
  const configuration = GitHubSourceConfigurationSchema.parse(options.configuration ?? { bindings: [] });
  const reader = createGitHubSourceReader({ credentials: options.credentials ?? (() => undefined), ...(options.fetch ? { fetch: options.fetch } : {}) });

  async function localBinding(sql: SqlConnection, id: string, actor: ActorRef, write = false) {
    const binding = configuration.bindings.find(value => value.id === id);
    if (!binding) return fail(403, 'SOURCE_BINDING_UNAVAILABLE', 'This source is not available in the operator configuration.');
    const permission = await membership(sql, actor, binding.scope, write);
    if (permission.role === 'guest' || !binding.audience.includes(actor.id)) return fail(403, 'SOURCE_AUDIENCE_MISMATCH', 'This source is outside your configured audience.');
    if (!binding.enabled || await getEntity(sql, 'source-binding-revocation', bindingRevocationId(binding))) return fail(403, 'SOURCE_REVOKED', 'This source binding has been revoked.');
    return binding;
  }
  async function remoteAccess(binding: GitHubSourceBinding, actor: ActorRef, verified: Set<string>, commit: string, tree?: string) {
    // This set belongs to one authorization walk/response. It never outlives a request.
    const key = `github-source-access:${binding.id}:${binding.revision}:${commit}:${tree ?? ''}:${actor.kind}:${actor.id}`;
    if (verified.has(`${key}:denied`)) return fail(403, 'GITHUB_ACCESS_UNAVAILABLE', 'This source could not be authorized during the current request.');
    if (!verified.has(key)) {
      try {
        const request = requestAccess.getStore(); const checks = request?.checks;
        if (request?.signal.aborted) return fail(503, 'SOURCE_READ_DEADLINE', 'The source authorization request exceeded its twenty-second allowance. Retry when GitHub is available.');
        let check = checks?.get(key);
        if (!check) { const refresh = () => reader.assertAccess(binding, commit, request?.signal, tree); check = { pending: refresh(), refresh }; checks?.set(key, check); }
        await check.pending; verified.add(key);
      }
      catch (error) { verified.add(`${key}:denied`); throw error; }
    }
  }
  async function assertArtifactAccess(sql: SqlConnection, artifact: ArtifactVersion, actor: ActorRef, verified = new Set<string>()) {
    if (!artifact.sourceImportId) return;
    const stored = await getEntity(sql, 'source-import', artifact.sourceImportId);
    if (!stored) return fail(503, 'SOURCE_INTEGRITY_FAILURE', 'The retained source provenance is unavailable.');
    const source = SourceImportSchema.parse(stored);
    assertScope(artifact.scope, source.scope);
    const binding = await localBinding(sql, source.bindingId, actor);
    assertScope(source.scope, binding.scope);
    if (source.id !== artifact.sourceImportId || source.id !== importId(binding, source.commit, source.path)) return fail(403, 'SOURCE_INTEGRITY_FAILURE', 'The retained source identity differs from its exact repository, commit, path, or configuration.');
    if (source.bindingRevision !== binding.revision || source.repositoryId !== binding.repositoryId || source.owner !== binding.owner || source.repository !== binding.repository || !binding.paths.includes(source.path)) return fail(403, 'SOURCE_BINDING_CHANGED', 'This retained source no longer matches its current operator binding. Import an explicitly selected version under the current binding.');
    if (source.artifactVersionId !== artifact.id || source.digest !== artifact.digest || artifact.sourceLabel !== sourceLabel(source) || artifact.mediaType !== 'text/markdown' || !source.audience.includes(actor.id) || source.audience.some(id => !artifact.audience.includes(id)) || artifact.audience.some(id => !source.audience.includes(id))) return fail(403, 'SOURCE_INTEGRITY_FAILURE', 'The artifact no longer matches its retained source provenance and audience.');
    if (await getEntity(sql, 'source-revocation', source.id)) return fail(403, 'SOURCE_REVOKED', 'Access to this imported source has been revoked.');
    const bytes = Buffer.from((await readArtifact(artifact)).body);
    if (bytes.length !== source.byteLength || createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== source.blob) return fail(403, 'SOURCE_INTEGRITY_FAILURE', 'The retained source bytes differ from their Git blob identity.');
    await remoteAccess(binding, actor, verified, source.commit, source.tree);
  }
  async function sourceResult(sql: SqlConnection, source: SourceImport, actor: ActorRef, verified = new Set<string>()) {
    const artifact = await entity<ArtifactVersion>(sql, 'artifact', source.artifactVersionId, actor, false, false, new Set(), verified);
    return { source, artifact: await readArtifact(artifact) };
  }
  async function administrator(sql: SqlConnection, actor: Actor, scope: Scope) { assertHumanAdministrator(actor, await membership(sql, actor, scope, true)); }

  app.get('/api/engagements/:id/sources', async context => {
    const actor = context.get('actor'); const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), actor);
    if ((await membership(database, actor, engagement.scope)).role === 'guest') return fail(403, 'SOURCE_AUDIENCE_MISMATCH', 'Source ingestion is available to internal team members.');
    const bindings: Array<Omit<GitHubSourceBinding, 'credentialEnv' | 'audience'> & { credentialConfigured: boolean; revoked: boolean }> = [];
    for (const binding of configuration.bindings) if (sameScope(binding.scope, engagement.scope) && binding.audience.includes(actor.id)) {
      const { credentialEnv, audience: _audience, ...publicBinding } = binding;
      bindings.push({ ...publicBinding, credentialConfigured: Boolean(options.credentials?.(credentialEnv)), revoked: Boolean(await getEntity(database, 'source-binding-revocation', bindingRevocationId(binding))) });
    }
    const sources: SourceImport[] = []; const verified = new Set<string>();
    for (const source of await listEntities<SourceImport>(database, 'source-import', engagement.scope.engagementId)) {
      if (!sameScope(source.scope, engagement.scope)) continue;
      try { await entity(database, 'artifact', source.artifactVersionId, actor, false, false, new Set(), verified); sources.push(source); }
      catch (error) { if (!unavailable(error)) throw error; }
    }
    return context.json({ bindings, sources });
  });

  app.post('/api/engagements/:id/sources/github', async context => {
    const actor = context.get('actor');
    if (actor.kind !== 'human') return fail(403, 'HUMAN_IMPORT_REQUIRED', 'A human must explicitly select an external source version.');
    const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), actor, true);
    const input = await parse(context, z.strictObject({ bindingId: z.string().min(1).max(128), commit: GitHubCommitSchema, path: MarkdownSourcePathSchema }), 4000);
    const binding = await localBinding(database, input.bindingId, actor, true); assertScope(engagement.scope, binding.scope);
    if (!binding.paths.includes(input.path)) return fail(403, 'SOURCE_PATH_DENIED', 'Select a Markdown file from the operator source allowlist.');
    const id = importId(binding, input.commit, input.path);
    if (await getEntity(database, 'source-revocation', id)) return fail(403, 'SOURCE_REVOKED', 'This exact source import was revoked; reimporting cannot restore its access.');
    // Fetch content before the mutation lock. Bounded remote permission checks run again inside publication.
    const existing = await getEntity<SourceImport>(database, 'source-import', id);
    const requestSignal = requestAccess.getStore()?.signal;
    const fetched = existing ? undefined : await reader.importMarkdown(binding, input, requestSignal ? AbortSignal.any([context.req.raw.signal, requestSignal]) : context.req.raw.signal);
    const verified = new Set<string>();
    return context.json(await command(context, engagement.scope, input, async (sql, currentActor) => {
      const currentBinding = await localBinding(sql, binding.id, currentActor, true); assertScope(engagement.scope, currentBinding.scope);
      const prior = await getEntity<SourceImport>(sql, 'source-import', id);
      if (prior) return sourceResult(sql, prior, currentActor, verified);
      if (!fetched) return fail(409, 'SOURCE_CHANGED', 'The selected source state changed. Repeat the explicit import.');
      if ((await listEntities(sql, 'source-import', engagement.scope.engagementId)).length >= 200) return fail(409, 'SOURCE_LIMIT', 'This engagement has reached its 200 immutable source import limit.');
      const audience: string[] = [];
      for (const permission of await listEntities<Membership>(sql, 'membership', engagement.scope.engagementId)) if (sameScope(permission.scope, engagement.scope) && !permission.revokedAt && permission.role !== 'guest' && currentBinding.audience.includes(permission.actorId)) audience.push(permission.actorId);
      if (!audience.includes(currentActor.id)) return fail(403, 'SOURCE_AUDIENCE_MISMATCH', 'The importer no longer belongs to the source audience.');
      const artifactId = `source-${id}`; const importedAt = new Date().toISOString();
      const source = SourceImportSchema.parse({ id, scope: engagement.scope, format: 'github-markdown@1', bindingId: binding.id, bindingRevision: binding.revision, repositoryId: binding.repositoryId, owner: binding.owner, repository: binding.repository, path: input.path, commit: fetched.commit, tree: fetched.tree, blob: fetched.blob, byteLength: fetched.byteLength, digest: fetched.digest, artifactVersionId: artifactId, audience, importedBy: actorRef(currentActor), importedAt });
      const artifact = await persistArtifact(ArtifactVersionSchema.parse({ id: artifactId, scope: source.scope, revision: 1, sourceRevision: 1, sourceImportId: source.id, sourceLabel: sourceLabel(source), digest: source.digest, mediaType: 'text/markdown', body: fetched.body, createdBy: actorRef(currentActor), contributors: [], attributionComplete: false, createdAt: importedAt, audience, durable: true }));
      await putEntity(sql, 'source-import', source, true); await putEntity(sql, 'artifact', artifact, true);
      await appendEvent(sql, { type: 'source.imported', scope: source.scope, aggregateId: source.id, payload: { sourceImportId: source.id, artifactVersionId: artifact.id, bindingId: binding.id } });
      return { source, artifact };
    }, async sql => {
      const current = await localBinding(sql, binding.id, actor, true); assertScope(engagement.scope, current.scope);
      if (await getEntity(sql, 'source-revocation', id)) return fail(403, 'SOURCE_REVOKED', 'This exact source import was revoked.');
      await remoteAccess(current, actor, verified, input.commit, fetched?.tree ?? existing?.tree);
      const prior = await getEntity<SourceImport>(sql, 'source-import', id);
      if (prior) await entity(sql, 'artifact', prior.artifactVersionId, actor, false, false, new Set(), verified);
    }), 201);
  });

  app.get('/api/sources/:id', async context => {
    const source = SourceImportSchema.parse(await entity(database, 'source-import', context.req.param('id'), context.get('actor')));
    return context.json(await sourceResult(database, source, context.get('actor')));
  });
  app.get('/api/engagements/:id/sources/search', async context => {
    const actor = context.get('actor'); const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), actor);
    if ((await membership(database, actor, engagement.scope)).role === 'guest') return fail(403, 'SOURCE_AUDIENCE_MISMATCH', 'Source retrieval is available to internal team members.');
    const query = z.string().trim().min(2).max(200).parse(context.req.query('q')); const terms = query.toLocaleLowerCase().split(/\s+/).slice(0, 8);
    const matches: Array<{ source: SourceImport; artifactVersionId: string; digest: string; excerpt: string }> = []; const verified = new Set<string>();
    for (const source of await listEntities<SourceImport>(database, 'source-import', engagement.scope.engagementId)) {
      if (!sameScope(source.scope, engagement.scope)) continue;
      let result: Awaited<ReturnType<typeof sourceResult>>;
      // Authorization precedes body reading, term matching, excerpts and counts.
      try { result = await sourceResult(database, source, actor, verified); }
      catch (error) { if (unavailable(error)) continue; throw error; }
      const normalized = `${source.path}\n${result.artifact.body}`.toLocaleLowerCase();
      if (!terms.every(term => normalized.includes(term))) continue;
      const offset = Math.max(0, result.artifact.body.toLocaleLowerCase().indexOf(terms[0]!) - 80);
      matches.push({ source, artifactVersionId: result.artifact.id, digest: result.artifact.digest, excerpt: result.artifact.body.slice(offset, offset + 400) });
      if (matches.length === 10) break;
    }
    return context.json({ query, matches, retrieval: { version: 'authorized-markdown-lexical@1', maximumResults: 10 } });
  });

  app.post('/api/sources/:id/revoke', async context => {
    const source = SourceImportSchema.parse(await getEntity(database, 'source-import', context.req.param('id')));
    const input = await parse(context, z.strictObject({ reason: z.string().trim().min(1).max(1000) }), 5000);
    return context.json(await command(context, source.scope, input, async (sql, actor) => {
      await administrator(sql, actor, source.scope);
      const prior = await getEntity(sql, 'source-revocation', source.id);
      if (prior) return { revocation: SourceRevocationSchema.parse(prior) };
      const revocation = SourceRevocationSchema.parse({ id: source.id, scope: source.scope, sourceImportId: source.id, reason: input.reason, revokedBy: actorRef(actor), revokedAt: new Date().toISOString() });
      await putEntity(sql, 'source-revocation', revocation, true);
      await appendEvent(sql, { type: 'source.revoked', scope: source.scope, aggregateId: source.id, payload: { sourceImportId: source.id } });
      return { revocation };
    }, sql => administrator(sql, context.get('actor'), source.scope)));
  });
  app.post('/api/source-bindings/:id/revoke', async context => {
    const binding = configuration.bindings.find(value => value.id === context.req.param('id'));
    if (!binding) return fail(404, 'SOURCE_BINDING_UNAVAILABLE', 'The operator source binding is unavailable.');
    const input = await parse(context, z.strictObject({ reason: z.string().trim().min(1).max(1000) }), 5000);
    return context.json(await command(context, binding.scope, input, async (sql, actor) => {
      await administrator(sql, actor, binding.scope); const id = bindingRevocationId(binding);
      const prior = await getEntity(sql, 'source-binding-revocation', id);
      if (prior) return { revocation: SourceBindingRevocationSchema.parse(prior) };
      const revocation = SourceBindingRevocationSchema.parse({ id, scope: binding.scope, bindingId: binding.id, bindingRevision: binding.revision, reason: input.reason, revokedBy: actorRef(actor), revokedAt: new Date().toISOString() });
      await putEntity(sql, 'source-binding-revocation', revocation, true);
      await appendEvent(sql, { type: 'source.revoked', scope: binding.scope, aggregateId: binding.id, payload: { bindingId: binding.id, bindingRevision: binding.revision } });
      return { revocation };
    }, sql => administrator(sql, context.get('actor'), binding.scope)));
  });
  return { assertArtifactAccess };
}
