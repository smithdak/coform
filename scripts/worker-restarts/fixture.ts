import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { createApp } from '../../apps/api/src/app.js';
import { selectAcceptedRequirement } from '../../apps/api/tests/fixtures/requirements.js';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '../../packages/persistence/src/index.js';
import type { Actor, Budget, BudgetReservation, Channel, DispatcherBinding, DocumentRun, Membership, ParticipationJob, Scope, WorkItem } from '../../packages/contracts/src/index.js';
import type { PreparedRun } from '../../packages/workflows/src/index.js';

export const labels = ['document-mid', 'document-local', 'document-committed', 'shared-mid', 'shared-local', 'shared-committed', 'workflow-live'] as const;
export type Label = typeof labels[number];
type Listener = ReturnType<typeof serve>;
export interface ProcessHandle { child: ChildProcess; label: string; log: string; stopped: boolean }
interface Gate { path: string; stage: 'before' | 'after'; seen: boolean; body?: unknown; status?: number; release(discard?: boolean): void; wait: Promise<boolean> }
export async function until<T>(label: string, read: () => Promise<T | undefined>, timeout = 20_000, signal?: AbortSignal): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { signal?.throwIfAborted(); const value = await read(); if (value !== undefined) return value; await pause(50, undefined, { signal }); }
  throw new Error(`Synthetic restart fixture timed out: ${label}`);
}
export async function sourceHashes() {
  const files = ['package.json', 'pnpm-lock.yaml', 'scripts/worker-restarts.test.ts', 'scripts/verify-scheduling-temporal.ts', 'apps/api/tests/fixtures/requirements.ts'];
  async function walk(directory: string) { for (const entry of await readdir(directory, { withFileTypes: true })) { const path = join(directory, entry.name); if (entry.isDirectory()) await walk(path); else if (/\.(?:ts|json)$/.test(entry.name)) files.push(path); } }
  for (const directory of ['scripts/worker-restarts', ...['api', 'runner', 'workflow-worker'].map(name => `apps/${name}/src`), ...['contracts', 'domain', 'persistence', 'runtime-api', 'installation', 'workflows'].map(name => `packages/${name}/src`)]) await walk(directory);
  return Object.fromEntries(await Promise.all(files.sort().map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
}
async function port() {
  const server = createServer();
  try { await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); }); const address = server.address(); assert.ok(address && typeof address === 'object'); return address.port; }
  finally { await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); }
}
async function stopListener(server: Listener) { if ('closeAllConnections' in server) server.closeAllConnections(); await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); }
export async function stopProcess(handle: ProcessHandle, signal: 'SIGKILL' | 'SIGTERM' = 'SIGKILL') {
  handle.stopped = true;
  if (handle.child.exitCode !== null || handle.child.signalCode !== null) return;
  const exit = new Promise<void>(done => handle.child.once('exit', () => done())); handle.child.kill(signal);
  try { await Promise.race([exit, pause(8000, undefined, { ref: false }).then(() => { throw new Error('Owned child stop exceeded eight seconds.'); })]); }
  finally { if (handle.child.exitCode === null && handle.child.signalCode === null) { handle.child.kill('SIGKILL'); await exit; } }
}
export async function createRestartFixture(options: { url: string; directory: string; binding: DispatcherBinding; signal: AbortSignal }) {
  const schema = `coform_worker_restart_${randomUUID().replaceAll('-', '')}`;
  let database: Database | undefined;
  const listeners: Listener[] = [], processes: ProcessHandle[] = [], gates: Gate[] = [];
  const providerRequests: Array<{ label: Label; at: string; responseId: string }> = [];
  const apiRequests: Array<{ path: string; workerId?: string; status: number }> = [];
  const modelReleases = new Set<() => void>();
  const token = randomUUID(), humanToken = randomUUID(), owner = `owner-${randomUUID()}`, agent = `agent-${randomUUID()}`;
  const origin = 'http://127.0.0.1'; let apiOrigin = '', cookie = '', active: Label = labels[0], holdModel = false;
  const scopes = Object.fromEntries(labels.map(label => [label, { organizationId: `org-${randomUUID()}`, workspaceId: `workspace-${randomUUID()}`, clientId: `client-${randomUUID()}`, clientSpaceId: `space-${randomUUID()}`, engagementId: `eng-${randomUUID()}` } satisfies Scope])) as Record<Label, Scope>;
  async function close() {
    for (const gate of gates) gate.release(true); for (const release of modelReleases) release();
    const errors: unknown[] = [];
    for (const handle of [...processes].reverse()) { try { await stopProcess(handle); } catch (error) { errors.push(error); } }
    for (const listener of [...listeners].reverse()) { try { await stopListener(listener); } catch (error) { errors.push(error); } }
    if (database) { try { await database.query(`DROP SCHEMA "${schema}" CASCADE`); } catch (error) { errors.push(error); } finally { await database.close(); } }
    if (errors.length) throw new AggregateError(errors, 'Isolated worker fixture cleanup failed.');
  }
  function spawnProcess(path: string, environment: NodeJS.ProcessEnv, preload = false) {
    options.signal.throwIfAborted();
    const child = spawn(process.execPath, ['--import', 'tsx', ...(preload ? ['--import', resolve('scripts/worker-restarts/preload.ts')] : []), resolve(path)], { cwd: resolve('.'), env: { PATH: process.env['PATH'], LANG: 'C', ...environment }, stdio: ['ignore', 'pipe', 'pipe'] });
    const handle: ProcessHandle = { child, label: path, log: '', stopped: false }; processes.push(handle);
    for (const stream of [child.stdout, child.stderr]) stream?.on('data', (bytes: Buffer) => { handle.log = (handle.log + bytes.toString()).slice(-20_000); });
    child.on('error', () => { handle.stopped = true; });
    return handle;
  }
  async function listen(fetch: (request: Request) => Promise<Response>) { const server = serve({ hostname: '127.0.0.1', port: 0, fetch }); listeners.push(server); const address = await until('listener', async () => server.address() || undefined); assert.ok(typeof address === 'object'); return `http://127.0.0.1:${address.port}`; }
  async function request(path: string, method = 'GET', body?: unknown, internal = false) {
    return fetch(`${apiOrigin}${path}`, { method, headers: { ...(internal ? { Authorization: `Bearer ${token}` } : { Cookie: cookie, Origin: origin }), 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.any([options.signal, AbortSignal.timeout(10_000)]) });
  }
  async function value<T>(path: string, method = 'GET', body?: unknown, internal = false): Promise<T> { const response = await request(path, method, body, internal); assert.ok(response.ok, `Synthetic API ${method} ${path} returned ${response.status}`); return response.json() as Promise<T>; }
  try {
    database = await createDatabase({ url: options.url, schema });
    options.signal.throwIfAborted();
    for (const actor of [{ id: owner, kind: 'human', name: 'Synthetic restart owner', role: 'Lead', availability: 'active' }, { id: agent, kind: 'agent', name: 'Synthetic restart specialist', role: 'Document preparation', availability: 'idle' }] satisfies Actor[]) await putEntity(database, 'actor', actor, true);
    for (const [label, scope] of Object.entries(scopes)) {
      await putEntity(database, 'engagement', { id: scope.engagementId, scope, name: label, clientName: 'Synthetic restart fixture' }, true);
      await putEntity(database, 'channel', { id: `channel-${label}`, scope, name: label, description: '', visibility: 'internal', memberIds: [owner, agent], revision: 1, createdAt: new Date().toISOString() } satisfies Channel, true);
      for (const id of [owner, agent]) await putEntity(database, 'membership', { id: `${label}-${id}`, scope, actorId: id, role: id === owner ? 'admin' : 'agent', channelIds: [`channel-${label}`], revision: 1 } satisfies Membership, true);
    }
    const app = await createApp({ database, seedSample: false, webOrigin: origin, serviceToken: token, sessionTokens: { [humanToken]: owner }, providersConfigured: true, executionLimits: { limitMinor: 1000, providerReservationMinor: 50, concurrencyLimit: 1 }, dispatcherBindings: [options.binding] });
    apiOrigin = await listen(async request => {
      const path = new URL(request.url).pathname;
      const body = request.method === 'POST' ? await request.clone().json().catch(() => undefined) as { workerId?: string; status?: string } | undefined : undefined;
      const gate = gates.find(item => !item.seen && item.path === path && (path.endsWith('/result') || body?.status === 'verifying'));
      if (gate?.stage === 'before') { gate.seen = true; gate.body = body; if (await gate.wait) return Response.json({ error: { code: 'SYNTHETIC_RESPONSE_LOSS' } }, { status: 503 }); }
      const response = await app.fetch(request);
      apiRequests.push({ path, ...(body?.workerId ? { workerId: body.workerId } : {}), status: response.status });
      if (gate?.stage === 'after') { gate.seen = true; gate.body = body; gate.status = response.status; await gate.wait; }
      return response;
    });
    const login = await fetch(`${apiOrigin}/api/auth/session`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: humanToken }), signal: AbortSignal.timeout(10_000) }); assert.equal(login.status, 200); cookie = login.headers.get('set-cookie')!.split(';')[0]!; await login.arrayBuffer();
    const providerOrigin = await listen(async request => {
      assert.equal(new URL(request.url).pathname, '/responses'); assert.equal(request.method, 'POST'); assert.equal(request.headers.get('authorization'), null);
      const body = await request.json() as { model: string; stream?: boolean }; assert.equal(body.model, 'coform-synthetic-restart-model'); assert.notEqual(body.stream, true);
      const responseId = `resp_synthetic_${randomUUID().replaceAll('-', '')}`; providerRequests.push({ label: active, at: new Date().toISOString(), responseId });
      if (holdModel) await new Promise<void>(done => { const release = () => { modelReleases.delete(release); done(); }; modelReleases.add(release); });
      return Response.json({ id: responseId, object: 'response', created_at: Math.floor(Date.now() / 1000), status: 'completed', model: body.model, output: [{ type: 'message', id: `msg_synthetic_${randomUUID()}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Synthetic restart result. This is transport evidence only; no business acceptance, external research or delivery has occurred.', annotations: [] }] }], usage: { input_tokens: 123, output_tokens: 45, total_tokens: 168 } });
    });
    const environment: NodeJS.ProcessEnv = { COFORM_API_URL: apiOrigin, COFORM_SERVICE_TOKEN: token, OPENAI_API_KEY: 'coform-synthetic-restart-key', OPENAI_MODEL: 'coform-synthetic-restart-model', COFORM_RESTART_SYNTHETIC_TRANSPORT: '1', COFORM_RESTART_PROVIDER_URL: providerOrigin };
    return {
      database, schema, scopes, token, apiOrigin, processes, providerRequests, apiRequests, request, value, close,
      activate(label: Label, hold = false) { active = label; holdModel = hold; },
      releaseModels() { for (const release of [...modelReleases]) release(); },
      gate(path: string, stage: Gate['stage']) { let release!: Gate['release']; const wait = new Promise<boolean>(done => { release = discard => done(discard ?? false); }); const gate: Gate = { path, stage, seen: false, release, wait }; gates.push(gate); return gate; },
      async runner(label: Label, directory = join(options.directory, label), requestedPort?: number) {
        await mkdir(directory, { mode: 0o700, recursive: true }); const assignedPort = requestedPort ?? await port(); const before = apiRequests.length;
        const handle = spawnProcess('apps/runner/src/server.ts', { ...environment, COFORM_RUNNER_PORT: String(assignedPort), COFORM_RUNNER_HOST: '127.0.0.1', COFORM_RUNNER_DATA_DIR: directory }, true);
        const workerId = await until('production runner startup', async () => { assert.ok(handle.child.exitCode === null && handle.child.signalCode === null, 'Production runner exited during startup.'); return apiRequests.slice(before).find(row => row.path.endsWith('/participation/poll'))?.workerId; }, 20_000, options.signal);
        const url = `http://127.0.0.1:${assignedPort}`; const ready = await fetch(`${url}/ready`, { signal: AbortSignal.timeout(2000) }); assert.equal(ready.status, 200); await ready.arrayBuffer();
        return { ...handle, directory, port: assignedPort, workerId, url };
      },
      async execute(url: string, prepared: PreparedRun) { const response = await fetch(`${url}/execute`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(prepared), signal: AbortSignal.any([options.signal, AbortSignal.timeout(150_000)]) }); assert.equal(response.status, 200); return response.json() as Promise<{ status: string }>; },
      async work(label: Label, admit = true) {
        const work = (await value<{ workItem: WorkItem }>(`/api/engagements/${scopes[label].engagementId}/work-items`, 'POST', { title: label, objective: 'Exercise a synthetic provider protocol with an explicit interruption and preserve durable execution authority.', assigneeId: agent })).workItem;
        const selected = await selectAcceptedRequirement(request, work);
        const ready = (await value<{ workItem: WorkItem }>(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: selected.workItem.revision, status: 'ready' })).workItem;
        const prepared = admit ? await value<PreparedRun>('/api/internal/runs', 'POST', { workItemId: ready.id, expectedRevision: ready.revision }, true) : undefined;
        return { work: ready, prepared };
      },
      async shared(label: Label) {
        const channel = `channel-${label}`;
        await value(`/api/channels/${channel}/participation/${agent}`, 'PUT', { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: false });
        await value(`/api/channels/${channel}/messages`, 'POST', { body: 'Please prepare a bounded synthetic restart response.', mentions: [agent] });
        const job = (await listEntities<ParticipationJob>(database!, 'participation-job')).find(row => row.scope.engagementId === scopes[label].engagementId); assert.ok(job); return job;
      },
      async state(label: Label) {
        const reservations = (await listEntities<BudgetReservation>(database!, 'budget-reservation')).filter(row => row.scope.engagementId === scopes[label].engagementId); assert.equal(reservations.length, 1);
        const budgets = (await listEntities<Budget>(database!, 'execution-budget')).filter(row => row.scope.engagementId === scopes[label].engagementId); assert.equal(budgets.length, 1);
        return { reservation: reservations[0]!, budget: budgets[0]! };
      },
      async journal(directory: string, key: string) { return JSON.parse(await readFile(join(directory, `${createHash('sha256').update(key).digest('hex')}.json`), 'utf8')) as { state: string; result?: unknown }; },
      async block(run: DocumentRun) { const work = await getEntity<WorkItem>(database!, 'work', run.workItemId); assert.ok(work); await value(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'blocked', reason: 'Synthetic human fences this interrupted attempt without clearing its uncertain provider charge.' }); },
      async workflow(address: string, runner: string) {
        const handle = spawnProcess('apps/workflow-worker/src/server.ts', { COFORM_API_URL: apiOrigin, COFORM_RUNNER_URL: runner, COFORM_SERVICE_TOKEN: token, TEMPORAL_ADDRESS: address, TEMPORAL_NAMESPACE: options.binding.namespace, COFORM_DISPATCHER_BINDINGS: JSON.stringify([options.binding]), COFORM_DISPATCHER_CONSUMER_ID: options.binding.consumerId });
        await until('production workflow-worker startup', async () => { assert.ok(handle.child.exitCode === null && handle.child.signalCode === null, 'Production workflow worker exited during startup.'); return handle.log.includes('workflow-worker.ready') || undefined; }, 30_000, options.signal); return handle;
      },
      async runnerProxy(target: string) {
        const calls: Array<{ at: string; runId: string; attemptId: string; fencingGeneration: number }> = [];
        const url = await listen(async request => {
          assert.equal(new URL(request.url).pathname, '/execute');
          const body = await request.clone().json() as PreparedRun & { run: { attemptId?: string } };
          assert.equal(typeof body.run.attemptId, 'string');
          calls.push({ at: new Date().toISOString(), runId: body.run.id, attemptId: body.run.attemptId!, fencingGeneration: body.run.fencingGeneration });
          return fetch(`${target}/execute`, { method: 'POST', headers: request.headers, body: JSON.stringify(body), signal: AbortSignal.timeout(150_000) });
        });
        return { url, calls };
      },
    };
  } catch (error) { await close(); throw error; }
}
