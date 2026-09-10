import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createHarness } from '../src/bridge.js';
import { nativeEnvironment, spawnNative, stopNative } from '../src/process.js';
import { HarnessError, type BridgeRequest, type ExecutionReceipt, type NativeProvider } from '../src/types.js';

// Actual temporary Node processes only. No Codex/Claude executable, account,
// remote transport, installed project, or SQL database is used.
let directory: string;
const cleanupGroups = new Set<number>();
const originalKill = process.kill.bind(process);
const scope = { organizationId: 'fixture-org', workspaceId: 'fixture-workspace', clientId: 'fixture-client', clientSpaceId: 'fixture-space', engagementId: 'fixture-engagement' };
type Pids = { native: number; descendant: number };
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'coform-native-lifetime-')); });
afterEach(async () => {
  vi.restoreAllMocks();
  for (const pid of cleanupGroups) try { originalKill(-pid, 'SIGKILL'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  cleanupGroups.clear();
  await rm(directory, { recursive: true, force: true });
});
async function eventually(assertion: () => Promise<void>, timeout = 6_000) {
  const until = Date.now() + timeout;
  for (;;) { try { return await assertion(); } catch (error) { if (Date.now() >= until) throw error; await new Promise(resolve => setTimeout(resolve, 20)); } }
}
async function alive(pid: number) {
  try { const stat = await readFile(`/proc/${pid}/stat`, 'utf8'); return !['Z', 'X'].includes(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0]!); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
async function fakeProgram() {
  const script = join(directory, 'native.mjs'), info = join(directory, 'native-pids.json');
  await writeFile(script, `import { spawn } from 'node:child_process';\nimport { writeFileSync } from 'node:fs';\nconst descendant = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' });\nwriteFileSync(process.argv[2], JSON.stringify({ native: process.pid, descendant: descendant.pid }));\nprocess.on('SIGTERM', () => {}); process.stdin.resume(); setInterval(() => {}, 1000);\n`);
  return { script, info };
}
async function pids(info: string): Promise<Pids> {
  let result: Pids | undefined;
  await eventually(async () => { result = JSON.parse(await readFile(info, 'utf8')) as Pids; expect(await alive(result.native)).toBe(true); expect(await alive(result.descendant)).toBe(true); });
  cleanupGroups.add(result!.native); return result!;
}
async function stopped(values: Pids) { await eventually(async () => { expect(await alive(values.native)).toBe(false); expect(await alive(values.descendant)).toBe(false); }); }
function drain(child: ChildProcessWithoutNullStreams) { child.stdout.resume(); child.stderr.resume(); }

describe.skipIf(process.platform !== 'linux')('independent native process lifetime', () => {
  test('abrupt bridge-parent death kills the actual native group even though both groups are detached', async () => {
    const fixture = await fakeProgram();
    const parentScript = join(directory, 'parent.mjs');
    const processModule = new URL('../src/process.ts', import.meta.url).href;
    const guardianInfo = join(directory, 'guardian.json');
    await writeFile(parentScript, `import { writeFileSync } from 'node:fs';\nimport { spawnNative, nativeEnvironment } from ${JSON.stringify(processModule)};\nconst child = spawnNative(process.execPath, [${JSON.stringify(fixture.script)}, ${JSON.stringify(fixture.info)}], { env: nativeEnvironment(${JSON.stringify(directory)}, 'codex'), deadlineAt: new Date(Date.now() + 60000).toISOString() });\nchild.stdout.resume(); child.stderr.resume();\nwriteFileSync(${JSON.stringify(guardianInfo)}, JSON.stringify({ pid: child.pid }));\nsetInterval(() => {}, 1000);\n`);
    const parent = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), parentScript], { env: nativeEnvironment(directory, 'codex'), stdio: 'ignore', detached: true });
    cleanupGroups.add(parent.pid!); const parentClosed = once(parent, 'close');
    const values = await pids(fixture.info);
    const guardian = JSON.parse(await readFile(guardianInfo, 'utf8')) as { pid: number }; cleanupGroups.add(guardian.pid);
    originalKill(parent.pid!, 'SIGKILL'); await parentClosed;
    expect(parent.signalCode).toBe('SIGKILL');
    await stopped(values);
    await eventually(async () => { expect(await alive(guardian.pid)).toBe(false); });
  }, 12_000);

  test('the independent original deadline kills leader and descendant without a bridge stop request', async () => {
    const fixture = await fakeProgram();
    const child = spawnNative(process.execPath, [fixture.script, fixture.info], { env: nativeEnvironment(directory, 'codex'), deadlineAt: new Date(Date.now() + 1_500).toISOString() });
    cleanupGroups.add(child.pid!); drain(child); const closed = once(child, 'close');
    const values = await pids(fixture.info);
    // Native stdin may close normally while the independent IPC lease is live.
    child.stdin.end();
    expect(await alive(values.native)).toBe(true);
    await closed; await stopNative(child); await stopped(values);
  }, 10_000);

  async function bridgeFixture(provider: NativeProvider, receipts: ExecutionReceipt[]) {
    return createHarness({ directory: join(directory, 'harness'), projects: [{ id: 'project', name: 'Temporary fixture', rootPath: directory, scope }] }, { providers: { codex: provider, claude: provider }, authority: async () => {}, reportStopped: async receipt => { receipts.push(structuredClone(receipt)); }, createWorkspace: async (_project, path) => { await mkdir(path, { recursive: true }); } });
  }
  function readyProvider(run: NativeProvider['run']): NativeProvider {
    return { status: async () => ({ id: 'codex', provider: 'codex', name: 'Synthetic process fixture', status: 'ready', models: [] }), login: async () => { throw new Error('No account calls'); }, run };
  }
  function request(path: string, body?: unknown): BridgeRequest { return { actorId: 'fixture-human', scope, method: body === undefined ? 'GET' : 'POST', path, ...(body === undefined ? {} : { body, idempotencyKey: `fixture:${path}` }) }; }

  test('normal owner cancellation publishes a stopped receipt only after the actual group is no longer live', async () => {
    const fixture = await fakeProgram(); const receipts: ExecutionReceipt[] = [];
    const bridge = await bridgeFixture(readyProvider(async input => {
      const child = spawnNative(process.execPath, [fixture.script, fixture.info], { env: nativeEnvironment(directory, 'codex'), deadlineAt: input.deadlineAt }); cleanupGroups.add(child.pid!); drain(child);
      try { await new Promise<void>((_resolve, reject) => { const abort = () => reject(new Error('Owner interrupted')); input.signal.addEventListener('abort', abort, { once: true }); if (input.signal.aborted) abort(); }); }
      finally { await stopNative(child); }
    }), receipts);
    try {
      const created = await bridge.dispatch(request('/sessions', { title: 'Actual fake child', connectionId: 'codex', projectId: 'project' }));
      const sessionId = (created.body as { session: { id: string } }).session.id;
      await bridge.dispatch(request(`/sessions/${sessionId}/turns`, { expectedRevision: 1, text: 'Wait for explicit interruption', execution: { attemptId: 'cancel-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString() } }));
      const values = await pids(fixture.info); expect(receipts).toEqual([]);
      await bridge.dispatch(request(`/sessions/${sessionId}/interrupt`, { expectedRevision: 2 }));
      await eventually(async () => { expect(receipts).toHaveLength(1); });
      await stopped(values);
      expect(receipts[0]).toMatchObject({ attemptId: 'cancel-attempt', status: 'stopped', stoppedAt: expect.any(String) });
    } finally { await bridge.close(); }
  }, 10_000);

  test('EPERM during teardown stays uncertain and cannot publish a confirmed stop receipt', async () => {
    const fixture = await fakeProgram(); const receipts: ExecutionReceipt[] = [];
    const child = spawn(process.execPath, [fixture.script, fixture.info], { env: nativeEnvironment(directory, 'codex'), stdio: 'pipe', detached: true }); cleanupGroups.add(child.pid!); drain(child);
    const values = await pids(fixture.info);
    const bridge = await bridgeFixture(readyProvider(async () => { await stopNative(child); }), receipts);
    try {
      vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('Synthetic EPERM'), { code: 'EPERM' }); });
      await expect(stopNative(child)).rejects.toMatchObject({ code: 'NATIVE_STOP_UNCONFIRMED' });
      const created = await bridge.dispatch(request('/sessions', { title: 'Unconfirmed fake child', connectionId: 'codex', projectId: 'project' }));
      const sessionId = (created.body as { session: { id: string } }).session.id;
      await bridge.dispatch(request(`/sessions/${sessionId}/turns`, { expectedRevision: 1, text: 'Teardown failure fixture', execution: { attemptId: 'uncertain-attempt', deadlineAt: new Date(Date.now() + 60_000).toISOString() } }));
      await eventually(async () => {
        const result = await bridge.dispatch(request(`/sessions/${sessionId}`));
        expect(result.body).toMatchObject({ executionReceipts: [{ attemptId: 'uncertain-attempt', status: 'uncertain' }] });
      });
      expect(receipts).toEqual([]); expect(await alive(values.native)).toBe(true);
    } finally { vi.restoreAllMocks(); originalKill(-child.pid!, 'SIGKILL'); await bridge.close(); }
  }, 10_000);
});
