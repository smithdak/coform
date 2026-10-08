import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AttentionInboxSchema, AttentionReceiptSchema, ChannelManagementSchema, ChannelReceiptSchema, type AttentionItem, type Channel, type Membership, type MessageRevision, type WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database, type Row } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { northstarScope } from '../src/seed.js';

const origin = 'http://localhost:5173';
const tokens = { 'management-alex-token': 'human-alex', 'management-jordan-token': 'human-jordan', 'management-morgan-token': 'human-morgan' };
const schema = `management_test_${randomUUID().replaceAll('-', '')}`;
let database: Database;
let app: Awaited<ReturnType<typeof createApp>>;
let alex: string;
let jordan: string;
let morgan: string;
async function login(token: string) {
  const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!;
}
async function request(path: string, method = 'GET', body?: unknown, cookie = alex, key = randomUUID()) {
  return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function createChannel(name: string, memberIds = ['human-jordan'], visibility: 'internal' | 'client' = 'internal') {
  const response = await request('/api/engagements/eng-northstar/channels', 'POST', { name, description: 'Isolated channel-management fixture', visibility, memberIds });
  expect(response.status).toBe(201); return ChannelReceiptSchema.parse(await response.json()).channel;
}
async function postMessage(channelId: string, body: string, mentions: string[] = [], threadId?: string, cookie = alex) {
  const response = await request(`/api/channels/${channelId}/messages`, 'POST', { body, mentions, ...(threadId ? { threadId } : {}) }, cookie);
  expect(response.status).toBe(201); return (await response.json() as { message: MessageRevision }).message;
}
async function inbox(cookie = jordan, space = 'space-northstar') {
  const response = await request(`/api/client-spaces/${space}/inbox`, 'GET', undefined, cookie);
  expect(response.status).toBe(200); return AttentionInboxSchema.parse(await response.json());
}
const mark = (item: AttentionItem, readState: 'read' | 'unread' = 'read', cookie = jordan, key = randomUUID()) => request(`/api/engagements/${item.scope.engagementId}/inbox/${item.id}`, 'POST', { sourceRevision: item.source.revision, expectedRevision: item.revision, readState }, cookie, key);

describe('channel management and personal attention without execution', () => {
  beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
  beforeEach(async () => {
    await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
    app = await createApp({ database, sessionTokens: tokens, webOrigin: origin, providersConfigured: false });
    alex = await login('management-alex-token'); jordan = await login('management-jordan-token'); morgan = await login('management-morgan-token');
  });
  afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

  it('creates a scoped channel and both ACL halves atomically, with exact idempotent replay and admin authority', async () => {
    const body = { name: 'new-project', description: 'A real empty room', visibility: 'internal', memberIds: ['human-jordan'] };
    const key = randomUUID();
    const first = await request('/api/engagements/eng-northstar/channels', 'POST', body, alex, key);
    expect(first.status).toBe(201);
    const saved = ChannelReceiptSchema.parse(await first.json());
    expect(saved.channel.memberIds).toEqual(['human-alex', 'human-jordan']);
    const replay = await request('/api/engagements/eng-northstar/channels', 'POST', body, alex, key);
    expect(await replay.json()).toEqual(saved);
    expect((await getEntity<Membership>(database, 'membership', 'membership-jordan'))?.channelIds).toContain(saved.channel.id);
    expect((await request(`/api/channels/${saved.channel.id}/messages`, 'GET', undefined, jordan)).status).toBe(200);
    expect((await request(`/api/channels/${saved.channel.id}/messages`, 'GET', undefined, morgan)).status).toBe(403);
    expect((await request('/api/engagements/eng-northstar/channels', 'POST', { ...body, name: 'not-an-admin' }, jordan)).status).toBe(403);
    expect((await request('/api/engagements/eng-northstar/channels', 'POST', { ...body, name: 'changed' }, alex, key)).status).toBe(409);
    expect((await listEntities<Channel>(database, 'channel')).filter((room) => room.name === body.name)).toHaveLength(1);
    expect(await listEntities(database, 'run')).toHaveLength(0);
    expect(await listEntities(database, 'budget-reservation')).toHaveLength(0);
  });

  it('normalizes legacy channel revisions and rejects competing rename/archive commands', async () => {
    const listing = ChannelManagementSchema.parse(await (await request('/api/engagements/eng-northstar/channels')).json());
    expect(listing.canManage).toBe(true);
    expect(listing.channels.find((room) => room.id === 'channel-general')?.revision).toBe(1);
    const attempts = await Promise.all([
      request('/api/channels/channel-general', 'PATCH', { expectedRevision: 1, name: 'renamed-general' }),
      request('/api/channels/channel-general', 'PATCH', { expectedRevision: 1, archived: true }),
    ]);
    expect(attempts.map((response) => response.status).sort()).toEqual([200, 409]);
    expect((await getEntity<Channel>(database, 'channel', 'channel-general'))?.revision).toBe(2);
    expect((await request('/api/channels/channel-general', 'PATCH', { expectedRevision: 2, name: 'design' })).status).toBe(409);
  });

  it('changes both member ACL halves atomically, replays exactly, and keeps unrelated work unchanged', async () => {
    const room = await createChannel('editable-members');
    const before = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!;
    const workBefore = await listEntities(database, 'work');
    const key = randomUUID(); const input = { expectedRevision: room.revision, memberIds: ['human-alex', 'agent-analyst'] };
    const response = await request(`/api/channels/${room.id}/members`, 'PATCH', input, alex, key);
    expect(response.status).toBe(200); const receipt = ChannelReceiptSchema.parse(await response.json());
    expect(receipt.channel).toMatchObject({ revision: 2, memberIds: input.memberIds, visibility: room.visibility });
    expect((await getEntity<Membership>(database, 'membership', 'membership-jordan'))).toMatchObject({ revision: before.revision + 1, channelIds: before.channelIds.filter(id => id !== room.id) });
    expect((await getEntity<Membership>(database, 'membership', 'membership-atlas'))?.channelIds).toContain(room.id);
    expect(await (await request(`/api/channels/${room.id}/members`, 'PATCH', input, alex, key)).json()).toEqual(receipt);
    expect(await listEntities(database, 'work')).toEqual(workBefore);
    expect((await request(`/api/channels/${room.id}/messages`, 'GET', undefined, jordan)).status).toBe(403);
    expect((await request(`/api/channels/${room.id}/members`, 'PATCH', { expectedRevision: 2, memberIds: input.memberIds })).status).toBe(200);
    expect((await getEntity<Channel>(database, 'channel', room.id))?.revision).toBe(2);
    const competing = await Promise.all([
      request(`/api/channels/${room.id}/members`, 'PATCH', { expectedRevision: 2, memberIds: ['human-alex'] }),
      request(`/api/channels/${room.id}/members`, 'PATCH', { expectedRevision: 2, memberIds: ['human-alex', 'human-jordan'] }),
    ]);
    expect(competing.map(value => value.status).sort()).toEqual([200, 409]);
    const admin = (await getEntity<Membership>(database, 'membership', 'membership-alex'))!;
    await putEntity(database, 'membership', { ...admin, role: 'member', revision: admin.revision + 1 });
    expect((await request(`/api/channels/${room.id}/members`, 'PATCH', input, alex, key)).status).toBe(403);
  });

  it('rejects excluded caller, duplicate, foreign, revoked and visibility-ineligible members without partial mutation', async () => {
    const room = await createChannel('guarded-members');
    await putEntity(database, 'membership', { id: 'membership-morgan-guest', actorId: 'human-morgan', scope: northstarScope, role: 'guest', revision: 1, channelIds: [] });
    const baseline = await listEntities(database, 'membership');
    for (const memberIds of [['human-jordan'], ['human-alex', 'human-alex'], ['human-alex', 'human-morgan'], ['human-alex', 'not-an-actor']]) {
      expect((await request(`/api/channels/${room.id}/members`, 'PATCH', { expectedRevision: 1, memberIds })).status).toBeGreaterThanOrEqual(400);
      expect(await getEntity(database, 'channel', room.id)).toEqual(room);
      expect(await listEntities(database, 'membership')).toEqual(baseline);
    }
    expect((await request(`/api/channels/${room.id}/members`, 'PATCH', { expectedRevision: 1, memberIds: room.memberIds }, jordan)).status).toBe(403);
    const permission = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!;
    await putEntity(database, 'membership', { ...permission, revokedAt: new Date().toISOString() });
    expect((await request(`/api/channels/${room.id}/members`, 'PATCH', { expectedRevision: 1, memberIds: room.memberIds })).status).toBe(403);
    expect(await getEntity(database, 'channel', room.id)).toEqual(room);
    const client = await createChannel('editable-client', [], 'client');
    const added = await request(`/api/channels/${client.id}/members`, 'PATCH', { expectedRevision: 1, memberIds: ['human-alex', 'human-morgan'] });
    expect(added.status).toBe(200);
    expect((await request(`/api/channels/${client.id}/messages`, 'GET', undefined, morgan)).status).toBe(200);
    expect((await request(`/api/channels/${client.id}/messages`, 'POST', { body: 'Guest still cannot write.' }, morgan)).status).toBe(403);
  });

  it.skipIf(!process.env['TEST_DATABASE_URL'])('rechecks room authority after waiting for the command lock, including a cached member receipt', async () => {
    const room = await createChannel('cached-acl-race');
    const key = randomUUID(); const input = { expectedRevision: 1, memberIds: ['human-alex'] };
    expect((await request(`/api/channels/${room.id}/members`, 'PATCH', input, alex, key)).status).toBe(200);
    let entered!: () => void; let release!: () => void; let armed = false;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const delayed: Database = { ...database, transaction: action => database.transaction(sql => action({
      async query<T extends Row>(statement: string, parameters?: unknown[]) {
        if (armed && statement.includes('pg_advisory_xact_lock(hashtext')) { armed = false; entered(); await gate; }
        return sql.query<T>(statement, parameters);
      },
    })) };
    app = await createApp({ database: delayed, sessionTokens: tokens, webOrigin: origin, providersConfigured: false });
    armed = true; const pending = request(`/api/channels/${room.id}/members`, 'PATCH', input, alex, key);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([waiting, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Channel edit did not reach command lock gate.')), 2000); })]);
      await database.transaction(async sql => {
        await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [room.scope.engagementId]);
        const current = (await getEntity<Channel>(sql, 'channel', room.id))!;
        await putEntity(sql, 'channel', { ...current, memberIds: ['human-jordan'], revision: current.revision! + 1 });
        const admin = (await getEntity<Membership>(sql, 'membership', 'membership-alex'))!;
        await putEntity(sql, 'membership', { ...admin, revision: admin.revision + 1, channelIds: admin.channelIds.filter(id => id !== room.id) });
      });
    } finally { if (timer) clearTimeout(timer); release(); }
    const denied = await pending;
    expect(denied.status).toBe(403);
    expect(await denied.json()).not.toHaveProperty('channel');
  });

  it('archives messages without removing history or work-source access, and restores the room explicitly', async () => {
    const postKey = randomUUID(); const post = { body: 'Saved before archive', mentions: [] };
    const response = await request('/api/channels/channel-discovery/messages', 'POST', post, alex, postKey);
    const saved = await response.json() as { message: MessageRevision };
    expect((await request('/api/channels/channel-discovery', 'PATCH', { expectedRevision: 1, archived: true })).status).toBe(200);
    const denied = await request('/api/channels/channel-discovery/messages', 'POST', { body: 'New content cannot enter archive' });
    expect(denied.status).toBe(409); expect(await denied.json()).toMatchObject({ error: { code: 'CHANNEL_ARCHIVED' } });
    expect((await request(`/api/messages/${saved.message.id}`, 'PUT', { expectedRevision: 1, body: 'No historical rewrite' })).status).toBe(409);
    expect((await request('/api/channels/channel-discovery/messages', 'GET', undefined, jordan)).status).toBe(200);
    expect(await (await request('/api/channels/channel-discovery/messages', 'POST', post, alex, postKey)).json()).toEqual(saved);
    const snapshot = await (await request('/api/engagements/eng-northstar')).json() as { workItems: WorkItem[]; channels: Channel[] };
    expect(snapshot.workItems.some((work) => work.id === 'work-discovery')).toBe(true);
    expect(snapshot.channels.find((room) => room.id === 'channel-discovery')?.archivedAt).toBeTruthy();
    expect((await request('/api/channels/channel-discovery', 'PATCH', { expectedRevision: 2, archived: false })).status).toBe(200);
    expect((await request('/api/channels/channel-discovery/messages', 'POST', { body: 'New content after restore' })).status).toBe(201);
  });

  it('rechecks cached channel creation authority after the creator loses room access', async () => {
    const body = { name: 'private-created', description: '', visibility: 'internal', memberIds: ['human-jordan'] }; const key = randomUUID();
    const first = await request('/api/engagements/eng-northstar/channels', 'POST', body, alex, key);
    const saved = ChannelReceiptSchema.parse(await first.json());
    await database.transaction(async (sql) => { const current = (await getEntity<Channel>(sql, 'channel', saved.channel.id))!; await putEntity(sql, 'channel', { ...current, memberIds: ['human-jordan'] }); });
    expect((await request('/api/engagements/eng-northstar/channels', 'POST', body, alex, key)).status).toBe(403);
  });

  it('derives personal mentions and thread replies and keeps read acknowledgements durable across API reopen', async () => {
    const mention = await postMessage('channel-general', 'Actual mention for Jordan', ['human-jordan']);
    const root = await postMessage('channel-general', 'Jordan starts this thread', [], undefined, jordan);
    const reply = await postMessage('channel-general', 'Alex replies to Jordan’s thread', [], root.id);
    const attention = await inbox();
    expect(attention.items.find((item) => item.source.id === reply.id)).toMatchObject({ kind: 'thread-reply', author: { id: 'human-alex' }, readState: 'unread', actionState: 'informational' });
    const item = attention.items.find((entry) => entry.source.id === mention.id)!;
    const key = randomUUID(); const marked = await mark(item, 'read', jordan, key);
    expect(marked.status).toBe(200); const receipt = AttentionReceiptSchema.parse(await marked.json());
    expect(receipt.item).toMatchObject({ readState: 'read', revision: 1 });
    expect(await (await mark(item, 'read', jordan, key)).json()).toEqual(receipt);
    app = await createApp({ database, sessionTokens: tokens, webOrigin: origin, providersConfigured: false });
    expect((await inbox()).items.find((entry) => entry.id === item.id)?.readState).toBe('read');
    expect((await request(`/api/messages/${mention.id}`, 'PUT', { expectedRevision: 1, body: 'Changed actual mention needs another read' })).status).toBe(200);
    const newer = (await inbox()).items.find((entry) => entry.id === item.id)!;
    expect(newer).toMatchObject({ source: { revision: 2 }, readState: 'unread', revision: 1 });
    expect((await mark(item)).status).toBe(409);
    expect((await mark(newer)).status).toBe(200);
  });

  it('keeps per-user read state independent from unresolved work and another recipient', async () => {
    const message = await postMessage('channel-general', 'Shared mention', ['human-alex', 'human-jordan'], undefined, jordan);
    // Self-authored mentions are not artificial attention for the author.
    expect((await inbox(jordan)).items.some((item) => item.source.id === message.id)).toBe(false);
    const assigned = (await inbox()).items.find((item) => item.source.id === 'work-design')!;
    expect(assigned).toMatchObject({ kind: 'assignment', actionState: 'needs-action', readState: 'unread' });
    const before = await getEntity(database, 'work', 'work-design');
    expect((await mark(assigned)).status).toBe(200);
    expect((await inbox()).items.find((item) => item.id === assigned.id)).toMatchObject({ readState: 'read', actionState: 'needs-action' });
    expect(await getEntity(database, 'work', 'work-design')).toEqual(before);
    expect((await mark(assigned, 'read', alex)).status).toBe(404);
    const alexMention = (await inbox(alex)).items.find((item) => item.source.id === message.id)!;
    expect(alexMention).toMatchObject({ recipientId: 'human-alex', readState: 'unread' });
    expect((await request('/api/client-spaces/space-cedar/inbox', 'GET', undefined, jordan)).status).toBe(403);
  });

  it('hides source-revoked items, replays and private acknowledgement events from other members', async () => {
    const room = await createChannel('limited-inbox');
    const message = await postMessage(room.id, 'Private attention source', ['human-jordan']);
    const item = (await inbox()).items.find((entry) => entry.source.id === message.id)!;
    const key = randomUUID(); expect((await mark(item, 'read', jordan, key)).status).toBe(200);
    const publicSnapshot = await (await request('/api/engagements/eng-northstar')).json() as { events: Array<{ type: string }> };
    expect(publicSnapshot.events.some((event) => event.type === 'attention.updated')).toBe(false);
    const personalSnapshot = await (await request('/api/engagements/eng-northstar', 'GET', undefined, jordan)).json() as { events: Array<{ type: string }> };
    expect(personalSnapshot.events.some((event) => event.type === 'attention.updated')).toBe(true);
    await database.transaction(async (sql) => { const current = (await getEntity<Channel>(sql, 'channel', room.id))!; await putEntity(sql, 'channel', { ...current, memberIds: ['human-alex'] }); });
    expect((await inbox()).items.some((entry) => entry.id === item.id)).toBe(false);
    expect((await mark(item, 'read', jordan, key)).status).toBe(404);
  });

  it('aggregates authorized engagements within one full client space and never another client’s work', async () => {
    const scope = { ...northstarScope, engagementId: 'eng-northstar-second' };
    await database.transaction(async (sql) => {
      await putEntity(sql, 'engagement', { id: scope.engagementId, scope, name: 'Second authorized engagement', clientName: 'Northstar', description: '' });
      const permission = (await getEntity<Membership>(sql, 'membership', 'membership-jordan'))!;
      await putEntity(sql, 'membership', { ...permission, id: 'membership-jordan-second', scope, channelIds: [] });
      const work = (await getEntity<WorkItem>(sql, 'work', 'work-design'))!;
      await putEntity(sql, 'work', { ...work, id: 'work-second', scope, dependencyIds: [], title: 'Second engagement assignment' });
    });
    const result = await inbox();
    expect(result.items.find((item) => item.source.id === 'work-second')?.scope).toEqual(scope);
    expect(result.items.every((item) => item.scope.clientSpaceId === 'space-northstar' && item.recipientId === 'human-jordan')).toBe(true);
    expect((await inbox(morgan, 'space-cedar')).items).toEqual([]);
  });

  it('lets a client guest acknowledge their own visible attention without granting channel or message writes', async () => {
    await database.transaction(async (sql) => { await putEntity(sql, 'membership', { id: 'membership-morgan-guest', actorId: 'human-morgan', scope: northstarScope, role: 'guest', revision: 1, channelIds: [] }); });
    const listing = ChannelManagementSchema.parse(await (await request('/api/engagements/eng-northstar/channels')).json());
    expect(listing.members.some((actor) => actor.id === 'human-morgan')).toBe(false);
    expect(listing.clientMembers.some((actor) => actor.id === 'human-morgan')).toBe(true);
    const room = await createChannel('client-review', ['human-morgan'], 'client');
    const message = await postMessage(room.id, 'A client-visible update', ['human-morgan']);
    const item = (await inbox(morgan)).items.find((entry) => entry.source.id === message.id)!;
    expect(item).toMatchObject({ recipientId: 'human-morgan', readState: 'unread' });
    expect((await mark(item, 'read', morgan)).status).toBe(200);
    expect((await inbox(morgan)).items.find((entry) => entry.id === item.id)?.readState).toBe('read');
    expect((await request(`/api/channels/${room.id}/messages`, 'POST', { body: 'No new write authority' }, morgan)).status).toBe(403);
    expect((await request(`/api/channels/${room.id}`, 'PATCH', { expectedRevision: 1, name: 'No administration' }, morgan)).status).toBe(403);
  });
});
