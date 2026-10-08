import { createHash } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { ArtifactVersionSchema, ContextBundleSchema, DigestSchema, DisciplineCitationSourceSchema, ExportMessageRevisionSchema, disciplineMediaType, parseDisciplineDeliverable, type Actor, type ActorRef, type ArtifactVersion, type Channel, type ContextSource, type DisciplineCitation, type Scope, type SharedDocument, type WorkItem, type MessageRevision } from '@coform/contracts';
import { assertScope } from '@coform/domain';
import { getEntity, type Database, type SqlConnection } from '@coform/persistence';
import { contextDigestMatches } from './context.js';

type Services = {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<T>;
  channel(sql: SqlConnection, id: string, actor: ActorRef): Promise<Channel>;
  readArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  assertSession(context: Context<{ Variables: { actor: Actor } }>, sql: SqlConnection): Promise<void>;
};
export class DisciplineCitationError extends Error {
  constructor(readonly status: 404 | 409 | 503, readonly code: string, message: string) { super(message); }
}
const unavailable = (): never => { throw new DisciplineCitationError(503, 'CITATION_INTEGRITY_FAILURE', 'The exact cited source could not be verified. Ask your operator to inspect its retained provenance.'); };
const normalized = (digest: string) => digest.replace(/^sha256:/, '');
const hash = (body: string) => createHash('sha256').update(body).digest('hex');
const same = (a: DisciplineCitation, b: DisciplineCitation) => a.kind === b.kind && a.id === b.id && a.revision === b.revision && normalized(a.digest) === normalized(b.digest);

export function registerDisciplineCitations(app: Hono<{ Variables: { actor: Actor } }>, services: Services) {
  app.get('/api/artifacts/:id/citations/:section/:claim/:citation', context => services.database.transaction(async sql => {
    context.header('Cache-Control', 'private, no-store');
    const index = z.coerce.number().int().min(0).max(23);
    const address = z.strictObject({ section: index, claim: index.max(11), citation: index.max(7) }).parse({ section: context.req.param('section'), claim: context.req.param('claim'), citation: context.req.param('citation') });
    const query = z.strictObject({ digest: DigestSchema }).parse(context.req.query());
    await sql.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ ONLY');
    await sql.query("SET LOCAL statement_timeout='10s'");
    const raw = await getEntity(sql, 'artifact', context.req.param('id'));
    if (!raw) throw new DisciplineCitationError(404, 'CITATION_UNAVAILABLE', 'This deliverable is unavailable.');
    const selected = ArtifactVersionSchema.parse(raw);
    if (selected.id !== context.req.param('id')) return unavailable();
    await sql.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', [selected.scope.engagementId]);
    await services.assertSession(context, sql);
    const actor = context.get('actor');
    const read = <T extends { scope: Scope }>(kind: string, id: string) => services.entity<T>(sql, kind, id, actor);
    const parent = await services.readArtifact(await read<ArtifactVersion>('artifact', selected.id));
    assertScope(selected.scope, parent.scope);
    if (normalized(parent.digest) !== normalized(query.digest)) throw new DisciplineCitationError(409, 'CITATION_PARENT_CHANGED', 'This deliverable differs from the version you opened. Close it and reload the exact version.');
    if (parent.mediaType !== disciplineMediaType) throw new DisciplineCitationError(404, 'CITATION_UNAVAILABLE', 'This deliverable has no discipline citations.');
    const retained: DisciplineCitation[] = (parent.publicationSources ?? []).map(source => ({ kind: 'artifact', id: source.artifactVersionId, revision: source.revision, digest: source.digest }));
    let captured: ContextSource[] = [];
    if (parent.contextBundleId) {
      const bundle = ContextBundleSchema.parse(await getEntity(sql, 'context-bundle', parent.contextBundleId));
      assertScope(parent.scope, bundle.scope);
      if (bundle.id !== parent.contextBundleId || bundle.workItemId !== parent.workItemId || !contextDigestMatches(bundle)) return unavailable();
      captured = bundle.sources;
      retained.push(...captured);
    }
    let report;
    try { report = parseDisciplineDeliverable(parent.body, undefined, retained); } catch { return unavailable(); }
    const citation = report.sections[address.section]?.claims[address.claim]?.citations[address.citation];
    if (!citation) throw new DisciplineCitationError(404, 'CITATION_UNAVAILABLE', 'This citation is unavailable.');
    const snapshot = captured.find(source => same(source, citation));
    let source;
    if (citation.kind === 'artifact') {
      const artifact = await services.readArtifact(await read<ArtifactVersion>('artifact', citation.id));
      assertScope(parent.scope, artifact.scope);
      if (artifact.id !== citation.id || artifact.sourceRevision !== citation.revision || normalized(artifact.digest) !== normalized(citation.digest)) return unavailable();
      if (snapshot && (snapshot.body !== artifact.body || snapshot.mediaType !== artifact.mediaType || hash(snapshot.body) !== normalized(snapshot.digest))) return unavailable();
      const label = artifact.sourceLabel ?? (artifact.documentId ? (await read<SharedDocument>('document', artifact.documentId)).title : artifact.workItemId ? (await read<WorkItem>('work', artifact.workItemId)).title : 'Immutable source artifact');
      source = { label, body: artifact.body, mediaType: artifact.mediaType, createdAt: artifact.createdAt, author: artifact.createdBy };
    } else {
      if (!snapshot?.channelId || !snapshot.threadId || snapshot.mediaType !== 'text/plain' || hash(snapshot.body) !== normalized(citation.digest)) return unavailable();
      const current = await read<MessageRevision>('message', citation.id);
      const room = await services.channel(sql, snapshot.channelId, actor);
      const historical = ExportMessageRevisionSchema.safeParse(await getEntity(sql, 'message-revision', `${citation.id}:${citation.revision}`));
      if (!historical.success) return unavailable();
      const message = historical.data;
      for (const value of [current, room, message]) assertScope(parent.scope, value.scope);
      if (current.id !== citation.id || message.id !== `${citation.id}:${citation.revision}` || message.messageId !== citation.id || message.revision !== citation.revision || message.channelId !== snapshot.channelId || message.threadId !== snapshot.threadId || current.channelId !== message.channelId || current.threadId !== message.threadId || message.body !== snapshot.body || hash(message.body) !== normalized(citation.digest)) return unavailable();
      source = { label: `Message in ${room.name}`, body: message.body, mediaType: 'text/plain', createdAt: message.editedAt ?? message.createdAt, author: message.author };
    }
    // Engagement writes remain fenced by the lock; repeat both current source
    // and parent authority plus the uncached browser session before returning.
    await read('artifact', parent.id); await read(citation.kind, citation.id);
    await services.assertSession(context, sql);
    return context.json(DisciplineCitationSourceSchema.parse({ parentArtifactId: parent.id, parentArtifactDigest: parent.digest, scope: parent.scope, citation, ...source }));
  }));
}
