import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CALLBACK_PATH, fail, type Selection } from './types.js';
import type { SubscriptionAuth } from './index.js';

/** Listener is bound before an authorization URL is issued. It never returns credentials to the browser. */
export async function startSubscriptionLoopback(auth: SubscriptionAuth, input: Selection & { label: string; reconsent?: boolean }, options: { signal?: AbortSignal; port?: number } = {}) {
  options.signal?.throwIfAborted();
  let ready = false; let used = false;
  let finish!: (result: Awaited<ReturnType<SubscriptionAuth['completeAuthorization']>>) => void;
  let reject!: (error: Error) => void;
  const completed = new Promise<Awaited<ReturnType<SubscriptionAuth['completeAuthorization']>>>((resolve, rejectPromise) => { finish = resolve; reject = rejectPromise; });
  // Callers may attach only after opening the browser; prevent an unhandled rejection while preserving rejection for await.
  void completed.catch(() => undefined);
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal, AbortSignal.timeout(600_000)]) : AbortSignal.any([controller.signal, AbortSignal.timeout(600_000)]);
  let redirectUri = '';
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('Content-Security-Policy', "default-src 'none'"); response.setHeader('Referrer-Policy', 'no-referrer');
    if (!ready || used || request.method !== 'GET' || request.headers.origin || request.headers.host !== new URL(redirectUri).host || !request.url?.startsWith(`${CALLBACK_PATH}?`) || request.url.length > 20_000) {
      response.writeHead(400).end('Sign-in callback refused.'); return;
    }
    const url = new URL(request.url, redirectUri);
    if (url.pathname !== CALLBACK_PATH || url.origin !== new URL(redirectUri).origin) { response.writeHead(400).end('Sign-in callback refused.'); return; }
    // Invalid state must not consume the user's legitimate pending callback.
    if (url.searchParams.get('state') !== expectedState) { response.writeHead(400).end('Sign-in callback refused.'); return; }
    used = true;
    void auth.completeAuthorization({ ownerId: input.ownerId, connectionId: input.connectionId, callbackUrl: url.toString() }, { signal }).then((result) => {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Coform sign-in completed. You can close this window.'); finish(result); server.close();
    }, () => { response.writeHead(400).end('Sign-in could not be completed. Start a fresh sign-in in Coform.'); reject(new Error('SUBSCRIPTION_AUTHORIZATION_FAILED')); server.close(); });
  });
  server.requestTimeout = 15_000; server.headersTimeout = 10_000; server.maxConnections = 4;
  let expectedState = '';
  const close = async () => { controller.abort(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); };
  signal.addEventListener('abort', () => { reject(new Error('SUBSCRIPTION_AUTHORIZATION_CANCELLED')); server.closeAllConnections(); server.close(); }, { once: true });
  try {
    await new Promise<void>((resolve, rejectListen) => { server.once('error', rejectListen); server.listen(options.port ?? 0, '127.0.0.1', resolve); });
    const address = server.address(); if (!address || typeof address === 'string') fail('SUBSCRIPTION_CALLBACK_UNAVAILABLE');
    redirectUri = `http://127.0.0.1:${(address as AddressInfo).port}${CALLBACK_PATH}`;
    const attempt = await auth.beginAuthorization({ ...input, redirectUri }, { signal });
    expectedState = new URL(attempt.authorizationUrl).searchParams.get('state')!; ready = true;
    return { ...attempt, completed, close };
  } catch (error) { await close(); throw error; }
}
