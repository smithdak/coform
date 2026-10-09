import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { type Actor, type Channel, type Membership, type Scope } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { agencyContextForActor, assertAgencyContextCurrent, assertAgencyContextReadable } from '../src/agency-context.js';
import { contextDigestMatches, materializeContext } from '../src/context.js';

const origin = 'http://localhost:5173';
const scope: Scope = { organizationId: 'fresh-org', workspaceId: 'fresh-workspace', clientId: 'fresh-client', clientSpaceId: 'fresh-space', engagementId: 'fresh-engagement' };
const schema = `agents_${randomUUID().replaceAll('-', '')}`;
const owner: Actor = { id: 'fresh-owner', kind: 'human', name: 'Owner', role: 'Owner', availability: 'active' };
const teammate: Actor = { ...owner, id: 'fresh-teammate', name: 'Teammate' };
const body = { name: 'Engineering specialist', role: 'Implement accepted requirements', channelIds: ['fresh-channel'] };
const tokens = { 'fresh-owner-protocol-test-token': owner.id, 'fresh-teammate-protocol-test-token': teammate.id };
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let cookie: string; let memberCookie: string;
async function login(token: string) {
  const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!;
}
const request = (path: string, input?: unknown, session = cookie, key = randomUUID()) => app.request(`/api${path}`, { method: input === undefined ? 'GET' : 'POST', headers: { Origin: origin, Cookie: session, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
const endpoint = `/engagements/${scope.engagementId}`;
async function json<T>(response: Response, status = 200): Promise<T> { const result = await response.json(); expect(response.status, JSON.stringify(result)).toBe(status); return result as T; }
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  // Explicit seed-free identity/control-plane fixture; OIDC itself is covered in auth.test.ts.
  for (const actor of [owner, teammate]) await putEntity(database, 'actor', actor, true);
  await putEntity(database, 'client', { id: scope.clientId, organizationId: scope.organizationId, name: 'Fresh client' }, true);
  await putEntity(database, 'engagement', { id: scope.engagementId, scope, name: 'Fresh engagement', clientName: 'Fresh client' }, true);
  await putEntity(database, 'channel', { id: 'fresh-channel', scope, name: 'engineering', description: '', visibility: 'internal', memberIds: [owner.id, teammate.id], revision: 1, createdAt: new Date().toISOString() } satisfies Channel, true);
  for (const actor of [owner, teammate]) await putEntity(database, 'membership', { id: `${actor.id}-membership`, scope, actorId: actor.id, role: actor.id === owner.id ? 'admin' : 'member', channelIds: ['fresh-channel'], revision: 1 } satisfies Membership, true);
  app = await createApp({ database, seedSample: false, sessionTokens: tokens, webOrigin: origin });
  cookie = await login('fresh-owner-protocol-test-token'); memberCookie = await login('fresh-teammate-protocol-test-token');
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('a fresh team administrator creates one scoped assignable agent with both channel permissions and no execution', async () => {
  const key = randomUUID();
  const created = await json<{ agent: Actor; membership: Membership }>(await request(`${endpoint}/agents`, body, cookie, key), 201);
  expect(created.agent).toMatchObject({ kind: 'agent', name: body.name, role: body.role, availability: 'idle' });
  expect(created.agent.id).toMatch(/^agent-/);
  expect(created.membership).toMatchObject({ scope, actorId: created.agent.id, role: 'agent', channelIds: ['fresh-channel'] });
  expect(await getEntity(database, 'channel', 'fresh-channel')).toMatchObject({ revision: 2, memberIds: [owner.id, teammate.id, created.agent.id] });
  expect(await json(await request(`${endpoint}/agents`, body, cookie, key), 201)).toEqual(created);
  const configuration = await json<{ scope: Scope; agents: { actor: Actor; membership: Membership }[]; repositories: unknown[]; runtimes: unknown[] }>(await request(`${endpoint}/agent-configuration`));
  expect(configuration).toMatchObject({ scope, agents: [{ actor: created.agent, membership: created.membership }], repositories: [], runtimes: [] });
  const task = await json<{ workItem: { assignee: { id: string; kind: string }; status: string } }>(await request(`${endpoint}/work-items`, { title: 'First real engineering work', objective: 'Implement accepted requirements', executionKind: 'engineering', assigneeId: created.agent.id }), 201);
  expect(task.workItem.assignee).toEqual({ id: created.agent.id, kind: 'agent' }); expect(task.workItem.status).toBe('proposed');
  for (const kind of ['run', 'engineering-job', 'budget-reservation', 'engineering-grant']) expect(await listEntities(database, kind)).toHaveLength(0);
  expect((await listEntities<Actor>(database, 'actor')).some(actor => actor.id === 'agent-analyst')).toBe(false);
});
test('membership administrators alone can create agents and inspect scoped runtime configuration, including cached receipt replay', async () => {
  expect((await request(`${endpoint}/agents`, body, memberCookie)).status).toBe(403);
  expect((await request(`${endpoint}/agent-configuration`, undefined, memberCookie)).status).toBe(403);
  const key = randomUUID(); await json(await request(`${endpoint}/agents`, body, cookie, key), 201);
  const permission = (await getEntity<Membership>(database, 'membership', `${owner.id}-membership`))!;
  await putEntity(database, 'membership', { ...permission, role: 'member' });
  expect((await request(`${endpoint}/agents`, body, cookie, key)).status).toBe(403);
  expect((await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'agent')).toHaveLength(1);
});
test('refuses scope substitution, archived channels, duplicates, and browser-supplied runtime credentials or identities', async () => {
  for (const injection of [{ id: 'known-agent' }, { kind: 'human' }, { scope }, { provider: { model: 'unapproved' } }, { apiKey: 'forbidden' }, { runtimeId: 'operator-runtime' }]) expect((await request(`${endpoint}/agents`, { ...body, ...injection })).status).toBe(400);
  expect((await request(`${endpoint}/agents`, { ...body, channelIds: ['fresh-channel', 'fresh-channel'] })).status).toBe(400);
  const channel = (await getEntity<Channel>(database, 'channel', 'fresh-channel'))!;
  await putEntity(database, 'channel', { ...channel, archivedAt: new Date().toISOString() });
  expect((await request(`${endpoint}/agents`, body)).status).toBe(403);
  await putEntity(database, 'channel', { ...channel, scope: { ...scope, clientId: 'different-client' } });
  expect((await request(`${endpoint}/agents`, body)).status).toBe(403);
  expect((await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'agent')).toHaveLength(0);
});
test('serializes competing same-name creation without duplicate memberships', async () => {
  const results = await Promise.all([request(`${endpoint}/agents`, body), request(`${endpoint}/agents`, { ...body, name: body.name.toUpperCase() })]);
  expect(results.map(result => result.status).sort()).toEqual([201, 409]);
  expect((await listEntities<Membership>(database, 'membership')).filter(member => member.role === 'agent')).toHaveLength(1);
});

test('concurrent defaults create one complete hierarchy, preserve existing ACLs and create no execution authority', async () => {
  const [first, second] = await Promise.all([request(`${endpoint}/agency-team/defaults`, { definitionVersion: 1 }), request(`${endpoint}/agency-team/defaults`, { definitionVersion: 1 })]);
  const results = await Promise.all([json<{ created: Actor[] }>(first), json<{ created: Actor[] }>(second)]);
  expect(results.map(result => result.created.length).sort((a, b) => a - b)).toEqual([0, 12]);
  const permissions = (await listEntities<Membership>(database, 'membership', scope.engagementId)).filter(member => member.role === 'agent');
  expect(permissions).toHaveLength(12); expect(permissions.filter(member => member.agencyTeam?.level === 'lead')).toHaveLength(3);
  for (const member of permissions) {
    if (member.agencyTeam?.level === 'specialist') expect(permissions.find(parent => parent.actorId === member.agencyTeam!.leadActorId)?.agencyTeam).toMatchObject({ department: member.agencyTeam.department, level: 'lead' });
    for (const id of member.channelIds) expect((await getEntity<Channel>(database, 'channel', id))?.memberIds).toContain(member.actorId);
  }
  expect((await getEntity<Membership>(database, 'membership', `${teammate.id}-membership`))?.channelIds).toEqual(['fresh-channel']);
  for (const kind of ['run', 'work', 'delegation-mandate', 'budget-reservation', 'subscription-consent', 'participation-policy']) expect(await listEntities(database, kind)).toHaveLength(0);
});
test('default backfill never revives revoked roles or restores removed channel access', async () => {
  await json(await request(`${endpoint}/agency-team/defaults`, { definitionVersion: 1 }));
  const members = (await listEntities<Membership>(database, 'membership', scope.engagementId)).filter(member => member.role === 'agent');
  const revoked = { ...members[0]!, revokedAt: new Date().toISOString(), channelIds: [] };
  await putEntity(database, 'membership', revoked);
  const restricted = { ...members[1]!, channelIds: [] }; await putEntity(database, 'membership', restricted);
  const before = await database.query("SELECT kind,id,body FROM entities WHERE kind IN ('actor','membership','channel') ORDER BY kind,id");
  const result = await json<{ created: unknown[]; unavailableRoleIds: string[] }>(await request(`${endpoint}/agency-team/defaults`, { definitionVersion: 1 }));
  expect(result.created).toHaveLength(0); expect(result.unavailableRoleIds).toContain(revoked.agencyTeam!.roleId);
  expect(await database.query("SELECT kind,id,body FROM entities WHERE kind IN ('actor','membership','channel') ORDER BY kind,id")).toEqual(before);
});
test('default backfill refuses inaccessible rooms atomically and cannot be used by members', async () => {
  expect((await request(`${endpoint}/agency-team/defaults`, { definitionVersion: 1 }, memberCookie)).status).toBe(403);
  const room = (await getEntity<Channel>(database, 'channel', 'fresh-channel'))!;
  await putEntity(database, 'channel', { ...room, visibility: 'client' });
  expect((await request(`${endpoint}/agency-team/defaults`, { definitionVersion: 1 })).status).toBe(403);
  expect(await listEntities(database, 'channel')).toHaveLength(1); expect((await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'agent')).toHaveLength(0);
});
test('a platform specialist needs a current same-department lead and receives only reviewed channels', async () => {
  await json(await request(`${endpoint}/agency-team/defaults`, { definitionVersion: 1 }));
  const lead = (await listEntities<Membership>(database, 'membership')).find(member => member.agencyTeam?.roleId === 'engineering-lead')!;
  const input = { ...body, name: 'Shopify Specialist', team: { department: 'engineering', leadActorId: lead.actorId, platform: 'Shopify' } };
  expect((await request(`${endpoint}/agents`, { ...input, team: { ...input.team, department: 'design' } })).status).toBe(403);
  expect((await request(`${endpoint}/agents`, { ...input, team: { ...input.team, providerToken: 'forbidden' } })).status).toBe(400);
  const result = await json<{ membership: Membership }>(await request(`${endpoint}/agents`, input), 201);
  expect(result.membership).toMatchObject({ channelIds: ['fresh-channel'], agencyTeam: { level: 'specialist', department: 'engineering', leadActorId: lead.actorId, platform: 'Shopify' } });
  await putEntity(database, 'membership', { ...lead, revokedAt: new Date().toISOString() });
  expect((await request(`${endpoint}/agents`, { ...input, name: 'Another specialist' })).status).toBe(403);
});

test('new projects keep one client and create separate idle identities with current access checked on replay', async () => {
  const key = randomUUID(); const input = { engagementName: 'Website redesign' };
  const original = await database.query<{ kind: string; id: string; body: unknown }>('SELECT kind,id,body FROM entities ORDER BY kind,id');
  expect((await request(`${endpoint}/projects`, input, memberCookie)).status).toBe(403);
  const created = await json<{ scope: Scope; createdAgentCount: number; clientName: string; engagementName: string }>(await request(`${endpoint}/projects`, input, cookie, key), 201);
  expect(created.createdAgentCount).toBe(12); expect(created.scope).toEqual({ ...scope, engagementId: created.scope.engagementId }); expect(created.scope.engagementId).not.toBe(scope.engagementId);
  expect(created).toMatchObject({ clientName: 'Fresh client', engagementName: input.engagementName });
  expect(await json(await request(`${endpoint}/projects`, input, cookie, key), 201)).toEqual(created);
  const permissions = await listEntities<Membership>(database, 'membership', created.scope.engagementId);
  expect(permissions).toHaveLength(13); expect(permissions.filter(member => member.role !== 'agent').map(member => member.actorId)).toEqual([owner.id]);
  for (const member of permissions.filter(member => member.role === 'agent')) {
    expect(member.scope).toEqual(created.scope); expect(await getEntity(database, 'actor', member.actorId)).toMatchObject({ kind: 'agent', availability: 'idle' });
    for (const id of member.channelIds) expect(await getEntity(database, 'channel', id)).toMatchObject({ scope: created.scope, memberIds: expect.arrayContaining([member.actorId]) });
    expect((await listEntities<Membership>(database, 'membership', scope.engagementId)).some(value => value.actorId === member.actorId)).toBe(false);
  }
  expect((await request(`/engagements/${created.scope.engagementId}/agent-configuration`, undefined, memberCookie)).status).toBe(403);
  expect((await request(`/engagements/${created.scope.engagementId}/work-items`, { title: 'Cannot cross projects' }, memberCookie)).status).toBe(403);
  for (const row of original) expect(await getEntity(database, row.kind, row.id)).toEqual(row.body);
  expect(await listEntities(database, 'client')).toHaveLength(1);
  const session = await json<{ workspaces: { clientSpaces: { id: string; clientId: string; name: string; engagementId: string; engagementName: string }[] }[] }>(await request('/session'));
  expect(session.workspaces[0]?.clientSpaces).toEqual(expect.arrayContaining([
    { id: scope.clientSpaceId, clientId: scope.clientId, name: 'Fresh client', engagementId: scope.engagementId, engagementName: 'Fresh engagement' },
    { id: scope.clientSpaceId, clientId: scope.clientId, name: 'Fresh client', engagementId: created.scope.engagementId, engagementName: input.engagementName },
  ]));
  const current = permissions.find(member => member.actorId === owner.id)!; await putEntity(database, 'membership', { ...current, revokedAt: new Date().toISOString() });
  expect((await request(`${endpoint}/projects`, input, cookie, key)).status).toBe(403);
  await putEntity(database, 'membership', current);
  const sourcePermission = (await getEntity<Membership>(database, 'membership', `${owner.id}-membership`))!; await putEntity(database, 'membership', { ...sourcePermission, role: 'member' });
  expect((await request(`${endpoint}/projects`, input, cookie, key)).status).toBe(403);
  expect(await listEntities(database, 'engagement')).toHaveLength(2);
  for (const kind of ['work', 'message', 'run', 'budget-reservation', 'budget', 'subscription-consent', 'document-provider-configuration', 'participation-policy', 'delegation-mandate']) expect(await listEntities(database, kind, created.scope.engagementId)).toHaveLength(0);
});
test('project creation serializes same-client names and refuses scope, client, identity or credential substitutions', async () => {
  const input = { engagementName: 'Website redesign' };
  for (const injection of [{ scope }, { clientName: 'Another client' }, { clientId: 'other' }, { apiKey: 'forbidden' }, { agentIds: [teammate.id] }]) expect((await request(`${endpoint}/projects`, { ...input, ...injection })).status).toBe(400);
  const results = await Promise.all([request(`${endpoint}/projects`, input), request(`${endpoint}/projects`, { engagementName: input.engagementName.toUpperCase() })]);
  expect(results.map(result => result.status).sort()).toEqual([201, 409]);
  expect(await listEntities(database, 'engagement')).toHaveLength(2); expect(await listEntities(database, 'client')).toHaveLength(1);
  const source = (await getEntity<Membership>(database, 'membership', `${owner.id}-membership`))!;
  const firstProject = (await listEntities<{ id: string; scope: Scope }>(database, 'engagement')).find(value => value.id !== scope.engagementId)!;
  expect((await request(`/engagements/${firstProject.id}/projects`, { engagementName: 'Website redesign' })).status).toBe(409);
  expect(await getEntity(database, 'membership', source.id)).toEqual(source);
});
test('second-client creation refuses without mutations and retained multi-client history is never rewritten', async () => {
  const legacyScope = { ...scope, clientId: 'legacy-client', clientSpaceId: 'legacy-space', engagementId: 'legacy-engagement' };
  const legacy = { id: legacyScope.engagementId, scope: legacyScope, name: 'Historical project', clientName: 'Historical client', description: 'Retained historical namespace' };
  await putEntity(database, 'client', { id: legacyScope.clientId, organizationId: scope.organizationId, name: legacy.clientName }, true);
  await putEntity(database, 'engagement', legacy, true);
  await putEntity(database, 'membership', { id: 'legacy-owner-member', scope: legacyScope, actorId: owner.id, role: 'admin', channelIds: [], revision: 1 } satisfies Membership, true);
  const before = await database.query('SELECT kind,id,body FROM entities ORDER BY kind,id');
  const rejected = await request(`${endpoint}/clients`, { clientName: 'Forbidden new client', engagementName: 'New project' });
  expect(rejected.status).toBe(409); expect(await rejected.json()).toMatchObject({ error: { code: 'WORKSPACE_CLIENT_FIXED' } });
  expect(await database.query('SELECT kind,id,body FROM entities ORDER BY kind,id')).toEqual(before);
  expect((await request(`/engagements/${legacyScope.engagementId}`)).status).toBe(200);
  const created = await json<{ scope: Scope }>(await request(`/engagements/${legacyScope.engagementId}/projects`, { engagementName: 'Explicit legacy client follow-up' }), 201);
  expect(created.scope).toEqual({ ...legacyScope, engagementId: created.scope.engagementId });
  expect(await getEntity(database, 'engagement', legacy.id)).toEqual(legacy); expect(await listEntities(database, 'client')).toHaveLength(2);
});

test('adding agents cannot broaden a room with unprovable retained assignment history', async () => {
  // A retained assignment reply whose exact work graph has gone missing must
  // retain the same fail-closed protection as ordinary channel roster edits.
  await putEntity(database, 'participation-job', { id: 'old-reply', scope, channelId: 'fresh-channel', source: { kind: 'assignment', workItemId: 'missing-work', workRevision: 1 }, responseMessageId: 'retained-message' }, true);
  const before = await database.query('SELECT kind,id,body FROM entities ORDER BY kind,id');
  for (const [path, input] of [[`${endpoint}/agents`, body], [`${endpoint}/agency-team/defaults`, { definitionVersion: 1 }]] as const) {
    const response = await request(path, input); expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ error: { code: 'CHANNEL_HISTORY_RESTRICTED' } });
    expect(await database.query('SELECT kind,id,body FROM entities ORDER BY kind,id')).toEqual(before);
  }
});

test('immutable role context exposes only current same-scope reports with both channel ACL halves', async () => {
  await json(await request(`${endpoint}/agency-team/defaults`, { definitionVersion: 1 }));
  const permissions = await listEntities<Membership>(database, 'membership', scope.engagementId);
  const lead = permissions.find(member => member.agencyTeam?.roleId === 'engineering-lead')!;
  const frontend = permissions.find(member => member.agencyTeam?.roleId === 'frontend-engineer')!;
  const backend = permissions.find(member => member.agencyTeam?.roleId === 'backend-engineer')!;
  const quality = permissions.find(member => member.agencyTeam?.roleId === 'quality-engineer')!;
  await putEntity(database, 'membership', { ...backend, revokedAt: new Date().toISOString() });
  for (const room of await listEntities<Channel>(database, 'channel', scope.engagementId)) await putEntity(database, 'channel', { ...room, memberIds: room.memberIds.filter(id => id !== quality.actorId) });
  const captured = await agencyContextForActor(database, { id: lead.actorId, kind: 'agent' }, scope);
  expect(captured?.agent.responsibility).toContain('bounded implementation work'); expect(captured?.specialists.map(member => member.id)).toEqual([frontend.actorId]);
  expect(captured?.coordination).toBe('propose-reviewed-delegation-only');
  const bundle = materializeContext({ id: 'context-team', scope, runId: 'run-team', workItemId: 'work-team', workRevision: 1, actor: { id: lead.actorId, kind: 'agent' }, issuedBy: { id: owner.id, kind: 'human' }, objective: 'Propose a reviewed specialist plan.', agencyContext: captured, sources: [], createdAt: new Date().toISOString() });
  expect(contextDigestMatches(bundle)).toBe(true);
  expect(contextDigestMatches({ ...bundle, agencyContext: { ...captured!, agent: { ...captured!.agent, responsibility: 'Altered instructions' } } })).toBe(false);
  await putEntity(database, 'membership', { ...frontend, revision: frontend.revision + 1 });
  await expect(assertAgencyContextReadable(database, captured, { id: lead.actorId, kind: 'agent' }, scope)).resolves.toBeUndefined();
  await putEntity(database, 'membership', { ...frontend, channelIds: [] });
  expect((await agencyContextForActor(database, { id: lead.actorId, kind: 'agent' }, scope))?.specialists).toEqual([]);
  expect(bundle.agencyContext?.specialists.map(member => member.id)).toEqual([frontend.actorId]);
  await expect(assertAgencyContextReadable(database, captured, { id: lead.actorId, kind: 'agent' }, scope)).rejects.toThrow('captured team participant');
  await expect(assertAgencyContextCurrent(database, captured, { id: lead.actorId, kind: 'agent' }, scope)).rejects.toThrow('captured agency role or team access changed');
});

test('historical team attribution survives a removed author but never widens current reader access to named peers', async () => {
  await json(await request(`${endpoint}/agency-team/defaults`, { definitionVersion: 1 }));
  const permissions = await listEntities<Membership>(database, 'membership', scope.engagementId);
  const lead = permissions.find(member => member.agencyTeam?.roleId === 'engineering-lead')!;
  const specialist = permissions.find(member => member.agencyTeam?.roleId === 'frontend-engineer')!;
  const author = { id: lead.actorId, kind: 'agent' } as const;
  const reader = { id: owner.id, kind: 'human' } as const;
  const captured = await agencyContextForActor(database, author, scope);
  expect(captured!.specialists.map(member => member.id)).toContain(specialist.actorId);
  await putEntity(database, 'membership', { ...lead, revokedAt: new Date().toISOString() });
  await expect(assertAgencyContextReadable(database, captured, author, scope, reader)).resolves.toBeUndefined();
  await expect(assertAgencyContextReadable(database, captured, author, scope)).rejects.toThrow('captured team context');
  await expect(assertAgencyContextCurrent(database, captured, author, scope)).rejects.toThrow('current engagement membership');
  await expect(assertAgencyContextReadable(database, captured, { id: 'different-author', kind: 'agent' }, scope, reader)).rejects.toThrow('captured team context');
  const currentReader = permissions.find(member => member.actorId === owner.id)!;
  await putEntity(database, 'membership', { ...currentReader, channelIds: [] });
  await expect(assertAgencyContextReadable(database, captured, author, scope, reader)).rejects.toThrow('captured team participant');
  await putEntity(database, 'membership', currentReader);
  await putEntity(database, 'membership', { ...specialist, revokedAt: new Date().toISOString() });
  await expect(assertAgencyContextReadable(database, captured, author, scope, reader)).rejects.toThrow('captured team participant');
});
