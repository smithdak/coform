import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { z } from 'zod';
import { requireCondition, type BuildOutput, type DeploymentReceipt } from '@coform/delivery';

const TicketSchema = z.strictObject({ ticket: z.string().min(20).max(256), environmentId: z.string().min(1).max(128), operationId: z.string().min(1).max(128) });
export type PreviewTicket = z.infer<typeof TicketSchema>;
export interface PreviewAuthority { environmentId: string; operationId: string; artifactDigest: string }
const cookieName = 'coform_delivery_preview';
const contentTypes: Record<string, string> = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml' };

/** Candidate content is never served from the control-plane origin or a credentialed LAN address. */
export function createPreviewServer(config: {
  host: '127.0.0.2'; port: number;
  authorize: (input: PreviewTicket) => Promise<PreviewAuthority>;
  readActive: (environmentId: string) => Promise<{ receipt: DeploymentReceipt; files: BuildOutput['files'] } | undefined>;
}) {
  let activeRequests = 0;
  const server = createServer((request, response) => {
    void respond(request, response).catch(() => { if (!response.headersSent) response.writeHead(403); response.end('Preview access is unavailable or expired.'); });
  });
  async function respond(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    // Allow accessible JavaScript submit handlers; form-action still forbids every network submission.
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; worker-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox allow-scripts allow-same-origin allow-forms");
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405); response.end(); return; }
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : config.port;
    if (request.headers.host !== `${config.host}:${port}`) { response.writeHead(421); response.end(); return; }
    if (activeRequests >= 8) { response.writeHead(429); response.end('Preview request capacity reached.'); return; }
    activeRequests += 1;
    try {
      const url = new URL(request.url ?? '/', `http://${config.host}:${port}`);
      if (url.pathname.startsWith('/open/')) {
        const pieces = url.pathname.split('/');
        requireCondition(pieces.length === 5, 'INVALID_PREVIEW', 'A complete preview ticket is required');
        const ticket = TicketSchema.parse({ environmentId: decodeURIComponent(pieces[2]!), operationId: decodeURIComponent(pieces[3]!), ticket: decodeURIComponent(pieces[4]!) });
        await authorizeAndRead(ticket);
        // Lax permits the initial cross-site top-level GET redirect. Each asset
        // still requires live ticket authority on this separate, read-only host.
        response.setHeader('Set-Cookie', `${cookieName}=${Buffer.from(JSON.stringify(ticket)).toString('base64url')}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`);
        response.writeHead(303, { Location: '/' }); response.end(); return;
      }
      const encoded = request.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
      requireCondition(encoded && encoded.length <= 2048, 'INVALID_PREVIEW', 'A preview ticket is required');
      const ticket = TicketSchema.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')));
      const result = await authorizeAndRead(ticket);
      const path = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      const file = result.files.find((entry) => entry.path === path);
      if (!file) { response.writeHead(404); response.end('Asset not found.'); return; }
      const extension = path.split('.').at(-1) ?? '';
      response.writeHead(200, { 'Content-Type': contentTypes[extension] ?? 'text/plain; charset=utf-8' });
      response.end(request.method === 'HEAD' ? undefined : file.body);
    } finally { activeRequests -= 1; }
  }
  async function authorizeAndRead(ticket: PreviewTicket) {
    const authority = await config.authorize(ticket);
    requireCondition(authority.environmentId === ticket.environmentId && authority.operationId === ticket.operationId, 'INVALID_PREVIEW', 'Preview authority binds a different release');
    const active = await config.readActive(ticket.environmentId);
    requireCondition(active && active.receipt.operationId === authority.operationId && active.receipt.artifactDigest === authority.artifactDigest, 'STALE_PREVIEW', 'This release is no longer the confirmed active deployment');
    return active;
  }
  return server;
}
