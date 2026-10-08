import { createHash, randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import { ActorSchema, AttentionInboxSchema, AttentionItemSchema, ChannelManagementSchema, ChannelSchema, CreateChannelSchema, MembershipSchema, PersonalAttentionSchema, ResolveAttentionSchema, UpdateChannelSchema, UpdateChannelMembersSchema, type Actor, type ActorRef, type AttentionItem, type Channel, type Membership, type MessageRevision, type Scope, type WorkItem } from '@coform/contracts';
import { assertRevision, assertScope, sameScope } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import type { NativeAttentionLoader } from './harness-api.js';
import { entitySnapshotReader } from './snapshot.js';
import { clientWorkspaceProjection } from './client-visibility.js';

type Environment = { Variables: { actor: Actor } };
type ApiContext = Context<Environment>;
type Engagement = { id: string; scope: Scope };
type Command = <T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>, personal?: boolean) => Promise<T>;
type Services = {
  database: Database; command: Command;
  parse: <T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number) => Promise<T>;
  entity: <T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean) => Promise<T>;
  channel: (sql: SqlConnection, id: string, actor: ActorRef, write?: boolean) => Promise<Channel>;
  membership: (sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean) => Promise<Membership>;
  visible: (sql: SqlConnection, actor: ActorRef, kind: string, id: string) => Promise<boolean>;
  nativeAttention?: NativeAttentionLoader;
  channelMembersChanged(sql: SqlConnection, channel: Channel, actor: Actor, added: Actor[]): Promise<void>;
};
export class WorkspaceManagementError extends Error {
  constructor(readonly status: 403 | 404 | 409 | 422, readonly code: string, message: string) { super(message); }
}
const now = () => new Date().toISOString();
const normalizedChannel = (channel: Channel) => ChannelSchema.parse({ ...channel, revision: channel.revision ?? 1 });
const attentionId = (actor: ActorRef, scope: Scope, kind: AttentionItem['source']['kind'], id: string) => createHash('sha256').update(JSON.stringify([scope.organizationId, scope.workspaceId, scope.clientId, scope.clientSpaceId, scope.engagementId, actor.id, kind, id])).digest('hex');

export function registerWorkspaceManagementRoutes(app: Hono<Environment>, services: Services) {
  const { database, entity, membership, channel, visible, command, parse } = services;
  async function administrator(sql: SqlConnection, actor: Actor, scope: Scope) {
    if (actor.kind !== 'human' || (await membership(sql, actor, scope, true)).role !== 'admin') throw new WorkspaceManagementError(403, 'ADMIN_REQUIRED', 'Only a human engagement administrator can manage channels.');
  }
  async function uniqueName(sql: SqlConnection, engagementId: string, name: string, except?: string) {
    if ((await listEntities<Channel>(sql, 'channel', engagementId)).some((entry) => entry.id !== except && entry.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new WorkspaceManagementError(409, 'CHANNEL_NAME_TAKEN', 'A channel already uses this name in this engagement. Choose another name.');
  }
  app.get('/api/engagements/:id/channels', async (context) => database.transaction(async (sql) => {
    await sql.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const actor = context.get('actor');
    const engagement = await entity<Engagement>(sql, 'engagement', context.req.param('id'), actor);
    const current = await membership(sql, actor, engagement.scope);
    const channels: Channel[] = [];
    for (const entry of await listEntities<Channel>(sql, 'channel', engagement.id)) if (await visible(sql, actor, 'channel', entry.id)) channels.push(normalizedChannel(entry));
    const active = (await listEntities<Membership>(sql, 'membership', engagement.id)).filter((entry) => !entry.revokedAt && entry.role !== 'service');
    const allActors = await listEntities<Actor>(sql, 'actor');
    if (current.role === 'guest') {
      const projected = clientWorkspaceProjection(allActors, active, channels, current);
      return context.json(ChannelManagementSchema.parse({ channels: projected.channels, members: [], clientMembers: projected.members, canManage: false }));
    }
    const clientMembers = allActors.filter((entry) => entry.kind !== 'service' && active.some((permission) => permission.actorId === entry.id));
    const members = clientMembers.filter((entry) => active.some((permission) => permission.actorId === entry.id && permission.role !== 'guest'));
    return context.json(ChannelManagementSchema.parse({ channels, members, clientMembers, canManage: actor.kind === 'human' && current.role === 'admin' }));
  }));
  app.post('/api/engagements/:id/channels', async (context) => {
    const actor = context.get('actor');
    const engagement = await entity<Engagement>(database, 'engagement', context.req.param('id'), actor, true);
    const input = await parse(context, CreateChannelSchema);
    return context.json(await command(context, engagement.scope, input, async (sql) => {
      await uniqueName(sql, engagement.id, input.name);
      const memberIds = [...new Set([actor.id, ...input.memberIds])];
      const permissions: Membership[] = [];
      for (const id of memberIds) {
        const member = ActorSchema.parse(await getEntity(sql, 'actor', id));
        const permission = await membership(sql, member, engagement.scope);
        assertScope(engagement.scope, permission.scope);
        if (member.kind === 'service' || permission.role === 'service' || (input.visibility === 'internal' && permission.role === 'guest')) throw new WorkspaceManagementError(422, 'INVALID_CHANNEL_MEMBER', 'Choose active people or agents eligible for this channel’s visibility.');
        permissions.push(permission);
      }
      const created = ChannelSchema.parse({ id: randomUUID(), scope: engagement.scope, ...input, memberIds, revision: 1, createdAt: now() });
      await putEntity(sql, 'channel', created);
      for (const permission of permissions) await putEntity(sql, 'membership', MembershipSchema.parse({ ...permission, revision: permission.revision + 1, channelIds: [...new Set([...permission.channelIds, created.id])] }));
      await appendEvent(sql, { type: 'channel.created', scope: created.scope, aggregateId: created.id, payload: { channelId: created.id } });
      return { channel: created };
    }, (sql) => administrator(sql, actor, engagement.scope)), 201);
  });
  app.patch('/api/channels/:id', async (context) => {
    const actor = context.get('actor');
    const original = await channel(database, context.req.param('id'), actor, true);
    const input = await parse(context, UpdateChannelSchema);
    return context.json(await command(context, original.scope, input, async (sql) => {
      const current = normalizedChannel(await channel(sql, original.id, actor, true));
      assertRevision(current.revision!, input.expectedRevision);
      if (input.name !== undefined) await uniqueName(sql, current.scope.engagementId, input.name, current.id);
      const changed = { ...current, ...(input.name === undefined ? {} : { name: input.name }), ...(input.description === undefined ? {} : { description: input.description }), revision: current.revision! + 1, updatedAt: now() };
      if (input.archived === true) changed.archivedAt ??= now();
      if (input.archived === false) delete changed.archivedAt;
      const result = ChannelSchema.parse(changed);
      await putEntity(sql, 'channel', result);
      await appendEvent(sql, { type: input.archived === true ? 'channel.archived' : input.archived === false ? 'channel.restored' : 'channel.updated', scope: result.scope, aggregateId: result.id, payload: { channelId: result.id } });
      return { channel: result };
    }, (sql) => administrator(sql, actor, original.scope)));
  });
  app.patch('/api/channels/:id/members', async (context) => {
    const actor = context.get('actor');
    const original = await channel(database, context.req.param('id'), actor, true);
    const input = await parse(context, UpdateChannelMembersSchema);
    return context.json(await command(context, original.scope, input, async (sql) => {
      const current = normalizedChannel(await channel(sql, original.id, actor, true));
      assertRevision(current.revision!, input.expectedRevision);
      if (!input.memberIds.includes(actor.id)) throw new WorkspaceManagementError(422, 'CHANNEL_ADMIN_REQUIRED', 'Keep yourself in this channel while changing its members.');
      const selected: Actor[] = [];
      for (const id of input.memberIds) {
        const value = await getEntity(sql, 'actor', id);
        if (!value) throw new WorkspaceManagementError(422, 'INVALID_CHANNEL_MEMBER', 'Choose active people or agents eligible for this channel’s visibility.');
        const member = ActorSchema.parse(value);
        const permission = await membership(sql, member, current.scope);
        assertScope(current.scope, permission.scope);
        if (member.kind === 'service' || permission.role === 'service' || (current.visibility === 'internal' && permission.role === 'guest')) throw new WorkspaceManagementError(422, 'INVALID_CHANNEL_MEMBER', 'Choose active people or agents eligible for this channel’s visibility.');
        selected.push(member);
      }
      const changed = current.memberIds.length !== input.memberIds.length || current.memberIds.some(id => !input.memberIds.includes(id));
      // Repair a stale ACL half in the same command, including revoked members.
      const permissions = (await listEntities<Membership>(sql, 'membership', current.scope.engagementId)).filter(permission => sameScope(permission.scope, current.scope));
      const updates = permissions.filter(permission => permission.channelIds.includes(current.id) !== (!permission.revokedAt && input.memberIds.includes(permission.actorId)));
      if (!changed && !updates.length) return { channel: current };
      const result = ChannelSchema.parse({ ...current, memberIds: input.memberIds, revision: current.revision! + 1, updatedAt: now() });
      await putEntity(sql, 'channel', result);
      for (const permission of updates) await putEntity(sql, 'membership', MembershipSchema.parse({ ...permission, revision: permission.revision + 1,
        channelIds: !permission.revokedAt && input.memberIds.includes(permission.actorId) ? [...permission.channelIds, current.id] : permission.channelIds.filter(id => id !== current.id) }));
      await services.channelMembersChanged(sql, current, actor, selected.filter(member => !current.memberIds.includes(member.id) || updates.some(permission => permission.actorId === member.id && !permission.channelIds.includes(current.id))));
      await appendEvent(sql, { type: 'channel.updated', scope: result.scope, aggregateId: result.id, payload: { channelId: result.id } });
      return { channel: result };
    }, (sql) => administrator(sql, actor, original.scope)));
  });

  async function items(sql: SqlConnection, scope: Scope, actor: ActorRef): Promise<{ items: AttentionItem[]; nativeAvailable: boolean }> {
    await membership(sql, actor, scope);
    const messages = await listEntities<MessageRevision>(sql, 'message', scope.engagementId);
    const roots = new Map(messages.filter((message) => message.id === message.threadId).map((message) => [message.id, message]));
    const result: AttentionItem[] = [];
    async function add(value: Omit<AttentionItem, 'id' | 'recipientId' | 'readState' | 'revision'>) {
      assertScope(scope, value.scope);
      const id = attentionId(actor, scope, value.source.kind, value.source.id);
      const raw = await getEntity(sql, 'personal-attention', id);
      const personal = raw ? PersonalAttentionSchema.parse(raw) : undefined;
      if (personal) {
        assertScope(scope, personal.scope);
        if (personal.recipientId !== actor.id || personal.source.kind !== value.source.kind || personal.source.id !== value.source.id) throw new WorkspaceManagementError(403, 'ACCESS_DENIED', 'The personal attention record belongs to another recipient or source.');
      }
      result.push(AttentionItemSchema.parse({ ...value, id, recipientId: actor.id, revision: personal?.revision ?? 0,
        readState: personal?.source.revision === value.source.revision ? personal.readState : 'unread' }));
    }
    for (const message of messages) {
      if (message.author.id === actor.id) continue;
      const kind = message.mentions.includes(actor.id) ? 'mention' : message.threadId !== message.id && roots.get(message.threadId)?.author.id === actor.id ? 'thread-reply' : null;
      if (!kind || !await visible(sql, actor, 'message', message.id)) continue;
      const room = await channel(sql, message.channelId, actor);
      await add({ scope: message.scope, kind, source: { kind: 'message', id: message.id, revision: message.revision },
        title: kind === 'mention' ? `Mention in ${room.name}` : `Reply in ${room.name}`, summary: message.body.slice(0, 2_000), author: message.author,
        createdAt: message.editedAt ?? message.createdAt, destination: { kind: 'conversation', channelId: message.channelId, threadId: message.threadId, messageId: message.id }, actionState: 'informational' });
    }
    for (const work of await listEntities<WorkItem>(sql, 'work', scope.engagementId)) {
      if (['completed', 'cancelled'].includes(work.status)) continue;
      const kind = work.assignee.id === actor.id ? 'assignment' : work.accountableOwner.id === actor.id && ['blocked', 'failed', 'verifying', 'waiting-for-decision', 'rework'].includes(work.status) ? 'work-attention' : null;
      if (!kind || !await visible(sql, actor, 'work', work.id)) continue;
      await add({ scope: work.scope, kind, source: { kind: 'work', id: work.id, revision: work.revision }, title: work.title,
        summary: kind === 'assignment' ? `Assigned to you · ${work.status.replaceAll('-', ' ')}` : `You are accountable · ${work.status.replaceAll('-', ' ')}`,
        createdAt: work.updatedAt, destination: { kind: 'work', workItemId: work.id }, actionState: 'needs-action' });
    }
    const native = await services.nativeAttention?.(sql, scope, actor);
    for (const item of native?.items ?? []) await add(item);
    return { items: result.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)), nativeAvailable: native?.available ?? true };
  }
  app.get('/api/client-spaces/:id/inbox', async (context) => database.transaction(async (connection) => {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const sql = entitySnapshotReader(connection);
    const actor = context.get('actor');
    const clientSpaceId = context.req.param('id');
    const engagements = (await listEntities<Engagement>(sql, 'engagement')).filter((entry) => entry.scope.clientSpaceId === clientSpaceId);
    const authorized: Engagement[] = [];
    for (const engagement of engagements) if (await visible(sql, actor, 'engagement', engagement.id)) authorized.push(engagement);
    if (!authorized.length) throw new WorkspaceManagementError(403, 'ACCESS_DENIED', 'This client-space inbox is outside your current memberships.');
    const attention: AttentionItem[] = [];
    let nativeAttentionAvailable = true;
    for (const engagement of authorized) {
      const current = await items(sql, engagement.scope, actor);
      attention.push(...current.items); nativeAttentionAvailable &&= current.nativeAvailable;
    }
    attention.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    return context.json(AttentionInboxSchema.parse({ clientSpaceId, recipientId: actor.id, items: attention, nativeAttentionAvailable,
      ...(!nativeAttentionAvailable ? { nativeAttentionNotice: 'Native agent approvals could not be checked. Your other Inbox items are current; refresh to check pending agent requests.' } : {}) }));
  }));
  app.post('/api/engagements/:id/inbox/:itemId', async (context) => {
    const actor = context.get('actor');
    const engagement = await entity<Engagement>(database, 'engagement', context.req.param('id'), actor);
    const input = await parse(context, ResolveAttentionSchema);
    const itemId = context.req.param('itemId');
    async function current(sql: SqlConnection) {
      const item = (await items(sql, engagement.scope, actor)).items.find((entry) => entry.id === itemId);
      if (!item) throw new WorkspaceManagementError(404, 'ATTENTION_UNAVAILABLE', 'This attention item is no longer available to you. Refresh your inbox.');
      return item;
    }
    return context.json(await command(context, engagement.scope, input, async (sql) => {
      const item = await current(sql);
      if (item.source.revision !== input.sourceRevision || item.revision !== input.expectedRevision) throw new WorkspaceManagementError(409, 'STALE_ATTENTION', 'This attention item changed. Refresh it before marking its current revision.');
      const changed = AttentionItemSchema.parse({ ...item, readState: input.readState, revision: item.revision + 1 });
      await putEntity(sql, 'personal-attention', PersonalAttentionSchema.parse({ id: item.id, scope: item.scope, recipientId: actor.id, source: item.source, readState: input.readState, revision: changed.revision, updatedAt: now() }));
      await appendEvent(sql, { type: 'attention.updated', scope: item.scope, aggregateId: item.id, payload: { recipientId: actor.id, sourceKind: item.source.kind, sourceId: item.source.id } });
      return { item: changed };
    }, async (sql) => { await current(sql); }, true));
  });
}
