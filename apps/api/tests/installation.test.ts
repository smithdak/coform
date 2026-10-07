import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, type Database, type Row } from '@coform/persistence';
import { activateGeneration, createInstallationGuard, initializeInstallation, prepareGeneration, retireGeneration } from '@coform/installation';
import { createApp } from '../src/app.js';

it('a retired API refuses browser and worker credentials, and a restored API admits them only after explicit activation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-api-generation-'));
  const schema = `coform_installation_${randomUUID().replaceAll('-', '')}`;
  const database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {});
  const receipt = () => ({ version: 1 as const, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
  try {
    const binding = await initializeInstallation({ controlDirectory: join(root, 'control'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 50, shutdownTimeoutMs: 100 });
    const options = { database, sessionTokens: {}, webOrigin: 'http://localhost:5173', serviceToken: 'old-private-service-fixture', seedSample: false };
    const old = await createApp({ ...options, installation: createInstallationGuard(binding) });
    expect((await old.request('/api/health')).status).toBe(200);
    expect((await old.request('/api/auth/config')).status).toBe(503);
    await activateGeneration(binding, receipt());
    // A route without a valid credential still follows normal authentication.
    expect((await old.request('/api/internal/unknown')).status).toBe(401);
    await retireGeneration(binding, receipt());
    const internal = await old.request('/api/internal/unknown', { headers: { Authorization: `Bearer ${options.serviceToken}` } });
    expect(internal.status).toBe(503);
    expect(await internal.json()).toMatchObject({ error: { code: 'INSTALLATION_FENCED' } });
    expect(internal.headers.get('cache-control')).toBe('no-store');
    expect((await old.request('/api/health')).status).toBe(503);
    const restored = await prepareGeneration(binding, randomUUID());
    const fresh = await createApp({ ...options, serviceToken: 'new-private-service-fixture', installation: createInstallationGuard(restored) });
    expect((await fresh.request('/api/internal/unknown')).status).toBe(503);
    await activateGeneration(restored, receipt());
    expect((await fresh.request('/api/internal/unknown', { headers: { Authorization: `Bearer ${options.serviceToken}` } })).status).toBe(401);
    expect((await fresh.request('/api/internal/unknown', { headers: { Authorization: 'Bearer new-private-service-fixture' } })).status).toBe(404);
    expect((await old.request('/api/health')).status).toBe(503);
    const sessions = await database.query<{ count: string }>('SELECT count(*)::text AS count FROM sessions');
    expect(sessions[0]?.count).toBe('0');
  } finally {
    if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`);
    await database.close(); await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it('stops an existing event stream when its generation is retired during an awaited permission read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-stream-generation-'));
  const schema = `coform_installation_${randomUUID().replaceAll('-', '')}`;
  const database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {});
  const receipt = () => ({ version: 1 as const, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
  let release: (() => void) | undefined;
  try {
    const binding = await initializeInstallation({ controlDirectory: join(root, 'control'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 50, shutdownTimeoutMs: 100 });
    await activateGeneration(binding, receipt());
    let scanning = false, held = false; let arrive!: () => void;
    const arrived = new Promise<void>(resolve => { arrive = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const delayed: Database = { ...database, query: async <T extends Row>(statement: string, parameters?: unknown[]): Promise<T[]> => {
      const rows = await database.query<T>(statement, parameters);
      if (statement.includes('SELECT o.sequence::text,o.body,o.created_at FROM outbox o')) scanning = true;
      if (scanning && !held && parameters?.[0] === 'channel' && parameters[1] === 'channel-discovery') { held = true; arrive(); await gate; }
      return rows;
    } };
    const token = 'generation-stream-test-token';
    const app = await createApp({ database: delayed, installation: createInstallationGuard(binding), sessionTokens: { [token]: 'human-jordan' }, webOrigin: 'http://localhost:5173' });
    const login = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const message = await app.request('/api/channels/channel-discovery/messages', { method: 'POST', headers: { Origin: 'http://localhost:5173', Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ body: 'PRIVATE_CONTENT_AFTER_RETIREMENT' }) });
    expect(message.status).toBe(201);
    const response = await app.request('/api/events?engagementId=eng-northstar&cursor=0', { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const output = response.text();
    await arrived; await retireGeneration(binding, receipt()); release!();
    expect(held).toBe(true);
    expect(await output).not.toContain('data:');
  } finally {
    release?.();
    if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`);
    await database.close(); await rm(root, { recursive: true, force: true });
  }
}, 30_000);
