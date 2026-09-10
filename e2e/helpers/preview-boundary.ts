import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPreviewServer } from '../../apps/delivery-worker/src/preview.js';
import type { DeploymentReceipt } from '../../packages/delivery/src/contracts.js';

/** Isolated browser-cookie fixture. It does not claim a real build or release. */
export async function startPreviewBoundaryFixture() {
  const receipt: DeploymentReceipt = { operationId: 'boundary-test-release', scope: { organizationId: 'test', workspaceId: 'test', clientId: 'test', clientSpaceId: 'test', engagementId: 'test' }, environmentId: 'boundary-test-environment', environmentRevision: 1, artifactDigest: 'a'.repeat(64), authorizationId: 'boundary-test-authority', previousReleaseId: null, status: 'confirmed', health: 'filesystem-integrity-passed', observedAt: new Date().toISOString() };
  const ticket = 'isolated-browser-boundary-test-ticket';
  const files = [
    { path: 'index.html', body: '<!doctype html><html><head><title>Preview boundary test fixture</title><script src="/client.js" defer></script></head><body><h1>Preview boundary fixture</h1><button id="check">Run fixture interaction</button><p id="result" role="status"></p><a href="/details.html">Fixture details</a></body></html>' },
    { path: 'client.js', body: "document.querySelector('#check').addEventListener('click', () => { document.querySelector('#result').textContent = 'Fixture interaction passed'; });" },
    { path: 'details.html', body: '<!doctype html><html><body><h1>Fixture details passed</h1><a href="/">Back to fixture</a></body></html>' },
  ];
  const preview = createPreviewServer({ host: '127.0.0.2', port: 0, authorize: async (input) => { if (input.ticket !== ticket || input.operationId !== receipt.operationId || input.environmentId !== receipt.environmentId) throw new Error('Invalid test ticket'); return { environmentId: receipt.environmentId, operationId: receipt.operationId, artifactDigest: receipt.artifactDigest }; }, readActive: async () => ({ receipt, files }) });
  await new Promise<void>((resolve, reject) => { preview.once('error', reject); preview.listen(0, '127.0.0.2', resolve); });
  const previewOrigin = `http://127.0.0.2:${(preview.address() as AddressInfo).port}`;
  const source = createServer((_request, response) => { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end(`<!doctype html><html><body><h1>Control-plane cookie test fixture</h1><a href="${previewOrigin}/open/${receipt.environmentId}/${receipt.operationId}/${ticket}">Open preview fixture</a></body></html>`); });
  await new Promise<void>((resolve, reject) => { source.once('error', reject); source.listen(0, '127.0.0.1', resolve); });
  const close = (server: Server) => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return { sourceUrl: `http://localhost:${(source.address() as AddressInfo).port}`, previewOrigin, close: async () => { await close(source); await close(preview); } };
}
