import { readFile } from 'node:fs/promises';
import { installationFromEnvironment } from '@coform/installation';
import { resolve } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { serve } from '@hono/node-server';
import { z } from 'zod';
import { createHarness } from './bridge.js';
import { HarnessError } from './types.js';
import { HarnessConfigurationSchema } from './config.js';

const installation = await installationFromEnvironment(process.env);
const configPath = process.env['COFORM_HARNESS_CONFIG'];
if (!configPath) throw new Error('Set COFORM_HARNESS_CONFIG to the private native harness configuration. See docs/native-harness.md.');
const config = HarnessConfigurationSchema.parse(JSON.parse(await readFile(resolve(configPath), 'utf8')));
const harness = await createHarness(config, { ...(installation ? { assertInstallationActive: installation.assertActive } : {}) });
const app = new Hono();
app.use('*', bodyLimit({ maxSize: 16_000_000 }));
app.use('*', async (context, next) => {
  await installation?.assertActive();
  // Only the authenticated Coform API speaks to this native bridge. It does not
  // provide a second browser login or accept arbitrary headers from web clients.
  if (context.req.header('Origin')) return context.json({ error: { code: 'ORIGIN_DENIED', message: 'Use the Coform application to access Work.' } }, 403);
  const provided = Buffer.from(context.req.header('Authorization') ?? ''), expected = Buffer.from(`Bearer ${config.authority.token}`);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return context.json({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Harness service authentication is required.' } }, 401);
  await next();
});
app.post('/command', async context => {
  const result = await harness.dispatch(await context.req.json());
  return context.json(result.body, result.status as 200);
});
app.get('/health', context => context.json({ status: 'ready', nativeProviders: ['codex', 'claude'] }));
app.onError((error, context) => {
  if (error instanceof HarnessError) return context.json({ error: { code: error.code, message: error.message } }, error.status as 400);
  if (error instanceof z.ZodError) return context.json({ error: { code: 'INVALID_REQUEST', message: 'This harness request is invalid. Refresh and review the selected session.' } }, 400);
  return context.json({ error: { code: 'HARNESS_UNAVAILABLE', message: 'The local harness could not complete this request. Its recorded session and command receipt remain available for review.' } }, 503);
});
const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port });
installation?.monitor(close);
console.log(`Coform native harness listening on ${config.host}:${config.port}`);
let closing = false;
async function close() { if (closing) return; closing = true; server.close(); await harness.close(); }
process.on('SIGINT', () => { void close(); }); process.on('SIGTERM', () => { void close(); });
