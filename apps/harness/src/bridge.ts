import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { HarnessApprovalResponseSchema, HarnessCreateSessionSchema, HarnessPromptSchema, HarnessSessionUpdateSchema, ScopeSchema, type HarnessApproval, type HarnessLogin, type HarnessProvider, type Scope } from '@coform/contracts';
import { codexProvider } from './codex.js';
import { claudeProvider } from './claude.js';
import { nativeEnvironment, object } from './process.js';
import { fingerprint, HarnessStore, sameScope, type Receipt, type SessionRecord } from './store.js';
import { HarnessError, type BridgeRequest, type ExecutionReceipt, type HarnessConfiguration, type NativeApproval, type NativeEvent, type NativeProvider } from './types.js';
import { ensureWorkspace, planWorkspace } from './workspace.js';

const TurnBody = HarnessPromptSchema.extend({ execution: z.object({ attemptId: z.string().min(1), deadlineAt: z.string().datetime() }).strict() });
const RequestSchema = z.object({ actorId: z.string().min(1).max(200), scope: ScopeSchema, method: z.enum(['GET', 'POST', 'PATCH', 'DELETE']), path: z.string().startsWith('/').max(1000), body: z.unknown().optional(), idempotencyKey: z.string().min(1).max(240).optional() }).strict();
type ActiveTurn = { controller: AbortController; promise: Promise<void>; approvals: Map<string, (answer: { decision: 'approve' | 'deny'; answers?: Record<string, string[]> }) => void> };
type LoginRun = { state: HarnessLogin; cancel: () => Promise<void>; code?: (code: string) => Promise<void>; expires: ReturnType<typeof setTimeout> };
const revision = (actual: number, expected: number) => { if (actual !== expected) throw new HarnessError(409, 'REVISION_CONFLICT', 'This session changed. Refresh and review it before continuing.'); };

export async function createHarness(configuration: HarnessConfiguration, dependencies: {
  providers?: Record<HarnessProvider, NativeProvider>;
  authority?: (request: BridgeRequest, receipt: ExecutionReceipt) => Promise<void>;
  reportStopped?: (receipt: ExecutionReceipt) => Promise<void>;
  createWorkspace?: (project: HarnessConfiguration['projects'][number], path: string) => Promise<void>;
} = {}) {
  const store = new HarnessStore(configuration.directory); await store.initialize();
  const providers = dependencies.providers ?? { codex: codexProvider, claude: claudeProvider };
  const active = new Map<string, ActiveTurn>();
  const logins = new Map<string, LoginRun>();
  const connectionCache = new Map<string, { checkedAt: number; value: Awaited<ReturnType<NativeProvider['status']>> }>();
  const profile = async (actorId: string, provider: HarnessProvider) => { const path = join(configuration.directory, 'profiles', fingerprint(actorId), provider); await mkdir(path, { recursive: true, mode: 0o700 }); return path; };
  const binary = (provider: HarnessProvider) => configuration.binaries?.[provider] ?? provider;
  async function authorized(request: BridgeRequest, receipt: ExecutionReceipt) {
    if (Date.parse(receipt.deadlineAt) <= Date.now()) throw new HarnessError(403, 'EXECUTION_EXPIRED', 'This turn reached its maximum run time.');
    if (dependencies.authority) return dependencies.authority(request, receipt);
    if (!configuration.authority) throw new HarnessError(503, 'AUTHORITY_UNAVAILABLE', 'The harness cannot verify this execution allowance.');
    const response = await fetch(new URL(`/api/internal/harness/attempts/${encodeURIComponent(receipt.attemptId)}/authority`, configuration.authority.url), { headers: { Authorization: `Bearer ${configuration.authority.token}` }, signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new HarnessError(403, 'EXECUTION_REVOKED', 'Permission to continue this turn is no longer available.');
    const value = object(await response.json());
    if (value['authorized'] !== true || value['attemptId'] !== receipt.attemptId || value['deadlineAt'] !== receipt.deadlineAt) throw new HarnessError(403, 'EXECUTION_REVOKED', 'The current execution authority does not match this turn.');
  }
  async function reportStopped(receipt: ExecutionReceipt) {
    if (dependencies.reportStopped) return dependencies.reportStopped(receipt);
    if (!configuration.authority) return;
    const response = await fetch(new URL(`/api/internal/harness/attempts/${encodeURIComponent(receipt.attemptId)}/receipt`, configuration.authority.url), { method: 'POST', headers: { Authorization: `Bearer ${configuration.authority.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': `stop:${receipt.attemptId}` }, body: JSON.stringify(receipt), signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('The API has not acknowledged this stopped execution receipt.');
  }
  async function connection(actorId: string, provider: HarnessProvider, fresh = false) {
    const key = `${actorId}:${provider}`, cached = connectionCache.get(key);
    if (!fresh && cached && Date.now() - cached.checkedAt < 15_000) return cached.value;
    const value = await providers[provider].status({ binary: binary(provider), profilePath: await profile(actorId, provider) });
    connectionCache.set(key, { checkedAt: Date.now(), value }); return value;
  }
  async function emit(request: BridgeRequest, id: string, event: NativeEvent) {
    await store.exclusive(id, async () => { const record = await store.load(id, request.actorId, request.scope); await store.append(record, event); });
  }
  async function requestApproval(request: BridgeRequest, id: string, turnId: string, input: NativeApproval) {
    const running = active.get(id);
    if (!running || running.controller.signal.aborted) return { decision: 'deny' as const };
    const approval: HarnessApproval = { ...input, id: randomUUID(), sessionId: id, turnId, revision: 1, status: 'pending', createdAt: new Date().toISOString() };
    let settle!: (answer: { decision: 'approve' | 'deny'; answers?: Record<string, string[]> }) => void;
    const answered = new Promise<{ decision: 'approve' | 'deny'; answers?: Record<string, string[]> }>(resolve => { settle = resolve; });
    running.approvals.set(approval.id, settle);
    const stop = () => settle({ decision: 'deny' }); running.controller.signal.addEventListener('abort', stop, { once: true });
    try {
      await store.exclusive(id, async () => {
        const record = await store.load(id, request.actorId, request.scope);
        if (running.controller.signal.aborted || record.session.currentTurnId !== turnId) throw new HarnessError(409, 'TURN_STOPPED', 'This turn is no longer waiting for approval.');
        record.approvals.push(approval); record.session.status = 'waiting-approval'; record.session.revision++;
        await store.append(record, { kind: 'approval', turnId, itemId: approval.id, title: approval.title, text: approval.description, data: input.data, status: 'pending', operation: 'event' });
      });
      const answer = await answered;
      if (answer.decision === 'approve') {
        const record = await store.load(id, request.actorId, request.scope);
        const receipt = record.executionReceipts.find(item => item.turnId === turnId);
        if (!receipt) return { decision: 'deny' as const };
        await authorized(request, receipt);
      }
      return answer;
    } finally { running.approvals.delete(approval.id); running.controller.signal.removeEventListener('abort', stop); }
  }
  async function execute(request: BridgeRequest, id: string, turnId: string, text: string, controller: AbortController) {
    const initial = await store.load(id, request.actorId, request.scope);
    const receipt = initial.executionReceipts.find(item => item.turnId === turnId)!;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const deadline = setTimeout(() => controller.abort(new Error('Maximum run time reached.')), Math.max(1, Date.parse(receipt.deadlineAt) - Date.now()));
    let failure: unknown, started = false, stopped = true;
    try {
      await authorized(request, receipt);
      if (controller.signal.aborted) throw new Error('This turn was stopped before dispatch.');
      const ready = await connection(request.actorId, initial.session.provider, true);
      if (ready.status !== 'ready') throw new HarnessError(409, 'SUBSCRIPTION_REQUIRED', ready.message ?? 'Connect the selected subscription before starting this turn.');
      await authorized(request, receipt);
      if (controller.signal.aborted) throw new Error('This turn was stopped before dispatch.');
      await store.exclusive(id, async () => {
        const record = await store.load(id, request.actorId, request.scope);
        record.executionReceipts.find(item => item.turnId === turnId)!.status = 'running'; await store.save(record);
      });
      let checking = false;
      heartbeat = setInterval(() => {
        if (checking) return; checking = true;
        void authorized(request, receipt).catch(error => controller.abort(error)).finally(() => { checking = false; });
      }, 3000);
      const profilePath = await profile(request.actorId, initial.session.provider);
      await authorized(request, receipt);
      if (controller.signal.aborted) throw new Error('This turn was stopped before dispatch.');
      started = true; stopped = false;
      try {
        await providers[initial.session.provider].run({
          session: initial.session, turnId, text, deadlineAt: receipt.deadlineAt, cwd: initial.workspacePath, profilePath, binary: binary(initial.session.provider), signal: controller.signal,
          emit: event => emit(request, id, event),
          onSession: providerSessionId => store.exclusive(id, async () => { const record = await store.load(id, request.actorId, request.scope); record.session.providerSessionId = providerSessionId; await store.save(record); }),
          approve: input => requestApproval(request, id, turnId, input),
        });
        stopped = true;
      } catch (error) { stopped = !(error instanceof HarnessError && error.code === 'NATIVE_STOP_UNCONFIRMED'); throw error; }
    } catch (error) { failure = error; }
    finally {
      clearTimeout(deadline); clearInterval(heartbeat);
      for (const settle of active.get(id)?.approvals.values() ?? []) settle({ decision: 'deny' });
      let terminalReceipt: ExecutionReceipt | undefined;
      await store.exclusive(id, async () => {
        const record = await store.load(id, request.actorId, request.scope);
        const terminal = record.executionReceipts.find(item => item.turnId === turnId)!;
        terminal.status = stopped ? 'stopped' : 'uncertain';
        if (stopped) terminal.stoppedAt = new Date().toISOString();
        record.session.status = failure ? controller.signal.aborted ? 'interrupted' : 'failed' : 'idle';
        if (failure) record.session.error = failure instanceof Error ? failure.message : 'The native agent could not finish this turn.';
        else delete record.session.error;
        delete record.session.currentTurnId; record.session.revision++;
        for (const approval of record.approvals) if (approval.turnId === turnId && approval.status === 'pending') { approval.status = 'expired'; approval.revision++; }
        await store.append(record, { kind: failure ? 'error' : 'status', turnId, title: failure ? controller.signal.aborted ? 'Session stopped' : 'Turn failed' : 'Turn completed', text: failure ? record.session.error! : 'The native agent completed this turn.', data: { nativeProcessStarted: started, stopConfirmed: stopped }, status: failure ? controller.signal.aborted ? 'cancelled' : 'failed' : 'completed', operation: 'event' });
        terminalReceipt = terminal;
      });
      if (terminalReceipt?.status === 'stopped') {
        try { await reportStopped(terminalReceipt); }
        catch { await emit(request, id, { kind: 'status', turnId, title: 'Allowance refresh pending', text: 'The native process stopped. Its allowance receipt is retained; the API has not yet acknowledged it.', operation: 'event' }); }
      }
    }
  }
  function commandKey(request: BridgeRequest) {
    if (!request.idempotencyKey) throw new HarnessError(400, 'IDEMPOTENCY_REQUIRED', 'A stable command key is required.');
    return fingerprint([request.actorId, request.scope, request.method, request.path.split('?')[0], request.idempotencyKey]);
  }
  function checkReceipt(record: SessionRecord, key: string, digest: string) {
    const saved = record.commands?.[key];
    if (saved && saved.digest !== digest) throw new HarnessError(409, 'IDEMPOTENCY_CONFLICT', 'The same command key was used for a different action.');
    return saved;
  }
  function remember(record: SessionRecord, key: string, digest: string, response: unknown, status = 200): Receipt {
    const saved = { digest, response: structuredClone(response), status }; record.commands ??= {}; record.commands[key] = saved; return saved;
  }
  async function dispatch(raw: BridgeRequest): Promise<{ body: unknown; status: number }> {
    const request = RequestSchema.parse(raw);
    const url = new URL(request.path, 'http://harness.local');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const digest = fingerprint(request.body ?? null);
    const projects = configuration.projects.filter(project => sameScope(project.scope, request.scope));
    if (parts[0] === 'catalog' && request.method === 'GET') return { status: 200, body: { available: true, projects: projects.map(({ id, name }) => ({ id, name, description: 'Each session uses a separate checkout.' })), connections: await Promise.all((['codex', 'claude'] as const).map(provider => connection(request.actorId, provider))) } };
    if (parts[0] === 'connections') {
      const provider = z.enum(['codex', 'claude']).parse(parts[1]);
      if (parts[2] !== 'login') throw new HarnessError(404, 'NOT_FOUND', 'This connection action is unavailable.');
      const key = `${request.actorId}:${provider}`;
      if (request.method === 'GET') return { status: 200, body: logins.get(key)?.state ?? null };
      if (!['POST', 'DELETE'].includes(request.method) || parts.length > 4 || (parts[3] && parts[3] !== 'code') || (parts[3] === 'code' && request.method !== 'POST')) throw new HarnessError(404, 'NOT_FOUND', 'This connection action is unavailable.');
      const command = commandKey(request);
      const code = parts[3] === 'code' ? z.object({ code: z.string().trim().min(1).max(4096) }).strict().parse(request.body).code : undefined;
      if (request.method === 'POST' && !code) z.object({}).strict().parse(request.body);
      return store.exclusive(`login:${key}`, async () => {
        const saved = await store.commandReceipt(command, digest);
        if (saved) return { status: saved.status, body: saved.response };
        const previous = logins.get(key);
        const rememberLogin = async (state: HarnessLogin) => {
          const receipt = { digest, response: structuredClone(state), status: 200 };
          await store.saveCommand(command, receipt); return { status: receipt.status, body: receipt.response };
        };
        if (code && (!previous?.code || previous.state.status !== 'waiting')) throw new HarnessError(409, 'LOGIN_UNAVAILABLE', 'This connection is not waiting for a code. Start sign-in again.');
        if (request.method === 'POST' && !code && previous?.state.status === 'waiting') return rememberLogin(previous.state);
        // The durable uncertain receipt precedes any native start, input, or
        // cancellation. A lost response/restart never repeats that native action.
        const uncertain: HarnessLogin = { id: previous?.state.id ?? `login-${command.slice(0, 32)}`, provider, status: 'failed', message: 'The previous sign-in action has an unconfirmed outcome. Refresh the connection before starting another explicit sign-in action.' };
        await rememberLogin(uncertain);
        if (request.method === 'DELETE') {
          if (previous) { clearTimeout(previous.expires); await previous.cancel(); previous.state = { ...previous.state, status: 'cancelled' }; }
          return rememberLogin(previous?.state ?? { id: uncertain.id, provider, status: 'cancelled' });
        }
        if (code) { await previous!.code!(code); return rememberLogin(previous!.state); }
        if (previous) clearTimeout(previous.expires);
        let observed: HarnessLogin | undefined, current: LoginRun | undefined;
        const login = await providers[provider].login({ binary: binary(provider), profilePath: await profile(request.actorId, provider), onUpdate: state => {
          observed = state;
          if (current && logins.get(key) === current) current.state = state;
          connectionCache.delete(key);
        } });
        const expires = setTimeout(() => { void login.cancel().catch(() => { if (current) current.state = uncertain; }); }, 10 * 60_000);
        current = { state: observed ?? login.initial, cancel: login.cancel, ...(login.code ? { code: login.code } : {}), expires };
        logins.set(key, current);
        return rememberLogin(current.state);
      });
    }
    if (parts[0] !== 'sessions') throw new HarnessError(404, 'NOT_FOUND', 'This harness action is unavailable.');
    if (!parts[1]) {
      if (request.method === 'GET') return { status: 200, body: { sessions: await store.list(request.actorId, request.scope) } };
      if (request.method !== 'POST') throw new HarnessError(404, 'NOT_FOUND', 'This harness action is unavailable.');
      const body = HarnessCreateSessionSchema.parse(request.body), key = commandKey(request);
      const provider = z.enum(['codex', 'claude']).parse(body.connectionId);
      const project = projects.find(project => project.id === body.projectId);
      if (!project) throw new HarnessError(403, 'PROJECT_UNAVAILABLE', 'This project is not connected to the selected client space.');
      const id = `session-${key.slice(0, 32)}`;
      return store.exclusive(id, async () => {
        const saved = await store.commandReceipt(key, digest); if (saved) return { status: saved.status, body: saved.response };
        let existing: SessionRecord | undefined;
        try { existing = await store.load(id, request.actorId, request.scope); } catch (error) { if (!(error instanceof HarnessError && error.status === 404)) throw error; }
        if (existing) { const receipt = checkReceipt(existing, key, digest); if (!receipt) throw new HarnessError(409, 'CREATION_UNCERTAIN', 'This session exists, but its creation receipt needs review.'); return { body: receipt.response, status: receipt.status }; }
        const workspacePath = resolve(configuration.directory, 'worktrees', fingerprint(request.actorId), id);
        await mkdir(join(configuration.directory, 'worktrees', fingerprint(request.actorId)), { recursive: true, mode: 0o700 });
        let creation = await store.creation(key, digest);
        if (!creation) {
          const now = new Date().toISOString();
          const record: SessionRecord = { session: { id, scope: request.scope, ownerId: request.actorId, title: body.title, provider, connectionId: body.connectionId, projectId: body.projectId, ...(body.model ? { model: body.model } : {}), status: 'idle', revision: 1, createdAt: now, updatedAt: now, lastSequence: 0 }, workspacePath, approvals: [], executionReceipts: [] };
          remember(record, key, digest, { session: record.session }, 201);
          const workspace = dependencies.createWorkspace ? undefined : await planWorkspace(project.rootPath, workspacePath, nativeEnvironment(await profile(request.actorId, provider), provider));
          creation = { digest, projectRootPath: project.rootPath, record, ...(workspace ? { workspace } : {}) };
          await store.saveCreation(key, creation);
        }
        if (creation.projectRootPath !== project.rootPath || creation.record.workspacePath !== workspacePath || creation.record.session.id !== id || creation.record.session.ownerId !== request.actorId || !sameScope(creation.record.session.scope, request.scope) || Boolean(creation.workspace) === Boolean(dependencies.createWorkspace)) throw new HarnessError(409, 'CREATION_CONFIGURATION_CHANGED', 'The original session creation no longer matches this project configuration. Restore its original binding before retrying.');
        if (dependencies.createWorkspace) await dependencies.createWorkspace(project, workspacePath);
        else await ensureWorkspace(creation.workspace!, nativeEnvironment(await profile(request.actorId, provider), provider));
        const record = creation.record;
        const receipt = checkReceipt(record, key, digest)!; await store.save(record);
        return { body: receipt.response, status: receipt.status };
      });
    }
    const id = parts[1];
    await store.load(id, request.actorId, request.scope);
    if (request.method === 'GET' && parts.length === 2) {
      return store.exclusive(id, async () => {
      const current = await store.load(id, request.actorId, request.scope);
      const events = await store.events(id);
      const before = url.searchParams.get('before'), after = url.searchParams.get('after');
      if (before && after) throw new HarnessError(400, 'INVALID_CURSOR', 'Choose one trajectory cursor.');
      const cursor = z.coerce.number().int().nonnegative().parse(before ?? after ?? 0);
      const filtered = before ? events.filter(event => event.sequence < cursor) : after ? events.filter(event => event.sequence > cursor) : events;
      const page = after ? filtered.slice(0, 200) : filtered.slice(-200);
      return { status: 200, body: { session: current.session, approvals: current.approvals, executionReceipts: current.executionReceipts, events: page, hasEarlier: (page[0]?.sequence ?? 1) > 1, firstSequence: page[0]?.sequence ?? 0, lastSequence: page.at(-1)?.sequence ?? current.session.lastSequence } };
      });
    }
    const key = commandKey(request);
    let launch: { turnId: string; text: string; controller: AbortController } | undefined;
    let interrupt: ActiveTurn | undefined;
    let answer: { active: ActiveTurn; id: string; decision: 'approve' | 'deny'; answers?: Record<string, string[]> } | undefined;
    const result = await store.exclusive(id, async () => {
      const record = await store.load(id, request.actorId, request.scope), saved = checkReceipt(record, key, digest);
      if (saved) return { body: saved.response, status: saved.status };
      if (request.method === 'PATCH' && parts.length === 2) {
        const body = HarnessSessionUpdateSchema.parse(request.body); revision(record.session.revision, body.expectedRevision);
        if (active.has(id)) throw new HarnessError(409, 'SESSION_RUNNING', 'Stop the current turn before changing this session.');
        if (body.title !== undefined) record.session.title = body.title;
        if (body.archived !== undefined) record.session.status = body.archived ? 'archived' : 'idle';
        record.session.revision++; record.session.updatedAt = new Date().toISOString();
        const receipt = remember(record, key, digest, { session: record.session }); await store.save(record); return { body: receipt.response, status: receipt.status };
      }
      if (parts[2] === 'turns' && request.method === 'POST') {
        const body = TurnBody.parse(request.body); revision(record.session.revision, body.expectedRevision);
        if (active.has(id) || ['running', 'waiting-approval', 'archived'].includes(record.session.status)) throw new HarnessError(409, 'SESSION_UNAVAILABLE', 'This session cannot start another turn yet.');
        if (record.executionReceipts.some(receipt => receipt.status === 'uncertain' && Date.parse(receipt.deadlineAt) > Date.now())) throw new HarnessError(409, 'STOP_UNCONFIRMED', 'The previous native run has not confirmed that it stopped. Its execution deadline is still active.');
        if (record.executionReceipts.some(receipt => receipt.attemptId === body.execution.attemptId)) throw new HarnessError(409, 'ATTEMPT_ALREADY_USED', 'This execution attempt is already attached to a turn.');
        if (Date.parse(body.execution.deadlineAt) <= Date.now() || Date.parse(body.execution.deadlineAt) > Date.now() + 3_601_000) throw new HarnessError(400, 'INVALID_DEADLINE', 'The turn needs a current, bounded execution deadline.');
        const turnId = randomUUID();
        record.session.currentTurnId = turnId; record.session.status = 'running'; record.session.revision++; delete record.session.error;
        record.executionReceipts.push({ turnId, ...body.execution, status: 'not-started' });
        const receipt = remember(record, key, digest, { session: record.session, turnId }, 202);
        await store.append(record, { turnId, itemId: turnId, kind: 'user', title: 'You', text: body.text, operation: 'event', status: 'completed' });
        launch = { turnId, text: body.text, controller: new AbortController() };
        return { body: receipt.response, status: receipt.status };
      }
      if (parts[2] === 'interrupt' && request.method === 'POST') {
        const body = z.object({ expectedRevision: z.number().int().positive() }).strict().parse(request.body); revision(record.session.revision, body.expectedRevision);
        interrupt = active.get(id);
        if (!interrupt) throw new HarnessError(409, 'SESSION_NOT_RUNNING', 'This session has no active native turn to stop.');
        const receipt = remember(record, key, digest, { session: record.session }, 202); await store.save(record); return { body: receipt.response, status: receipt.status };
      }
      if (parts[2] === 'approvals' && parts[3] && request.method === 'POST') {
        const body = HarnessApprovalResponseSchema.parse(request.body), approval = record.approvals.find(value => value.id === parts[3]);
        if (!approval || approval.status !== 'pending') throw new HarnessError(409, 'APPROVAL_EXPIRED', 'This request is no longer waiting for your response.');
        revision(approval.revision, body.expectedRevision);
        const running = active.get(id), execution = record.executionReceipts.find(item => item.turnId === approval.turnId);
        if (!running || running.controller.signal.aborted || !running.approvals.has(approval.id) || !execution) throw new HarnessError(409, 'APPROVAL_EXPIRED', 'The native request is no longer active.');
        await authorized(request, execution);
        approval.status = body.decision === 'approve' ? 'approved' : 'denied'; approval.revision++;
        record.session.status = record.approvals.some(item => item.status === 'pending') ? 'waiting-approval' : 'running'; record.session.revision++;
        const receipt = remember(record, key, digest, { approval, session: record.session });
        await store.append(record, { turnId: approval.turnId, itemId: approval.id, kind: 'approval', title: approval.title, text: body.decision === 'approve' ? 'You approved this request.' : 'You declined this request.', data: { decision: body.decision, ...(body.answers ? { answers: body.answers } : {}) }, operation: 'replace', status: body.decision === 'approve' ? 'completed' : 'cancelled' });
        answer = { active: running, id: approval.id, decision: body.decision, ...(body.answers ? { answers: body.answers } : {}) };
        return { body: receipt.response, status: receipt.status };
      }
      throw new HarnessError(404, 'NOT_FOUND', 'This session action is unavailable.');
    });
    if (launch) {
      const running: ActiveTurn = { controller: launch.controller, approvals: new Map(), promise: Promise.resolve() };
      active.set(id, running);
      running.promise = execute(request, id, launch.turnId, launch.text, running.controller).catch(() => {
        // An unexpected persistence failure cannot justify a success or a retry.
        running.controller.abort();
      }).finally(() => { if (active.get(id) === running) active.delete(id); });
    }
    if (interrupt) interrupt.controller.abort(new Error('Stopped by the session owner.'));
    if (answer) answer.active.approvals.get(answer.id)?.({ decision: answer.decision, ...(answer.answers ? { answers: answer.answers } : {}) });
    return result;
  }
  return {
    dispatch,
    async close() { for (const turn of active.values()) turn.controller.abort(); await Promise.all([...active.values()].map(turn => turn.promise)); for (const login of logins.values()) { clearTimeout(login.expires); await login.cancel(); } },
    store,
  };
}
