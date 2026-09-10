import { createHash } from 'node:crypto';
import type { Hono, Context } from 'hono';
import { z } from 'zod';
import { SharedDocumentSchema, type Actor, type ActorRef, type Scope, type SharedDocument } from '@coform/contracts';
import { appendEvent, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import { canonicalFromUpdate, initializeCanonical, mergeCanonical, validateCanonical, CanonicalDocumentError, type CanonicalState } from '@coform/document-sync/canonical';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
interface Services {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean): Promise<T>;
  actorForSession(token: string | undefined, sql?: SqlConnection): Promise<Actor>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>): Promise<T>;
}
type SnapshotRow = { revision: number; update_base64: string; canonical_metadata: unknown | null };
export type CanonicalDocumentState = CanonicalState & { documentId: string; revision: number; durableRevision: number; durable: true };
export interface CanonicalDocumentServices {
  loadCurrent(sql: SqlConnection, document: SharedDocument): Promise<CanonicalDocumentState>;
  loadRevision(sql: SqlConnection, document: SharedDocument, revision: number): Promise<CanonicalDocumentState>;
  commitCanonical(sql: SqlConnection, input: { current: SharedDocument; state: CanonicalState; contentAuthor: ActorRef; submittedBy: ActorRef; initialization: boolean; proposalId?: string; decisionId?: string }): Promise<CanonicalDocumentState>;
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fail = (code: string, message: string, status: 409 | 503 = 409): never => { throw new CanonicalDocumentError(code, message, status); };

/** SQL holds the sole canonical snapshot. Realtime processes can only merge updates. */
export function registerDocumentStateRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services): CanonicalDocumentServices {
  const { database, entity, actorForSession, command, parse } = services;
  async function latest(sql: SqlConnection, document: SharedDocument): Promise<SnapshotRow | undefined> {
    const rows = await sql.query<SnapshotRow>('SELECT revision,update_base64,canonical_metadata FROM document_updates WHERE document_id = $1 ORDER BY revision DESC LIMIT 1', [document.id]);
    const row = rows[0];
    if (row && (row.revision !== document.revision || document.durableRevision !== document.revision)) fail('DOCUMENT_STATE_INTEGRITY_FAILURE', 'The document and synchronized revision no longer agree.', 503);
    if (!row && document.collaborationEnabled) fail('DOCUMENT_STATE_INTEGRITY_FAILURE', 'The synchronized document state is missing. Restore its durable snapshot.', 503);
    return row;
  }
  function retained(document: SharedDocument, row: SnapshotRow): CanonicalState {
    if (!row.canonical_metadata) return fail('CANONICAL_STATE_REQUIRED', 'Initialize the retained document through the canonical state endpoint.');
    try {
      return validateCanonical({ ...(row.canonical_metadata as object), content: document.content, updateBase64: row.update_base64 });
    } catch (error) {
      if (error instanceof CanonicalDocumentError && error.status === 503) throw error;
      return fail('DOCUMENT_STATE_INTEGRITY_FAILURE', 'The retained synchronized snapshot cannot be validated. Restore the original state.', 503);
    }
  }
  function envelope(document: SharedDocument, state: CanonicalState): CanonicalDocumentState {
    return { ...state, documentId: document.id, revision: document.revision, durableRevision: document.durableRevision, durable: true };
  }
  async function commitCanonical(sql: SqlConnection, input: Parameters<CanonicalDocumentServices['commitCanonical']>[1]): Promise<CanonicalDocumentState> {
    const { current, contentAuthor, submittedBy, initialization } = input;
    const state = validateCanonical(input.state);
    const contentChanged = !initialization && current.content !== state.content;
    const document = SharedDocumentSchema.parse({ ...current, content: state.content, revision: current.revision + 1, durableRevision: current.revision + 1, collaborationEnabled: true, updatedAt: new Date().toISOString(),
      ...(contentChanged ? {
        updatedBy: contentAuthor,
        contributors: [...new Map([...(current.contributors ?? []), current.updatedBy, contentAuthor].map((entry) => [`${entry.kind}:${entry.id}`, entry])).values()],
        attributionComplete: current.attributionComplete === true,
      } : {}),
    });
    const { content: _content, updateBase64: _update, ...metadata } = state;
    const attribution = { submittedBy, contentAuthor: document.updatedBy, ...(input.proposalId ? { proposalId: input.proposalId, decisionId: input.decisionId } : {}) };
    await sql.query('INSERT INTO document_updates (document_id,revision,actor_id,update_base64,canonical_metadata) VALUES ($1,$2,$3,$4,$5::jsonb)', [document.id, document.revision, submittedBy.id, state.updateBase64, JSON.stringify({ ...metadata, attribution })]);
    await putEntity(sql, 'document', document);
    await appendEvent(sql, { type: 'document.saved', scope: document.scope, aggregateId: document.id, payload: { documentId: document.id, durableRevision: document.durableRevision, updatedBy: document.updatedBy, stateDigest: state.stateDigest, updateDigest: state.updateDigest, materializerVersion: state.materializerVersion, initialization, ...(input.proposalId ? { proposalId: input.proposalId, decisionId: input.decisionId } : {}) } });
    return envelope(document, state);
  }
  async function loadCurrent(sql: SqlConnection, document: SharedDocument): Promise<CanonicalDocumentState> {
    const row = await latest(sql, document);
    if (!row) return fail('CANONICAL_STATE_REQUIRED', 'Initialize this document before synchronizing it.');
    return envelope(document, retained(document, row));
  }
  async function loadRevision(sql: SqlConnection, document: SharedDocument, revision: number): Promise<CanonicalDocumentState> {
    const rows = await sql.query<SnapshotRow>('SELECT revision,update_base64,canonical_metadata FROM document_updates WHERE document_id=$1 AND revision=$2', [document.id, revision]);
    const row = rows[0];
    if (!row?.canonical_metadata || revision > document.durableRevision) return fail('CANONICAL_BASE_UNAVAILABLE', 'The selected base is not a retained canonical document revision.');
    try {
      const actual = canonicalFromUpdate(row.update_base64);
      const state = validateCanonical({ ...(row.canonical_metadata as object), content: actual.content, updateBase64: row.update_base64 });
      return { ...state, documentId: document.id, revision, durableRevision: revision, durable: true };
    } catch (error) {
      if (error instanceof CanonicalDocumentError && error.status === 503) throw error;
      return fail('DOCUMENT_STATE_INTEGRITY_FAILURE', 'The retained proposal base cannot be validated.', 503);
    }
  }
  app.get('/api/internal/documents/:id/state', async (context) => database.transaction(async (sql) => {
    await sql.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const actor = await actorForSession(context.req.header('x-coform-session'), sql);
    const document = await entity<SharedDocument>(sql, 'document', context.req.param('id'), actor);
    return context.json(await loadCurrent(sql, document));
  }));
  async function save(context: ApiContext, initialize: boolean) {
    const input: { sessionToken: string; updateBase64?: string } = initialize
      ? await parse(context, z.strictObject({ sessionToken: z.string().min(1) }))
      : await parse(context, z.strictObject({ sessionToken: z.string().min(1), updateBase64: z.string().min(1).max(2_400_000) }));
    const actor = await actorForSession(input.sessionToken);
    if (actor.kind !== 'human') throw new CanonicalDocumentError('HUMAN_EDITOR_REQUIRED', 'Direct synchronized edits require an authenticated human editor.', 403);
    const original = await entity<SharedDocument>(database, 'document', z.string().min(1).parse(context.req.param('id')), actor, true);
    context.set('actor', actor);
    return context.json(await command(context, original.scope, { ...input, sessionToken: digest(input.sessionToken) }, async (sql) => {
      const current = await entity<SharedDocument>(sql, 'document', original.id, actor, true, true);
      const row = await latest(sql, current);
      if (initialize) {
        if (row?.canonical_metadata) return envelope(current, retained(current, row));
        let state: CanonicalState;
        if (row) {
          try {
            state = canonicalFromUpdate(row.update_base64);
            // The retained HTML may have benign serialization differences. Its
            // supported parsed representation must still match the actual Ydoc.
            if (initializeCanonical(current.content).content !== state.content) return fail('DOCUMENT_STATE_INTEGRITY_FAILURE', 'Legacy HTML and its synchronized snapshot disagree. Restore their original matching state.', 503);
          } catch (error) {
            if (error instanceof CanonicalDocumentError && error.status === 503) throw error;
            return fail('DOCUMENT_STATE_INTEGRITY_FAILURE', 'The legacy synchronized state cannot be faithfully upgraded.', 503);
          }
        } else state = initializeCanonical(current.content);
        return commitCanonical(sql, { current, state, contentAuthor: current.updatedBy, submittedBy: { id: actor.id, kind: actor.kind }, initialization: true });
      }
      if (!row) return fail('CANONICAL_STATE_REQUIRED', 'Initialize the document before merging editor updates.');
      const previous = retained(current, row);
      const merged = mergeCanonical(previous.updateBase64, z.string().parse(input.updateBase64));
      if (!merged.changed) return envelope(current, previous);
      return commitCanonical(sql, { current, state: merged.state, contentAuthor: { id: actor.id, kind: actor.kind }, submittedBy: { id: actor.id, kind: actor.kind }, initialization: false });
    }, async (sql) => {
      // Replays remain scoped even after session, channel, or original context
      // revocation. This check runs under the same engagement command lock.
      const currentActor = await actorForSession(input.sessionToken, sql);
      if (currentActor.kind !== 'human' || currentActor.id !== actor.id) throw new CanonicalDocumentError('HUMAN_EDITOR_REQUIRED', 'The direct editor authority changed.', 403);
      const current = await entity<SharedDocument>(sql, 'document', original.id, actor, true);
      const row = await latest(sql, current);
      if (row?.canonical_metadata) retained(current, row);
    }));
  }
  app.post('/api/internal/documents/:id/state/initialize', (context) => save(context, true));
  app.put('/api/internal/documents/:id/state', (context) => save(context, false));
  return { loadCurrent, loadRevision, commitCanonical };
}
