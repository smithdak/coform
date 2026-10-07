import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import { EngineeringConfigurationSchema, type ArtifactVersion, type Budget, type BudgetReservation, type EngineeringJob, type SharedDocument, type WorkItem } from '../packages/contracts/src/index.js';
import { createDatabase, getEntity, listEntities } from '../packages/persistence/src/index.js';
import { engineeringFixture } from '../packages/domain/src/engineering-fixture.js';
import { browserProfileDigest, browserRequirementVersions, digest, issueTrackerProfile, scopeDigest, type DeliveryConfiguration, type DeliveryJob } from '../packages/delivery/src/index.js';
import { createApp } from '../apps/api/src/app.js';
import { northstarScope as scope } from '../apps/api/src/seed.js';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements.js';
import { createEngineeringApi } from '../apps/engineering-worker/src/api.js';
import { createEngineeringWorker } from '../apps/engineering-worker/src/worker.js';
import { EngineeringWorkerConfigSchema } from '../apps/engineering-worker/src/config.js';
import { createDeliveryApi, type DeliveryApi } from '../apps/delivery-worker/src/api.js';
import { createDeliveryWorker } from '../apps/delivery-worker/src/worker.js';
import { DeliveryWorkerConfigSchema } from '../apps/delivery-worker/src/config.js';
import { createPreviewServer } from '../apps/delivery-worker/src/preview.js';

export const effectsBuildImage = 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e';
const execute = promisify(execFile);
export async function createDeliveryEffectsFixture(directory: string, databaseUrl: string, label: string, options: { previewOrigin?: string; webOrigin?: string } = {}) {
  assert.ok(directory.startsWith('/tmp/coform-delivery-effects-'));
  const schema = `coform_effects_${randomUUID().replaceAll('-', '')}`;
  await mkdir(directory, { mode: 0o700 });
  const database = await createDatabase({ url: databaseUrl, schema });
  const repositoryPath = join(directory, 'repository'), stagingPath = join(directory, 'staging'), journal = join(directory, 'candidate-journal');
  let apiServer: ReturnType<typeof serve> | undefined;
  let preview: ReturnType<typeof createPreviewServer> | undefined;
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(new Error('Delivery fixture exceeded its three-minute lifetime.')), 180_000);
  const requests: Array<{ path: string; method: string; status: number; code?: string }> = [];
  const commands: Array<{ path: string; method: string; key: string }> = [];
  const git = async (...args: string[]) => (await execute('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', repositoryPath, ...args], { timeout: 10_000, env: { PATH: process.env['PATH'], LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' } })).stdout.trim();
  async function close() {
    clearTimeout(timer); controller.abort(); const errors: unknown[] = [];
    for (const server of [preview, apiServer]) if (server) {
      try { const closed = new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); if ('closeAllConnections' in server) server.closeAllConnections(); await closed; } catch (error) { errors.push(error); }
    }
    try { await database.transaction(async sql => { await sql.query("SET LOCAL lock_timeout='5s'"); await sql.query("SET LOCAL statement_timeout='10s'"); await sql.query(`DROP SCHEMA "${schema}" CASCADE`); }); } catch (error) { errors.push(error); }
    try { await database.close(); } catch (error) { errors.push(error); }
    try { await rm(directory, { recursive: true, force: true }); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Owned delivery fixture cleanup failed.');
  }
  try {
    await cp(resolve('examples/issue-tracker'), repositoryPath, { recursive: true });
    const usefulScript = await readFile(join(repositoryPath, 'src/client.js'), 'utf8');
    await writeFile(join(repositoryPath, 'src/client.js'), "// Explicit broken starting implementation; the deterministic broker fixture restores the useful application.\n");
    await git('init', '-q', '-b', 'main'); await git('config', 'user.name', 'Disposable Coform operator'); await git('config', 'user.email', 'operator@invalid.local');
    await git('add', '.'); await git('commit', '-qm', 'Synthetic issue tracker baseline without behavior'); const baseCommit = await git('rev-parse', 'HEAD');
    const protocol = await engineeringFixture(new Date(Date.now() - 1000).toISOString());
    const runtime = { ...protocol.runtime, scope };
    const repositoryId = 'effects-repository', environmentId = 'effects-staging';
    const pathPolicy = { version: 'effects-files@1', allowedPaths: ['src/client.js'], protectedPaths: ['build.mjs'] };
    // Explicit synthetic fixture-protocol registration. This does not certify a provider or native account.
    const engineering = EngineeringConfigurationSchema.parse({ repositories: [{ id: repositoryId, name: 'Disposable issue tracker', scope, revision: 1, baseCommit, pathPolicy }], runtimes: [runtime], conformance: [{ record: { ...protocol.conformance, scope, recordedBy: { id: 'human-alex', kind: 'human' } }, evidence: protocol.conformanceEvidence.map(row => ({ ...row, scope, createdBy: { id: 'human-alex', kind: 'human' }, audience: ['human-alex'] })) }] });
    const profile = issueTrackerProfile('service-independent-effects-verifier');
    const policy = { revision: 1, requirementVersions: browserRequirementVersions(profile), planRevision: 1, policyVersion: 'effects-staging@1', verificationProfileDigest: browserProfileDigest(profile) };
    const effectLockPath = join(directory, 'effect-locks', 'repository.lock');
    const engineeringConfig = EngineeringWorkerConfigSchema.parse({ version: 1, installationId: 'disposable-effects', dataRoot: join(directory, 'engineering-worker'), candidateJournalRoot: journal, committer: { committerName: 'Disposable engineering supervisor', committerEmail: 'supervisor@invalid.local' }, repositories: [{ id: repositoryId, scope, rootPath: repositoryPath, ref: 'refs/heads/main', revision: 1, baseCommit, effectLockPath }], fixtures: [{ runtimeId: runtime.id, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion, repositoryId, replacements: [{ path: 'src/client.js', content: usefulScript }] }] });
    const engineeringToken = randomUUID(), deliveryToken = randomUUID(), userToken = randomUUID();
    let api: DeliveryApi, worker: ReturnType<typeof createDeliveryWorker>;
    preview = createPreviewServer({ host: '127.0.0.2', port: 0, authorize: input => api.previewAuthority(input), readActive: id => worker.readActive(id) });
    await new Promise<void>((done, reject) => { preview!.once('error', reject); preview!.listen(0, '127.0.0.2', done); });
    const previewAddress = preview.address(); assert.ok(previewAddress && typeof previewAddress !== 'string'); const previewBackendOrigin = `http://127.0.0.2:${previewAddress.port}`;
    const previewOrigin = options.previewOrigin ?? previewBackendOrigin, webOrigin = options.webOrigin ?? 'http://127.0.0.1';
    const delivery: DeliveryConfiguration = { repositories: [{ id: repositoryId, name: 'Disposable issue tracker', scope, revision: 1, baseCommit }], environments: [{ id: environmentId, name: 'Disposable private staging', scope, ...policy, verifierActorId: profile.verifierActorId, browserProfile: profile }], previewOrigin };
    const app = await createApp({ database, webOrigin, sessionTokens: { [userToken]: 'human-alex' }, engineeringServiceToken: engineeringToken, deliveryServiceToken: deliveryToken, engineering, delivery, executionLimits: { limitMinor: 0, runtimeLimitSeconds: 1800, generationLimit: 8, concurrencyLimit: 4 } });
    await new Promise<void>((done, reject) => { apiServer = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => done()); apiServer.once('error', reject); });
    const address = apiServer!.address(); assert.ok(address && typeof address !== 'string'); const origin = `http://127.0.0.1:${address.port}`;
    const login = await fetch(`${origin}/api/auth/session`, { method: 'POST', headers: { Origin: webOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: userToken }), signal: AbortSignal.timeout(10_000) });
    assert.equal(login.status, 200); await login.arrayBuffer(); const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    async function request(path: string, method = 'GET', body?: unknown, key: string = randomUUID()): Promise<Response> {
      controller.signal.throwIfAborted();
      const response = await fetch(`${origin}${path}`, { method, headers: { Cookie: cookie, Origin: webOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
      const bytes = await response.text(); const result = JSON.parse(bytes) as { error?: { code?: string } };
      requests.push({ path, method, status: response.status, ...(result.error?.code ? { code: result.error.code } : {}) });
      if (method !== 'GET') commands.push({ path, method, key });
      return new Response(bytes, { status: response.status });
    }
    async function value<T>(path: string, method = 'GET', body?: unknown, status = method === 'POST' ? 201 : 200, key?: string): Promise<T> {
      const response = await request(path, method, body, key); const result: unknown = await response.json(); assert.equal(response.status, status, JSON.stringify(result)); return result as T;
    }
    const deliveryConfig = DeliveryWorkerConfigSchema.parse({ version: 1, workerId: `effects-worker-${randomUUID()}`, dataRoot: join(directory, 'delivery-worker'), engineeringJournalRoot: journal, buildImage: effectsBuildImage, buildTimeoutMs: 30_000, repositories: [{ id: repositoryId, scope, rootPath: repositoryPath, ref: 'refs/heads/main', revision: 1, effectLockPath }], environments: [{ id: environmentId, scope, rootPath: stagingPath, ...policy, profile }], preview: { host: '127.0.0.2', port: previewAddress.port } });
    api = createDeliveryApi({ apiUrl: origin, token: deliveryToken, workerId: deliveryConfig.workerId }); worker = createDeliveryWorker(deliveryConfig, api);
    const originalApi = api;
    const engineeringWorker = createEngineeringWorker(engineeringConfig, createEngineeringApi({ apiUrl: origin, token: engineeringToken, workerId: 'effects-engineering-worker' }), 'effects-engineering-worker');
    const document = (await value<{ document: SharedDocument }>('/api/engagements/eng-northstar/documents', 'POST', { title: 'Disposable issue tracker requirements', content: '<p>Users can add, edit, complete, persist, filter and search issues using desktop, mobile, and keyboard input. Human review remains required.</p>' })).document;
    const requirements = (await value<{ artifact: ArtifactVersion }>(`/api/documents/${document.id}/accept`, 'POST', { expectedRevision: document.revision }, 200)).artifact;
    let work = (await value<{ workItem: WorkItem }>('/api/engagements/eng-northstar/work-items', 'POST', { title: `Disposable effects: ${label}`, objective: 'Restore useful issue tracker behavior through bounded engineering, independent browser verification, reviewed Git integration and separate staging.', executionKind: 'engineering', assigneeId: 'agent-analyst', inputArtifactIds: [requirements.id] })).workItem;
    work = (await selectAcceptedRequirement(request, work, { sourceArtifactId: requirements.id })).workItem;
    const queued = (await value<{ job: EngineeringJob }>(`/api/work-items/${work.id}/engineering`, 'POST', { expectedRevision: work.revision, repositoryId, repositoryRevision: 1, baseCommit, pathPolicyVersion: pathPolicy.version, runtimeId: runtime.id, runtimeRevision: runtime.revision, requirementsArtifactId: requirements.id })).job;
    const engineeredResult = await engineeringWorker.runNext(); assert.ok(engineeredResult); const engineered = engineeredResult; assert.equal(engineered.id, queued.id); assert.equal(engineered.status, 'verifying', engineered.summary);
    assert.equal(await git('rev-parse', 'HEAD'), baseCommit); assert.equal(await readFile(join(repositoryPath, 'src/client.js'), 'utf8'), '// Explicit broken starting implementation; the deterministic broker fixture restores the useful application.\n');
    work = (await getEntity<WorkItem>(database, 'work', work.id))!;
    const buildCommand = { expectedRevision: work.revision, repositoryId, environmentId, requirementsArtifactId: requirements.id, baseCommit, candidateCommit: engineered.candidateCommit, candidateReceiptId: engineered.candidateReceiptId };
    const buildKey = randomUUID(); const queuedBuild = (await value<{ job: DeliveryJob }>(`/api/work-items/${work.id}/delivery/build`, 'POST', buildCommand, 201, buildKey)).job;
    assert.equal((await value<{ job: DeliveryJob }>(`/api/work-items/${work.id}/delivery/build`, 'POST', buildCommand, 201, buildKey)).job.id, queuedBuild.id);
    const buildResult = await worker.runNext(controller.signal); assert.ok(buildResult); const build = buildResult; assert.equal(build.id, queuedBuild.id); assert.equal(build.status, 'succeeded', build.summary); assert.ok(build.output && build.verification && build.candidate);
    assert.equal(build.verification.profileVersion, profile.version); assert.deepEqual(build.verification.checks.map(row => row.requirementVersion), browserRequirementVersions(profile));
    assert.equal(build.output.record.artifactDigest, build.verification.artifactDigest);
    async function runWith(wrapped: DeliveryApi = originalApi) { worker = createDeliveryWorker(deliveryConfig, wrapped); return worker.runNext(controller.signal); }
    async function integration() { return (await value<{ job: DeliveryJob }>(`/api/delivery/jobs/${build.id}/authorize-integration`, 'POST', { expectedWorkRevision: build.resultWorkRevision, reason: 'Synthetic human reviewed the exact independent browser evidence and authorizes this development integration only.' })).job; }
    async function release() { return (await value<{ job: DeliveryJob }>(`/api/delivery/jobs/${build.id}/authorize-release`, 'POST', { expectedWorkRevision: build.resultWorkRevision, environmentId, expectedEnvironmentRevision: 1, expectedPreviousReleaseId: null, reason: 'Synthetic human authorizes only this exact integrated artifact for disposable private staging. Customer acceptance remains pending.' })).job; }
    async function handoff() { const current = (await getEntity<WorkItem>(database, 'work', work.id))!; return value(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: current.revision, assigneeId: 'human-jordan', reason: 'Synthetic human takes execution authority away before the physical effect.' }); }
    async function observer(job: DeliveryJob, kind: 'integrate' | 'release') { const current = (await getEntity<DeliveryJob>(database, 'delivery-job', job.id))!; return (await value<{ job: DeliveryJob }>(`/api/delivery/jobs/${job.id}/${kind === 'integrate' ? 'reconcile-integration' : 'reconcile'}`, 'POST', { expectedRevision: current.revision })).job; }
    const pointer = join(stagingPath, scopeDigest(scope), digest(environmentId), 'current.json');
    async function pointerState() { try { const body = await readFile(pointer, 'utf8'); return { body, mtimeNs: (await stat(pointer, { bigint: true })).mtimeNs.toString() }; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; } }
    async function evidence() { return { label, baseCommit, head: await git('rev-parse', 'HEAD'), candidateCommit: engineered.candidateCommit, work: await getEntity<WorkItem>(database, 'work', work.id), engineeringJob: await getEntity<EngineeringJob>(database, 'engineering-job', engineered.id), deliveryJobs: await listEntities<DeliveryJob>(database, 'delivery-job', scope.engagementId), integrationIntents: await listEntities(database, 'delivery-integration-intent', scope.engagementId), integrationReceipts: await listEntities(database, 'delivery-integration-receipt', scope.engagementId), stagingReceipts: await listEntities(database, 'delivery-receipt', scope.engagementId), reservations: await listEntities<BudgetReservation>(database, 'budget-reservation', scope.engagementId), budgets: await listEntities<Budget>(database, 'execution-budget', scope.engagementId), pointer: await pointerState(), requests, commands }; }
    return { close, database, scope, originalApi, runWith, integration, release, handoff, observer, evidence, git, build, engineered, request, value, pointerState, previewOrigin, previewBackendOrigin, readActive: () => worker.readActive(environmentId) };
  } catch (error) { await close(); throw error; }
}
