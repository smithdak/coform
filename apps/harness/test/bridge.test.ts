import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { HarnessSessionDetailSchema, HarnessSessionSchema, type HarnessLogin, type Scope } from '@coform/contracts';
import { createHarness } from '../src/bridge.js';
import { fingerprint } from '../src/store.js';
import { HarnessError, type BridgeRequest, type ExecutionReceipt, type HarnessConfiguration, type NativeProvider, type NativeTurn } from '../src/types.js';

// Every provider is explicitly injected. These tests never launch a CLI, sign in,
// contact a provider, use Git, or touch the installed API/database/workspace.
const scope: Scope = { organizationId: 'fixture-org', workspaceId: 'fixture-workspace', clientId: 'fixture-client', clientSpaceId: 'fixture-space', engagementId: 'fixture-engagement' };
const fixtures: Array<{ close: () => Promise<void>; directory: string; release: Array<() => void> }> = [];
function deferred<T = void>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
const stoppedBy = (signal: AbortSignal) => new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });

async function fixture(options: { run?: NativeProvider['run']; authority?: (request: BridgeRequest, receipt: ExecutionReceipt) => Promise<void>; reportStopped?: (receipt: ExecutionReceipt) => Promise<void> } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'coform-harness-bridge-test-'));
  const status: NativeProvider['status'] = async () => ({ id: 'codex', provider: 'codex', name: 'Injected fake provider', status: 'ready', models: [{ id: 'fake-model', name: 'Explicit fake model' }] });
  const provider: NativeProvider = { status: vi.fn(status), run: vi.fn(options.run ?? (async () => {})), login: vi.fn(async () => { throw new Error('Provider login is forbidden in bridge fixtures.'); }) };
  const authority = vi.fn(options.authority ?? (async () => {}));
  const reportStopped = vi.fn(options.reportStopped ?? (async () => {}));
  const createWorkspace = vi.fn(async (_project: HarnessConfiguration['projects'][number], path: string) => { await mkdir(path, { recursive: true, mode: 0o700 }); });
  const configuration: HarnessConfiguration = { directory, projects: [{ id: 'fixture-project', name: 'Isolated fake project', scope, rootPath: join(directory, 'unused-project') }], binaries: { codex: '/never-execute-codex', claude: '/never-execute-claude' } };
  const dependencies = { providers: { codex: provider, claude: provider }, authority, reportStopped, createWorkspace };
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
  return { ...harness, dispatch, create, read, receipt, start, provider, authority, reportStopped, createWorkspace, configuration, dependencies, cleanup };
}

afterEach(async () => {
  vi.useRealTimers();
  for (const item of fixtures.splice(0).reverse()) { for (const release of item.release) release(); await item.close(); await rm(item.directory, { recursive: true, force: true }); }
  vi.restoreAllMocks();
});

describe('durable session commands and source boundaries', () => {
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
    const path = `/sessions/${session.id}/approvals/${approval.id}`;
    await expect(f.dispatch(path, 'POST', { expectedRevision: approval.revision + 1, decision: 'approve' }, 'wrong-revision')).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const decision = { expectedRevision: approval.revision, decision: 'approve' };
    const first = await f.dispatch(path, 'POST', decision, 'exact-decision');
    expect(await f.dispatch(path, 'POST', decision, 'exact-decision')).toEqual(first);
    expect(await answered.promise).toEqual({ decision: 'approve' });
    await expect(f.dispatch(path, 'POST', decision, 'second-decision')).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
    const recorded = await f.read(session.id); expect(recorded.approvals[0]).toMatchObject({ status: 'approved', revision: 2 });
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
    vi.mocked(f.provider.status).mockImplementation(async () => { checked.resolve(); await release.promise; return { id: 'codex', provider: 'codex', name: 'Injected fake', status: 'ready', models: [] }; });
    const session = await f.create(); await f.start(session.id, session.revision); await checked.promise;
    const current = await f.read(session.id); await f.dispatch(`/sessions/${session.id}/interrupt`, 'POST', { expectedRevision: current.session.revision }, 'preflight-stop');
    release.resolve(); await vi.waitFor(() => expect(f.reportStopped).toHaveBeenCalledTimes(1));
    expect(f.provider.run).not.toHaveBeenCalled();
  });

  test('a restart preserves uncertain execution and never automatically replays its prompt', async () => {
    const entered = deferred();
    const f = await fixture({ run: async turn => { entered.resolve(); await stoppedBy(turn.signal); throw new Error('Original fixture stopped during teardown'); } });
    const session = await f.create(); await f.start(session.id, session.revision); await entered.promise;
    // Clone only the committed bytes to model an abrupt owner-process loss. The
    // original fake can then be stopped without rewriting that crash snapshot.
    const restartDirectory = `${f.configuration.directory}-restart`; await cp(f.configuration.directory, restartDirectory, { recursive: true });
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
