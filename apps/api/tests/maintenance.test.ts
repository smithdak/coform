import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { activateGeneration, createInstallationGuard, initializeInstallation, retireGeneration } from '@coform/installation';
import { createDatabase, type Database, type Row } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { parseMaintenanceSetting } from '../src/maintenance.js';

it('requires exact operator maintenance booleans so misspellings cannot enable normal service', () => {
  expect(parseMaintenanceSetting(undefined)).toBe(false); expect(parseMaintenanceSetting('false')).toBe(false); expect(parseMaintenanceSetting('true')).toBe(true);
  for (const value of ['', 'TRUE', 'False', '1', '0', ' true ', 'tru']) expect(() => parseMaintenanceSetting(value)).toThrow('exactly true or false');
});

it('gates every human, worker, authentication, stream and static request before handlers while retaining health and retirement checks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-api-maintenance-')), schema = `coform_maintenance_${randomUUID().replaceAll('-', '')}`;
  const database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {});
  const receipt = () => ({ version: 1 as const, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
  try {
    const binding = await initializeInstallation({ controlDirectory: join(root, 'control'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 50, shutdownTimeoutMs: 100 });
    await activateGeneration(binding, receipt());
    let requests = false, handlerQueries = 0;
    const observed: Database = { ...database, query: async <T extends Row>(query: string, values?: unknown[]): Promise<T[]> => { if (requests) { handlerQueries++; throw new Error('A maintenance request reached database authority'); } return database.query<T>(query, values); } };
    const options = { database: observed, seedSample: false, sessionTokens: {}, webOrigin: 'https://coform.example', serviceToken: 'maintenance-private-worker-fixture', installation: createInstallationGuard(binding) };
    const app = await createApp({ ...options, maintenance: true }); requests = true;
    const health = await app.request('/api/health'); expect(health.status).toBe(200); expect(await health.json()).toEqual({ status: 'healthy', service: 'coform-api', maintenance: true, ready: false, maintenanceProtocol: 1 });
    for (const [path, method] of [['/', 'GET'], ['/api/auth/config', 'GET'], ['/api/auth/session', 'POST'], ['/api/auth/oidc/callback?code=fixture', 'GET'], ['/api/events', 'GET'], ['/api/internal/dispatcher/claim', 'POST'], ['/api/commands', 'POST'], ['/api/health', 'HEAD'], ['/api/health', 'POST'], ['/api/auth/config', 'OPTIONS']]) {
      const response = await app.request(path!, { method: method!, headers: { Authorization: `Bearer ${options.serviceToken}`, Origin: options.webOrigin, 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: '{invalid and never parsed' } : {}) });
      expect(response.status).toBe(503); expect(response.headers.get('cache-control')).toBe('no-store');
      if (method !== 'HEAD') expect(await response.json()).toEqual({ error: { code: 'INSTALLATION_MAINTENANCE', message: 'Coform is temporarily unavailable during reviewed maintenance.' } });
    }
    expect(handlerQueries).toBe(0);
    await retireGeneration(binding, receipt()); expect((await app.request('/api/health')).status).toBe(503);
    const replacement = await initializeInstallation({ controlDirectory: join(root, 'inactive'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 50, shutdownTimeoutMs: 100 });
    requests = false; const inactive = await createApp({ ...options, installation: createInstallationGuard(replacement), maintenance: true }); requests = true;
    expect((await inactive.request('/api/health')).status).toBe(200); expect((await inactive.request('/api/auth/config')).status).toBe(503); expect(handlerQueries).toBe(0);
  } finally {
    if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`);
    await database.close(); await rm(root, { recursive: true, force: true });
  }
}, 30_000);
