import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { EngineeringJobSchema, EngineeringObservationSchema, engineeringSpecPayload, type EngineeringObservation, type EngineeringJob, type RepositoryCandidateReceipt } from '@coform/contracts';
import { assertEngineeringAttemptAuthority, assertEngineeringCandidateReceipt, assertEngineeringCheckpoint, assertEngineeringEligibility, engineeringDigest } from '@coform/domain';
import { digest, engineeringCandidateRef, type CandidatePublicationIntent } from '@coform/delivery';
import { engineeringFixture } from '../../../packages/domain/src/engineering-fixture.js';
import { createEngineeringWorker } from '../src/worker.js';
import { EngineeringWorkerConfigSchema } from '../src/config.js';
import type { EngineeringApi } from '../src/api.js';

const execute = promisify(execFile); let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'coform-engineering-worker-')); });
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });
async function git(root: string, ...args: string[]) { return (await execute('git', ['-C', root, ...args], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout.trim(); }
async function fixture() {
  const f = await engineeringFixture(new Date().toISOString());
  let currentTime = new Date(f.now);
  const repo = join(root, 'source'); await mkdir(repo);
  await git(repo, 'init', '-q', '-b', 'main'); await git(repo, 'config', 'user.name', 'Test operator'); await git(repo, 'config', 'user.email', 'operator@localhost');
  for (const file of f.files) { const path = join(repo, file.path); await mkdir(dirname(path), { recursive: true }); await writeFile(path, file.body); }
  await git(repo, 'add', '.'); await git(repo, 'commit', '-qm', 'Registered engineering fixture base');
  const baseCommit = await git(repo, 'rev-parse', 'HEAD'); f.repository.baseCommit = baseCommit; f.spec.baseCommit = baseCommit; f.attempt.baseCommit = baseCommit;
  f.spec.digest = await engineeringDigest(engineeringSpecPayload(f.spec)); f.attempt.specDigest = f.spec.digest;
  let job = EngineeringJobSchema.parse({ id: f.attempt.runId, scope: f.attempt.scope, revision: 1, workItemId: f.attempt.workItemId, workRevision: f.attempt.workRevision, requestedBy: f.spec.work.accountableOwner, specId: f.spec.id, runtimeId: f.runtime.id, repositoryId: f.repository.id, requirementsArtifactId: 'requirements', requirementsDigest: digest('requirements'), status: 'queued', summary: 'Explicit deterministic test fixture', budgetReservationId: f.reservation.id, attemptId: f.attempt.attemptId, grantId: f.grant.id, workspaceId: f.attempt.workspaceId, fencingGeneration: f.attempt.fencingGeneration, createdAt: f.now, updatedAt: f.now });
  const config = EngineeringWorkerConfigSchema.parse({ version: 1, installationId: 'test-supervisor', dataRoot: join(root, 'worker'), candidateJournalRoot: join(root, 'candidates'), committer: { committerName: 'Trusted worker test', committerEmail: 'worker@localhost' }, repositories: [{ id: f.repository.id, scope: f.repository.scope, rootPath: repo, ref: 'refs/heads/main', revision: 1, baseCommit, effectLockPath: join(root, 'effects', 'repository.lock') }], fixtures: [{ runtimeId: f.runtime.id, runtimeRevision: f.runtime.revision, adapterVersion: f.runtime.adapterVersion, repositoryId: f.repository.id, replacements: [{ path: 'src/client.js', content: 'export const label = "Worker-authored fixture";' }] }] });
  let checkpoint: Awaited<Parameters<EngineeringApi['checkpoint']>[1]> | undefined;
  let intent: CandidatePublicationIntent | undefined; let recordedReceipt: RepositoryCandidateReceipt | undefined;
  let observation: EngineeringObservation;
  const events: string[] = [];
  const api: EngineeringApi = {
    queued: async () => job.status === 'queued' ? [structuredClone(job)] : [],
    recoverable: async () => job.status === 'blocked' ? [structuredClone(job)] : [],
    dispatch: async () => { events.push('dispatch'); job = { ...job, status: 'running', workerId: f.attempt.workerId, executionDeadlineAt: f.attempt.deadlineAt, leaseExpiresAt: f.attempt.deadlineAt }; return { job: structuredClone(job), attempt: structuredClone(f.attempt) }; },
    authority: async () => { events.push('current-authority'); return structuredClone({ ...f, toolEffectsAllowed: !job.candidateOperationId }); },
    brokerAuthority: async (_job, request, action) => { events.push(action.operation); await assertEngineeringAttemptAuthority({ ...f, request, action, now: currentTime.toISOString() }); return structuredClone({ ...f, toolEffectsAllowed: !job.candidateOperationId }); },
    providerUsage: async (_job, usage) => { events.push('provider-usage'); job = { ...job, providerUsage: usage }; return structuredClone(job); },
    heartbeat: async () => { events.push('heartbeat'); await assertEngineeringEligibility({ ...f, now: currentTime.toISOString() }); return structuredClone(job); },
    checkpoint: async (_job, input) => {
      events.push('checkpoint-api'); expect(input.complete).toBe(false);
      await assertEngineeringCheckpoint({ spec: f.spec, attempt: f.attempt, checkpoint: input.checkpoint, patchArtifact: input.patchArtifact, files: input.files }); checkpoint = input;
      f.attempt = { ...f.attempt, checkpointId: input.checkpoint.id, checkpointDigest: input.checkpoint.digest };
      job = { ...job, checkpointId: input.checkpoint.id, checkpointDigest: input.checkpoint.digest }; return structuredClone(job);
    },
    candidateIntent: async () => { events.push('candidate-intent'); job = { ...job, candidateOperationId: 'candidate-operation' }; return { job: structuredClone(job), operationId: job.candidateOperationId!, checkpoint: checkpoint!.checkpoint }; },
    candidateAuthority: async (_job, _operationId, effect) => { events.push(effect ? 'effect-authority' : 'candidate-authority'); await assertEngineeringEligibility({ ...f, now: currentTime.toISOString() }); if (effect && !intent) throw new Error('Missing durable actual Git effect intent'); },
    candidateDispatch: async (_job, value) => { events.push('candidate-dispatch'); intent = structuredClone(value); },
    candidate: async (_job, receipt) => {
      events.push('candidate-receipt');
      await assertEngineeringCandidateReceipt({ spec: f.spec, attempt: f.attempt, checkpoint: checkpoint!.checkpoint, receipt, expectedOperationId: 'candidate-operation', expectedCandidateCommit: intent!.candidateCommit, expectedCandidateRefId: intent!.candidateRefId });
      recordedReceipt = receipt; job = { ...job, status: 'verifying', candidateReceiptId: receipt.id, candidateCommit: receipt.candidateCommit, candidateOutcome: 'confirmed' }; return structuredClone(job);
    },
    blocked: async (_job, summary) => { events.push('blocked'); job = { ...job, status: 'blocked', summary }; return structuredClone(job); },
    claimObservation: async () => {
      events.push('observation-claim'); currentTime = new Date(f.attempt.deadlineAt);
      observation = EngineeringObservationSchema.parse({ id: 'bounded-observer', scope: f.attempt.scope, revision: 1, jobId: job.id, workItemId: job.workItemId, operationId: 'candidate-operation', status: 'running', budgetReservationId: 'observer-reservation', attemptId: 'observer-attempt', grantId: 'observer-grant', workerId: f.attempt.workerId, fencingGeneration: 1, executionDeadlineAt: new Date(currentTime.getTime() + 30_000).toISOString(), createdAt: currentTime.toISOString(), updatedAt: currentTime.toISOString() });
      return { observation, job: structuredClone(job), operationId: observation.operationId, checkpoint: checkpoint!.checkpoint, intent: intent ?? null };
    },
    observation: async () => { events.push('observation'); return { observation, job: structuredClone(job), operationId: 'candidate-operation', checkpoint: checkpoint!.checkpoint, intent: intent ?? null }; },
    restoreIntent: async (_observation, value) => { events.push('restore-intent'); intent = structuredClone(value); },
    observed: async (_observation, result) => { events.push(`observed:${result.status}`); if (result.status === 'confirmed') recordedReceipt = result.receipt; job = { ...job, candidateOutcome: result.status, ...(result.status === 'confirmed' ? { candidateReceiptId: result.receipt.id } : {}) }; return structuredClone(job); },
  };
  const worker = createEngineeringWorker(config, api, f.attempt.workerId, { clock: () => currentTime });
  return { f, config, api, worker, repo, events, initialJob: structuredClone(job), getJob: () => job, getReceipt: () => recordedReceipt, getIntent: () => intent, expire: () => { currentTime = new Date(f.attempt.deadlineAt); } };
}

test('runs the real broker and Git tree from operator fixture edits and settles only after durable candidate publication', async () => {
  const f = await fixture(); const original = await readFile(join(f.repo, 'src/client.js'), 'utf8');
  const result = await f.worker.runNext(); expect(result?.status, result?.summary).toBe('verifying');
  const receipt = f.getReceipt()!; expect(receipt.mode).toBe('fixture'); expect(receipt.createdBy.id).toBe('service-engineering');
  expect(await git(f.repo, 'show', `${receipt.candidateCommit}:src/client.js`)).toBe('export const label = "Worker-authored fixture";');
  expect(await readFile(join(f.repo, 'src/client.js'), 'utf8')).toBe(original); expect(await git(f.repo, 'rev-parse', 'HEAD')).toBe(f.f.attempt.baseCommit);
  expect(f.events.indexOf('checkpoint-api')).toBeLessThan(f.events.indexOf('candidate-dispatch'));
  expect(f.events.indexOf('candidate-dispatch')).toBeLessThan(f.events.indexOf('effect-authority'));
  expect(f.events.at(-1)).toBe('candidate-receipt'); expect(f.events.filter((event) => event === 'current-authority').length).toBeGreaterThan(5);
  await expect(f.worker.run(f.initialJob)).rejects.toThrow('durable attempt marker'); expect(f.events.filter((event) => event === 'dispatch')).toHaveLength(1);
});

test('a lost dispatch response leaves a durable non-reinvocable attempt marker', async () => {
  const f = await fixture(); const dispatch = vi.spyOn(f.api, 'dispatch').mockRejectedValue(new Error('Dispatch response lost'));
  await expect(f.worker.run(f.initialJob)).rejects.toThrow('Dispatch response lost');
  await expect(f.worker.run(f.initialJob)).rejects.toThrow('durable attempt marker'); expect(dispatch).toHaveBeenCalledTimes(1);
});

test('a server-dispatched attempt with no local journal is never adopted or executed by a new worker', async () => {
  const f = await fixture(); const dispatch = vi.spyOn(f.api, 'dispatch');
  await expect(f.worker.run({ ...f.initialJob, status: 'running', workerId: 'previous-process', executionDeadlineAt: f.f.attempt.deadlineAt })).rejects.toThrow('cannot be executed again');
  expect(dispatch).not.toHaveBeenCalled(); expect(await git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/coform')).toBe('');
});

test('current broker denial prevents checkpoint and Git publication', async () => {
  const f = await fixture(); const load = f.api.authority; let calls = 0; vi.spyOn(f.api, 'authority').mockImplementation(async (...args) => { if (++calls > 1) throw new Error('Source membership revoked'); return load(...args); });
  const result = await f.worker.runNext(); expect(result?.status).toBe('blocked'); expect(result?.summary).toContain('Source membership revoked');
  expect(f.events).not.toContain('checkpoint-api'); expect(f.getIntent()).toBeUndefined();
  expect(await git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/coform')).toBe('');
});

test('authority loss after durable effect intent prevents CAS and recovery retires the exact no-effect operation', async () => {
  const f = await fixture(); const dispatch = f.api.candidateDispatch;
  f.api.candidateDispatch = async (job, intent) => { await dispatch(job, intent); f.f.grant.revokedAt = f.f.now; };
  const result = await f.worker.runNext(); expect(result?.status).toBe('blocked'); expect(f.getIntent()).toBeDefined();
  expect(await git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/coform')).toBe('');
  const observed = await f.worker.reconcile(f.initialJob.id, 'candidate-operation'); expect(observed.candidateOutcome).toBe('not-published');
  expect(f.events.filter((event) => event === 'dispatch')).toHaveLength(1);
});

test('lost candidate settlement is reconciled from the actual private ref without running fixture changes again', async () => {
  const f = await fixture(); vi.spyOn(f.api, 'candidate').mockRejectedValue(new Error('Candidate receipt unavailable'));
  expect((await f.worker.runNext())?.status).toBe('blocked'); const original = f.getIntent()!;
  expect(await git(f.repo, 'rev-parse', engineeringCandidateRef(original))).toBe(original.candidateCommit);
  const observed = await f.worker.reconcile(f.initialJob.id, original.operationId); expect(observed.candidateOutcome).toBe('confirmed');
  expect(f.getReceipt()?.candidateCommit).toBe(original.candidateCommit); expect(await git(f.repo, 'rev-list', '--all', '--count')).toBe('2');
});

test('fixed deadline is rechecked after the candidate intent API call and prevents publication', async () => {
  const f = await fixture(); const dispatch = f.api.candidateDispatch;
  f.api.candidateDispatch = async (job, intent) => { await dispatch(job, intent); f.expire(); };
  const result = await f.worker.runNext(); expect(result?.status).toBe('blocked'); expect(result?.summary).toContain('expired');
  expect(await git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/coform')).toBe('');
});

test('heartbeat rejection aborts the waiting broker before it can issue an edit', async () => {
  const f = await fixture(); const load = f.api.authority; let calls = 0;
  f.api.authority = async (...args) => { if (++calls > 1) await new Promise((resolve) => setTimeout(resolve, 30)); return load(...args); };
  vi.spyOn(f.api, 'heartbeat').mockRejectedValue(new Error('Lease revoked by another worker'));
  const worker = createEngineeringWorker(f.config, f.api, f.f.attempt.workerId, { clock: () => new Date(f.f.now), heartbeatMs: 2 });
  const result = await worker.runNext(); expect(result?.status).toBe('blocked'); expect(result?.summary).toContain('Lease revoked'); expect(f.events).not.toContain('checkpoint-api');
});

test.each(['replaced', 'digest-changed', 'removed', 'added'] as const)('a %s prerequisite receipt in a heartbeat aborts before fixture edits or Git effects', async (change) => {
  const f = await fixture();
  const original = await readFile(join(f.repo, 'src/client.js'), 'utf8');
  const proof = { id: 'admitted-prerequisite', digest: digest('admitted acceptance') };
  // Only the transport identity is synthetic here. No changed response may
  // reach the real broker or Git adapter, even if the API mutates its argument.
  if (change !== 'added') {
    f.initialJob.prerequisiteBinding = { ...proof };
    f.getJob().prerequisiteBinding = { ...proof };
  }
  const load = f.api.authority; let calls = 0;
  f.api.authority = async (...args) => { if (++calls > 1) await new Promise((resolve) => setTimeout(resolve, 30)); return load(...args); };
  const heartbeat = vi.spyOn(f.api, 'heartbeat').mockImplementation(async (job) => {
    if (change === 'removed') delete job.prerequisiteBinding;
    else if (change === 'added') job.prerequisiteBinding = { ...proof };
    else if (change === 'replaced') job.prerequisiteBinding!.id = 'different-prerequisite';
    else job.prerequisiteBinding!.digest = digest('changed acceptance');
    return job;
  });
  const worker = createEngineeringWorker(f.config, f.api, f.f.attempt.workerId, { clock: () => new Date(f.f.now), heartbeatMs: 2 });
  const result = await worker.run(f.initialJob);
  expect(heartbeat).toHaveBeenCalled();
  expect(result.status).toBe('blocked'); expect(result.summary).toContain('prerequisite acceptance proof');
  expect(f.events).not.toContain('checkpoint-api'); expect(f.events).not.toContain('candidate-intent');
  expect(f.getIntent()).toBeUndefined();
  expect(await readFile(join(f.repo, 'src/client.js'), 'utf8')).toBe(original);
  expect(await git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/coform')).toBe('');
});

test('rejects symlinked supervisor state before creating descendants or dispatching', async () => {
  const f = await fixture(); const outside = join(root, 'outside'); await mkdir(outside); await symlink(outside, f.config.dataRoot);
  await expect(f.worker.runNext()).rejects.toThrow('symbolic links'); expect(f.events).not.toContain('dispatch');
  await expect(readFile(join(outside, 'attempts'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('bounded observation restores the local original intent when the API dispatch write was unavailable', async () => {
  const f = await fixture(); vi.spyOn(f.api, 'candidateDispatch').mockRejectedValue(new Error('Intent API temporarily unavailable'));
  expect((await f.worker.runNext())?.status).toBe('blocked'); expect(f.getIntent()).toBeUndefined();
  const result = await f.worker.reconcile(f.initialJob.id, 'candidate-operation');
  expect(result.candidateOutcome).toBe('not-published'); expect(f.events).toContain('restore-intent');
  expect(f.events.indexOf('observation-claim')).toBeLessThan(f.events.indexOf('restore-intent'));
  expect(await git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/coform')).toBe('');
});

test('absent API and local effect intents cannot be converted into a no-publication claim', async () => {
  const f = await fixture(); const prepare = f.api.candidateIntent;
  f.api.candidateIntent = async (...args) => { const prepared = await prepare(...args); f.expire(); return prepared; };
  expect((await f.worker.runNext())?.status).toBe('blocked');
  await expect(f.worker.reconcile(f.initialJob.id, 'candidate-operation')).rejects.toThrow('No durable Git effect intent');
  expect(f.events).not.toContain('observed:not-published');
});

test('a quarantined queued attempt does not starve a later independently admitted job', async () => {
  const f = await fixture(); const dispatch = vi.spyOn(f.api, 'dispatch').mockRejectedValue(new Error('First dispatch response unavailable'));
  await expect(f.worker.run(f.initialJob)).rejects.toThrow('First dispatch response unavailable');
  const later = { ...f.initialJob, id: 'later-job', attemptId: 'later-attempt', workspaceId: 'later-workspace' };
  f.api.queued = async () => [f.initialJob, later];
  dispatch.mockRejectedValue(new Error('Later dispatch was selected'));
  await expect(f.worker.runNext()).rejects.toThrow('Later dispatch was selected');
  expect(dispatch).toHaveBeenCalledTimes(2); expect(dispatch.mock.calls.at(-1)?.[0].id).toBe('later-job');
});

test('polling discovers an unresolved candidate only after its original deadline and performs a separate bounded observation', async () => {
  const f = await fixture(); vi.spyOn(f.api, 'candidate').mockRejectedValue(new Error('Settlement connection interrupted'));
  const claim = vi.spyOn(f.api, 'claimObservation');
  expect((await f.worker.runNext())?.status).toBe('blocked');
  expect(await f.worker.runNext()).toBeUndefined(); expect(claim).not.toHaveBeenCalled();
  f.expire(); const result = await f.worker.runNext();
  expect(result?.candidateOutcome).toBe('confirmed'); expect(claim).toHaveBeenCalledTimes(1);
  expect(f.events.filter((event) => event === 'dispatch')).toHaveLength(1); expect(await git(f.repo, 'rev-list', '--all', '--count')).toBe('2');
});

// Synthetic provider protocol records exercise the broker/Git path only; no account certification or paid call.
async function providerFixture() {
  const state = await fixture(); const f = state.f;
  const provider = { provider: 'openai' as const, model: 'injected-engineering-model', maxSteps: 4, maxOutputTokens: 1024, reservationMinor: 50 };
  f.runtime = { ...f.runtime, mode: 'provider', provider };
  f.conformance = { ...f.conformance, mode: 'provider', evidenceKind: 'provider-account', provider };
  f.attempt.mode = 'provider';
  for (const artifact of f.conformanceEvidence) {
    artifact.body = JSON.stringify({ ...JSON.parse(artifact.body), mode: 'provider', evidenceKind: 'provider-account', executionSource: 'actual-provider-session', sessionRef: 'synthetic-test-not-live', provider });
    artifact.digest = await engineeringDigest(artifact.body);
  }
  f.reservation = { ...f.reservation, moneyStatus: 'reserved', costMinor: 50 }; f.budget.reservedMinor = 50;
  state.config.providers = [{ runtimeId: f.runtime.id, runtimeRevision: f.runtime.revision, adapterVersion: f.runtime.adapterVersion, repositoryId: f.repository.id, provider }];
  state.config.fixtures = [];
  return { ...state, provider };
}
test('provider work creates a real broker checkpoint and private Git candidate without advancing development', async () => {
  const f = await providerFixture(); const generate = vi.fn(async (input: Parameters<import('@coform/runtime-api').EngineeringProviderRuntime['generate']>[0]) => {
    await input.authorize();
    const read = await input.execute({ operation: 'repository.readFiles', paths: ['src/client.js'] }) as { files: { digest: string }[] };
    await input.execute({ operation: 'workspace.applyChanges', edits: [{ path: 'src/client.js', expectedDigest: read.files[0]!.digest, content: 'export const label = "Provider change";' }] });
    return { summary: 'Changed source; checks pending.', steps: 3, usage: { inputTokens: 20, outputTokens: 30, costMinor: null } };
  });
  const worker = createEngineeringWorker(f.config, f.api, f.f.attempt.workerId, { providerRuntime: { generate } });
  const job = await worker.runNext(); expect(job?.status, job?.summary).toBe('verifying'); expect(job?.providerUsage).toMatchObject({ provider: f.provider, steps: 3, costMinor: null });
  expect(f.getReceipt()?.mode).toBe('provider');
  expect(await git(f.repo, 'show', `${f.getReceipt()!.candidateCommit}:src/client.js`)).toContain('Provider change');
  expect(await git(f.repo, 'rev-parse', 'HEAD')).toBe(f.f.attempt.baseCommit);
  await expect(worker.run(f.initialJob)).rejects.toThrow('durable attempt marker'); expect(generate).toHaveBeenCalledTimes(1);
});
test('provider configuration or missing credentials denies dispatch or model execution', async () => {
  const f = await providerFixture(); const dispatch = vi.spyOn(f.api, 'dispatch');
  await expect(createEngineeringWorker(f.config, f.api, f.f.attempt.workerId).runNext()).rejects.toThrow('credential'); expect(dispatch).not.toHaveBeenCalled();
  f.config.providers![0]!.provider = { ...f.provider, model: 'changed-after-certification' };
  const generate = vi.fn();
  const result = await createEngineeringWorker(f.config, f.api, f.f.attempt.workerId, { providerRuntime: { generate } }).runNext();
  expect(result?.status).toBe('blocked'); expect(result?.summary).toContain('provider configuration changed'); expect(generate).not.toHaveBeenCalled();
});
test('provider edits without a preceding read are denied before checkpoint or Git publication', async () => {
  const f = await providerFixture(); const generate = async (input: Parameters<import('@coform/runtime-api').EngineeringProviderRuntime['generate']>[0]) => {
    await input.execute({ operation: 'workspace.applyChanges', edits: [{ path: 'src/new.js', expectedDigest: null, content: 'not read' }] });
    return { summary: 'No authority', steps: 1, usage: { costMinor: null } };
  };
  const result = await createEngineeringWorker(f.config, f.api, f.f.attempt.workerId, { providerRuntime: { generate } }).runNext();
  expect(result?.status).toBe('blocked'); expect(result?.summary).toContain('preceding file read'); expect(f.events).not.toContain('checkpoint-api'); expect(f.getIntent()).toBeUndefined();
});
