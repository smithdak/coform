import { createHash, randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { subscriptionRuntimeName, IdSchema, MessageRevisionSchema, ParticipationContextSchema, ParticipationJobSchema, ParticipationResultSchema, SharedParticipationPolicySchema, type Actor, type ActorRef, type Channel, type Membership, type MessageRevision, type ParticipationJob, type Scope, type SharedParticipationPolicy, type WorkItem } from '@coform/contracts';
import { agencyContextForActor, assertAgencyContextCurrent } from './agency-context.js';
import { assertHumanAdministrator, assertRevision, authorizeParticipation, DomainError, sameScope } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import type { ExecutionBudgets } from './budgets.js';
import type { SubscriptionPolicy } from './subscription.js';
import type { DocumentProviderPolicy } from './document-provider.js';

type Environment = { Variables: { actor: Actor } }; type ApiContext = Context<Environment>;
type Services = {
  database: Database; budgets: ExecutionBudgets; documentProvider: DocumentProviderPolicy; subscription: SubscriptionPolicy;
  channel(sql: SqlConnection, id: string, actor: ActorRef, write?: boolean): Promise<Channel>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean): Promise<Membership>;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean): Promise<T>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
};
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ref = ({ id, kind }: ActorRef): ActorRef => ({ id, kind });
const now = () => new Date().toISOString();
const denied = (message: string): never => { throw new DomainError('PARTICIPATION_DENIED', message); };
const active = (job: ParticipationJob) => job.status === 'queued' || job.status === 'running';
const policyId = (channelId: string, agentId: string) => `participation-${digest([channelId, agentId])}`;

/** Shared replies have their own durable attempts. They never execute work or import private sessions. */
export function registerParticipation(app: Hono<Environment>, services: Services) {
  const { database, budgets, documentProvider, subscription, channel, membership, entity, command, parse } = services;
  async function administrator(sql: SqlConnection, actor: Actor, room: Channel) {
    assertHumanAdministrator(actor, await membership(sql, actor, room.scope, true));
    await channel(sql, room.id, actor, true);
  }
  async function save(sql: SqlConnection, job: ParticipationJob) {
    const parsed = ParticipationJobSchema.parse(job);
    await putEntity(sql, 'participation-job', parsed);
    await appendEvent(sql, { type: 'participation.updated', scope: job.scope, aggregateId: job.id, payload: { channelId: job.channelId, threadId: job.threadId, status: job.status } });
    return parsed;
  }
  async function raw(sql: SqlConnection, id: string) {
    const value = await getEntity(sql, 'participation-job', id);
    if (!value) return denied('This shared response is unavailable.');
    return ParticipationJobSchema.parse(value);
  }
  async function authorize(sql: SqlConnection, job: ParticipationJob, checkContext = true, checkProvider = true) {
    if (checkProvider) { if (job.subscription) await subscription.authorize(sql, job, { kind: 'agent', id: job.agentId }, 'participation'); else await documentProvider.authorize(sql, job, { kind: 'agent', id: job.agentId }, 'participation'); }
    if (job.subscription) {
      const owner = { kind: 'human', id: job.subscription.connection.ownerId } as const;
      await channel(sql, job.channelId, owner);
      for (const message of job.context.messages) await entity(sql, 'message', message.id, owner);
      if (job.source.kind === 'assignment') await entity(sql, 'work', job.source.workItemId, owner);
    }
    const policy = SharedParticipationPolicySchema.parse(await getEntity(sql, 'participation-policy', job.policyId));
    if (policy.revision !== job.policyRevision || !sameScope(policy.scope, job.scope)) return denied('Shared response settings changed. Make a new request under the current policy.');
    authorizeParticipation(policy, { channelId: job.channelId, runId: job.id, source: job.requestedBy, mentionedActorIds: job.source.kind === 'mention' ? [job.agentId] : [], ...(job.source.kind === 'assignment' ? { assignedActorId: job.agentId } : {}), eventType: job.source.kind, causalDepth: 0, priorResponseCount: 0 });
    if (job.requestedBy.kind !== 'human') return denied('Only a human request can start a shared response.');
    const agent = await getEntity<Actor>(sql, 'actor', job.agentId);
    if (!agent || agent.kind !== 'agent' || agent.name !== job.context.agent.name || agent.role !== job.context.agent.role) return denied('The assigned agent identity changed.');
    await assertAgencyContextCurrent(sql, job.context.agencyContext, agent, job.scope, job.channelId);
    const room = await channel(sql, job.channelId, agent, true);
    await channel(sql, job.channelId, job.requestedBy, true);
    if (room.archivedAt || room.visibility !== 'internal' || !sameScope(room.scope, job.scope)) return denied('Shared responses require an active internal channel.');
    const source = await entity<MessageRevision>(sql, 'message', job.source.messageId, job.requestedBy);
    if (source.channelId !== job.channelId || source.threadId !== job.threadId || source.revision !== job.source.messageRevision) return denied('The source message changed; make a new request.');
    await channel(sql, job.channelId, source.author, true);
    if (job.source.kind === 'mention' && (source.author.id !== job.requestedBy.id || source.author.kind !== 'human' || source.causalDepth !== 0 || !source.mentions.includes(agent.id))) return denied('The retained human mention no longer authorizes this response.');
    for (const recorded of checkContext ? job.context.messages : []) {
      const current = await entity<MessageRevision>(sql, 'message', recorded.id, agent);
      if (current.channelId !== job.channelId || current.threadId !== job.threadId || current.revision !== recorded.revision || current.body !== recorded.body) return denied('The recorded thread context changed; make a new request.');
    }
    if (job.source.kind === 'assignment') {
      const work = await entity<WorkItem>(sql, 'work', job.source.workItemId, job.requestedBy);
      if (work.revision !== job.source.workRevision || work.assignee.id !== agent.id || work.assignee.kind !== 'agent' || work.accountableOwner.kind !== 'human' || work.origin?.messageId !== source.id || work.origin.messageRevision !== source.revision || work.origin.channelId !== room.id || work.origin.threadId !== job.threadId || checkContext && (work.title !== job.context.assignment?.title || work.objective !== job.context.assignment.objective)) return denied('The assignment changed; make a new authorized assignment.');
      await channel(sql, room.id, work.accountableOwner, true);
      // Do not move a task's restricted source context into a broader channel.
      const currentReaders = (await listEntities<Membership>(sql, 'membership', room.scope.engagementId)).filter(permission => !permission.revokedAt && permission.role !== 'guest' && sameScope(permission.scope, room.scope) && permission.channelIds.includes(room.id));
      for (const memberId of room.memberIds.filter(id => currentReaders.some(permission => permission.actorId === id))) {
        const reader = await getEntity<Actor>(sql, 'actor', memberId);
        if (reader) await entity(sql, 'work', work.id, reader);
      }
    }
    if (digest(job.context) !== job.contextDigest) return denied('The retained shared context failed its integrity check.');
    return { agent, room };
  }
  async function queue(sql: SqlConnection, policy: SharedParticipationPolicy, source: MessageRevision, actor: Actor, work?: WorkItem) {
    if (actor.kind !== 'human' || source.causalDepth !== 0 || source.author.kind !== 'human') return;
    const agent = await getEntity<Actor>(sql, 'actor', policy.agentId); if (agent?.kind !== 'agent') return;
    const id = `reply-${digest([policy.agentId, work ? 'assignment' : 'mention', work?.id ?? source.id, work?.revision ?? source.revision])}`;
    if (await getEntity(sql, 'participation-job', id)) return;
    const room = await channel(sql, source.channelId, actor);
    const thread = (await listEntities<MessageRevision>(sql, 'message', source.scope.engagementId)).filter(message => message.channelId === source.channelId && message.threadId === source.threadId && Date.parse(message.createdAt) <= Date.parse(source.createdAt)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const chosen: MessageRevision[] = [source]; let characters = source.body.length + (work?.objective.length ?? 0);
    for (const message of thread.filter(message => message.id !== source.id).reverse()) {
      if (chosen.length >= 12 || characters + message.body.length > 42_000) break;
      chosen.unshift(message); characters += message.body.length;
    }
    const messages = await Promise.all(chosen.map(async message => ({ id: message.id, revision: message.revision, body: message.body, authorName: (await getEntity<Actor>(sql, 'actor', message.author.id))?.name ?? 'Former participant' })));
    const fullContext = { agent: { id: agent.id, name: agent.name, role: agent.role }, agencyContext: await agencyContextForActor(sql, agent, source.scope, room.id), channelName: room.name, messages, omittedMessages: Math.max(0, thread.length - chosen.length), ...(work ? { assignment: { id: work.id, revision: work.revision, title: work.title, objective: work.objective } } : {}) };
    const accepted = ParticipationContextSchema.safeParse(fullContext);
    // Oversized requests remain valid human messages/tasks. Retain a bounded,
    // non-executable diagnostic snapshot and ask for a smaller new request.
    const context = accepted.success ? accepted.data : ParticipationContextSchema.parse({ ...fullContext, messages: messages.slice(-1).map(message => ({ ...message, body: message.body.slice(0, 2000) })), omittedMessages: Math.max(0, thread.length - 1), ...(work ? { assignment: { id: work.id, revision: work.revision, title: work.title, objective: work.objective.slice(0, 2000) } } : {}) });
    const job = ParticipationJobSchema.parse({ id, scope: source.scope, channelId: source.channelId, threadId: source.threadId, agentId: agent.id, requestedBy: ref(actor), policyId: policy.id, policyRevision: policy.revision, source: work ? { kind: 'assignment', workItemId: work.id, workRevision: work.revision, messageId: source.id, messageRevision: source.revision } : { kind: 'mention', messageId: source.id, messageRevision: source.revision }, context, contextDigest: digest(context), status: accepted.success ? 'queued' : 'blocked', summary: accepted.success ? 'Waiting for the shared response worker and engagement allowance.' : 'This request exceeds the shared response context allowance. The original message or task was saved; ask a shorter question to request a response.', fencingGeneration: 1, createdAt: now(), updatedAt: now() });
    try {
      const subscriptionBinding = await subscription.binding(sql, job.scope, { kind: 'agent', id: job.agentId }, 'participation');
      if (subscriptionBinding) job.subscription = subscriptionBinding;
      else { const binding = await documentProvider.binding(job.scope, { kind: 'agent', id: job.agentId }); if (binding) job.documentProvider = binding; }
      await authorize(sql, job, accepted.success, false);
      if (job.subscription) await subscription.admit(sql, job, { kind: 'agent', id: job.agentId }, 'participation');
      else await documentProvider.admit(sql, job, { kind: 'agent', id: job.agentId }, 'participation');
    }
    catch (error) { if (error instanceof Error && (error instanceof DomainError || 'status' in error && [403, 404].includes(Number(error.status)))) return; throw error; }
    await save(sql, job);
  }
  async function messageCreated(sql: SqlConnection, message: MessageRevision, actor: Actor) {
    if (actor.kind !== 'human' || message.author.kind !== 'human' || message.causalDepth !== 0) return;
    for (const agentId of [...new Set(message.mentions)]) {
      const policy = await getEntity<SharedParticipationPolicy>(sql, 'participation-policy', policyId(message.channelId, agentId));
      if (policy?.enabled && policy.respondToMentions) await queue(sql, SharedParticipationPolicySchema.parse(policy), message, actor);
    }
  }
  async function workAssigned(sql: SqlConnection, work: WorkItem, actor: Actor) {
    if (actor.kind !== 'human' || work.assignee.kind !== 'agent' || !work.origin) return;
    const source = await getEntity<MessageRevision>(sql, 'message', work.origin.messageId);
    if (!source || source.revision !== work.origin.messageRevision) return;
    const policy = await getEntity<SharedParticipationPolicy>(sql, 'participation-policy', policyId(source.channelId, work.assignee.id));
    if (policy?.enabled && policy.respondToAssignments) await queue(sql, SharedParticipationPolicySchema.parse(policy), source, actor, work);
  }
  const publicJob = (job: ParticipationJob) => ({ id: job.id, agentId: job.agentId, threadId: job.threadId, source: job.source, status: job.status, summary: job.summary, createdAt: job.createdAt, updatedAt: job.updatedAt, requestedBy: job.requestedBy, responseMessageId: job.responseMessageId });
  async function readJob(sql: SqlConnection, job: ParticipationJob, actor: ActorRef) {
    await channel(sql, job.channelId, actor);
    await entity(sql, 'message', job.source.messageId, actor);
    if (job.source.kind === 'assignment') await entity(sql, 'work', job.source.workItemId, actor);
  }
  app.get('/api/channels/:id/participation', async context => {
    const room = await channel(database, context.req.param('id'), context.get('actor'));
    const permission = await membership(database, context.get('actor'), room.scope);
    const jobs = [];
    for (const job of (await listEntities<ParticipationJob>(database, 'participation-job', room.scope.engagementId)).filter(job => job.channelId === room.id).slice(-100)) {
      try { await readJob(database, job, context.get('actor')); jobs.push(publicJob(job)); }
      catch (error) { if (!(error instanceof DomainError) && !(error instanceof Error && 'status' in error && [403, 404].includes(Number(error.status)))) throw error; }
    }
    return context.json({ policies: (await listEntities<SharedParticipationPolicy>(database, 'participation-policy', room.scope.engagementId)).filter(policy => policy.channelId === room.id), jobs, canConfigure: permission.role === 'admin' && context.get('actor').kind === 'human' });
  });
  app.put('/api/channels/:id/participation/:agentId', async context => {
    const room = await channel(database, context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: z.number().int().nonnegative(), enabled: z.boolean(), respondToMentions: z.boolean(), respondToAssignments: z.boolean() }));
    const id = policyId(room.id, context.req.param('agentId'));
    return context.json(await command(context, room.scope, { ...input, id }, async (sql, actor) => {
      const currentRoom = await channel(sql, room.id, actor, true); await administrator(sql, actor, currentRoom);
      if (currentRoom.visibility !== 'internal' || currentRoom.archivedAt) return denied('Shared agent replies can be enabled only in active internal channels.');
      const agent = await getEntity<Actor>(sql, 'actor', context.req.param('agentId'));
      if (!agent || agent.kind !== 'agent') return denied('Select an agent in this channel.');
      await channel(sql, room.id, agent, true);
      const prior = await getEntity<SharedParticipationPolicy>(sql, 'participation-policy', id);
      if (prior) assertRevision(prior.revision, input.expectedRevision); else if (input.expectedRevision !== 0) return denied('Refresh the current shared response settings.');
      const policy = SharedParticipationPolicySchema.parse({ id, scope: room.scope, agentId: agent.id, channelId: room.id, revision: (prior?.revision ?? 0) + 1, enabled: input.enabled, respondToMentions: input.respondToMentions, respondToAssignments: input.respondToAssignments, allowAgentTriggers: false, subscribedEventTypes: [], maxCausalDepth: 1, maxResponsesPerRun: 1, configuredBy: ref(actor), updatedAt: now() });
      await putEntity(sql, 'participation-policy', policy);
      for (const job of await listEntities<ParticipationJob>(sql, 'participation-job', room.scope.engagementId)) if (job.policyId === id && active(job)) { await budgets.fence(sql, job); await save(sql, { ...job, status: 'cancelled', summary: 'Shared response settings changed. A new human request is required.', updatedAt: now() }); }
      await appendEvent(sql, { type: 'participation.policy-updated', scope: room.scope, aggregateId: id, payload: { channelId: room.id } });
      return { policy };
    }, async sql => { await administrator(sql, context.get('actor'), await channel(sql, room.id, context.get('actor'), true)); }));
  });
  app.post('/api/participation/:id/cancel', async context => {
    const job = await raw(database, context.req.param('id')); await channel(database, job.channelId, context.get('actor'), true);
    const permission = async (sql: SqlConnection) => { const actor = context.get('actor'); await readJob(sql, job, actor); await channel(sql, job.channelId, actor, true); if (actor.kind !== 'human' || actor.id !== job.requestedBy.id && (await membership(sql, actor, job.scope, true)).role !== 'admin') return denied('Only the requesting human or an administrator can cancel this response.'); };
    return context.json(await command(context, job.scope, {}, async sql => { await permission(sql); const current = await raw(sql, job.id); if (!active(current)) return { job: publicJob(current) }; await budgets.fence(sql, current); return { job: publicJob(await save(sql, { ...current, status: 'cancelled', summary: 'Cancelled by a human. Provider charges may need reconciliation.', updatedAt: now() })) }; }, permission));
  });
  app.post('/api/internal/participation/poll', async context => {
    const { workerId } = await parse(context, z.strictObject({ workerId: IdSchema }));
    const candidates = (await listEntities<ParticipationJob>(database, 'participation-job')).filter(job => active(job) || job.budgetReservationId && !job.reservationClosedAt && job.executionDeadlineAt && Date.parse(job.executionDeadlineAt) <= Date.now()).sort((a, b) => (a.consideredAt ?? a.createdAt).localeCompare(b.consideredAt ?? b.createdAt)).slice(0, 25);
    const jobs: { id: string }[] = [];
    for (const candidate of candidates) await database.transaction(async sql => {
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [candidate.scope.engagementId]);
      let current = await raw(sql, candidate.id);
      if (!active(current)) {
        if (current.budgetReservationId && !current.reservationClosedAt && current.executionDeadlineAt && Date.parse(current.executionDeadlineAt) <= Date.now()) { await budgets.fence(sql, current); await budgets.reap(sql, current.scope); await putEntity(sql, 'participation-job', { ...current, reservationClosedAt: now() }); }
        return;
      }
      if (current.executionDeadlineAt && Date.parse(current.executionDeadlineAt) <= Date.now()) {
        await budgets.fence(sql, current); await budgets.reap(sql, current.scope);
        await save(sql, { ...current, status: 'blocked', reservationClosedAt: now(), summary: 'The shared response worker did not confirm an outcome before its deadline. Reconcile provider usage before a new request.', updatedAt: now() }); return;
      }
      try { await authorize(sql, current); }
      catch { await budgets.fence(sql, current); await save(sql, { ...current, status: 'cancelled', summary: 'The request, channel access, or participation policy changed.', updatedAt: now() }); return; }
      current = { ...current, consideredAt: now() }; await putEntity(sql, 'participation-job', current);
      if (current.status === 'queued' || current.workerId === workerId) jobs.push({ id: current.id });
    });
    return context.json({ jobs });
  });
  app.get('/api/internal/participation/:id', async context => context.json({ job: await raw(database, context.req.param('id')) }));
  app.post('/api/internal/participation/:id/dispatch', async context => {
    const job = await raw(database, context.req.param('id')); const input = await parse(context, z.strictObject({ workerId: IdSchema }));
    return context.json(await command(context, job.scope, input, async sql => {
      const current = await raw(sql, job.id); await authorize(sql, current);
      if (current.status !== 'queued' || current.workerId || current.budgetReservationId) return denied('This shared response attempt was already dispatched or ended.');
      const reservation = await budgets.admit(sql, { scope: job.scope, workItemId: job.source.kind === 'assignment' ? job.source.workItemId : job.source.messageId, executionId: job.id, executionKind: 'participation', fencingGeneration: 1, ...(current.documentProvider ? { documentProvider: current.documentProvider } : {}), ...(current.subscription ? { subscription: current.subscription } : {}) });
      const admitted = { ...current, budgetReservationId: reservation.id, attemptId: reservation.attemptId };
      const dispatched = await budgets.dispatch(sql, admitted, input.workerId);
      return { job: await save(sql, { ...admitted, workerId: input.workerId, executionDeadlineAt: dispatched.deadlineAt!, status: 'running', summary: 'Preparing one bounded response to the shared request.', updatedAt: now() }) };
    }, async sql => { await authorize(sql, await raw(sql, job.id)); }));
  });
  app.post('/api/internal/participation/:id/authority', async context => {
    const job = await raw(database, context.req.param('id')); const { workerId } = await parse(context, z.strictObject({ workerId: IdSchema }));
    return context.json(await database.transaction(async sql => { await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [job.scope.engagementId]); const current = await raw(sql, job.id); if (current.status !== 'running' || current.workerId !== workerId) return denied('The shared response is no longer running for this worker.'); await authorize(sql, current); await budgets.authorize(sql, current, workerId); return { authorized: true }; }));
  });
  app.post('/api/internal/participation/:id/result', async context => {
    const job = await raw(database, context.req.param('id')); const input = await parse(context, z.strictObject({ workerId: IdSchema, contextDigest: z.string(), result: ParticipationResultSchema }), 20_000);
    return context.json(await command(context, job.scope, input, async sql => {
      const current = await raw(sql, job.id); const { agent } = await authorize(sql, current);
      if (current.status !== 'running' || current.workerId !== input.workerId || current.contextDigest !== input.contextDigest) return denied('This result does not own a live shared response attempt.');
      await budgets.authorize(sql, current, input.workerId);
      const message = MessageRevisionSchema.parse({ id: randomUUID(), scope: current.scope, channelId: current.channelId, threadId: current.threadId, revision: 1, author: ref(agent), body: input.result.body, mentions: [], causalDepth: 1, runId: current.id, createdAt: now() });
      await putEntity(sql, 'message', message); await putEntity(sql, 'message-revision', { ...message, id: `${message.id}:1`, messageId: message.id }, true);
      await budgets.stopped(sql, current, null);
      const changed = await save(sql, { ...current, status: 'replied', reservationClosedAt: now(), summary: current.subscription ? 'Response posted using the account owner’s ChatGPT plan. Plan usage and monetary charges remain unmeasured by Coform.' : 'Response posted. Provider cost remains unreported until reconciled.', responseMessageId: message.id, runtime: input.result.runtime, usage: input.result.usage, updatedAt: now() });
      await appendEvent(sql, { type: 'message.created', scope: message.scope, aggregateId: message.id, payload: { message, channelId: message.channelId } });
      if (current.subscription) await subscription.authorize(sql, current, { kind: 'agent', id: current.agentId }, 'participation');
      return { job: changed };
    }, async sql => { const current = await raw(sql, job.id); await authorize(sql, current); if (current.workerId !== input.workerId || current.contextDigest !== input.contextDigest || current.subscription && input.result.runtime !== subscriptionRuntimeName(current.subscription.model) || current.documentProvider && input.result.runtime !== `${current.documentProvider.provider}:${current.documentProvider.model}`) return denied('This response belongs to another worker, context or provider.'); }));
  });
  app.post('/api/internal/participation/:id/stopped', async context => {
    const job = await raw(database, context.req.param('id')); const input = await parse(context, z.strictObject({ workerId: IdSchema, reason: z.enum(['unconfigured', 'uncertain', 'provider-failed']) }));
    return context.json(await command(context, job.scope, input, async sql => {
      const current = await raw(sql, job.id);
      if (current.status === 'replied') return { job: current };
      if (current.workerId && current.workerId !== input.workerId || !current.workerId && input.reason !== 'unconfigured') return denied('This stop receipt does not own the dispatched response.');
      if (current.budgetReservationId) {
        if (input.reason === 'uncertain') await budgets.fence(sql, current); else await budgets.stopped(sql, current, null);
      }
      return { job: await save(sql, { ...current, ...(current.budgetReservationId && input.reason !== 'uncertain' ? { reservationClosedAt: now() } : {}), status: current.status === 'cancelled' ? 'cancelled' : 'blocked', summary: input.reason === 'unconfigured' ? 'The shared response provider is not configured. Ask the installation administrator, then make a new request.' : input.reason === 'uncertain' ? 'An earlier provider invocation has an uncertain outcome. It will not be repeated automatically.' : 'The provider response did not complete with publishable authority. Review unknown usage before a new request.', updatedAt: now() }) };
    }));
  });
  return { messageCreated, workAssigned,
    async assertAddedReaders(sql: SqlConnection, room: Channel, readers: Actor[]) {
      if (!readers.length) return;
      for (const job of await listEntities<ParticipationJob>(sql, 'participation-job', room.scope.engagementId)) {
        if (job.channelId !== room.id || job.source.kind !== 'assignment' || !job.responseMessageId) continue;
        const work = await getEntity<WorkItem>(sql, 'work', job.source.workItemId);
        // Legacy replies retain a work revision, not an immutable work graph.
        // Never reconstruct its old sources from a later, narrower task.
        if (!sameScope(job.scope, room.scope) || !work || !sameScope(work.scope, room.scope) || work.revision !== job.source.workRevision) return false;
        for (const reader of readers) {
          try { await entity(sql, 'work', work.id, reader); }
          catch (error) {
            if (error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH'].includes(error.code) || error instanceof Error && 'status' in error && [403, 404].includes(Number(error.status))) return false;
            throw error;
          }
        }
      }
      return true;
    },
    async fenceChannel(sql: SqlConnection, room: Channel, reason: string) {
      for (const job of await listEntities<ParticipationJob>(sql, 'participation-job', room.scope.engagementId)) if (job.channelId === room.id && active(job)) {
        if (!sameScope(job.scope, room.scope)) return denied('The retained response belongs to another channel scope.');
        await budgets.fence(sql, job);
        await save(sql, { ...job, status: 'cancelled', summary: reason, updatedAt: now() });
      }
    },
    async activeAssignmentWorkIds(sql: SqlConnection, scope: Scope) {
      return new Set((await listEntities<ParticipationJob>(sql, 'participation-job', scope.engagementId)).filter(job => active(job) && sameScope(job.scope, scope) && job.source.kind === 'assignment').map(job => job.source.kind === 'assignment' ? job.source.workItemId : ''));
    },
    async fenceWork(sql: SqlConnection, work: WorkItem, reason: string) {
      for (const job of await listEntities<ParticipationJob>(sql, 'participation-job', work.scope.engagementId)) if (active(job) && job.source.kind === 'assignment' && job.source.workItemId === work.id) {
        if (!sameScope(job.scope, work.scope)) return denied('The retained response belongs to another work scope.');
        await budgets.fence(sql, job);
        await save(sql, { ...job, status: 'cancelled', summary: reason, updatedAt: now() });
      }
    },
  };
}
