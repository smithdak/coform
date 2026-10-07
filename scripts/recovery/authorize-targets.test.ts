import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { activateGeneration, createInstallationGuard, initializeInstallation, retireGeneration, writeInstallationBinding, type InstallationBinding } from '../../packages/installation/src/index.js';
import { WorkspaceCheckpointSchema, engineeringCheckpointPayload, engineeringManifestPayload } from '../../packages/contracts/src/index.js';
import { createEngineeringCandidateStore } from '../../packages/delivery/src/engineering-candidates.js';
import { createLocalEnvironmentLock } from '../../packages/delivery/src/lock.js';
import { createFilesystemStaging } from '../../packages/delivery/src/staging.js';
import { digest, manifest, manifestDigest, scopeDigest } from '../../packages/delivery/src/shared.js';
import { gitRetirementPath, gitRestoreAuthorityPath, stagingRestoreAuthorityPath, writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { engineeringGit } from '../../packages/delivery/src/engineering-git.js';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { captureArchive, captureSourceInventory, stageRestore } from './archive.js';
import { authorizeOfflineTargets } from './authorize-targets.js';
import { fixture } from './fixtures.js';

const execute = promisify(execFile);
async function git(path: string, ...args: string[]) { return (await execute('git', ['-C', path, ...args], { env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout.trim(); }
const now = '2026-09-09T18:00:00.000Z'; const clock = () => new Date(now);

async function setup(state: 'confirmed' | 'before-effect' | 'after-effect', legacyStaging = false, lifecycle = false) {
  const value = await fixture(); const repo = join(value.state, 'repository');
  await rm(join(repo, '.git'), { recursive: true });
  await git(repo, 'init', '-q', '-b', 'main'); await git(repo, 'config', 'user.name', 'Recovery fixture'); await git(repo, 'config', 'user.email', 'fixture@localhost');
  await git(repo, 'add', '.'); await git(repo, 'commit', '-q', '-m', 'Original source'); const baseCommit = await git(repo, 'rev-parse', 'HEAD');
  await chmod(join(value.state, 'engineering'), 0o700); await chmod(join(value.state, 'engineering/effect.lock'), 0o600);
  const workerPath = value.configuration.configuration.engineering[0]!;
  const raw = JSON.parse(await readFile(workerPath, 'utf8')); raw.repositories[0].baseCommit = baseCommit; await writeFile(workerPath, JSON.stringify(raw));
  const worker = EngineeringWorkerConfigSchema.parse(raw); const binding = worker.repositories[0]!; const scope = binding.scope;
  const files = [{ path: 'index.html', kind: 'regular' as const, body: 'A useful restored change' }]; const entries = manifest(files);
  const initial = WorkspaceCheckpointSchema.parse({ id: 'checkpoint-one', digest: '0'.repeat(64), scope, specId: 'spec', specDigest: digest('spec'), workItemId: 'work', workRevision: 1, runId: 'run', attemptId: 'attempt', actor: { id: 'engineering-agent', kind: 'agent' }, runtimeId: 'deterministic-fixture', runtimeRevision: 1, adapterVersion: 'fixture@1', mode: 'fixture', conformanceId: 'fixture-conformance', repositoryId: binding.id, repositoryRevision: 1, baseCommit, contextBundleId: 'context', contextBundleDigest: digest('context'), budgetReservationId: 'reservation', grantId: 'grant', grantGeneration: 1, workspaceId: 'isolated-workspace', workerId: 'worker', fencingGeneration: 1, deadlineAt: '2026-09-09T18:02:00.000Z', previousDigest: null, files: entries, sourceDigest: digest(engineeringManifestPayload(entries)), patchArtifactId: 'patch-artifact', patchDigest: digest('patch'), contributors: [{ id: 'engineering-agent', kind: 'agent' }], audience: ['human-owner', 'engineering-agent'], durable: true, createdBy: { id: 'engineering-agent', kind: 'agent' }, createdAt: now });
  const checkpoint = WorkspaceCheckpointSchema.parse({ ...initial, digest: digest(engineeringCheckpointPayload(initial)) });
  const command = { operationId: 'publish-restore', checkpoint, files, commit: { authorName: 'Fixture', authorEmail: 'fixture@localhost', committerName: 'Supervisor', committerEmail: 'supervisor@localhost', message: 'Recorded recovery candidate', timestamp: now } };
  let dispatched = 0;
  const config = { root: worker.candidateJournalRoot, bindings: [binding], publisher: { id: 'engineering-supervisor', kind: 'service' as const }, clock, withRepositoryLock: createLocalEnvironmentLock(join(worker.dataRoot, 'locks')), authorize: async () => {}, recordIntent: async () => { dispatched++; } };
  const source = createEngineeringCandidateStore({ ...config, ...(state === 'before-effect' ? { afterDispatch: async () => { throw new Error('crash-before-effect'); } } : state === 'after-effect' ? { afterRefUpdate: async () => { throw new Error('crash-after-effect'); } } : {}) });
  if (state === 'confirmed') await source.publish(command); else await assert.rejects(source.publish(command), /crash-/);
  const delivery = DeliveryWorkerConfigSchema.parse(JSON.parse(await readFile(value.configuration.configuration.delivery[0]!, 'utf8'))); const environment = delivery.environments[0]!;
  await mkdir(join(delivery.dataRoot, 'locks'), { mode: 0o700 });
  const candidate = { id: 'candidate', scope, repositoryId: binding.id, baseCommit, candidateCommit: 'b'.repeat(40), sourceDigest: manifestDigest(entries), files: entries, snapshotRef: 'protocol-fixture' };
  const output = { record: { id: 'build', scope, candidateId: candidate.id, sourceDigest: candidate.sourceDigest, profileVersion: 'offline-node-build@1' as const, imageDigest: digest('image'), artifactDigest: manifestDigest(entries), files: entries, exitCode: 0 as const, logDigest: digest('protocol fixture') }, files, log: 'protocol fixture' };
  const verification = { id: 'verification', scope, buildId: 'build', candidateId: candidate.id, sourceDigest: candidate.sourceDigest, artifactDigest: output.record.artifactDigest, profileVersion: 'static-campaign-verifier@1' as const, profileDigest: environment.verificationProfileDigest, verifier: { id: environment.profile.verifierActorId, kind: 'service' as const }, checks: environment.requirementVersions.map(requirementVersion => ({ requirementVersion, result: 'passed' as const })), logDigest: digest('protocol fixture') };
  const authorization = { id: 'authorization', scope, actor: { id: 'human-reviewer', kind: 'human' as const }, candidateId: candidate.id, repositoryId: candidate.repositoryId, baseCommit, candidateCommit: candidate.candidateCommit, sourceDigest: candidate.sourceDigest, artifactDigest: output.record.artifactDigest, verificationId: verification.id, verificationProfileVersion: verification.profileVersion, verificationProfileDigest: verification.profileDigest, environmentId: environment.id, environmentRevision: environment.revision, requirementVersions: environment.requirementVersions, planRevision: environment.planRevision, policyVersion: environment.policyVersion, expiresAt: '2026-09-09T19:00:00.000Z', workItemId: 'work', reviewedWorkRevision: 7, businessBinding: { schemaVersion: 1 as const, requirements: [{ requirementId: 'requirement', versionId: 'requirement-v1', artifactVersionId: 'artifact', digest: digest('business requirement'), acceptanceId: 'acceptance' }], planRevision: 7, policyVersion: 'business@1' } };
  let swaps = 0;
  const stagingConfig = { environments: [environment], withLock: createLocalEnvironmentLock(join(delivery.dataRoot, 'locks')), assertCurrentCandidate: async () => {}, clock };
  const staging = createFilesystemStaging({ ...stagingConfig, ...(state === 'after-effect' ? { afterPointerSwap: async () => { swaps++; throw new Error('crash-after-staging'); } } : {}) });
  const release = { candidate, output, verification, authorization, operationId: 'release-restore', expectedPreviousReleaseId: null };
  if (state === 'after-effect') await assert.rejects(staging.promote(release), /crash-after-staging/); else await staging.promote(release);
  if (legacyStaging) {
    const path = join(environment.rootPath, scopeDigest(scope), digest(environment.id), 'operations', `${digest(release.operationId)}.json`);
    const record = JSON.parse(await readFile(path, 'utf8')); delete record.location; await writeFile(path, JSON.stringify(record));
  }
  let lifecycleBinding: InstallationBinding | undefined;
  if (lifecycle) {
    lifecycleBinding = await initializeInstallation({ controlDirectory: join(value.base, 'control'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 100, shutdownTimeoutMs: 1000 });
    const bindingFile = join(lifecycleBinding.controlDirectory, 'binding.json'); await writeInstallationBinding(bindingFile, lifecycleBinding);
    await activateGeneration(lifecycleBinding, { version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
    value.configuration.lifecycle = { bindingFile, binding: lifecycleBinding };
    const file = value.configuration.configuration.environment[0]!;
    await writeFile(file, `${await readFile(file, 'utf8')}COFORM_INSTALLATION_PROFILE=private-team\nCOFORM_INSTALLATION_BINDING=${bindingFile}\n`);
  }
  const receipt = await captureArchive(value); const staged = join(value.base, 'restored'); await stageRestore({ archive: value.destination, destination: staged, manifestSha256: receipt.manifestSha256 });
  const mapped = (path: string) => path.replace(value.state, join(staged, 'roots/state'));
  const restoredBinding = { ...binding, rootPath: mapped(binding.rootPath), effectLockPath: mapped(binding.effectLockPath) };
  const restoredStore = createEngineeringCandidateStore({ ...config, root: mapped(config.root), bindings: [restoredBinding], withRepositoryLock: createLocalEnvironmentLock(join(mapped(worker.dataRoot), 'locks')) });
  const restoredStaging = createFilesystemStaging({ ...stagingConfig, environments: [{ ...environment, rootPath: mapped(environment.rootPath) }], withLock: createLocalEnvironmentLock(join(mapped(delivery.dataRoot), 'locks')), afterPointerSwap: async () => { swaps++; } });
  const input = { archive: value.destination, manifestSha256: receipt.manifestSha256, staged, quiesced: true, checkQuiescence: async () => {} };
  return { ...value, lifecycleBinding, input, source, sourceConfig: config, restoredStore, command, binding, restoredBinding, scope, restoredStaging, staging, release, environment, dispatched: () => dispatched, swaps: () => swaps, mapped };
}

test('reviewed source progression requires the exact permanent lifecycle fence and never rewrites old restored intents', async () => {
  const value = await setup('after-effect', false, true);
  try {
    await writeFile(join(value.binding.rootPath, 'index.html'), 'Current source work after the selected backup');
    await writeFile(join(value.state, 'harness', 'new-uncertain-turn.json'), '{"status":"unknown","attempt":"after-backup"}');
    const inventory = await captureSourceInventory(value.configuration);
    const sourceReview = { version: 1 as const, operationId: randomUUID(), activationPlanDigest: 'b'.repeat(64), archiveDigest: value.input.manifestSha256, binding: value.lifecycleBinding!, inventory, inventoryDigest: digest(JSON.stringify(inventory)) };
    await assert.rejects(authorizeOfflineTargets({ ...value.input, sourceReview }));
    const preview = await authorizeOfflineTargets({ ...value.input, sourceReview, prepareOnly: true }); assert.equal(preview.targets, 2);
    await createInstallationGuard(value.lifecycleBinding!).assertActive();
    await assert.rejects(readFile(gitRetirementPath(value.binding.effectLockPath)), { code: 'ENOENT' });
    await assert.rejects(readFile(gitRestoreAuthorityPath(value.restoredBinding.effectLockPath)), { code: 'ENOENT' });
    await retireGeneration(value.lifecycleBinding!, { version: 1, operationId: sourceReview.operationId, evidenceDigest: sourceReview.activationPlanDigest });
    await assert.rejects(authorizeOfflineTargets({ ...value.input, sourceReview: { ...sourceReview, activationPlanDigest: 'c'.repeat(64) } }), /another recovery/);
    const journal = join(value.mapped(value.sourceConfig.root), scopeDigest(value.scope), digest(value.binding.id), `${digest(value.command.operationId)}.json`);
    const originalIntent = JSON.parse(await readFile(journal, 'utf8')).intent;
    const result = await authorizeOfflineTargets({ ...value.input, sourceReview }); assert.equal(result.targets, 2);
    assert.equal((await authorizeOfflineTargets({ ...value.input, sourceReview })).planFingerprint, result.planFingerprint);
    await assert.rejects(authorizeOfflineTargets(value.input), /exact reviewed/);
    assert.equal((await value.restoredStore.reconcile({ scope: value.scope, repositoryId: value.binding.id, repositoryRevision: 1, operationId: value.command.operationId })).status, 'confirmed');
    assert.deepEqual(JSON.parse(await readFile(journal, 'utf8')).intent, originalIntent);
    assert.equal(value.dispatched(), 1); assert.equal(value.swaps(), 1);
    assert.equal(await readFile(join(value.binding.rootPath, 'index.html'), 'utf8'), 'Current source work after the selected backup');
    assert.equal(await readFile(join(value.restoredBinding.rootPath, 'index.html'), 'utf8'), 'Hello');
  } finally { await value.cleanup(); }
});

test('a reviewed source inventory rejects later changes before any Git or staging target is retired', async () => {
  const value = await setup('confirmed', false, true);
  try {
    const inventory = await captureSourceInventory(value.configuration);
    const sourceReview = { version: 1 as const, operationId: randomUUID(), activationPlanDigest: 'd'.repeat(64), archiveDigest: value.input.manifestSha256, binding: value.lifecycleBinding!, inventory, inventoryDigest: digest(JSON.stringify(inventory)) };
    await retireGeneration(value.lifecycleBinding!, { version: 1, operationId: sourceReview.operationId, evidenceDigest: sourceReview.activationPlanDigest });
    await writeFile(join(value.binding.rootPath, 'index.html'), 'Changed after review');
    await assert.rejects(authorizeOfflineTargets({ ...value.input, sourceReview }), /Current source changed|recorded bound/);
    await assert.rejects(readFile(gitRetirementPath(value.binding.effectLockPath)), { code: 'ENOENT' });
  } finally { await value.cleanup(); }
});

for (const state of ['confirmed', 'before-effect', 'after-effect'] as const) test(`offline cutover preserves ${state} Git/staging history and never replays effects`, async () => {
  const value = await setup(state);
  try {
    const request = { scope: value.scope, repositoryId: value.binding.id, repositoryRevision: 1, operationId: value.command.operationId };
    await assert.rejects(value.restoredStore.reconcile(request), { code: 'RESTORE_NOT_COMMITTED' });
    const original = await readFile(join(value.sourceConfig.root, scopeDigest(value.scope), digest(value.binding.id), `${digest(value.command.operationId)}.json`), 'utf8');
    const refs = await git(value.restoredBinding.rootPath, 'show-ref');
    const authorized = await authorizeOfflineTargets(value.input); assert.equal(authorized.targets, 2);
    assert.equal((await authorizeOfflineTargets(value.input)).planFingerprint, authorized.planFingerprint);
    await assert.rejects(value.source.publish(value.command), { code: 'INSTALLATION_RETIRED' });
    await assert.rejects(value.staging.promote(value.release), { code: 'INSTALLATION_RETIRED' });
    assert.equal((await value.restoredStore.reconcile(request)).status, state === 'before-effect' ? 'not-published' : 'confirmed');
    assert.equal((await value.restoredStaging.reconcile({ scope: value.scope, environmentId: value.environment.id, operationId: value.release.operationId })).status, 'confirmed');
    assert.equal(await git(value.restoredBinding.rootPath, 'show-ref'), refs);
    assert.equal(value.dispatched(), 1); assert.equal(value.swaps(), state === 'after-effect' ? 1 : 0);
    assert.equal(await readFile(join(value.sourceConfig.root, scopeDigest(value.scope), digest(value.binding.id), `${digest(value.command.operationId)}.json`), 'utf8'), original);
    const changed = JSON.parse(await readFile(join(value.mapped(value.sourceConfig.root), scopeDigest(value.scope), digest(value.binding.id), `${digest(value.command.operationId)}.json`), 'utf8'));
    assert.deepEqual(changed.intent, JSON.parse(original).intent);
    if (state !== 'before-effect') await value.restoredStore.assertReceipt(changed.receipt);
    if (state === 'confirmed') {
      const checkpoint = { ...value.command.checkpoint, id: 'new-checkpoint', attemptId: 'new-attempt', grantGeneration: 2, fencingGeneration: 2 };
      checkpoint.digest = digest(engineeringCheckpointPayload(checkpoint));
      assert.equal((await value.restoredStore.publish({ ...value.command, operationId: 'new-reviewed-operation', checkpoint })).status, 'confirmed');
      assert.equal(value.dispatched(), 2);
    }
    const fence = gitRetirementPath(value.binding.effectLockPath);
    const fenceBytes = await readFile(fence); await rm(fence);
    await assert.rejects(value.restoredStore.reconcile(request), { code: 'SOURCE_NOT_FENCED' });
    await writeFile(fence, fenceBytes, { mode: 0o600 });
    const authorityPath = gitRestoreAuthorityPath(value.restoredBinding.effectLockPath);
    const authority = JSON.parse(await readFile(authorityPath, 'utf8')); authority.operations[0].intentFingerprint = '0'.repeat(64); await writeFile(authorityPath, JSON.stringify(authority));
    await assert.rejects(value.restoredStore.reconcile(request), { code: 'INVALID_RECOVERY_AUTHORITY' });
  } finally { await value.cleanup(); }
});

test('failure after retirement leaves old targets fenced and resumes the same immutable cutover', async () => {
  const value = await setup('after-effect');
  try {
    await assert.rejects(authorizeOfflineTargets({ ...value.input, afterRetirement: async () => { throw new Error('lost authorization response'); } }), /lost authorization response/);
    await assert.rejects(value.source.publish(value.command), { code: 'INSTALLATION_RETIRED' });
    const plan = JSON.parse(await readFile(join(value.input.staged, 'CUTOVER-PLAN.json'), 'utf8'));
    await writeImmutableRecoveryRecord(plan.targets[0].authorityPath, plan.targets[0].authority);
    await assert.rejects(value.restoredStore.reconcile({ scope: value.scope, repositoryId: value.binding.id, repositoryRevision: 1, operationId: value.command.operationId }), { code: 'RESTORE_NOT_COMMITTED' });
    const receipt = await authorizeOfflineTargets(value.input); assert.equal(receipt.targets, 2);
    assert.equal((await value.restoredStore.reconcile({ scope: value.scope, repositoryId: value.binding.id, repositoryRevision: 1, operationId: value.command.operationId })).status, 'confirmed');
  } finally { await value.cleanup(); }
});

test('legacy staging records cannot regain access when restored authority is removed', async () => {
  const value = await setup('confirmed', true);
  try {
    await authorizeOfflineTargets(value.input);
    assert.equal((await value.restoredStaging.readActive({ scope: value.scope, environmentId: value.environment.id }))?.receipt.status, 'confirmed');
    await rm(stagingRestoreAuthorityPath(value.mapped(value.environment.rootPath)));
    await assert.rejects(value.restoredStaging.readActive({ scope: value.scope, environmentId: value.environment.id }), { code: 'RESTORE_NOT_COMMITTED' });
  } finally { await value.cleanup(); }
});

test('a queued old Git child observes retirement inside its inherited effect lock', async () => {
  const value = await setup('confirmed');
  const holder = spawn('flock', ['--exclusive', value.binding.effectLockPath, process.execPath, '-e', "process.stdout.write('locked\\n');process.stdin.resume()"], { stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    await new Promise<void>((resolve, reject) => { holder.stdout.once('data', () => resolve()); holder.once('error', reject); });
    const queued = engineeringGit(value.binding, ['update-ref', 'refs/heads/forbidden-after-retirement', value.command.checkpoint.baseCommit]);
    const rejected = assert.rejects(queued);
    const deadline = Date.now() + 5000; let observed = false;
    while (Date.now() < deadline) {
      const processes = (await execute('ps', ['-eo', 'comm=,args='])).stdout.split('\n');
      if (processes.some(line => /^flock\s/.test(line.trim()) && line.includes('--exclusive --timeout 9') && line.includes(value.binding.effectLockPath))) { observed = true; break; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(observed, true, 'The actual bounded Git child must be queued before retirement');
    await writeImmutableRecoveryRecord(gitRetirementPath(value.binding.effectLockPath), { retired: 'test marker blocks every original child' });
    holder.stdin.end(); await new Promise(resolve => holder.once('close', resolve));
    await rejected;
    assert.equal(await git(value.binding.rootPath, 'for-each-ref', '--format=%(refname)', 'refs/heads/forbidden-after-retirement'), '');
  } finally { holder.stdin.end(); if (holder.exitCode === null) { holder.kill('SIGTERM'); await new Promise(resolve => holder.once('close', resolve)); } await value.cleanup(); }
});

test('concurrent immutable publishers cannot overwrite the winning complete decision', async () => {
  const value = await fixture(); const path = join(value.base, 'concurrent.json');
  try {
    const results = await Promise.allSettled([writeImmutableRecoveryRecord(path, { choice: 'first' }), writeImmutableRecoveryRecord(path, { choice: 'second' })]);
    assert.ok(results.some(result => result.status === 'fulfilled'));
    const winner = JSON.parse(await readFile(path, 'utf8')); assert.ok(['first', 'second'].includes(winner.choice));
    await writeImmutableRecoveryRecord(path, winner);
    await assert.rejects(writeImmutableRecoveryRecord(path, { choice: 'third' }), { code: 'IMMUTABLE_RECOVERY_AUTHORITY' });
  } finally { await value.cleanup(); }
});

test('cutover refuses changed restored bytes before retiring any original target', async () => {
  const value = await setup('confirmed');
  try {
    await writeFile(join(value.restoredBinding.rootPath, 'index.html'), 'unreviewed change');
    await assert.rejects(authorizeOfflineTargets(value.input), /bytes changed|recorded bound/);
    await assert.rejects(readFile(gitRetirementPath(value.binding.effectLockPath)), { code: 'ENOENT' });
    assert.equal((await value.source.publish(value.command)).status, 'confirmed');
  } finally { await value.cleanup(); }
});

test('loss of a held source lock prevents committed authority and remains safely resumable', async () => {
  const value = await setup('after-effect');
  try {
    await assert.rejects(authorizeOfflineTargets({ ...value.input, afterRetirement: async holderPids => {
      process.kill(holderPids[0]!, 'SIGKILL'); await new Promise(resolve => setTimeout(resolve, 30));
    } }), /source effect lock was lost/);
    await assert.rejects(readFile(join(value.input.staged, 'DATA-TARGETS-AUTHORIZED.json')), { code: 'ENOENT' });
    await assert.rejects(value.restoredStaging.readActive({ scope: value.scope, environmentId: value.environment.id }), { code: 'RESTORE_NOT_COMMITTED' });
    assert.equal((await authorizeOfflineTargets(value.input)).targets, 2);
  } finally { await value.cleanup(); }
});

for (const phase of ['afterTemporaryOpen', 'afterTemporarySync', 'afterPublish'] as const) test(`immutable publication recovers actual SIGKILL at ${phase} without partial final authority`, async () => {
  const value = await fixture(); const path = join(value.base, 'record.json');
  const module = new URL('../../packages/delivery/src/restore-authority.ts', import.meta.url).href;
  const source = `import {writeImmutableRecoveryRecord} from ${JSON.stringify(module)}; await writeImmutableRecoveryRecord(process.argv[1], {proof:'durable'}, {${phase}:async()=>{process.stdout.write('ready\\n');await new Promise(()=>{});}});`;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source, path], { stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = ''; child.stderr.on('data', (data: Buffer) => { errors += data.toString(); });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Publication child did not reach its fault window')), 10_000);
      child.stdout.once('data', () => { clearTimeout(timer); resolve(); }); child.once('exit', () => { clearTimeout(timer); reject(new Error(errors)); }); child.once('error', reject);
    });
    child.kill('SIGKILL'); await new Promise(resolve => child.once('close', resolve));
    if (phase !== 'afterPublish') await assert.rejects(readFile(path), { code: 'ENOENT' });
    await writeImmutableRecoveryRecord(path, { proof: 'durable' });
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { proof: 'durable' });
    await assert.rejects(writeImmutableRecoveryRecord(path, { proof: 'different' }), { code: 'IMMUTABLE_RECOVERY_AUTHORITY' });
  } finally { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await new Promise(resolve => child.once('close', resolve)); } await value.cleanup(); }
});
