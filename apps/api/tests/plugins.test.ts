import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { coformPluginCatalog, type Actor, type Membership, type PluginEntry, type PluginManifest, type Scope } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { pluginManifestDigest } from '../src/plugins.js';

const origin = 'http://localhost:5173';
const scope: Scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const owner: Actor = { id: 'owner', kind: 'human', name: 'Owner', role: 'Owner', availability: 'active' };
const teammate: Actor = { ...owner, id: 'member', name: 'Member' };
const guest: Actor = { ...owner, id: 'guest', name: 'Guest' };
const endpoint = '/engagements/engagement/plugins';
const schema = `plugins_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>;
const cookies = new Map<string, string>();
const manifest = coformPluginCatalog[0]!;
const input = (value: PluginManifest = manifest, expectedRevision = 0) => ({ manifest: value, expectedDigest: pluginManifestDigest(value), expectedRevision });
const request = (path: string, body?: unknown, actor = owner.id, key = randomUUID()) => app.request(`/api${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, Cookie: cookies.get(actor)!, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function json<T>(response: Response, status = 200): Promise<T> { const result = await response.json(); expect(response.status, JSON.stringify(result)).toBe(status); return result as T; }
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  await putEntity(database, 'engagement', { id: scope.engagementId, scope, name: 'Client', clientName: 'Client' }, true);
  for (const actor of [owner, teammate, guest]) {
    await putEntity(database, 'actor', actor, true);
    await putEntity(database, 'membership', { id: `${actor.id}-membership`, scope, actorId: actor.id, role: actor.id === owner.id ? 'admin' : actor.id === guest.id ? 'guest' : 'member', channelIds: [], revision: 1 } satisfies Membership, true);
  }
  app = await createApp({ database, seedSample: false, webOrigin: origin, sessionTokens: Object.fromEntries([owner, teammate, guest].map(actor => [`${actor.id}-plugin-test-token`, actor.id])) });
  for (const actor of [owner, teammate, guest]) {
    const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: `${actor.id}-plugin-test-token` }) });
    expect(response.status).toBe(200); cookies.set(actor.id, response.headers.get('set-cookie')!.split(';')[0]!);
  }
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('installs an exact reviewed package once, exposes usable workflows, and preserves disabled history', async () => {
  const key = randomUUID(); const result = await json<PluginEntry>(await request(endpoint, input(), owner.id, key), 201);
  expect(result.version.manifest).toEqual(manifest); expect(result.installation).toMatchObject({ enabled: true, revision: 1, scope });
  expect(await json(await request(endpoint, input(), owner.id, key), 201)).toEqual(result);
  expect(await listEntities(database, 'plugin-version')).toHaveLength(1);
  const list = await json<{ canManage: boolean; installed: PluginEntry[] }>(await request(endpoint, undefined, teammate.id));
  expect(list.canManage).toBe(false); expect(list.installed[0]?.version.manifest.workflows.length).toBe(4);
  const disabled = await json<PluginEntry>(await request(`${endpoint}/${manifest.id}/configuration`, { expectedRevision: 1, enabled: false }));
  expect(disabled.installation).toMatchObject({ enabled: false, revision: 2 });
  expect(disabled.version).toEqual(result.version);
  expect((await request(`${endpoint}/${manifest.id}/configuration`, { expectedRevision: 1, enabled: true })).status).toBe(409);
  for (const kind of ['run', 'work', 'budget-reservation', 'grant']) expect(await listEntities(database, kind)).toHaveLength(0);
});

test('only current client administrators can install or configure, including receipt replay', async () => {
  expect((await request(endpoint, input(), teammate.id)).status).toBe(403);
  expect((await request(endpoint, undefined, guest.id)).status).toBe(403);
  const key = randomUUID(); await json(await request(endpoint, input(), owner.id, key), 201);
  const permission = (await getEntity<Membership>(database, 'membership', `${owner.id}-membership`))!;
  await putEntity(database, 'membership', { ...permission, role: 'member', revision: 2 });
  expect((await request(endpoint, input(), owner.id, key)).status).toBe(403);
  expect((await request(`${endpoint}/${manifest.id}/configuration`, { expectedRevision: 1, enabled: false })).status).toBe(403);
});

test('rejects changed reviewed bytes, executable/credential fields, unsupported tools and mutable versions', async () => {
  expect((await request(endpoint, { ...input(), expectedDigest: 'a'.repeat(64) })).status).toBe(409);
  for (const extra of [{ script: 'run arbitrary code' }, { credentials: { token: 'forbidden' } }, { permissions: ['all-clients'] }]) expect((await request(endpoint, { ...input(), manifest: { ...manifest, ...extra } })).status).toBe(400);
  expect((await request(endpoint, { ...input(), manifest: { ...manifest, integrations: [{ id: 'tool', kind: 'arbitrary-http', name: 'Remote tool', description: 'Unsupported' }] } })).status).toBe(400);
  await json(await request(endpoint, input()), 201);
  const changed = { ...manifest, description: 'Changed version without a version bump' };
  expect((await request(endpoint, input(changed, 1))).status).toBe(409);
  const upgraded = { ...changed, version: '1.1.0' };
  const result = await json<PluginEntry>(await request(endpoint, input(upgraded, 1)), 201);
  expect(result.version.manifest.version).toBe('1.1.0'); expect(await listEntities(database, 'plugin-version')).toHaveLength(2);
});

test('custom packages create a bounded lead/specialist team with no execution and retain it when disabled', async () => {
  const custom: PluginManifest = { ...manifest, id: 'agency.platform', team: { id: 'platform-practice', version: 1, name: 'Platform practice', description: 'A scoped platform team.', roles: [
    { id: 'lead', name: 'Platform Lead', responsibility: 'Coordinate platform architecture and delivery', department: 'engineering', level: 'lead', channelNames: ['platform'] },
    { id: 'specialist', name: 'Platform Specialist', responsibility: 'Implement reviewed platform changes', department: 'engineering', level: 'specialist', leadRoleId: 'lead', platform: 'Representative web application', channelNames: ['platform'] },
  ] } };
  const installed = await json<PluginEntry>(await request(endpoint, input(custom)), 201);
  const agents = (await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'agent'); expect(agents).toHaveLength(2);
  const memberships = (await listEntities<Membership>(database, 'membership')).filter(value => value.role === 'agent');
  expect(memberships.every(value => value.scope.clientId === scope.clientId && value.agencyTeam?.definitionId === 'platform-practice')).toBe(true);
  await json(await request(`${endpoint}/${custom.id}/configuration`, { expectedRevision: installed.installation.revision, enabled: false }));
  expect((await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'agent')).toEqual(agents);
  for (const kind of ['run', 'grant', 'budget-reservation', 'participation-job']) expect(await listEntities(database, kind)).toHaveLength(0);
});

test('client scopes isolate installed packages and configured tools grant no additional source access', async () => {
  const github = coformPluginCatalog[1]!; await json(await request(endpoint, input(github)), 201);
  expect(await json(await request('/engagements/engagement/sources'))).toEqual({ bindings: [], sources: [] });
  const other = { ...scope, clientId: 'other-client', clientSpaceId: 'other-space', engagementId: 'other-engagement' };
  await putEntity(database, 'engagement', { id: other.engagementId, scope: other, name: 'Other client' }, true);
  await putEntity(database, 'membership', { id: 'owner-other', actorId: owner.id, scope: other, role: 'admin', channelIds: [], revision: 1 } satisfies Membership, true);
  expect((await json<{ installed: unknown[] }>(await request('/engagements/other-engagement/plugins'))).installed).toEqual([]);
  expect((await request(`/engagements/other-engagement/plugins/${github.id}/configuration`, { expectedRevision: 1, enabled: false })).status).toBe(404);
});

test('reinstall refuses changed retained package bytes or identity before provisioning or pointer writes', async () => {
  const original = await json<PluginEntry>(await request(endpoint, input()), 201);
  const newer = { ...manifest, version: '1.1.0', description: 'Reviewed next package' };
  await json(await request(endpoint, input(newer, 1)), 201);
  // The damaged historical version is no longer the current pointer. Selecting
  // it again must independently check every retained binding before effects.
  for (const changed of [
    { ...original.version, manifest: { ...manifest, description: 'Altered without updating its digest' } },
    { ...original.version, scope: { ...scope, clientId: 'other-client' } },
    { ...original.version, manifest: { ...manifest, version: '9.0.0' } },
  ]) {
    await putEntity(database, 'plugin-version', changed);
    const before = await database.query('SELECT kind,id,body FROM entities ORDER BY kind,id');
    const response = await request(endpoint, input(manifest, 2));
    expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ error: { code: 'PLUGIN_INTEGRITY' } });
    expect(await database.query('SELECT kind,id,body FROM entities ORDER BY kind,id')).toEqual(before);
  }
});
