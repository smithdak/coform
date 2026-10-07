import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { serve, type ServerType } from '@hono/node-server';
import { createApp } from '../../apps/api/src/app.js';
import { createRealtimeService } from '../../apps/realtime/src/application.js';
import { createDatabase } from '../../packages/persistence/src/index.js';
import { connectRealtimeFixture, rehearseRealtimeRestart, waitForRealtimeFixture } from './realtime-restart-fixture.js';

test('actual realtime restart reloads a persisted PostgreSQL document and rejects current revoked membership', { skip: !process.env['COFORM_REALTIME_RESTART_TEST_DATABASE_URL'], timeout: 60_000 }, async () => {
  const schema = 'coform_realtime_restart_' + randomUUID().replaceAll('-', '');
  const database = await createDatabase({ url: process.env['COFORM_REALTIME_RESTART_TEST_DATABASE_URL']!, schema });
  let server: ServerType | undefined, realtime: ReturnType<typeof createRealtimeService> | undefined;
  const origin = 'http://127.0.0.1:5173', serviceToken = randomUUID(), alex = randomUUID(), jordan = randomUUID();
  try {
    const app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { [alex]: 'human-alex', [jordan]: 'human-jordan' } });
    server = await new Promise<ServerType>(resolve => { const running = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(running)); });
    const address = server.address(); assert.ok(address && typeof address !== 'string'); const apiUrl = `http://127.0.0.1:${address.port}`;
    async function request(path: string, cookie: string, method: string, body: unknown) {
      return fetch(apiUrl + path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    }
    async function signIn(token: string) { const response = await request('/api/auth/session', '', 'POST', { token }); assert.equal(response.status, 200); await response.body?.cancel(); const cookie = response.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie); return cookie; }
    const authorizedCookie = await signIn(alex), revokedCookie = await signIn(jordan);
    const created = await request('/api/engagements/eng-northstar/documents', authorizedCookie, 'POST', { title: 'Disposable restart evidence', content: '<p>Original retained content.</p>' });
    assert.equal(created.status, 201); const documentId = (await created.json() as { document: { id: string } }).document.id;
    const revoked = await request('/api/memberships/membership-jordan', authorizedCookie, 'DELETE', { expectedRevision: 1 }); assert.equal(revoked.status, 200); await revoked.body?.cancel();
    realtime = createRealtimeService({ apiUrl, serviceToken, webOrigins: origin, host: '127.0.0.1', port: 0 }); const port = await realtime.start();
    const result = await rehearseRealtimeRestart({ apiUrl, websocketUrl: `ws://127.0.0.1:${port}/collaboration`, origin, documentId, authorizedCookie, revokedCookie, restart: async () => {
      const first = realtime!.stop(), repeated = realtime!.stop(); assert.equal(first, repeated); await first;
      realtime = createRealtimeService({ apiUrl, serviceToken, webOrigins: origin, host: '127.0.0.1', port }); assert.equal(await realtime.start(), port);
    } });
    assert.equal(result.reconnect, true); assert.equal(result.freshClientLoaded, true); assert.equal(result.revokedClientDenied, true);
  } finally {
    await realtime?.stop();
    if (server) await new Promise<void>((resolve, reject) => { server!.close(error => error ? reject(error) : resolve()); if ('closeAllConnections' in server!) server!.closeAllConnections(); });
    try { await database.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await database.close(); }
  }
});

for (const boundary of ['before-initialize', 'committed-initialize-response-lost', 'failed-initialize', 'pending-installation-check', 'installation-check-timeout'] as const) {
  test(`realtime shutdown drains ${boundary} before closing transports without a false save receipt`, { skip: !process.env['COFORM_REALTIME_RESTART_TEST_DATABASE_URL'], timeout: 45_000 }, async () => {
    const schema = 'coform_realtime_drain_' + randomUUID().replaceAll('-', '');
    const database = await createDatabase({ url: process.env['COFORM_REALTIME_RESTART_TEST_DATABASE_URL']!, schema });
    let server: ServerType | undefined, realtime: ReturnType<typeof createRealtimeService> | undefined;
    let first: ReturnType<typeof connectRealtimeFixture> | undefined, successor: ReturnType<typeof connectRealtimeFixture> | undefined;
    const origin = 'http://127.0.0.1:5173', serviceToken = randomUUID(), token = randomUUID();
    let release!: () => void; const barrier = new Promise<void>(resolve => { release = resolve; });
    let entered = false, held = false, initialized = 0, internalRequests = 0, gateEnabled = true, drainTimedOut = false;
    const guardBoundary = boundary === 'pending-installation-check' || boundary === 'installation-check-timeout';
    try {
      const app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { [token]: 'human-alex' } });
      server = await new Promise<ServerType>(resolve => { const running = serve({ hostname: '127.0.0.1', port: 0, fetch: async request => {
        const path = new URL(request.url).pathname;
        if (path.startsWith('/api/internal/')) internalRequests++;
        if (gateEnabled && !guardBoundary && path.endsWith('/state/initialize') && !held) {
          held = true;
          if (boundary === 'committed-initialize-response-lost') {
            const committed = await app.fetch(request); assert.equal(committed.status, 200); await committed.arrayBuffer(); initialized++;
          }
          entered = true; await barrier;
          if (boundary !== 'before-initialize') return Response.json({ error: 'Synthetic initialization response unavailable' }, { status: 503 });
          const result = await app.fetch(request); if (result.ok) initialized++; return result;
        }
        return app.fetch(request);
      } }, () => resolve(running)); });
      const address = server.address(); assert.ok(address && typeof address !== 'string'); const apiUrl = `http://127.0.0.1:${address.port}`;
      const headers = { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() };
      const signedIn = await fetch(apiUrl + '/api/auth/session', { method: 'POST', headers, body: JSON.stringify({ token }) }); assert.equal(signedIn.status, 200); await signedIn.body?.cancel();
      const cookie = signedIn.headers.get('set-cookie')!.split(';')[0]!;
      const created = await fetch(apiUrl + '/api/engagements/eng-northstar/documents', { method: 'POST', headers: { ...headers, Cookie: cookie, 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ title: 'Pending initialization fixture', content: '<p>Retained before shutdown.</p>' }) });
      assert.equal(created.status, 201); const documentId = (await created.json() as { document: { id: string } }).document.id;
      realtime = createRealtimeService({ apiUrl, serviceToken, webOrigins: origin, port: 0, ...(guardBoundary ? { assertInstallationActive: async () => { if (!held) { held = true; entered = true; await barrier; } } } : {}) });
      const port = await realtime.start(); const websocketUrl = `ws://127.0.0.1:${port}/collaboration`;
      first = connectRealtimeFixture({ websocketUrl, origin, documentId, cookie });
      await waitForRealtimeFixture(() => entered, 'controlled pending operation');
      assert.equal(realtime.server.hocuspocus.documents.size, 0, 'Pending initialization must still be outside the published document map');
      if (!guardBoundary) assert.equal(realtime.server.hocuspocus.loadingDocuments.size, 1);
      // This boundary test observes the original transport closing, then opens
      // a fresh successor. Automatic reconnect is exercised by the first test.
      first.socket.shouldConnect = false;
      let stopped = false; const startedStopping = performance.now(); const stopping = realtime.stop().then(() => { stopped = true; });
      assert.equal(realtime.stop(), realtime.stop(), 'Repeated stop shares the same drain');
      await new Promise(resolve => setTimeout(resolve, 100)); assert.equal(stopped, false, 'Shutdown cannot return while accepted initialization/authority work is pending');
      assert.deepEqual(first.state.receipts, []); assert.equal(first.document.getXmlFragment('default').length, 0);
      if (boundary === 'installation-check-timeout') {
        await assert.rejects(stopping, /did not drain within 15000 ms/); drainTimedOut = true;
        assert.equal(stopped, false, 'A timeout must not be reported as a successful drain');
        assert.ok(performance.now() - startedStopping >= 15_000, 'Use the real production drain deadline');
        release(); await new Promise(resolve => setTimeout(resolve, 25));
        await assert.rejects(realtime.stop(), /did not drain within 15000 ms/, 'A later guard completion cannot rewrite the original failed shutdown result');
      } else { release(); await stopping; }
      assert.equal(realtime.server.hocuspocus.documents.size, 0); assert.equal(realtime.server.hocuspocus.loadingDocuments.size, 0);
      await waitForRealtimeFixture(() => first!.state.closed > 0, 'actual client TCP closure');
      assert.deepEqual(first.state.receipts, []); assert.equal(first.document.getXmlFragment('default').length, 0);
      assert.equal(initialized, ['before-initialize', 'committed-initialize-response-lost'].includes(boundary) ? 1 : 0);
      if (guardBoundary) assert.equal(internalRequests, 0, 'No API fetch may start after the pending installation check returns to a stopped service');
      await assert.rejects(realtime.start(), /stopping/);
      first.close(); first = undefined; gateEnabled = false;
      realtime = createRealtimeService({ apiUrl, serviceToken, webOrigins: origin, port }); await realtime.start();
      drainTimedOut = false;
      successor = connectRealtimeFixture({ websocketUrl, origin, documentId, cookie });
      await waitForRealtimeFixture(() => successor!.provider.synced && successor!.state.receipts.length > 0, 'fresh successor reads durable initialization outcome');
      assert.match(successor.document.getXmlFragment('default').toString(), /Retained before shutdown/);
      const durable = await fetch(`${apiUrl}/api/documents/${documentId}`, { headers: { Cookie: cookie, Origin: origin } }); assert.equal(durable.status, 200);
      const value = (await durable.json() as { document: { revision: number; durableRevision: number; content: string } }).document;
      assert.equal(value.revision, value.durableRevision); assert.ok(successor.state.receipts.includes(value.durableRevision)); assert.match(value.content, /Retained before shutdown/);
    } finally {
      release(); first?.close(); successor?.close();
      if (drainTimedOut) await assert.rejects(realtime!.stop(), /did not drain within 15000 ms/); else await realtime?.stop();
      if (server) await new Promise<void>((resolve, reject) => { server!.close(error => error ? reject(error) : resolve()); if ('closeAllConnections' in server!) server!.closeAllConnections(); });
      try { await database.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await database.close(); }
    }
  });
}
