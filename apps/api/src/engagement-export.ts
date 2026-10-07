import { createHash } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { ArtifactVersionSchema, DocumentAcceptanceSchema, EngagementExportPayloadSchema, EngagementExportSchema, EXPORT_BYTE_LIMIT, EXPORT_RECORD_LIMIT, ExportMessageRevisionSchema, PortableRecordSchema, portableKinds, type Actor, type ActorRef, type ArtifactVersion, type Channel, type Membership, type MessageRevision, type PortableRecord, type Scope } from '@coform/contracts';
import { assertScope, DomainError } from '@coform/domain';
import type { Database, SqlConnection } from '@coform/persistence';
import { entitySnapshotReader } from './snapshot.js';
import { withSourceRequest } from './source-ingestion.js';

type Environment = { Variables: { actor: Actor } }; type ApiContext = Context<Environment>;
type Services = {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<T>;
  channel(sql: SqlConnection, id: string, actor: ActorRef): Promise<Channel>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope): Promise<Membership>;
  readArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  assertSession(context: ApiContext, sql: SqlConnection): Promise<void>;
};
export class EngagementExportError extends Error { constructor(readonly status: 403 | 503, readonly code: string, message: string) { super(message); } }
const fail = (status: EngagementExportError['status'], code: string, message: string): never => { throw new EngagementExportError(status, code, message); };
const invisible = (error: unknown) => Boolean(error && typeof error === 'object' && 'status' in error && [403, 404].includes(Number(error.status))) || error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH', 'ACCEPTANCE_REQUIRED', 'STALE_ACCEPTANCE', 'IMMUTABLE_VERSION'].includes(error.code);

/** A bounded user-readable snapshot, never a database backup or executable import.
 * Only already-readable shared product records enter this format. */
export function registerEngagementExport(app: Hono<Environment>, services: Services) {
  app.get('/api/engagements/:id/export', async context => {
    const actor = context.get('actor'), deadline = Date.now() + 10_000;
    const bounded = () => { if (context.req.raw.signal.aborted || Date.now() >= deadline) fail(503, 'EXPORT_LIMIT', 'The readable export could not complete within its limits. Try again or ask an operator about a private backup.'); };
    const assertInternal = async (sql: SqlConnection, scope: Scope) => {
      await services.assertSession(context, sql);
      const membership = await services.membership(sql, actor, scope);
      if (actor.kind !== 'human' || !['admin', 'member'].includes(membership.role)) fail(403, 'EXPORT_ACCESS_DENIED', 'Readable engagement exports are available to internal human members.');
    };
    const capture = () => services.database.transaction(async connection => {
      await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await connection.query("SET LOCAL statement_timeout='10s'");
      const sql = entitySnapshotReader(connection);
      const engagement = await services.entity<{ id: string; name: string; description?: string; scope: Scope }>(sql, 'engagement', context.req.param('id'), actor);
      await assertInternal(sql, engagement.scope);
      bounded();
      const inventory = await sql.query<{ bytes: number }>('SELECT octet_length(body::text) AS bytes FROM entities WHERE engagement_id=$1 AND kind=ANY($2::text[]) ORDER BY kind,id LIMIT $3', [engagement.id, portableKinds, EXPORT_RECORD_LIMIT + 1]);
      if (inventory.length > EXPORT_RECORD_LIMIT || inventory.reduce((sum, row) => sum + row.bytes, 0) > EXPORT_BYTE_LIMIT) fail(503, 'EXPORT_LIMIT', 'This engagement exceeds the readable export limit. Ask an operator about a private backup.');
      bounded();
      const rows = await sql.query<{ kind: string; id: string; body: unknown }>('SELECT kind,id,body FROM entities WHERE engagement_id=$1 AND kind=ANY($2::text[]) ORDER BY kind,id LIMIT $3', [engagement.id, portableKinds, EXPORT_RECORD_LIMIT + 1]);
      const records: PortableRecord[] = []; const verified = new Set<string>(); let bytes = 0;
      for (const row of rows) {
        bounded();
        try {
          let value: unknown;
          if (row.kind === 'channel') {
            const { memberIds: _members, ...room } = await services.channel(sql, row.id, actor); value = room;
          } else if (row.kind === 'message-revision') {
            const revision = ExportMessageRevisionSchema.parse(row.body);
            const message = await services.entity<MessageRevision>(sql, 'message', revision.messageId, actor, false, false, new Set(), verified);
            assertScope(message.scope, revision.scope); await services.channel(sql, revision.channelId, actor);
            if (message.channelId !== revision.channelId || message.threadId !== revision.threadId || revision.revision > message.revision) fail(503, 'EXPORT_PROVENANCE_INVALID', 'Shared message history no longer matches its original conversation.');
            value = revision;
          } else if (row.kind === 'document-acceptance') {
            const acceptance = DocumentAcceptanceSchema.parse(row.body);
            await services.entity(sql, 'document', acceptance.documentId, actor, false, false, new Set(), verified);
            const artifact = await services.entity<ArtifactVersion>(sql, 'artifact', acceptance.artifactVersionId, actor, false, false, new Set(), verified);
            assertScope(artifact.scope, acceptance.scope);
            if (artifact.documentId !== acceptance.documentId || artifact.digest !== acceptance.artifactDigest || artifact.sourceRevision !== acceptance.documentRevision) fail(503, 'EXPORT_PROVENANCE_INVALID', 'Shared document acceptance no longer matches its exact version.');
            value = acceptance;
          } else {
            value = await services.entity(sql, row.kind, row.id, actor, false, false, new Set(), verified);
            if (row.kind === 'artifact') { const { bodyRef: _privateStoreReference, ...artifact } = await services.readArtifact(ArtifactVersionSchema.parse(value)); value = artifact; }
          }
          const record = PortableRecordSchema.parse({ kind: row.kind, value }); assertScope(engagement.scope, record.value.scope);
          if (record.value.id !== row.id) fail(503, 'EXPORT_PROVENANCE_INVALID', 'A shared record no longer matches its retained identity.');
          if (record.kind === 'document' && record.value.revision !== record.value.durableRevision) fail(503, 'EXPORT_DRAFT_PENDING', 'A shared document still has changes waiting to become durable. Retry after it has saved.');
          bytes += Buffer.byteLength(JSON.stringify(record)); if (bytes > EXPORT_BYTE_LIMIT) fail(503, 'EXPORT_LIMIT', 'This engagement exceeds the readable export size limit. Ask an operator about a private backup.');
          records.push(record);
        } catch (error) { if (!invisible(error)) throw error; }
      }
      bounded();
      const payload = EngagementExportPayloadSchema.parse({ schemaVersion: 1, profile: 'coform-readable-engagement@1', generatedAt: new Date().toISOString(), requestedBy: { id: actor.id, kind: actor.kind }, scope: engagement.scope, engagement: { id: engagement.id, name: engagement.name, description: engagement.description ?? '' }, coverage: 'currently-authorized-shared-records', use: 'readable-copy-not-restore-or-sharing-authority', records });
      const encoded = JSON.stringify(payload); if (Buffer.byteLength(encoded) > EXPORT_BYTE_LIMIT) fail(503, 'EXPORT_LIMIT', 'This engagement exceeds the readable export size limit. Ask an operator about a private backup.');
      const result = EngagementExportSchema.parse({ ...payload, digest: createHash('sha256').update(encoded).digest('hex') });
      if (Buffer.byteLength(JSON.stringify(result, null, 2) + '\n') > EXPORT_BYTE_LIMIT) fail(503, 'EXPORT_LIMIT', 'This engagement exceeds the readable export size limit. Ask an operator about a private backup.');
      return result;
    });
    const original = await capture();
    // Fresh SQL snapshot and remote-source request cache: re-authorize the exact
    // exported graph after asynchronous reads. Changed/lost records abort the
    // whole response instead of releasing old bytes or substituting new work.
    const result = await withSourceRequest(capture);
    if (JSON.stringify(original.records) !== JSON.stringify(result.records) || JSON.stringify(original.engagement) !== JSON.stringify(result.engagement) || JSON.stringify(original.scope) !== JSON.stringify(result.scope)) fail(503, 'EXPORT_CHANGED', 'Shared records or access changed while preparing the export. Retry to download a current copy.');
    bounded();
    await assertInternal(services.database, result.scope);
    context.header('Content-Disposition', 'attachment; filename="coform-engagement.json"');
    context.header('X-Content-Type-Options', 'nosniff');
    return context.json(result);
  });
}
