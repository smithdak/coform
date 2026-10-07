import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import type { DispatcherBinding } from '../../packages/contracts/src/index.js';
import { createRestartFixture, sourceHashes, stopProcess, until, type Label, type ProcessHandle } from '../worker-restarts/fixture.js';

// Reuse the synthetic actor/API fixture. Only this new bridge and provider hold
// inject the additional causal boundaries; production worker code is unchanged.
export const cases = { 'document-preclaim': 'document-mid', 'shared-preclaim': 'shared-mid', 'shared-policy': 'shared-local', 'shared-channel': 'shared-committed', 'shared-deadline': 'workflow-live' } as const satisfies Record<string, Label>;
export type Case = keyof typeof cases;
export async function extendedSourceHashes() {
  const paths = ['scripts/worker-restarts-extended.test.ts', 'scripts/worker-restart-authority/extended-fixture.ts'];
  return { ...await sourceHashes(), ...Object.fromEntries(await Promise.all(paths.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')]))) };
}
async function freePort() {
  const listener = createServer(); await new Promise<void>((done, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', done); });
  const address = listener.address(); assert.ok(address && typeof address === 'object');
  await new Promise<void>((done, reject) => listener.close(error => error ? reject(error) : done())); return address.port;
}
export async function createAuthorityFixture(input: { url: string; directory: string; signal: AbortSignal }) {
  const binding: DispatcherBinding = { schemaVersion: 1, consumerId: `restart-authority-${randomUUID()}`, installationId: randomUUID(), logicalTemporalTargetId: randomUUID(), namespace: 'default', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
  const api = await createRestartFixture({ ...input, binding });
  const listeners: ReturnType<typeof serve>[] = [], processes: ProcessHandle[] = [], releases = new Set<() => void>();
  const providerRequests: Array<{ case: Case; at: string }> = [], polls: Array<{ workerId: string; at: string }> = [];
  let current: Case = 'shared-deadline';
  let gate: { path: string; seen: boolean; status?: number; release(): void; wait: Promise<void> } | undefined;
  async function listen(fetch: (request: Request) => Promise<Response>) { const server = serve({ hostname: '127.0.0.1', port: 0, fetch }); listeners.push(server); const address = await until('authority fixture listener', async () => server.address() || undefined, 5000, input.signal); assert.ok(typeof address === 'object'); return `http://127.0.0.1:${address.port}`; }
  async function close() {
    gate?.release(); for (const release of releases) release();
    const errors: unknown[] = [];
    for (const process of [...processes].reverse()) { try { await stopProcess(process); } catch (error) { errors.push(error); } }
    for (const listener of [...listeners].reverse()) { try { if ('closeAllConnections' in listener) listener.closeAllConnections(); await new Promise<void>((done, reject) => listener.close(error => error ? reject(error) : done())); } catch (error) { errors.push(error); } }
    try { await api.close(); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Extended worker fixture cleanup failed.');
  }
  try {
    const bridge = await listen(async request => {
      const path = new URL(request.url).pathname; assert.ok(path.startsWith('/api/internal/'));
      const text = request.method === 'GET' ? undefined : await request.text();
      const body = text ? JSON.parse(text) as { workerId?: string } : undefined;
      const response = await fetch(`${api.apiOrigin}${path}`, { method: request.method, headers: request.headers, ...(text === undefined ? {} : { body: text }), redirect: 'error', signal: AbortSignal.any([input.signal, AbortSignal.timeout(10_000)]) });
      const bytes = await response.arrayBuffer();
      if (path.endsWith('/participation/poll') && body?.workerId) polls.push({ workerId: body.workerId, at: new Date().toISOString() });
      if (gate && gate.path === path && !gate.seen) { gate.status = response.status; gate.seen = true; await gate.wait; }
      return new Response(bytes, { status: response.status, headers: response.headers });
    });
    const provider = await listen(async request => {
      assert.equal(new URL(request.url).pathname, '/responses'); assert.equal(request.method, 'POST'); assert.equal(request.headers.get('authorization'), null);
      const body = await request.json() as { model: string }; assert.equal(body.model, 'coform-synthetic-restart-model');
      providerRequests.push({ case: current, at: new Date().toISOString() });
      await new Promise<void>(done => { const release = () => { releases.delete(release); done(); }; releases.add(release); });
      // Every invocation in this profile is killed while its response is held.
      return Response.json({ error: { message: 'Synthetic interrupted transport', type: 'fixture', code: 'fixture_interruption' } }, { status: 503 });
    });
    return {
      api, providerRequests, polls, close,
      holdDispatch(path: string) { let release!: () => void; const wait = new Promise<void>(done => { release = done; }); gate = { path, seen: false, release, wait }; return gate; },
      releaseModel() { for (const release of [...releases]) release(); },
      async runner(name: Case, journal = join(input.directory, name), requestedPort?: number) {
        current = name; input.signal.throwIfAborted(); await mkdir(journal, { recursive: true, mode: 0o700 }); const port = requestedPort ?? await freePort(), before = polls.length;
        const child = spawn(process.execPath, ['--import', 'tsx', '--import', resolve('scripts/worker-restarts/preload.ts'), resolve('apps/runner/src/server.ts')], { cwd: resolve('.'), stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env['PATH'], LANG: 'C', COFORM_API_URL: bridge, COFORM_SERVICE_TOKEN: api.token, COFORM_RUNNER_PORT: String(port), COFORM_RUNNER_HOST: '127.0.0.1', COFORM_RUNNER_DATA_DIR: journal, OPENAI_API_KEY: 'coform-synthetic-restart-key', OPENAI_MODEL: 'coform-synthetic-restart-model', COFORM_RESTART_SYNTHETIC_TRANSPORT: '1', COFORM_RESTART_PROVIDER_URL: provider } });
        const handle: ProcessHandle = { child, label: name, log: '', stopped: false }; processes.push(handle);
        for (const stream of [child.stdout, child.stderr]) stream?.on('data', (bytes: Buffer) => { handle.log = (handle.log + bytes.toString()).slice(-10_000); });
        child.on('error', () => { handle.stopped = true; });
        const workerId = await until('extended production runner', async () => { assert.ok(child.exitCode === null && child.signalCode === null, 'Extended runner exited before readiness.'); return polls.slice(before).at(0)?.workerId; }, 20_000, input.signal);
        return { ...handle, workerId, directory: journal, port, url: `http://127.0.0.1:${port}` };
      },
    };
  } catch (error) { await close(); throw error; }
}
