import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import * as oidc from 'openid-client';
import { z } from 'zod';
import type { Actor, Channel, Membership, Scope } from '@coform/contracts';
import { assertHumanAdministrator, assertMembership, defaultAgencyTeam, sameScope } from '@coform/domain';
import { provisionAgencyTeam } from './agency-team.js';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type Row, type SqlConnection } from '@coform/persistence';

export const OidcConfigurationSchema = z.strictObject({
  issuer: z.url(), clientId: z.string().min(1).max(500), clientSecret: z.string().min(1).max(4096),
  redirectUri: z.url(), bootstrapEmail: z.email().max(320).transform(value => value.toLowerCase()),
  label: z.string().trim().min(1).max(80).default('your team account'),
});
export type OidcConfiguration = z.infer<typeof OidcConfigurationSchema>;
export type OidcFetch = oidc.CustomFetch;
type Environment = { Variables: { actor: Actor } };
type ApiContext = Context<Environment>;
type Installation = { id: string; ownerId: string; configuredAt?: string; scope?: Scope };
type LoginTransaction = Row & { code_verifier: string; nonce: string; invitation_hash: string | null; issuer: string };
type Invitation = Row & { id: string; email: string; issuer: string; scope: Scope; role: 'admin' | 'member' | 'guest'; channel_ids: string[]; invited_by: string; expires_at: Date | string; accepted_at: Date | string | null; revoked_at: Date | string | null };
export class AuthenticationError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 409 | 503, readonly code: string, message: string) { super(message); }
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const emailSchema = z.email().max(320).transform(value => value.toLowerCase());
const authLock = 782816;
const sessionAge = 43_200;
const publicPaths = new Set(['/api/auth/config', '/api/auth/oidc/start', '/api/auth/oidc/callback']);
export const publicAuthenticationPath = (path: string) => publicPaths.has(path);

/** Tokens stay on the server. The browser receives only a random, revocable session. */
export async function issueSession(sql: SqlConnection, context: ApiContext, actor: Actor, secure: boolean): Promise<void> {
  const previous = getCookie(context, 'coform_session');
  if (previous) await sql.query('DELETE FROM sessions WHERE token_hash = $1', [hash(previous)]);
  const token = secret();
  await sql.query('INSERT INTO sessions (token_hash,actor_id,expires_at) VALUES ($1,$2,$3)', [hash(token), actor.id, new Date(Date.now() + sessionAge * 1000).toISOString()]);
  setCookie(context, 'coform_session', token, { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: sessionAge });
}

export async function onboardingState(sql: SqlConnection, actor: Actor) {
  const installation = await getEntity<Installation>(sql, 'installation', 'private-team');
  return { required: installation?.ownerId === actor.id && !installation.configuredAt };
}

export function registerAuthentication(app: Hono<Environment>, deps: {
  database: Database; parse: <T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number) => Promise<T>;
  assertSession: (context: ApiContext, sql: SqlConnection) => Promise<void>;
  command: <T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>) => Promise<T>;
}, options: { oidc?: OidcConfiguration; webOrigin: string; secureCookies: boolean; localTokensEnabled: boolean;
  /** Isolated local identity-provider transport for integration tests; never an environment option. */
  oidcFetch?: OidcFetch;
}) {
  const { database } = deps;
  const settings = options.oidc && OidcConfigurationSchema.parse(options.oidc);
  const webOrigin = options.webOrigin.split(',')[0]!.trim();
  if (settings) {
    const redirect = new URL(settings.redirectUri);
    if (new URL(settings.issuer).protocol !== 'https:' || redirect.pathname !== '/api/auth/oidc/callback' || redirect.search || redirect.hash || redirect.username || redirect.password) throw new Error('OIDC requires an HTTPS issuer and a fixed /api/auth/oidc/callback redirect URI.');
    if (redirect.origin !== new URL(webOrigin).origin) throw new Error('OIDC redirect and primary WEB_ORIGIN must share an origin.');
    if (redirect.protocol !== 'https:' && !(['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname) && redirect.protocol === 'http:')) throw new Error('OIDC redirect requires HTTPS outside localhost.');
    if (redirect.protocol === 'https:' && !options.secureCookies) throw new Error('OIDC over HTTPS requires secure cookies.');
  }
  let configuration: Promise<oidc.Configuration> | undefined;
  function configured() {
    if (!settings) throw new AuthenticationError(503, 'IDENTITY_UNCONFIGURED', 'Your administrator must configure team sign-in.');
    configuration ??= oidc.discovery(new URL(settings.issuer), settings.clientId, settings.clientSecret, undefined, {
      execute: [oidc.enableNonRepudiationChecks],
      ...(options.oidcFetch ? { [oidc.customFetch]: options.oidcFetch } : {}),
      timeout: 10,
    }).catch(error => { configuration = undefined; throw error; });
    return configuration;
  }
  async function administrator(sql: SqlConnection, actor: Actor, scope: Scope) {
    const membership = assertMembership(actor, await listEntities<Membership>(sql, 'membership', scope.engagementId), scope);
    assertHumanAdministrator(actor, membership);
    return membership;
  }
  async function invitationChannels(sql: SqlConnection, invite: Pick<Invitation, 'scope' | 'role' | 'channel_ids' | 'invited_by'>) {
    const inviter = await getEntity<Actor>(sql, 'actor', invite.invited_by);
    if (!inviter) throw new AuthenticationError(403, 'INVITATION_UNAVAILABLE', 'This invitation is no longer available.');
    const permission = await administrator(sql, inviter, invite.scope);
    const channels: Channel[] = [];
    for (const id of invite.channel_ids) {
      const channel = await getEntity<Channel>(sql, 'channel', id);
      if (!channel || !sameScope(channel.scope, invite.scope) || channel.archivedAt || !permission.channelIds.includes(id) || !channel.memberIds.includes(inviter.id) || (invite.role === 'guest' && channel.visibility !== 'client')) throw new AuthenticationError(403, 'INVITATION_UNAVAILABLE', 'The invitation includes a channel that is no longer available.');
      channels.push(channel);
    }
    return channels;
  }
  async function admit(sql: SqlConnection, claims: { sub: string; email: string; name?: string }, invitationHash: string | null): Promise<Actor> {
    await sql.query('SELECT pg_advisory_xact_lock($1)', [authLock]);
    const identities = await sql.query<{ actor_id: string }>('SELECT actor_id FROM identities WHERE issuer = $1 AND subject = $2', [settings!.issuer, claims.sub]);
    let actor = identities[0] ? await getEntity<Actor>(sql, 'actor', identities[0].actor_id) : undefined;
    const installation = await getEntity<Installation>(sql, 'installation', 'private-team');
    let invite: Invitation | undefined;
    let channels: Channel[] = [];
    if (invitationHash) {
      [invite] = await sql.query<Invitation>('SELECT * FROM invitations WHERE token_hash = $1 AND expires_at > clock_timestamp() AND accepted_at IS NULL AND revoked_at IS NULL FOR UPDATE', [invitationHash]);
      if (!invite || invite.issuer !== settings!.issuer || invite.email !== claims.email) throw new AuthenticationError(403, 'INVITATION_UNAVAILABLE', 'Sign in using the account invited by your team.');
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [invite.scope.engagementId]);
      channels = await invitationChannels(sql, invite);
    }
    const bootstrap = !installation && claims.email === settings!.bootstrapEmail && (await listEntities(sql, 'membership')).length === 0 && (await listEntities(sql, 'engagement')).length === 0;
    if (!actor && !invite && !bootstrap) throw new AuthenticationError(403, 'INVITATION_REQUIRED', 'Ask your administrator for a team invitation.');
    if (!actor) {
      actor = { id: `human-${randomUUID()}`, kind: 'human', name: claims.name?.trim().slice(0, 120) || claims.email, role: invite?.role === 'guest' ? 'Client reviewer' : 'Team member', availability: 'active' };
      await putEntity(sql, 'actor', actor, true);
      await sql.query('INSERT INTO identities (issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', [settings!.issuer, claims.sub, actor.id, claims.email]);
    }
    if (actor.kind !== 'human') throw new AuthenticationError(403, 'IDENTITY_INVALID', 'This identity cannot sign in.');
    if (bootstrap) await putEntity(sql, 'installation', { id: 'private-team', ownerId: actor.id }, true);
    if (invite) {
      const memberships = await listEntities<Membership>(sql, 'membership', invite.scope.engagementId);
      const existing = memberships.find(entry => entry.actorId === actor!.id && !entry.revokedAt);
      // An invitation can never silently replace or elevate an existing membership.
      if (existing) throw new AuthenticationError(409, 'ALREADY_MEMBER', 'This account already belongs to the engagement.');
      const membership: Membership = { id: `membership-${randomUUID()}`, actorId: actor.id, scope: invite.scope, role: invite.role, channelIds: invite.channel_ids, revision: 1 };
      await putEntity(sql, 'membership', membership, true);
      for (const channel of channels) await putEntity(sql, 'channel', { ...channel, revision: (channel.revision ?? 1) + 1, memberIds: [...new Set([...channel.memberIds, actor.id])] });
      await sql.query('UPDATE invitations SET accepted_at = clock_timestamp(), accepted_by = $2 WHERE id = $1', [invite.id, actor.id]);
      await appendEvent(sql, { type: 'membership.created', scope: invite.scope, aggregateId: membership.id, payload: { actorId: actor.id, role: invite.role } });
    } else if (!bootstrap && !(installation?.ownerId === actor.id && !installation.configuredAt) && !(await listEntities<Membership>(sql, 'membership')).some(entry => entry.actorId === actor!.id && !entry.revokedAt)) {
      throw new AuthenticationError(403, 'MEMBERSHIP_REQUIRED', 'Your account no longer has access to this workspace.');
    }
    return actor;
  }

  app.get('/api/auth/config', context => context.json({ oidc: settings ? { label: settings.label } : null, localTokensEnabled: options.localTokensEnabled }));
  app.post('/api/auth/oidc/start', async context => {
    const body = await deps.parse(context, z.strictObject({ invitation: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional() }), 2048);
    const config = await configured();
    const state = oidc.randomState(); const nonce = oidc.randomNonce(); const verifier = oidc.randomPKCECodeVerifier(); const browser = secret();
    await database.transaction(async sql => {
      await sql.query('DELETE FROM login_transactions WHERE expires_at <= clock_timestamp()');
      const previous = getCookie(context, 'coform_login');
      if (previous) await sql.query('DELETE FROM login_transactions WHERE browser_hash = $1', [hash(previous)]);
      await sql.query('INSERT INTO login_transactions (state_hash,browser_hash,code_verifier,nonce,invitation_hash,issuer,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)', [hash(state), hash(browser), verifier, nonce, body.invitation ? hash(body.invitation) : null, settings!.issuer, new Date(Date.now() + 600_000).toISOString()]);
    });
    setCookie(context, 'coform_login', browser, { httpOnly: true, secure: options.secureCookies, sameSite: 'Lax', path: '/api/auth/oidc', maxAge: 600 });
    const url = oidc.buildAuthorizationUrl(config, { redirect_uri: settings!.redirectUri, response_type: 'code', scope: 'openid email profile', state, nonce, code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256' });
    return context.json({ url: url.href });
  });
  app.get('/api/auth/oidc/callback', async context => {
    const browser = getCookie(context, 'coform_login');
    deleteCookie(context, 'coform_login', { path: '/api/auth/oidc', secure: options.secureCookies, sameSite: 'Lax' });
    try {
      const state = context.req.query('state');
      if (!browser || !state || state.length > 256) throw new AuthenticationError(401, 'LOGIN_EXPIRED', 'Restart sign-in from this browser.');
      const [transaction] = await database.query<LoginTransaction>('DELETE FROM login_transactions WHERE state_hash = $1 AND browser_hash = $2 AND expires_at > clock_timestamp() RETURNING *', [hash(state), hash(browser)]);
      if (!transaction || transaction.issuer !== settings?.issuer) throw new AuthenticationError(401, 'LOGIN_EXPIRED', 'Restart sign-in from this browser.');
      const config = await configured();
      const callback = new URL(settings!.redirectUri); callback.search = new URL(context.req.url).search;
      const tokens = await oidc.authorizationCodeGrant(config, callback, { pkceCodeVerifier: transaction.code_verifier, expectedState: state, expectedNonce: transaction.nonce, idTokenExpected: true });
      const claims = tokens.claims();
      if (!claims || claims.email_verified !== true || typeof claims.email !== 'string') throw new AuthenticationError(403, 'VERIFIED_EMAIL_REQUIRED', 'Your identity provider must verify your email address.');
      const email = emailSchema.parse(claims.email);
      await database.transaction(async sql => {
        const actor = await admit(sql, { sub: claims.sub, email, ...(typeof claims.name === 'string' ? { name: claims.name } : {}) }, transaction.invitation_hash);
        await issueSession(sql, context, actor, options.secureCookies);
      });
      return context.redirect(webOrigin);
    } catch (error) {
      const code = error instanceof AuthenticationError ? error.code : 'SIGN_IN_FAILED';
      return context.redirect(`${webOrigin}/?authError=${encodeURIComponent(code)}`);
    }
  });
  app.post('/api/onboarding', async context => {
    const input = await deps.parse(context, z.strictObject({ organizationName: z.string().trim().min(1).max(120), workspaceName: z.string().trim().min(1).max(120), clientName: z.string().trim().min(1).max(120), engagementName: z.string().trim().min(1).max(120) }), 4096);
    const result = await database.transaction(async sql => {
      await sql.query('SELECT pg_advisory_xact_lock($1)', [authLock]);
      await deps.assertSession(context, sql);
      const installation = await getEntity<Installation>(sql, 'installation', 'private-team');
      const actor = context.get('actor');
      if (!installation || installation.ownerId !== actor.id) throw new AuthenticationError(403, 'OWNER_REQUIRED', 'Only the initial installation owner can complete setup.');
      if (installation.configuredAt) {
        // Older bootstrap upserts retained empty scope indexes. An explicit
        // initial-owner replay may repair that exact defect without rewriting
        // the record, timestamps, events, or another installation's authority.
        if (installation.scope) await sql.query(
          "UPDATE entities SET client_id=$1,engagement_id=$2 WHERE kind='installation' AND id='private-team' AND client_id='' AND engagement_id='' AND body=$3::jsonb",
          [installation.scope.clientId, installation.scope.engagementId, JSON.stringify(installation)],
        );
        return { scope: installation.scope };
      }
      const scope: Scope = { organizationId: `org-${randomUUID()}`, workspaceId: `workspace-${randomUUID()}`, clientId: `client-${randomUUID()}`, clientSpaceId: `space-${randomUUID()}`, engagementId: `eng-${randomUUID()}` };
      await putEntity(sql, 'organization', { id: scope.organizationId, name: input.organizationName }, true);
      await putEntity(sql, 'workspace', { id: scope.workspaceId, organizationId: scope.organizationId, name: input.workspaceName }, true);
      await putEntity(sql, 'client', { id: scope.clientId, organizationId: scope.organizationId, name: input.clientName }, true);
      await putEntity(sql, 'engagement', { id: scope.engagementId, scope, name: input.engagementName, clientName: input.clientName, description: '' }, true);
      const createdAt = new Date().toISOString();
      const channels: Channel[] = ['general', 'discovery', 'design', 'engineering', 'releases'].map(name => ({ id: `channel-${randomUUID()}`, scope, name, description: '', visibility: 'internal', memberIds: [actor.id], revision: 1, createdAt }));
      for (const channel of channels) await putEntity(sql, 'channel', channel, true);
      await putEntity(sql, 'membership', { id: `membership-${randomUUID()}`, actorId: actor.id, scope, role: 'admin', channelIds: channels.map(channel => channel.id), revision: 1 } satisfies Membership, true);
      // The scope and its rooms were created above in this transaction; no retained history exists.
      await provisionAgencyTeam(sql, { scope, owner: actor, definition: defaultAgencyTeam, channels, channelMembersChanged: async () => {} });
      await putEntity(sql, 'installation', { ...installation, configuredAt: createdAt, scope });
      await appendEvent(sql, { type: 'engagement.created', scope, aggregateId: scope.engagementId, payload: { actorId: actor.id } });
      return { scope };
    });
    return context.json(result, 201);
  });
  app.get('/api/engagements/:id/invitations', async context => database.transaction(async sql => {
    await sql.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ ONLY');
    await sql.query("SET LOCAL statement_timeout = '10s'");
    // Writers (including invitation acceptance) take the exclusive engagement
    // lock. This read never acquires authLock, so it cannot invert that order.
    await sql.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', [context.req.param('id')]);
    const engagement = await getEntity<{ id: string; scope: Scope }>(sql, 'engagement', context.req.param('id'));
    if (!engagement) throw new AuthenticationError(403, 'ACCESS_DENIED', 'This engagement is unavailable.');
    await administrator(sql, context.get('actor'), engagement.scope);
    const invitations = await sql.query<Invitation>('SELECT id,email,role,channel_ids,expires_at,accepted_at,revoked_at FROM invitations WHERE scope->>\'engagementId\' = $1 ORDER BY created_at DESC LIMIT 100', [engagement.id]);
    const memberships = (await listEntities<Membership>(sql, 'membership', engagement.id)).filter(member => !member.revokedAt);
    const requestedReceipt = context.req.query('receiptId');
    let receiptAccess: { id: string; available: boolean } | undefined;
    if (requestedReceipt !== undefined) {
      const id = z.string().min(1).max(128).parse(requestedReceipt);
      receiptAccess = { id, available: false };
      const [invitation] = await sql.query<Invitation>('SELECT * FROM invitations WHERE id = $1 AND scope->>\'engagementId\' = $2 AND expires_at > clock_timestamp() AND accepted_at IS NULL AND revoked_at IS NULL', [id, engagement.id]);
      if (invitation && invitation.invited_by === context.get('actor').id && sameScope(invitation.scope, engagement.scope)) {
        try { await invitationChannels(sql, invitation); receiptAccess.available = true; }
        catch (error) { if (!(error instanceof AuthenticationError && error.status === 403)) throw error; }
      }
    }
    if (receiptAccess?.available) {
      const current = await sql.query('SELECT id FROM invitations WHERE id = $1 AND expires_at > clock_timestamp() AND accepted_at IS NULL AND revoked_at IS NULL', [receiptAccess.id]);
      receiptAccess.available = current.length === 1;
    }
    // READ COMMITTED gives this final check the current session even when logout
    // happened while the channel walk was waiting. No cached session is reused.
    await deps.assertSession(context, sql);
    return context.json({ enabled: Boolean(settings), invitations, memberships, ...(receiptAccess ? { receiptAccess } : {}) });
  }));
  app.post('/api/engagements/:id/invitations', async context => {
    if (!settings) throw new AuthenticationError(503, 'IDENTITY_UNCONFIGURED', 'Configure team sign-in before inviting people.');
    const input = await deps.parse(context, z.strictObject({ email: emailSchema, role: z.enum(['admin', 'member', 'guest']), channelIds: z.array(z.string().min(1).max(128)).min(1).max(100) }), 16_384);
    const engagement = await getEntity<{ id: string; scope: Scope }>(database, 'engagement', context.req.param('id'));
    if (!engagement) throw new AuthenticationError(403, 'ACCESS_DENIED', 'This engagement is unavailable.');
    const receipt = await deps.command(context, engagement.scope, input, async (sql, actor) => {
      await administrator(sql, actor, engagement.scope);
      const invite = { id: `invitation-${randomUUID()}`, email: input.email, issuer: settings.issuer, scope: engagement.scope, role: input.role, channel_ids: [...new Set(input.channelIds)], invited_by: actor.id };
      await invitationChannels(sql, invite);
      const token = secret(); const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
      await sql.query('INSERT INTO invitations (id,token_hash,email,issuer,scope,role,channel_ids,invited_by,expires_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,$9)', [invite.id, hash(token), invite.email, invite.issuer, JSON.stringify(invite.scope), invite.role, JSON.stringify(invite.channel_ids), actor.id, expiresAt]);
      return { id: invite.id, email: invite.email, role: invite.role, expiresAt, url: `${webOrigin}/#invitation=${token}` };
    }, async sql => {
      await invitationChannels(sql, { scope: engagement.scope, role: input.role, channel_ids: [...new Set(input.channelIds)], invited_by: context.get('actor').id });
    });
    return context.json(receipt, 201);
  });
  app.delete('/api/engagements/:id/invitations/:invitationId', async context => {
    const engagement = await getEntity<{ id: string; scope: Scope }>(database, 'engagement', context.req.param('id'));
    if (!engagement) throw new AuthenticationError(403, 'ACCESS_DENIED', 'This engagement is unavailable.');
    return context.json(await deps.command(context, engagement.scope, {}, async (sql, actor) => {
      await administrator(sql, actor, engagement.scope);
      await sql.query('UPDATE invitations SET revoked_at = clock_timestamp() WHERE id = $1 AND scope->>\'engagementId\' = $2 AND accepted_at IS NULL', [context.req.param('invitationId'), engagement.id]);
      return { revoked: true };
    }, async sql => { await administrator(sql, context.get('actor'), engagement.scope); }));
  });
}
