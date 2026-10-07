import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { HarnessSessionDetailSchema, HarnessSessionSchema, type HarnessLogin, type HarnessWorkProgress, type Scope } from '@coform/contracts';
import { createHarness } from '../src/bridge.js';
import { fingerprint, HarnessStore } from '../src/store.js';
import { HarnessError, type BridgeRequest, type ExecutionReceipt, type HarnessConfiguration, type NativeProvider, type NativeTurn } from '../src/types.js';

// Every provider is explicitly injected. These tests never launch a CLI, sign in,
// contact a provider, use Git, or touch the installed API/database/workspace.
const scope: Scope = { organizationId: 'fixture-org', workspaceId: 'fixture-workspace', clientId: 'fixture-client', clientSpaceId: 'fixture-space', engagementId: 'fixture-engagement' };
const fixtures: Array<{ close: () => Promise<void>; directory: string; release: Array<() => void> }> = [];
function deferred<T = void>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
const stoppedBy = (signal: AbortSignal) => new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });

async function fixture(options: { run?: NativeProvider['run']; authority?: (request: BridgeRequest, receipt: ExecutionReceipt) => Promise<void>; reportStopped?: (receipt: ExecutionReceipt) => Promise<void>; reportWorkProgress?: (report: HarnessWorkProgress) => Promise<void> } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'coform-harness-bridge-test-'));
  const status: NativeProvider['status'] = async () => ({ id: 'codex', provider: 'codex', name: 'Injected fake provider', status: 'ready', models: [{ id: 'fake-model', name: 'Explicit fake model', isDefault: true, defaultReasoningEffort: 'low', reasoningEfforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] }], approvalPolicies: [{ id: 'untrusted', name: 'Review actions' }, { id: 'on-request', name: 'Workspace access' }] });
  const provider: NativeProvider = { status: vi.fn(status), run: vi.fn(options.run ?? (async () => {})), login: vi.fn(async () => { throw new Error('Provider login is forbidden in bridge fixtures.'); }) };
  const authority = vi.fn(options.authority ?? (async () => {}));
  const reportStopped = vi.fn(options.reportStopped ?? (async () => {}));
  const createWorkspace = vi.fn(async (_project: HarnessConfiguration['projects'][number], path: string) => { await mkdir(path, { recursive: true, mode: 0o700 }); });
  const configuration: HarnessConfiguration = { directory, projects: [{ id: 'fixture-project', name: 'Isolated fake project', scope, rootPath: join(directory, 'unused-project') }], binaries: { codex: '/never-execute-codex', claude: '/never-execute-claude' } };
  const readBranches = vi.fn(async () => ({ projectId: 'fixture-project', branches: [{ name: 'fixture-feature', commit: 'b'.repeat(40), current: false }], headCommit: 'a'.repeat(40) }));
  const dependencies = { providers: { codex: provider, claude: provider }, authority, reportStopped, createWorkspace, readBranches, ...(options.reportWorkProgress ? { reportWorkProgress: options.reportWorkProgress } : {}) };
  const harness = await createHarness(configuration, dependencies);
  const cleanup = { close: () => harness.close(), directory, release: [] as Array<() => void> }; fixtures.push(cleanup);
  const dispatch = (path: string, method = 'GET', body?: unknown, key?: string, actorId = 'fixture-human', requestScope = scope) => harness.dispatch({ actorId, scope: requestScope, method, path, ...(body === undefined ? {} : { body }), ...(key ? { idempotencyKey: key } : {}) });
  const create = async (key = 'create-session', title = 'Explicit fake session') => {
    const result = await dispatch('/sessions', 'POST', { title, connectionId: 'codex', projectId: 'fixture-project', model: 'fake-model' }, key);
    return HarnessSessionSchema.parse((result.body as { session: unknown }).session);
  };
  const read = async (id: string, query = '') => HarnessSessionDetailSchema.parse((await dispatch(`/sessions/${id}${query}`)).body);
  const receipt = async (id: string) => (await harness.store.load(id, 'fixture-human', scope)).executionReceipts;
  const start = (id: string, revision: number, key = 'prompt', execution = { attemptId: 'fixture-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString() }) => dispatch(`/sessions/${id}/turns`, 'POST', { expectedRevision: revision, text: 'An explicit fake prompt', runtimeSeconds: 60, execution }, key);
  return { ...harness, dispatch, create, read, receipt, start, provider, authority, reportStopped, createWorkspace, readBranches, configuration, dependencies, cleanup };
}

afterEach(async () => {
  vi.useRealTimers();
  for (const item of fixtures.splice(0).reverse()) { for (const release of item.release) release(); await item.close(); await rm(item.directory, { recursive: true, force: true }); }
  vi.restoreAllMocks();
});

describe('durable session commands and source boundaries', () => {
  test('branch selection is scoped, cached for reads, freshly reviewed before checkout, and retained across creation retry', async () => {
    const f = await fixture();
    const path = '/projects/fixture-project/branches';
    expect((await f.dispatch(path)).body).toMatchObject({ branches: [{ name: 'fixture-feature', commit: 'b'.repeat(40) }] });
    await f.dispatch(path); expect(f.readBranches).toHaveBeenCalledOnce();
    await expect(f.dispatch(path, 'GET', undefined, undefined, 'fixture-human', { ...scope, clientId: 'other-client' })).rejects.toMatchObject({ status: 403 });
    const body = { title: 'Pinned branch', connectionId: 'codex', projectId: 'fixture-project', branch: 'fixture-feature', baseCommit: 'b'.repeat(40), model: 'fake-model' };
    await expect(f.dispatch('/sessions', 'POST', { ...body, baseCommit: 'a'.repeat(40) }, 'stale-branch')).rejects.toMatchObject({ code: 'BRANCH_CHANGED' });
    expect(f.createWorkspace).not.toHaveBeenCalled();
    vi.spyOn(f.store, 'save').mockRejectedValueOnce(new Error('Injected loss after checkout'));
    await expect(f.dispatch('/sessions', 'POST', body, 'pinned-branch')).rejects.toThrow('Injected loss after checkout');
    const checked = f.readBranches.mock.calls.length;
    f.readBranches.mockResolvedValue({ projectId: 'fixture-project', branches: [{ name: 'fixture-feature', commit: 'c'.repeat(40), current: false }], headCommit: 'a'.repeat(40) });
    const created = await f.dispatch('/sessions', 'POST', body, 'pinned-branch');
    expect(created.body).toMatchObject({ session: { branch: body.branch, baseCommit: body.baseCommit } });
    expect(f.readBranches).toHaveBeenCalledTimes(checked);
    expect((f.createWorkspace.mock.calls.at(-1) as unknown[])[2]).toEqual({ branch: body.branch, baseCommit: body.baseCommit });
    expect(f.provider.run).not.toHaveBeenCalled();
  });

  test('turn controls persist, reach the provider, and exact retries cannot silently change permissions', async () => {
    const f = await fixture(); const session = await f.create();
    const execution = { attemptId: 'controls-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString() };
    const body = { expectedRevision: session.revision, text: 'Synthetic controlled turn', model: 'fake-model', reasoningEffort: 'high', approvalPolicy: 'on-request', execution };
    for (const invalid of [{ model: 'invented' }, { reasoningEffort: 'max' }, { approvalPolicy: 'bypassPermissions' }]) await expect(f.dispatch(`/sessions/${session.id}/turns`, 'POST', { ...body, ...invalid }, `invalid-${JSON.stringify(invalid)}`)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' });
    expect(f.provider.run).not.toHaveBeenCalled(); expect((await f.read(session.id)).events).toHaveLength(0);
    const first = await f.dispatch(`/sessions/${session.id}/turns`, 'POST', body, 'controls-turn');
    await vi.waitFor(() => expect(f.provider.run).toHaveBeenCalledOnce());
    expect(vi.mocked(f.provider.run).mock.calls[0]?.[0].session).toMatchObject({ model: 'fake-model', reasoningEffort: 'high', approvalPolicy: 'on-request' });
    await vi.waitFor(async () => expect((await f.receipt(session.id))[0]?.status).toBe('stopped'));
    expect(await f.dispatch(`/sessions/${session.id}/turns`, 'POST', body, 'controls-turn')).toEqual(first);
    await expect(f.dispatch(`/sessions/${session.id}/turns`, 'POST', { ...body, approvalPolicy: 'untrusted' }, 'controls-turn')).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const current = (await f.read(session.id)).session;
    expect(current).toMatchObject({ model: 'fake-model', reasoningEffort: 'high', approvalPolicy: 'on-request' });
    await f.start(session.id, current.revision, 'retain-controls', { ...execution, attemptId: 'second-controls' });
    await vi.waitFor(() => expect(f.provider.run).toHaveBeenCalledTimes(2));
    expect(vi.mocked(f.provider.run).mock.calls[1]?.[0].session).toMatchObject({ reasoningEffort: 'high', approvalPolicy: 'on-request' });
  });

  test('creation replays one durable identity and rejects changed payloads, actors, and every scope dimension', async () => {
    const f = await fixture(); const session = await f.create();
    expect((await f.create()).id).toBe(session.id);
    expect(f.createWorkspace).toHaveBeenCalledTimes(1);
    await expect(f.create('create-session', 'Changed exact body')).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(f.dispatch(`/sessions/${session.id}`, 'GET', undefined, undefined, 'different-human')).rejects.toMatchObject({ status: 404, code: 'SESSION_NOT_FOUND' });
    for (const dimension of Object.keys(scope) as Array<keyof Scope>) {
      await expect(f.dispatch(`/sessions/${session.id}`, 'GET', undefined, undefined, 'fixture-human', { ...scope, [dimension]: `other-${dimension}` })).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND' });
    }
    const restartDirectory = `${f.configuration.directory}-restart`; await cp(f.configuration.directory, restartDirectory, { recursive: true });
    const restarted = await createHarness({ ...f.configuration, directory: restartDirectory }, f.dependencies); fixtures.push({ close: () => restarted.close(), directory: restartDirectory, release: [] });
    const replay = await restarted.dispatch({ actorId: 'fixture-human', scope, method: 'POST', path: '/sessions', body: { title: 'Explicit fake session', connectionId: 'codex', projectId: 'fixture-project', model: 'fake-model' }, idempotencyKey: 'create-session' });
    expect((replay.body as { session: { id: string } }).session.id).toBe(session.id); expect(f.createWorkspace).toHaveBeenCalledTimes(1);
  });

  test('an exact prompt replay invokes the fake once and records one user event', async () => {
    const entered = deferred(); const finish = deferred();
    const f = await fixture({ run: async turn => { entered.resolve(); await Promise.race([finish.promise, stoppedBy(turn.signal)]); } }); f.cleanup.release.push(() => finish.resolve());
    const session = await f.create(); const execution = { attemptId: 'same-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString() };
    const first = await f.start(session.id, session.revision, 'same-prompt', execution); await entered.promise;
    const replay = await f.start(session.id, session.revision, 'same-prompt', execution);
    expect(replay).toEqual(first); expect(f.provider.run).toHaveBeenCalledTimes(1);
    expect((await f.read(session.id)).events.filter(event => event.kind === 'user')).toHaveLength(1);
    await expect(f.dispatch(`/sessions/${session.id}/turns`, 'POST', { expectedRevision: session.revision, text: 'Changed prompt', runtimeSeconds: 60, execution }, 'same-prompt')).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    finish.resolve(); await vi.waitFor(async () => expect((await f.receipt(session.id))[0]?.status).toBe('stopped'));
  });

  test('creation intent survives a checkout followed by failed session persistence and rejects changed inputs', async () => {
    const f = await fixture();
    vi.spyOn(f.store, 'save').mockRejectedValueOnce(new Error('Injected loss after workspace creation'));
    await expect(f.create()).rejects.toThrow('Injected loss after workspace creation');
    expect(f.createWorkspace).toHaveBeenCalledTimes(1);
    await expect(f.create('create-session', 'Changed after uncertain creation')).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(f.createWorkspace).toHaveBeenCalledTimes(1);
    await f.close();
    const restarted = await createHarness(f.configuration, f.dependencies); f.cleanup.close = () => restarted.close();
    const request = { actorId: 'fixture-human', scope, method: 'POST', path: '/sessions', body: { title: 'Explicit fake session', connectionId: 'codex', projectId: 'fixture-project', model: 'fake-model' }, idempotencyKey: 'create-session' };
    const result = await restarted.dispatch(request);
    expect(await restarted.dispatch(request)).toEqual(result);
    const session = HarnessSessionSchema.parse((result.body as { session: unknown }).session);
    expect(f.createWorkspace.mock.calls[0]?.[1]).toBe(f.createWorkspace.mock.calls[1]?.[1]);
    expect(await restarted.store.list('fixture-human', scope)).toEqual([session]);
    expect(f.provider.run).not.toHaveBeenCalled();
  });

  test('a user-log write followed by failed state persistence cannot duplicate the command on recovery', async () => {
    const f = await fixture(); const session = await f.create();
    const save = f.store.save.bind(f.store); let failed = false;
    vi.spyOn(f.store, 'save').mockImplementation(async record => { if (!failed && record.executionReceipts.length && record.session.lastSequence === 1) { failed = true; throw new Error('Injected state-write failure after user log fsync'); } await save(record); });
    const execution = { attemptId: 'persisted-intent', deadlineAt: new Date(Date.now() + 60_000).toISOString() };
    await expect(f.start(session.id, session.revision, 'recover-prompt', execution)).rejects.toThrow('Injected state-write failure');
    const restartDirectory = `${f.configuration.directory}-crash`; await cp(f.configuration.directory, restartDirectory, { recursive: true });
    const restarted = await createHarness({ ...f.configuration, directory: restartDirectory }, f.dependencies); fixtures.push({ close: () => restarted.close(), directory: restartDirectory, release: [] });
    await restarted.dispatch({ actorId: 'fixture-human', scope, method: 'POST', path: `/sessions/${session.id}/turns`, body: { expectedRevision: session.revision, text: 'An explicit fake prompt', runtimeSeconds: 60, execution }, idempotencyKey: 'recover-prompt' }).catch(() => undefined);
    expect((await restarted.store.events(session.id)).filter(event => event.kind === 'user')).toHaveLength(1);
    expect(f.provider.run).not.toHaveBeenCalled();
  });

  test('the durable journal repairs a partial final line without a second user event or provider call', async () => {
    const f = await fixture(); const session = await f.create(); const save = f.store.save.bind(f.store);
    vi.spyOn(f.store, 'save').mockImplementation(async record => { if (record.executionReceipts.length) throw new Error('Injected interrupted append'); await save(record); });
    await expect(f.start(session.id, session.revision)).rejects.toThrow('Injected interrupted append');
    const recoveryDirectory = `${f.configuration.directory}-partial`; await cp(f.configuration.directory, recoveryDirectory, { recursive: true });
    fixtures.push({ close: async () => {}, directory: recoveryDirectory, release: [] });
    const log = join(recoveryDirectory, 'sessions', fingerprint(session.id), 'events.jsonl');
    const complete = await readFile(log); await writeFile(log, complete.subarray(0, Math.floor(complete.length / 2)));
    const restarted = await createHarness({ ...f.configuration, directory: recoveryDirectory }, f.dependencies);
    try {
      expect(await readFile(log)).toEqual(complete);
      expect(await restarted.store.events(session.id)).toHaveLength(1);
      const record = await restarted.store.load(session.id, 'fixture-human', scope);
      expect(record.session.status).toBe('interrupted'); expect(record.executionReceipts[0]?.status).toBe('uncertain');
      expect(f.provider.run).not.toHaveBeenCalled();
    } finally { await restarted.close(); }
  });

  test('journal recovery refuses an unexpected log suffix instead of overwriting recorded bytes', async () => {
    const f = await fixture(); const session = await f.create(); const save = f.store.save.bind(f.store);
    vi.spyOn(f.store, 'save').mockImplementation(async record => { if (record.executionReceipts.length) throw new Error('Injected interrupted append'); await save(record); });
    await expect(f.start(session.id, session.revision)).rejects.toThrow('Injected interrupted append');
    const recoveryDirectory = `${f.configuration.directory}-damaged`; await cp(f.configuration.directory, recoveryDirectory, { recursive: true });
    fixtures.push({ close: async () => {}, directory: recoveryDirectory, release: [] });
    const log = join(recoveryDirectory, 'sessions', fingerprint(session.id), 'events.jsonl');
    const damaged = Buffer.from('unexpected durable bytes\n'); await writeFile(log, damaged);
    await expect(createHarness({ ...f.configuration, directory: recoveryDirectory }, f.dependencies)).rejects.toThrow('suffix changed');
    expect(await readFile(log)).toEqual(damaged); expect(f.provider.run).not.toHaveBeenCalled();
  });
});

describe('actual fake-provider execution lifetime', () => {
  test('approval remains pending until an exact current decision and replays that decision once', async () => {
    const answered = deferred<{ decision: 'approve' | 'deny' }>(); const finish = deferred();
    const f = await fixture({ run: async turn => { const answer = await turn.approve({ kind: 'command', title: 'Review fake command', description: 'Only this exact injected operation', data: { command: 'no-process-is-run', bytes: ['complete', 17] } }); answered.resolve(answer); await Promise.race([finish.promise, stoppedBy(turn.signal)]); } }); f.cleanup.release.push(() => finish.resolve());
    const session = await f.create(); await f.start(session.id, session.revision);
    let detail = await f.read(session.id); await vi.waitFor(async () => { detail = await f.read(session.id); expect(detail.approvals).toHaveLength(1); });
    const approval = detail.approvals[0]!; expect(detail.session.status).toBe('waiting-approval'); expect(approval.status).toBe('pending');
    const listing = await f.store.list('fixture-human', scope);
    expect(listing[0]).toMatchObject({ pendingApprovalCount: 1, pendingApprovalId: approval.id });
    expect(JSON.stringify(listing)).not.toContain('no-process-is-run');
    expect(await f.store.list('different-human', scope)).toEqual([]);
    const path = `/sessions/${session.id}/approvals/${approval.id}`;
    await expect(f.dispatch(path, 'POST', { expectedRevision: approval.revision + 1, decision: 'approve' }, 'wrong-revision')).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const decision = { expectedRevision: approval.revision, decision: 'approve' };
    const first = await f.dispatch(path, 'POST', decision, 'exact-decision');
    expect(await f.dispatch(path, 'POST', decision, 'exact-decision')).toEqual(first);
    expect(await answered.promise).toEqual({ decision: 'approve' });
    await expect(f.dispatch(path, 'POST', decision, 'second-decision')).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
    const recorded = await f.read(session.id); expect(recorded.approvals[0]).toMatchObject({ status: 'approved', revision: 2 });
    expect((await f.store.list('fixture-human', scope))[0]?.pendingApprovalId).toBeUndefined();
    expect(recorded.events.filter(event => event.kind === 'approval' && event.status === 'completed')).toHaveLength(1);
    expect(f.provider.run).toHaveBeenCalledTimes(1); finish.resolve();
  });

  test('interruption holds the execution until fake native cleanup finishes, then reports the exact receipt', async () => {
    const entered = deferred(); const sawAbort = deferred(); const cleanup = deferred();
    const f = await fixture({ run: async turn => { entered.resolve(); await stoppedBy(turn.signal); sawAbort.resolve(); await cleanup.promise; throw new Error('Fake native cleanup complete'); } }); f.cleanup.release.push(() => cleanup.resolve());
    const session = await f.create(); const execution = { attemptId: 'interrupt-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString() };
    const response = await f.start(session.id, session.revision, 'start', execution); await entered.promise;
    const current = await f.read(session.id);
    expect((await f.dispatch(`/sessions/${session.id}/interrupt`, 'POST', { expectedRevision: current.session.revision }, 'stop')).status).toBe(202); await sawAbort.promise;
    expect(f.reportStopped).not.toHaveBeenCalled(); expect((await f.receipt(session.id))[0]?.status).toBe('running');
    cleanup.resolve(); await vi.waitFor(() => expect(f.reportStopped).toHaveBeenCalledTimes(1));
    expect(f.reportStopped.mock.calls[0]?.[0]).toMatchObject({ ...execution, turnId: (response.body as { turnId: string }).turnId, status: 'stopped', stoppedAt: expect.any(String) });
    expect((await f.read(session.id)).session.status).toBe('interrupted');
  });

  test('interrupting a held connection preflight never invokes the fake native provider', async () => {
    const checked = deferred(); const release = deferred();
    const f = await fixture(); f.cleanup.release.push(() => release.resolve());
    const session = await f.create();
    vi.mocked(f.provider.status).mockImplementation(async () => { checked.resolve(); await release.promise; return { id: 'codex', provider: 'codex', name: 'Injected fake', status: 'ready', models: [{ id: 'fake-model', name: 'Fixture model' }] }; });
    await f.start(session.id, session.revision); await checked.promise;
    const current = await f.read(session.id); await f.dispatch(`/sessions/${session.id}/interrupt`, 'POST', { expectedRevision: current.session.revision }, 'preflight-stop');
    release.resolve(); await vi.waitFor(() => expect(f.reportStopped).toHaveBeenCalledTimes(1));
    expect(f.provider.run).not.toHaveBeenCalled();
  });

  test('a restart preserves uncertain execution and never automatically replays its prompt', async () => {
    const entered = deferred();
    const f = await fixture({ run: async turn => { entered.resolve(); await stoppedBy(turn.signal); throw new Error('Original fixture stopped during teardown'); } });
    const session = await f.create(); await f.start(session.id, session.revision); await entered.promise;
    // Hold the session lock so background writes cannot change the crash
    // snapshot. Stop the original fake only after its active state is copied.
    const restartDirectory = `${f.configuration.directory}-restart`;
    await f.store.exclusive(session.id, () => cp(f.configuration.directory, restartDirectory, { recursive: true }));
    await f.close(); const before = vi.mocked(f.provider.run).mock.calls.length;
    const restarted = await createHarness({ ...f.configuration, directory: restartDirectory }, f.dependencies); fixtures.push({ close: () => restarted.close(), directory: restartDirectory, release: [] });
    const record = await restarted.store.load(session.id, 'fixture-human', scope);
    expect(record.session).toMatchObject({ status: 'interrupted', error: expect.stringContaining('no prompt was replayed') });
    expect(record.executionReceipts[0]?.status).toBe('uncertain'); expect(f.provider.run).toHaveBeenCalledTimes(before);
    await expect(restarted.dispatch({ actorId: 'fixture-human', scope, method: 'POST', path: `/sessions/${session.id}/turns`, idempotencyKey: 'new-prompt', body: { expectedRevision: record.session.revision, text: 'Never invoke', execution: { attemptId: 'new-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString() } } })).rejects.toMatchObject({ code: 'STOP_UNCONFIRMED' });
    expect(f.provider.run).toHaveBeenCalledTimes(before);
  });

  test('authority revocation aborts the fake run and only reports stopped after cleanup', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const entered = deferred(); let allowed = true;
    const f = await fixture({ authority: async () => { if (!allowed) throw new HarnessError(403, 'EXECUTION_REVOKED', 'Injected authority revocation'); }, run: async turn => { entered.resolve(); await stoppedBy(turn.signal); throw new Error('Fake native stopped after revocation'); } });
    const session = await f.create(); const execution = { attemptId: 'revoked-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString() }; await f.start(session.id, session.revision, 'turn', execution); await entered.promise;
    allowed = false; await vi.advanceTimersByTimeAsync(3001);
    await vi.waitFor(() => expect(f.reportStopped).toHaveBeenCalledTimes(1));
    expect(f.reportStopped.mock.calls[0]?.[0]).toMatchObject({ ...execution, status: 'stopped' });
    expect((await f.read(session.id)).session.status).toBe('interrupted'); expect(f.provider.run).toHaveBeenCalledTimes(1);
  });

  test('the bounded deadline aborts the fake and reports its original attempt and deadline', async () => {
    const entered = deferred();
    const f = await fixture({ run: async turn => { entered.resolve(); await stoppedBy(turn.signal); throw new Error('Fake deadline stop'); } });
    const session = await f.create(); const execution = { attemptId: 'deadline-attempt', deadlineAt: new Date(Date.now() + 1000).toISOString() };
    await f.start(session.id, session.revision, 'deadline', execution); await entered.promise;
    await vi.waitFor(() => expect(f.reportStopped).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(f.provider.run).toHaveBeenCalledTimes(1);
    expect(f.reportStopped.mock.calls[0]?.[0]).toMatchObject({ ...execution, status: 'stopped' });
  });

  test('an unconfirmed native stop keeps its receipt uncertain and never reports capacity released', async () => {
    const f = await fixture({ run: async () => { throw new HarnessError(503, 'NATIVE_STOP_UNCONFIRMED', 'Injected unknown process stop'); } });
    const session = await f.create(); await f.start(session.id, session.revision);
    await vi.waitFor(async () => expect((await f.receipt(session.id))[0]?.status).toBe('uncertain'));
    expect(f.reportStopped).not.toHaveBeenCalled();
  });
});

describe('native sign-in exact command recovery with injected functions only', () => {
  test.each(['complete', 'failed', 'cancelled'] as const)('a %s sign-in keeps its result through timeout, explicit cancel, close, and late callbacks', async status => {
    const f = await fixture(); vi.useFakeTimers(); let update!: (state: HarnessLogin) => void;
    const initial: HarnessLogin = { id: 'terminal-login', provider: 'codex', status: 'waiting' };
    const cancel = vi.fn(async () => { update({ ...initial, status: 'cancelled' }); });
    vi.mocked(f.provider.login).mockImplementation(async input => { update = input.onUpdate; return { initial, cancel }; });
    const start = await f.dispatch('/connections/codex/login', 'POST', {}, 'start');
    const terminal: HarnessLogin = { ...initial, status, message: `Fixture ${status} result` }; update(terminal);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const cancelled = await f.dispatch('/connections/codex/login', 'DELETE', {}, 'cancel');
    expect(cancelled.body).toEqual(terminal);
    expect(await f.dispatch('/connections/codex/login', 'DELETE', {}, 'cancel')).toEqual(cancelled);
    await f.close();
    update(initial); update({ ...initial, status: 'failed' });
    expect((await f.dispatch('/connections/codex/login')).body).toEqual(terminal);
    expect(await f.dispatch('/connections/codex/login', 'POST', {}, 'start')).toEqual(start);
    expect(cancel).not.toHaveBeenCalled();
  });

  test('a synchronously completed sign-in does not acquire a later cancellation', async () => {
    const f = await fixture(); vi.useFakeTimers(); const cancel = vi.fn(async () => {});
    const complete: HarnessLogin = { id: 'sync-login', provider: 'codex', status: 'complete', message: 'Connected.' };
    vi.mocked(f.provider.login).mockImplementation(async input => { input.onUpdate(complete); return { initial: complete, cancel }; });
    await f.dispatch('/connections/codex/login', 'POST', {}, 'start');
    await vi.advanceTimersByTimeAsync(10 * 60_000); await f.close();
    expect((await f.dispatch('/connections/codex/login')).body).toEqual(complete);
    expect(cancel).not.toHaveBeenCalled();
  });

  test.each(['timeout', 'cancel', 'close'] as const)('a waiting sign-in %s removes stale credentials and preserves its exact start receipt', async action => {
    const f = await fixture(); vi.useFakeTimers(); let update!: (state: HarnessLogin) => void;
    const initial: HarnessLogin = { id: 'waiting-login', provider: 'codex', status: 'waiting', url: 'https://auth.openai.com/fixture', userCode: 'fixture-code', acceptsCode: true, message: 'Open the stale sign-in link.' };
    const cancel = vi.fn(async () => { update({ ...initial, status: 'cancelled' }); });
    vi.mocked(f.provider.login).mockImplementation(async input => { update = input.onUpdate; return { initial, cancel }; });
    const start = await f.dispatch('/connections/codex/login', 'POST', {}, 'start');
    if (action === 'timeout') {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await vi.waitFor(async () => expect((await f.dispatch('/connections/codex/login')).body).toMatchObject({ status: 'cancelled' }));
    }
    else if (action === 'cancel') await f.dispatch('/connections/codex/login', 'DELETE', {}, 'cancel');
    else await f.close();
    expect((await f.dispatch('/connections/codex/login')).body).toEqual({ id: initial.id, provider: 'codex', status: 'cancelled', message: expect.stringContaining(action === 'timeout' ? 'expired' : 'cancelled') });
    expect((await f.dispatch('/connections/codex/login')).body).toMatchObject({ message: expect.stringContaining('Start provider sign-in again') });
    await f.close(); expect(cancel).toHaveBeenCalledTimes(1);
    expect(await f.dispatch('/connections/codex/login', 'POST', {}, 'start')).toEqual(start);
    expect(f.provider.login).toHaveBeenCalledTimes(1);
  });

  test('completion arriving during cancellation keeps the confirmed successful result', async () => {
    const f = await fixture(); let update!: (state: HarnessLogin) => void;
    const complete: HarnessLogin = { id: 'racing-login', provider: 'codex', status: 'complete', message: 'Connected.' };
    vi.mocked(f.provider.login).mockImplementation(async input => { update = input.onUpdate; return { initial: { ...complete, status: 'waiting' }, cancel: async () => { update(complete); } }; });
    await f.dispatch('/connections/codex/login', 'POST', {}, 'start');
    expect((await f.dispatch('/connections/codex/login', 'DELETE', {}, 'cancel')).body).toEqual(complete);
  });

  test('completed sign-in and restart replay their original command without another native login', async () => {
    const f = await fixture(); let update!: (state: HarnessLogin) => void;
    const initial: HarnessLogin = { id: 'fake-login', provider: 'codex', status: 'waiting' };
    vi.mocked(f.provider.login).mockImplementation(async input => { update = input.onUpdate; return { initial, cancel: async () => {} }; });
    const first = await f.dispatch('/connections/codex/login', 'POST', {}, 'login');
    update({ ...initial, status: 'complete' });
    expect((await f.dispatch('/connections/codex/login')).body).toMatchObject({ status: 'complete' });
    expect(await f.dispatch('/connections/codex/login', 'POST', {}, 'login')).toEqual(first);
    expect(f.provider.login).toHaveBeenCalledTimes(1);
    expect((await f.dispatch('/connections/codex/login', 'GET', undefined, undefined, 'other-human')).body).toBeNull();
    await f.close(); const restarted = await createHarness(f.configuration, f.dependencies); f.cleanup.close = () => restarted.close();
    expect(await restarted.dispatch({ actorId: 'fixture-human', scope, method: 'POST', path: '/connections/codex/login', body: {}, idempotencyKey: 'login' })).toEqual(first);
    expect(f.provider.login).toHaveBeenCalledTimes(1);
  });

  test('lost code acknowledgement and cancellation keep their exact intent without repeating native input', async () => {
    const f = await fixture();
    const code = vi.fn(async () => { throw new Error('Injected lost input acknowledgement'); }); const cancel = vi.fn(async () => {});
    vi.mocked(f.provider.login).mockResolvedValue({ initial: { id: 'fake-code-login', provider: 'codex', status: 'waiting', acceptsCode: true }, code, cancel });
    await f.dispatch('/connections/codex/login', 'POST', {}, 'start');
    const body = { code: 'fixture-private-input' };
    await expect(f.dispatch('/connections/codex/login/code', 'POST', body, 'code')).rejects.toThrow('lost input acknowledgement');
    expect((await f.dispatch('/connections/codex/login/code', 'POST', body, 'code')).body).toMatchObject({ status: 'failed', message: expect.stringContaining('unconfirmed') });
    expect(code).toHaveBeenCalledTimes(1);
    await expect(f.dispatch('/connections/codex/login/code', 'POST', { code: 'different-input' }, 'code')).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const cancelled = await f.dispatch('/connections/codex/login', 'DELETE', {}, 'cancel');
    expect(await f.dispatch('/connections/codex/login', 'DELETE', {}, 'cancel')).toEqual(cancelled); expect(cancel).toHaveBeenCalledTimes(1);
    const paths = await readdir(join(f.configuration.directory, 'commands'));
    for (const path of paths) expect(await readFile(join(f.configuration.directory, 'commands', path), 'utf8')).not.toContain(body.code);
  });

  test('a native login followed by failed receipt persistence stays uncertain and is never automatically restarted', async () => {
    const f = await fixture(); const save = f.store.saveCommand.bind(f.store); let writes = 0;
    vi.spyOn(f.store, 'saveCommand').mockImplementation(async (key, receipt) => { if (++writes === 2) throw new Error('Injected lost login receipt'); await save(key, receipt); });
    vi.mocked(f.provider.login).mockResolvedValue({ initial: { id: 'fake-interrupted-login', provider: 'codex', status: 'waiting' }, cancel: async () => {} });
    await expect(f.dispatch('/connections/codex/login', 'POST', {}, 'uncertain-login')).rejects.toThrow('lost login receipt');
    await f.close(); const restarted = await createHarness(f.configuration, f.dependencies); f.cleanup.close = () => restarted.close();
    const replay = await restarted.dispatch({ actorId: 'fixture-human', scope, method: 'POST', path: '/connections/codex/login', body: {}, idempotencyKey: 'uncertain-login' });
    expect(replay.body).toMatchObject({ status: 'failed', message: expect.stringContaining('unconfirmed') });
    expect(f.provider.login).toHaveBeenCalledTimes(1);
  });
});

test('full trajectory pagination retains every raw event without gaps or private session leakage', async () => {
  const f = await fixture({ run: async turn => { for (let index = 0; index < 425; index++) await turn.emit({ kind: 'provider', turnId: turn.turnId, itemId: `native-${index}`, title: `Native frame ${index}`, operation: 'event', data: { index, original: { nested: ['retained', index] } } }); } });
  const session = await f.create(); await f.start(session.id, session.revision);
  await vi.waitFor(() => expect(f.reportStopped).toHaveBeenCalledTimes(1), { timeout: 25_000 });
  const latest = await f.read(session.id); expect(latest.events).toHaveLength(200); expect(latest.hasEarlier).toBe(true);
  const pages = [...latest.events]; let oldest = latest;
  while (oldest.hasEarlier) { oldest = await f.read(session.id, `?before=${oldest.firstSequence}`); pages.unshift(...oldest.events); }
  expect(pages.map(event => event.sequence)).toEqual(Array.from({ length: 427 }, (_, index) => index + 1));
  const incremental = []; let cursor = 0;
  while (cursor < latest.session.lastSequence) { const page = await f.read(session.id, `?after=${cursor}`); incremental.push(...page.events); cursor = page.lastSequence; }
  expect(incremental).toEqual(pages);
  expect(pages.filter(event => event.kind === 'provider').map(event => event.data)).toEqual(Array.from({ length: 425 }, (_, index) => ({ index, original: { nested: ['retained', index] } })));
  await expect(f.dispatch(`/sessions/${session.id}?after=0`, 'GET', undefined, undefined, 'another-human')).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND' });
}, 30_000);

describe('task updates from explicitly linked native turns', () => {
  test('publishes a final response after confirmed stop without a browser read or private trace fields', async () => {
    const shared: HarnessWorkProgress[] = []; const order: string[] = [];
    const f = await fixture({
      run: async turn => {
        await turn.emit({ kind: 'reasoning', turnId: turn.turnId, title: 'Private', text: 'Private reasoning', operation: 'event' });
        await turn.emit({ kind: 'assistant', turnId: turn.turnId, itemId: 'final', title: 'Agent', text: 'A readable shared result.', operation: 'replace', status: 'completed' });
      },
      reportStopped: async () => { order.push('stopped'); },
      reportWorkProgress: async report => { order.push(report.phase); shared.push(structuredClone(report)); },
    });
    const session = await f.create();
    await f.start(session.id, session.revision, 'shared-turn', { attemptId: 'shared-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString(), workSharing: { shareResults: true } } as Parameters<typeof f.start>[3]);
    await vi.waitFor(() => expect(shared.some(report => report.phase === 'completed')).toBe(true));
    expect(shared.at(-1)?.result?.body).toBe('A readable shared result.');
    expect(JSON.stringify(shared)).not.toContain('Private reasoning');
    expect(JSON.stringify(shared)).not.toContain('An explicit fake prompt');
    expect(order.indexOf('stopped')).toBeLessThan(order.indexOf('completed'));
    expect(f.provider.run).toHaveBeenCalledTimes(1);
    expect((await f.receipt(session.id))[0]).not.toHaveProperty('workSharing');
  });

  test('retains an unacknowledged final report across restart and retries only the report', async () => {
    let unavailable = true; const received: HarnessWorkProgress[] = [];
    const f = await fixture({
      run: async turn => { await turn.emit({ kind: 'assistant', turnId: turn.turnId, itemId: 'answer', title: 'Agent', text: 'Durable shared response.', operation: 'replace', status: 'completed' }); },
      reportWorkProgress: async report => { if (unavailable) throw new Error('Synthetic API outage'); received.push(structuredClone(report)); },
    });
    const session = await f.create();
    await f.start(session.id, session.revision, 'recover-shared-turn', { attemptId: 'recover-shared-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString(), workSharing: { shareResults: true } } as Parameters<typeof f.start>[3]);
    await vi.waitFor(async () => expect((await f.store.load(session.id, 'fixture-human', scope)).pendingWorkReports?.['recover-shared-attempt']?.report.phase).toBe('completed'));
    await f.close();
    const retained = (await f.store.load(session.id, 'fixture-human', scope)).pendingWorkReports?.['recover-shared-attempt']?.report;
    unavailable = false;
    const restarted = await createHarness(f.configuration, f.dependencies); f.cleanup.close = () => restarted.close();
    await vi.waitFor(() => expect(received).toContainEqual(retained), { timeout: 12_000, interval: 50 });
    expect(f.provider.run).toHaveBeenCalledTimes(1);
    expect((await restarted.store.events(session.id)).filter(event => event.kind === 'user')).toHaveLength(1);
    expect((await restarted.store.load(session.id, 'fixture-human', scope)).pendingWorkReports).toEqual({});
  }, 15_000);

  test('restart reports an unconfirmed stop rather than replaying a stale running update', async () => {
    const entered = deferred(); const received: HarnessWorkProgress[] = [];
    const f = await fixture({ run: async turn => { entered.resolve(); await stoppedBy(turn.signal); }, reportWorkProgress: async report => { received.push(structuredClone(report)); } });
    const session = await f.create();
    await f.start(session.id, session.revision, 'crash-shared-turn', { attemptId: 'crash-shared-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString(), workSharing: { shareResults: true } } as Parameters<typeof f.start>[3]);
    await entered.promise;
    const copy = `${f.configuration.directory}-shared-crash`;
    // Provider entry can precede the background sharing acknowledgement's save.
    await f.store.exclusive(session.id, () => cp(f.configuration.directory, copy, { recursive: true }));
    await f.close(); received.length = 0;
    const restarted = await createHarness({ ...f.configuration, directory: copy }, f.dependencies);
    fixtures.push({ close: () => restarted.close(), directory: copy, release: [] });
    await vi.waitFor(() => expect(received.some(report => report.phase === 'unconfirmed')).toBe(true), { timeout: 12_000, interval: 50 });
    expect(received.every(report => report.phase === 'unconfirmed' && !report.result)).toBe(true);
    expect(f.provider.run).toHaveBeenCalledTimes(1);
  }, 15_000);

  test('a crash during terminal state persistence retains the final report in the same durable append', async () => {
    const f = await fixture({ run: async turn => { await turn.emit({ kind: 'assistant', turnId: turn.turnId, itemId: 'final', title: 'Agent', text: 'Final response survives the crash.', operation: 'replace', status: 'completed' }); }, reportWorkProgress: async () => {} });
    const session = await f.create(); const save = f.store.save.bind(f.store); let failed = false;
    vi.spyOn(f.store, 'save').mockImplementation(async record => {
      if (!failed && record.session.status === 'idle' && record.session.lastSequence > 0) { failed = true; throw new Error('Synthetic crash after terminal log fsync'); }
      await save(record);
    });
    await f.start(session.id, session.revision, 'terminal-crash', { attemptId: 'terminal-crash-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString(), workSharing: { shareResults: true } } as Parameters<typeof f.start>[3]);
    await vi.waitFor(() => expect(failed).toBe(true));
    const copy = `${f.configuration.directory}-terminal-crash`; await cp(f.configuration.directory, copy, { recursive: true });
    const received: HarnessWorkProgress[] = [];
    const restarted = await createHarness({ ...f.configuration, directory: copy }, { ...f.dependencies, reportWorkProgress: async report => { received.push(structuredClone(report)); } });
    fixtures.push({ close: () => restarted.close(), directory: copy, release: [] });
    await vi.waitFor(() => expect(received.some(report => report.phase === 'completed')).toBe(true));
    expect(received.at(-1)?.result?.body).toBe('Final response survives the crash.');
    const record = await restarted.store.load(session.id, 'fixture-human', scope);
    expect(record.session.status).toBe('idle'); expect(record.executionReceipts[0]?.status).toBe('stopped');
    expect((await restarted.store.events(session.id)).filter(event => event.kind === 'user')).toHaveLength(1);
    expect(f.provider.run).toHaveBeenCalledTimes(1);
  });

  test.each([false, true])('a slow stop acknowledgement does not block the next turn or clear its active entry (linked=%s)', async linked => {
    const enteredReport = deferred(); const allowReport = deferred(); const firstReported = deferred(); const secondEntered = deferred(); let invocations = 0;
    const f = await fixture({
      run: async turn => {
        if (++invocations === 1) await turn.emit({ kind: 'assistant', turnId: turn.turnId, itemId: 'final', title: 'Agent', text: 'The first turn finished.', operation: 'replace', status: 'completed' });
        else { secondEntered.resolve(); await stoppedBy(turn.signal); }
      },
      reportStopped: async receipt => { if (receipt.attemptId === 'slow-first') { enteredReport.resolve(); await allowReport.promise; firstReported.resolve(); } },
      reportWorkProgress: async () => {},
    });
    f.cleanup.release.push(() => allowReport.resolve());
    const session = await f.create();
    await f.start(session.id, session.revision, 'slow-first', { attemptId: 'slow-first', deadlineAt: new Date(Date.now() + 60_000).toISOString(), ...(linked ? { workSharing: { shareResults: true } } : {}) } as Parameters<typeof f.start>[3]);
    await enteredReport.promise;
    const first = await f.store.load(session.id, 'fixture-human', scope);
    expect(first.session.status).toBe('idle'); expect(first.executionReceipts[0]?.status).toBe('stopped');
    if (linked) expect(first.pendingWorkReports?.['slow-first']?.report.phase).toBe('completed');
    const next = await f.start(session.id, first.session.revision, 'next-turn', { attemptId: 'next-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString(), ...(linked ? { workSharing: { shareResults: true } } : {}) } as Parameters<typeof f.start>[3]);
    await secondEntered.promise; expect(next.status).toBe(202); expect(f.provider.run).toHaveBeenCalledTimes(2);
    allowReport.resolve(); await firstReported.promise;
    const current = await f.read(session.id); expect(current.session.status).toBe('running');
    expect(current.session.currentTurnId).toBe((next.body as { turnId: string }).turnId);
    await expect(f.dispatch(`/sessions/${session.id}/interrupt`, 'POST', { expectedRevision: current.session.revision }, 'interrupt-next')).resolves.toMatchObject({ status: 202 });
    await vi.waitFor(async () => expect((await f.receipt(session.id))[1]?.status).toBe('stopped'));
    expect((await f.read(session.id)).events.filter(event => event.kind === 'user')).toHaveLength(2);
  });

  test('recovering an active pending append queues an unconfirmed update without replaying its prompt', async () => {
    const f = await fixture({ reportWorkProgress: async () => {} }); const session = await f.create(); const save = f.store.save.bind(f.store);
    vi.spyOn(f.store, 'save').mockImplementation(async record => { if (record.executionReceipts.length) throw new Error('Synthetic crash after prompt append'); await save(record); });
    await expect(f.start(session.id, session.revision, 'pending-prompt', { attemptId: 'pending-prompt-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString(), workSharing: { shareResults: true } } as Parameters<typeof f.start>[3])).rejects.toThrow('Synthetic crash');
    const copy = `${f.configuration.directory}-pending-prompt`; await cp(f.configuration.directory, copy, { recursive: true });
    const received: HarnessWorkProgress[] = [];
    const restarted = await createHarness({ ...f.configuration, directory: copy }, { ...f.dependencies, reportWorkProgress: async report => { received.push(structuredClone(report)); } });
    fixtures.push({ close: () => restarted.close(), directory: copy, release: [] });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toMatchObject({ phase: 'unconfirmed', sequence: 1, attemptId: 'pending-prompt-attempt' });
    expect(received[0]).not.toHaveProperty('result');
    expect((await restarted.store.load(session.id, 'fixture-human', scope)).executionReceipts[0]?.status).toBe('uncertain');
    expect((await restarted.store.events(session.id)).filter(event => event.kind === 'user')).toHaveLength(1); expect(f.provider.run).not.toHaveBeenCalled();
  });

  test('a second crash during restart interruption persistence keeps its unconfirmed report durable', async () => {
    const entered = deferred();
    const f = await fixture({ run: async turn => { entered.resolve(); await stoppedBy(turn.signal); }, reportWorkProgress: async () => {} });
    const session = await f.create();
    await f.start(session.id, session.revision, 'restart-append', { attemptId: 'restart-append-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString(), workSharing: { shareResults: true } } as Parameters<typeof f.start>[3]);
    await entered.promise;
    const copy = `${f.configuration.directory}-restart-append`;
    await f.store.exclusive(session.id, () => cp(f.configuration.directory, copy, { recursive: true }));
    const interruptedStore = new HarnessStore(copy);
    vi.spyOn(interruptedStore, 'save').mockRejectedValueOnce(new Error('Synthetic second crash after interruption append'));
    await expect(interruptedStore.initialize()).rejects.toThrow('Synthetic second crash');
    const received: HarnessWorkProgress[] = [];
    const restarted = await createHarness({ ...f.configuration, directory: copy }, { ...f.dependencies, reportWorkProgress: async report => { received.push(structuredClone(report)); } });
    fixtures.push({ close: () => restarted.close(), directory: copy, release: [] });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toMatchObject({ phase: 'unconfirmed', sequence: 2, attemptId: 'restart-append-attempt' });
    expect(received[0]).not.toHaveProperty('result');
    expect((await restarted.store.events(session.id)).map(event => event.sequence)).toEqual([1, 2]);
    expect(f.provider.run).toHaveBeenCalledTimes(1);
  });

  test('approval authority can inspect the session without waiting on its own file lock', async () => {
    let inspect = async () => {};
    const f = await fixture({
      run: async turn => { await turn.approve({ kind: 'tool', title: 'Fixture request', description: 'An isolated request with no tool operation.' }); },
      authority: async request => { if (request.path.includes('/approvals/')) await inspect(); },
    });
    const session = await f.create(); inspect = async () => { await f.read(session.id); };
    await f.start(session.id, session.revision, 'approval-lock');
    await vi.waitFor(async () => expect((await f.read(session.id)).approvals).toHaveLength(1));
    const approval = (await f.read(session.id)).approvals[0]!;
    await expect(f.dispatch(`/sessions/${session.id}/approvals/${approval.id}`, 'POST', { expectedRevision: approval.revision, decision: 'deny' }, 'approval-lock-answer')).resolves.toMatchObject({ status: 200 });
  });
});
