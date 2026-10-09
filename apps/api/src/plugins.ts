import { createHash } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { coformPluginCatalog, ConfigurePluginSchema, InstallPluginSchema, PluginInstallationSchema, PluginManifestSchema, PluginVersionSchema,
  type Actor, type ActorRef, type Channel, type Membership, type PluginEntry, type PluginInstallation, type PluginManifest, type Scope } from '@coform/contracts';
import { assertHumanAdministrator, sameScope } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import { provisionAgencyTeam } from './agency-team.js';
import { WorkspaceManagementError } from './workspace-management.js';

type Environment = { Variables: { actor: Actor } };
type Services = {
  database: Database;
  assertSession(context: Context<Environment>, sql: SqlConnection): Promise<void>;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean): Promise<T>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean): Promise<Membership>;
  channelMembersChanged(sql: SqlConnection, room: Channel, actor: Actor, added: Actor[]): Promise<void>;
  command<T>(context: Context<Environment>, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: Context<Environment>, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
};
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const pluginManifestDigest = (manifest: PluginManifest) => hash(PluginManifestSchema.parse(manifest));
const installationId = (scope: Scope, pluginId: string) => hash([scope, pluginId]);
const fail = (status: 403 | 404 | 409, code: string, message: string): never => { throw new WorkspaceManagementError(status, code, message); };

export function registerPlugins(app: Hono<Environment>, services: Services) {
  const { database, entity, membership, command, parse } = services;
  async function permission(sql: SqlConnection, actor: ActorRef, scope: Scope, write = false) {
    const result = await membership(sql, actor, scope, write);
    if (result.role === 'guest' || actor.kind === 'service') fail(403, 'PLUGIN_ACCESS_DENIED', 'Plugins are available to this client’s internal team.');
    return result;
  }
  async function administrator(sql: SqlConnection, actor: Actor, scope: Scope) { assertHumanAdministrator(actor, await permission(sql, actor, scope, true)); }
  async function entry(sql: SqlConnection, installation: PluginInstallation): Promise<PluginEntry> {
    const version = PluginVersionSchema.parse(await getEntity(sql, 'plugin-version', installation.versionId));
    if (version.id !== installation.versionId || !sameScope(version.scope, installation.scope) || version.digest !== installation.digest || version.manifest.id !== installation.pluginId || pluginManifestDigest(version.manifest) !== version.digest) fail(409, 'PLUGIN_INTEGRITY', 'The retained plugin version does not match its installation.');
    return { installation, version };
  }
  app.get('/api/engagements/:id/plugins', async context => database.transaction(async sql => {
    context.header('Cache-Control', 'private, no-store');
    await sql.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ ONLY');
    await sql.query("SET LOCAL statement_timeout='10s'");
    await sql.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', [context.req.param('id')]);
    await services.assertSession(context, sql);
    const actor = context.get('actor'); const engagement = await entity<{ scope: Scope }>(sql, 'engagement', context.req.param('id'), actor);
    const access = await permission(sql, actor, engagement.scope);
    const installed: PluginEntry[] = [];
    for (const raw of await listEntities(sql, 'plugin-installation', engagement.scope.engagementId)) {
      const installation = PluginInstallationSchema.parse(raw);
      if (sameScope(installation.scope, engagement.scope)) installed.push(await entry(sql, installation));
    }
    await services.assertSession(context, sql);
    return context.json({ canManage: actor.kind === 'human' && access.role === 'admin', catalog: coformPluginCatalog, installed });
  }));
  app.post('/api/engagements/:id/plugins', async context => {
    const actor = context.get('actor'); const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), actor, true);
    const input = await parse(context, InstallPluginSchema, 128_000);
    const digest = pluginManifestDigest(input.manifest);
    if (digest !== input.expectedDigest) fail(409, 'PLUGIN_CHANGED', 'The plugin differs from the package you reviewed. Review it again before installing.');
    return context.json(await command(context, engagement.scope, input, async (sql, owner) => {
      await administrator(sql, owner, engagement.scope);
      const id = installationId(engagement.scope, input.manifest.id);
      const rawCurrent = await getEntity(sql, 'plugin-installation', id);
      const current = rawCurrent ? PluginInstallationSchema.parse(rawCurrent) : undefined;
      if (current) {
        if (current.id !== id || current.pluginId !== input.manifest.id || !sameScope(current.scope, engagement.scope)) fail(409, 'PLUGIN_INTEGRITY', 'The retained plugin installation has a conflicting identity.');
        await entry(sql, current);
      }
      if ((current?.revision ?? 0) !== input.expectedRevision) fail(409, 'PLUGIN_REVISION_CONFLICT', 'The installed plugin changed. Refresh and review its current version.');
      if (current?.digest === digest && current.enabled) return { ...await entry(sql, current), createdAgents: 0 };
      if (!current && (await listEntities(sql, 'plugin-installation', engagement.scope.engagementId)).length >= 40) fail(409, 'PLUGIN_LIMIT', 'This client already has 40 plugin installations.');
      const versionId = hash([engagement.scope, input.manifest.id, input.manifest.version]);
      const retained = await getEntity(sql, 'plugin-version', versionId);
      if (retained) {
        const previous = PluginVersionSchema.parse(retained);
        if (previous.id !== versionId || !sameScope(previous.scope, engagement.scope) || previous.manifest.id !== input.manifest.id || previous.manifest.version !== input.manifest.version || pluginManifestDigest(previous.manifest) !== previous.digest) fail(409, 'PLUGIN_INTEGRITY', 'The retained plugin package differs from its immutable identity or digest.');
        if (previous.digest !== digest) fail(409, 'PLUGIN_VERSION_CONFLICT', 'This plugin version already has different contents. The publisher must provide a new version.');
      }
      const changedAt = new Date().toISOString(); const changedBy = { id: owner.id, kind: owner.kind };
      const version = retained ? PluginVersionSchema.parse(retained) : PluginVersionSchema.parse({ id: versionId, scope: engagement.scope, manifest: input.manifest, digest, installedBy: changedBy, installedAt: changedAt });
      const team = input.manifest.team ? await provisionAgencyTeam(sql, { scope: engagement.scope, owner, definition: input.manifest.team, channelMembersChanged: services.channelMembersChanged }) : undefined;
      if (!retained) await putEntity(sql, 'plugin-version', version, true);
      const installation = PluginInstallationSchema.parse({ id, scope: engagement.scope, pluginId: input.manifest.id, revision: (current?.revision ?? 0) + 1, versionId, digest, enabled: true, changedBy, changedAt });
      await putEntity(sql, 'plugin-installation', installation);
      await appendEvent(sql, { type: 'plugin.installed', scope: engagement.scope, aggregateId: id, payload: { pluginId: input.manifest.id, version: input.manifest.version, digest } });
      return { installation, version, createdAgents: team?.created.length ?? 0 };
    }, sql => administrator(sql, actor, engagement.scope)), 201);
  });
  app.post('/api/engagements/:id/plugins/:pluginId/configuration', async context => {
    const actor = context.get('actor'); const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), actor, true);
    const input = await parse(context, ConfigurePluginSchema, 2000);
    return context.json(await command(context, engagement.scope, input, async (sql, owner) => {
      await administrator(sql, owner, engagement.scope);
      const id = installationId(engagement.scope, context.req.param('pluginId'));
      const raw = await getEntity(sql, 'plugin-installation', id);
      if (!raw) fail(404, 'PLUGIN_NOT_INSTALLED', 'This plugin is not installed for this client.');
      const current = PluginInstallationSchema.parse(raw);
      if (current.revision !== input.expectedRevision) fail(409, 'PLUGIN_REVISION_CONFLICT', 'The plugin changed. Refresh before changing its availability.');
      const installation = PluginInstallationSchema.parse({ ...current, enabled: input.enabled, revision: current.revision + 1, changedBy: { id: owner.id, kind: owner.kind }, changedAt: new Date().toISOString() });
      await putEntity(sql, 'plugin-installation', installation);
      await appendEvent(sql, { type: 'plugin.configured', scope: engagement.scope, aggregateId: id, payload: { pluginId: installation.pluginId, enabled: installation.enabled } });
      return entry(sql, installation);
    }, sql => administrator(sql, actor, engagement.scope)));
  });
}
