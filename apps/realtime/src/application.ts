import { Server } from '@hocuspocus/server';
import type { Document } from '@hocuspocus/server';
import { decodeCanonical, validateCanonical, MAX_UPDATE_BYTES, type CanonicalState } from '@coform/document-sync/canonical';
import * as Y from 'yjs';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';

const contextSchema = z.object({ sessionToken: z.string(), actor: z.object({ id: z.string(), name: z.string(), kind: z.literal('human') }) });
type Context = z.infer<typeof contextSchema>;
const revisionSchema = z.object({ documentId: z.string(), revision: z.number().int().positive(), durableRevision: z.number().int().positive() });
type DurableState = CanonicalState & z.infer<typeof revisionSchema>;
type Receipt = { type: 'durable-save'; revision: number; stateVector: string; stateDigest: string };
const durableOrigin = Object.freeze({ source: 'canonical-persistence' });
const maxFrameBytes = MAX_UPDATE_BYTES + 16 * 1024;

export interface RealtimeServiceOptions {
  assertInstallationActive?: () => Promise<void>;
  apiUrl: string;
  serviceToken: string;
  webOrigins: string;
  port?: number;
  host?: string;
}

/** Rooms contain only API-committed updates. Presence remains transient. */
export function createRealtimeService(options: RealtimeServiceOptions) {
  const { apiUrl: api, serviceToken } = options;
  if (!serviceToken) throw new Error('A realtime service token is required');
  const origins = new Set(options.webOrigins.split(',').map((origin) => origin.trim()));
  // A room name can be reused after unload. An old completion must never mutate
  // the queue, receipt, or failure state of its replacement instance.
  const queues = new WeakMap<Document, Promise<void>>();
  const receipts = new WeakMap<Document, Receipt>();
  const failedRooms = new WeakSet<Document>();
  const refreshing = new WeakSet<Document>();

  function current(document: Document): boolean {
    return !document.isDestroyed && (document.isLoading || server.hocuspocus.documents.get(document.name) === document);
  }
  function assertCurrent(document: Document): void {
    if (!current(document)) throw new Error('The document room instance was replaced');
  }

  async function request(path: string, sessionToken: string, method: 'GET' | 'POST' | 'PUT' = 'GET', body?: unknown): Promise<unknown> {
    await options.assertInstallationActive?.();
    const response = await fetch(api + '/api/internal' + path, {
      method,
      headers: { Authorization: 'Bearer ' + serviceToken, 'Content-Type': 'application/json', 'x-coform-session': sessionToken, 'Idempotency-Key': randomUUID() },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('Document authorization or persistence failed (' + response.status + ')');
    return response.json();
  }

  async function authorize(sessionToken: string, documentId: string, write = true): Promise<Context> {
    const response = await request('/authorize', sessionToken, 'POST', { sessionToken, documentId, write });
    return contextSchema.parse({ ...(response as object), sessionToken });
  }

  async function revalidate(document: Document): Promise<void> {
    await Promise.all(document.getConnections().map(async (connection) => {
      const context = contextSchema.safeParse(connection.context);
      if (!context.success) { connection.close({ code: 4403, reason: 'Access revoked' }); return; }
      try { await authorize(context.data.sessionToken, document.name); }
      catch { connection.close({ code: 4403, reason: 'Access revoked' }); }
    }));
  }

  // Hocuspocus serializes each connection separately. All connections and room
  // refreshes share this queue through commit, application, and confirmation.
  function queued<T>(document: Document, action: () => Promise<T>): Promise<T> {
    const previous = queues.get(document) ?? Promise.resolve();
    const result = previous.then(async () => {
      assertCurrent(document);
      if (failedRooms.has(document)) throw new Error('Document persistence recovery required');
      return action();
    });
    const tail = result.then(() => undefined, () => undefined);
    queues.set(document, tail);
    void tail.then(() => { if (queues.get(document) === tail) queues.delete(document); });
    return result;
  }

  async function drain(document: Document): Promise<void> {
    // Refreshes are outside Hocuspocus's per-connection pending-message wait.
    // New queued work while awaiting an old tail must also finish before unload.
    while (queues.has(document)) await queues.get(document);
  }

  function failRoom(document: Document): void {
    if (!current(document) || failedRooms.has(document)) return;
    failedRooms.add(document);
    document.broadcastStateless(JSON.stringify({ type: 'save-failed', message: 'The save could not be confirmed. Reconnect to recover the durable document.' }));
    for (const connection of document.getConnections()) connection.close();
  }

  function readState(value: unknown, documentName: string): DurableState {
    const revision = revisionSchema.parse(value);
    if (revision.documentId !== documentName || revision.revision !== revision.durableRevision) throw new Error('Invalid durable document identity or revision');
    return { ...validateCanonical(value), ...revision };
  }

  async function applyDurable(document: Document, state: DurableState, incoming?: Uint8Array): Promise<void> {
    assertCurrent(document);
    const previous = receipts.get(document);
    if (previous && (state.revision < previous.revision || (state.revision === previous.revision && state.stateDigest !== previous.stateDigest))) {
      throw new Error('Canonical document revision regressed or changed identity');
    }
    const canonical = decodeCanonical(state.updateBase64);
    try {
      const snapshot = Y.snapshot(canonical);
      if (!Y.snapshotContainsUpdate(snapshot, Y.encodeStateAsUpdate(document)) || (incoming && !Y.snapshotContainsUpdate(snapshot, incoming))) {
        throw new Error('The committed snapshot does not contain the complete room update');
      }
      await revalidate(document);
      await options.assertInstallationActive?.();
      assertCurrent(document);
      if (failedRooms.has(document)) throw new Error('Document persistence recovery required');
      // This synchronously broadcasts an already committed snapshot. The original
      // protocol frame is now contained and cannot introduce an uncommitted edit.
      Y.applyUpdate(document, Buffer.from(state.updateBase64, 'base64'), durableOrigin);
      const receipt: Receipt = { type: 'durable-save', revision: state.revision, stateVector: state.stateVector, stateDigest: state.stateDigest };
      receipts.set(document, receipt);
      if (!previous || previous.revision !== receipt.revision) document.broadcastStateless(JSON.stringify(receipt));
    } finally { canonical.destroy(); }
  }

  async function refresh(document: Document, sessionToken: string): Promise<void> {
    const result = await request('/documents/' + encodeURIComponent(document.name) + '/state', sessionToken);
    await applyDurable(document, readState(result, document.name));
  }

  const server: Server<Context> = new Server<Context>({
    port: options.port ?? 3002,
    address: options.host ?? '127.0.0.1',
    quiet: true,
    websocketOptions: { maxPayload: maxFrameBytes },
    // The executable entrypoint owns shutdown, including explicit test restarts.
    stopOnSignals: false,
    async onAuthenticate({ documentName, requestHeaders }) {
      const document = server.hocuspocus.documents.get(documentName);
      if (document && failedRooms.has(document)) throw new Error('Document persistence recovery required');
      if (!origins.has(requestHeaders.get('origin') ?? '')) throw new Error('Origin denied');
      const cookie = requestHeaders.get('cookie') ?? '';
      const sessionToken = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('coform_session='))?.slice('coform_session='.length);
      if (!sessionToken) throw new Error('Session required');
      return authorize(decodeURIComponent(sessionToken), documentName);
    },
    async beforeHandleMessage({ context, documentName, document, update }) {
      await options.assertInstallationActive?.();
      assertCurrent(document);
      if (failedRooms.has(document)) throw new Error('Document persistence recovery required');
      if (update.byteLength > maxFrameBytes) throw new Error('Document update too large');
      await authorize(contextSchema.parse(context).sessionToken, documentName);
      await revalidate(document);
    },
    async beforeHandleAwareness({ context, states }) {
      await options.assertInstallationActive?.();
      const authenticated = contextSchema.parse(context);
      for (const [id] of states) states.set(id, { user: { id: authenticated.actor.id, name: authenticated.actor.name, kind: 'human' } });
    },
    async onLoadDocument({ context, documentName, document }) {
      await queued(document, async () => {
        const sessionToken = contextSchema.parse(context).sessionToken;
        const result = await request('/documents/' + encodeURIComponent(documentName) + '/state/initialize', sessionToken, 'POST', { sessionToken });
        await applyDurable(document, readState(result, documentName));
      });
      return document;
    },
    async connected({ connection }) {
      await options.assertInstallationActive?.();
      const receipt = receipts.get(connection.document);
      if (receipt) connection.sendStateless(JSON.stringify(receipt));
    },
    async beforeSync({ context, documentName, document, type, payload, connection }) {
      try {
        await queued(document, async () => {
          const sessionToken = contextSchema.parse(context).sessionToken;
          if (type === 0) { await refresh(document, sessionToken); return; }
          if (type !== 1 && type !== 2) throw new Error('Unsupported document synchronization message');
          if (connection.readOnly) throw new Error('Document editing is not authorized');
          const result = await request('/documents/' + encodeURIComponent(documentName) + '/state', sessionToken, 'PUT', { sessionToken, updateBase64: Buffer.from(payload).toString('base64') });
          await applyDurable(document, readState(result, documentName), payload);
        });
      } catch (error) {
        // Reject before MessageReceiver can apply or acknowledge an uncommitted
        // update. An unknown HTTP outcome is recovered from the API on reload.
        failRoom(document);
        throw error;
      }
    },
    async onStoreDocument({ document }) { await drain(document); },
    async beforeUnloadDocument({ document }) { await drain(document); },
    async onStateless() { /* Clients cannot broadcast forged durable save receipts. */ },
  });

  // Durable API changes survive lost responses and room-service restarts. This
  // authorized refresh also brings API-applied proposals into already open rooms.
  const revocationTimer = setInterval(() => {
    for (const document of server.hocuspocus.documents.values()) {
      if (refreshing.has(document) || failedRooms.has(document)) continue;
      refreshing.add(document);
      void queued(document, async () => {
        await revalidate(document);
        const connection = document.getConnections()[0];
        if (!connection) return;
        const context = contextSchema.parse(connection.context);
        await refresh(document, context.sessionToken);
      }).catch(() => failRoom(document)).finally(() => refreshing.delete(document));
    }
  }, 1000);
  revocationTimer.unref();
  return {
    server,
    async start(): Promise<number> { await server.listen(); return server.address.port; },
    async stop(): Promise<void> { clearInterval(revocationTimer); await server.destroy(); },
  };
}
