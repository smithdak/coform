import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WorkspaceCheckpointSchema, engineeringCheckpointPayload, engineeringManifestPayload, type EngineeringFile, type RepositoryCandidateReceipt, type WorkspaceCheckpoint } from '@coform/contracts';
import { DevelopmentIntegrationIntentSchema, createEngineeringCandidateStore, createLocalEnvironmentLock, createLocalRepositoryStore, digest, engineeringCandidateRef, manifest, manifestDigest, scopeDigest, type CandidatePublicationIntent, type DevelopmentIntegrationAuthorization, type DevelopmentIntegrationIntent, type EngineeringGitIntent, type EngineeringRepositoryBinding, type IntegrateEngineeringCandidate, type PublishEngineeringCandidate } from '../src/index.js';

const execute = promisify(execFile);
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const fixedNow = '2026-09-09T18:00:00.000Z';
const clock = () => new Date(fixedNow);
const service = { id: 'engineering-supervisor', kind: 'service' as const };
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'coform-git-candidate-')); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
async function git(directory: string, ...args: string[]) { return (await execute('git', ['-C', directory, ...args], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout.trim(); }
async function fixture() {
  const repo = join(root, 'repository'); await mkdir(repo);
  await git(repo, 'init', '-q', '-b', 'main'); await git(repo, 'config', 'user.name', 'Operator fixture'); await git(repo, 'config', 'user.email', 'operator@localhost');
  await writeFile(join(repo, 'build.mjs'), "console.log('bounded source fixture');\n"); await writeFile(join(repo, 'index.html'), '<h1>Original</h1>');
  await git(repo, 'add', '.'); await git(repo, 'commit', '-q', '-m', 'Original registered base');
  const baseCommit = await git(repo, 'rev-parse', 'HEAD');
  const files: EngineeringFile[] = [{ path: 'build.mjs', kind: 'regular', body: "console.log('bounded source fixture');\n" }, { path: 'index.html', kind: 'regular', body: '\uFEFF<h1>Changed candidate</h1>' }];
  const entries = manifest(files);
  let checkpoint = WorkspaceCheckpointSchema.parse({ id: 'checkpoint-one', digest: '0'.repeat(64), scope, specId: 'spec', specDigest: digest('spec'), workItemId: 'work', workRevision: 1, runId: 'run', attemptId: 'attempt', actor: { id: 'engineering-agent', kind: 'agent' }, runtimeId: 'deterministic-fixture', runtimeRevision: 1, adapterVersion: 'fixture@1', mode: 'fixture', conformanceId: 'fixture-conformance', repositoryId: 'repository', repositoryRevision: 1, baseCommit, contextBundleId: 'context', contextBundleDigest: digest('context'), budgetReservationId: 'reservation', grantId: 'grant', grantGeneration: 1, workspaceId: 'isolated-workspace', workerId: 'worker', fencingGeneration: 1, deadlineAt: '2026-09-09T18:02:00.000Z', previousDigest: null, files: entries, sourceDigest: digest(engineeringManifestPayload(entries)), patchArtifactId: 'patch-artifact', patchDigest: digest('patch'), contributors: [{ id: 'engineering-agent', kind: 'agent' }], audience: ['human-owner', 'engineering-agent'], durable: true, createdBy: { id: 'engineering-agent', kind: 'agent' }, createdAt: fixedNow });
  checkpoint = WorkspaceCheckpointSchema.parse({ ...checkpoint, digest: digest(engineeringCheckpointPayload(checkpoint)) });
  const binding: EngineeringRepositoryBinding = { id: 'repository', scope, revision: 1, rootPath: repo, ref: 'refs/heads/main', effectLockPath: join(root, 'effects', 'repository.lock'), integrationPolicy: { verificationProfileDigest: digest('protected-profile'), requirementVersions: ['source-check@1'], planRevision: 1, policyVersion: 'development@1' } };
  const input: PublishEngineeringCandidate = { operationId: 'publish-operation', checkpoint, files, commit: { authorName: 'Engineering fixture actor', authorEmail: 'engineering-agent@localhost', committerName: 'Trusted fixture supervisor', committerEmail: 'engineering-supervisor@localhost', message: 'Deterministic source candidate\n\nRuntime: fixture@1\nCheckpoint: checkpoint-one', timestamp: fixedNow } };
  const intents: EngineeringGitIntent[] = []; const authorize = vi.fn(async () => undefined);
  const config = { root: join(root, 'journal'), bindings: [binding], publisher: service, clock, withRepositoryLock: createLocalEnvironmentLock(join(root, 'locks')), authorize, recordIntent: async (intent: EngineeringGitIntent) => { intents.push(intent); } };
  return { repo, input, binding, intents, authorize, config, store: createEngineeringCandidateStore(config) };
}
function integration(receipt: RepositoryCandidateReceipt): IntegrateEngineeringCandidate {
  const candidate = { id: 'actual-source-snapshot', scope, repositoryId: receipt.repositoryId, baseCommit: receipt.baseCommit, candidateCommit: receipt.candidateCommit, sourceDigest: receipt.sourceDigest, files: receipt.files, snapshotRef: 'opaque-snapshot' };
  // Explicit protocol fixtures exercise Git integration binding. They do not claim a Docker build occurred.
  const files = [{ path: 'index.html', body: '<h1>Verified output fixture</h1>' }]; const entries = manifest(files); const log = 'Protected build record fixture for real Git CAS tests.';
  const output = { record: { id: 'verified-build', scope, candidateId: candidate.id, sourceDigest: candidate.sourceDigest, profileVersion: 'offline-node-build@1' as const, imageDigest: digest('image'), artifactDigest: manifestDigest(entries), files: entries, exitCode: 0 as const, logDigest: digest(log) }, files, log };
  const verification = { id: 'independent-verification', scope, buildId: output.record.id, candidateId: candidate.id, artifactDigest: output.record.artifactDigest, sourceDigest: candidate.sourceDigest, profileVersion: 'static-campaign-verifier@1' as const, profileDigest: digest('protected-profile'), verifier: { id: 'independent-verifier', kind: 'service' as const }, checks: [{ requirementVersion: 'source-check@1', result: 'passed' as const }], logDigest: digest('protected checks') };
  const authorization: DevelopmentIntegrationAuthorization = { id: 'human-development-decision', scope, actor: { id: 'human-owner', kind: 'human' }, authorityKind: 'human-decision', repositoryId: receipt.repositoryId, repositoryRevision: receipt.repositoryRevision, candidateReceiptId: receipt.id, baseCommit: receipt.baseCommit, candidateCommit: receipt.candidateCommit, checkpointDigest: receipt.checkpointDigest, sourceDigest: receipt.sourceDigest, buildId: output.record.id, artifactDigest: output.record.artifactDigest, verificationId: verification.id, verificationProfileDigest: verification.profileDigest, requirementVersions: ['source-check@1'], planRevision: 1, policyVersion: 'development@1', expiresAt: '2026-09-09T19:00:00.000Z', workItemId: receipt.workItemId, reviewedWorkRevision: 7, businessBinding: { schemaVersion: 1, requirements: [{ requirementId: 'business-condition', versionId: 'business-condition-v1', artifactVersionId: 'condition-artifact', digest: digest('API-verified condition body'), acceptanceId: 'human-condition-acceptance' }], planRevision: 7, policyVersion: 'business@1' } };
  return { operationId: 'integration-operation', candidateReceipt: receipt, candidate, output, verification, authorization };
}
const operationPath = (operationId: string) => join(root, 'journal', scopeDigest(scope), digest('repository'), `${digest(operationId)}.json`);

test('publishes one real attributed commit and preserves the operator branch, checkout and index on replay', async () => {
  const f = await fixture(); const beforeIndex = await readFile(join(f.repo, '.git/index')); const beforeTree = await readFile(join(f.repo, 'index.html'));
  const receipt = await f.store.publish(f.input);
  expect(receipt.candidateCommit).not.toBe(f.input.checkpoint.baseCommit); expect(receipt.checkpointDigest).toBe(f.input.checkpoint.digest);
  expect(await git(f.repo, 'rev-parse', 'refs/heads/main')).toBe(f.input.checkpoint.baseCommit);
  expect(await git(f.repo, 'rev-parse', engineeringCandidateRef(receipt))).toBe(receipt.candidateCommit);
  expect((await execute('git', ['-C', f.repo, 'show', `${receipt.candidateCommit}:index.html`])).stdout).toBe('\uFEFF<h1>Changed candidate</h1>');
  // Git versions render UTC as either Z or +00:00. Compare exact epoch values
  // while retaining strict author and committer attribution checks.
  const timestamp = Date.parse(fixedNow) / 1000;
  expect(await git(f.repo, 'show', '-s', '--format=%an|%ae|%cn|%ce|%at|%ct', receipt.candidateCommit)).toBe(`Engineering fixture actor|engineering-agent@localhost|Trusted fixture supervisor|engineering-supervisor@localhost|${timestamp}|${timestamp}`);
  expect(await f.store.publish(f.input)).toEqual(receipt); expect(await git(f.repo, 'rev-list', '--all', '--count')).toBe('2');
  expect(await readFile(join(f.repo, '.git/index'))).toEqual(beforeIndex); expect(await readFile(join(f.repo, 'index.html'))).toEqual(beforeTree);
  expect(f.intents).toHaveLength(1);
  await expect(f.store.publish({ ...f.input, commit: { ...f.input.commit, message: 'Changed operation intent' } })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
});

test('sanitizes ambient Git settings and bypasses local hooks, filters and signing', async () => {
  const f = await fixture(); const sentinel = join(root, 'hook-ran');
  await mkdir(join(root, 'hooks')); await writeFile(join(root, 'hooks/reference-transaction'), `#!/bin/sh\ntouch '${sentinel}'\n`, { mode: 0o755 });
  await git(f.repo, 'config', 'core.hooksPath', join(root, 'hooks')); await git(f.repo, 'config', 'commit.gpgSign', 'true');
  await git(f.repo, 'config', 'filter.danger.clean', `touch '${sentinel}'`);
  vi.stubEnv('GIT_DIR', join(root, 'unrelated-repository')); vi.stubEnv('GIT_INDEX_FILE', join(root, 'forbidden-index'));
  const receipt = await f.store.publish(f.input);
  expect(receipt.status).toBe('confirmed'); await expect(readFile(sentinel)).rejects.toMatchObject({ code: 'ENOENT' }); await expect(readFile(join(root, 'forbidden-index'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('rejects protected paths, invalid checkpoint content and cross-scope publication before ref effects', async () => {
  const f = await fixture();
  await expect(f.store.publish({ ...f.input, files: [...f.input.files, { path: '.gitattributes', kind: 'regular', body: '* filter=danger' }] })).rejects.toThrow();
  await expect(f.store.publish({ ...f.input, files: f.input.files.map((file) => ({ ...file, body: 'Changed without checkpoint' })) })).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
  const checkpoint: WorkspaceCheckpoint = { ...f.input.checkpoint, scope: { ...scope, clientId: 'foreign-client' } }; checkpoint.digest = digest(engineeringCheckpointPayload(checkpoint));
  await expect(f.store.publish({ ...f.input, checkpoint })).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' });
  expect(await git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/coform/candidates')).toBe('');
});

// This case performs several real Git snapshots and receipt checks. Package-local
// runs use Vitest's 5s default, which can expire on a busy hosted runner.
test('requires trusted receipt validation and exact private candidate plus base for pre-integration snapshots', { timeout: 15_000 }, async () => {
  const f = await fixture(); const receipt = await f.store.publish(f.input);
  const input = { scope, repositoryId: f.binding.id, baseCommit: receipt.baseCommit, candidateCommit: receipt.candidateCommit, candidateReceipt: receipt };
  const untrusted = createLocalRepositoryStore(join(root, 'untrusted-snapshots'), [f.binding]);
  await expect(untrusted.snapshot(input)).rejects.toMatchObject({ code: 'AUTHORITY_REQUIRED' });
  await expect(untrusted.snapshot({ scope, repositoryId: f.binding.id, baseCommit: receipt.baseCommit, candidateCommit: receipt.candidateCommit })).rejects.toMatchObject({ code: 'STALE_HEAD' });
  const store = createLocalRepositoryStore(join(root, 'snapshots'), [f.binding], { validateCandidateReceipt: (value) => f.store.assertReceipt(value) });
  const snapshot = await store.snapshot(input); expect(snapshot.candidate.sourceDigest).toBe(receipt.sourceDigest); await store.assertCandidateCurrent(snapshot.candidate, receipt);
  await expect(store.snapshot({ ...input, candidateReceipt: { ...receipt, observedAt: '2026-09-09T18:00:01.000Z' } })).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
  await git(f.repo, 'update-ref', engineeringCandidateRef(receipt), receipt.baseCommit, receipt.candidateCommit);
  await expect(store.assertCandidateCurrent(snapshot.candidate, receipt)).rejects.toMatchObject({ code: 'STALE_HEAD' });
});

test('reconciles a crash after private ref CAS and never republishes an uncertain operation', async () => {
  const f = await fixture(); const crashed = createEngineeringCandidateStore({ ...f.config, afterRefUpdate: async () => { throw new Error('Synthetic host crash after actual ref update'); } });
  await expect(crashed.publish(f.input)).rejects.toThrow('Synthetic host crash');
  await expect(f.store.publish(f.input)).rejects.toMatchObject({ code: 'UNCERTAIN_OPERATION' });
  const result = await f.store.reconcile({ scope, repositoryId: f.binding.id, repositoryRevision: 1, operationId: f.input.operationId }); expect(result.status).toBe('confirmed');
  const receipt = (result as { receipt: RepositoryCandidateReceipt }).receipt; expect(await f.store.publish(f.input)).toEqual(receipt);
  expect(await git(f.repo, 'rev-list', '--all', '--count')).toBe('2');
});

test('absent-journal recovery requires original pinned intent and refuses a replacement repository', async () => {
  const f = await fixture(); const receipt = await f.store.publish(f.input); const originalIntent = f.intents[0] as CandidatePublicationIntent;
  await rm(operationPath(f.input.operationId));
  const input = { scope, repositoryId: f.binding.id, repositoryRevision: 1, operationId: f.input.operationId };
  await expect(f.store.reconcile(input)).rejects.toMatchObject({ code: 'UNCERTAIN_OPERATION' });
  expect((await f.store.reconcile({ ...input, originalIntent })).status).toBe('confirmed');
  await rm(operationPath(f.input.operationId));
  await rename(f.repo, `${f.repo}-original`); await git(root, 'clone', '-q', '--bare', '--no-hardlinks', `${f.repo}-original`, f.repo);
  await expect(f.store.reconcile({ ...input, originalIntent })).rejects.toMatchObject({ code: 'STALE_CONFIGURATION' });
  expect(originalIntent.candidateCommit).toBe(receipt.candidateCommit);
});

test('reconciles a no-effect dispatch as retired and rechecks authority immediately before publication', async () => {
  const f = await fixture(); let allowed = true;
  const store = createEngineeringCandidateStore({ ...f.config, authorize: async () => { if (!allowed) throw new Error('Current source authority revoked'); }, afterDispatch: async () => { allowed = false; } });
  await expect(store.publish(f.input)).rejects.toThrow('Current source authority revoked');
  expect(await git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/coform/candidates')).toBe('');
  allowed = true; expect(await store.reconcile({ scope, repositoryId: f.binding.id, repositoryRevision: 1, operationId: f.input.operationId })).toEqual({ status: 'not-published' });
  await expect(f.store.publish(f.input)).rejects.toMatchObject({ code: 'UNCERTAIN_OPERATION' });
});

test('checked development integration updates only the exact branch after independent records and human authority', async () => {
  const f = await fixture(); const receipt = await f.store.publish(f.input); const input = integration(receipt); const before = await readFile(join(f.repo, 'index.html'));
  await expect(f.store.integrate({ ...input, authorization: { ...input.authorization, candidateCommit: receipt.baseCommit } })).rejects.toMatchObject({ code: 'STALE_AUTHORIZATION' });
  await expect(f.store.integrate({ ...input, verification: { ...input.verification, verifier: service } })).rejects.toMatchObject({ code: 'INDEPENDENCE_REQUIRED' });
  await expect(f.store.integrate({ ...input, output: { ...input.output, files: [{ path: 'index.html', body: 'Different output' }] } })).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
  const integrated = await f.store.integrate(input); expect(integrated.status).toBe('confirmed'); expect(await f.store.integrate(input)).toEqual(integrated);
  expect(await git(f.repo, 'rev-parse', 'refs/heads/main')).toBe(receipt.candidateCommit); expect(await readFile(join(f.repo, 'index.html'))).toEqual(before);
  const strictStore = createLocalRepositoryStore(join(root, 'integrated-snapshots'), [f.binding]); await strictStore.assertCurrent(input.candidate);
  expect(integrated).not.toHaveProperty('customerAcceptance'); expect(integrated).not.toHaveProperty('environmentId');
});

test('a base race prevents integration and a lost successful integration response reconciles without repeating it', async () => {
  const f = await fixture(); const receipt = await f.store.publish(f.input); const input = integration(receipt);
  await git(f.repo, 'commit', '--allow-empty', '-q', '-m', 'Another engineer advanced the base');
  await expect(f.store.integrate(input)).rejects.toMatchObject({ code: 'STALE_HEAD' });
  await git(f.repo, 'update-ref', 'refs/heads/main', receipt.baseCommit);
  const crashed = createEngineeringCandidateStore({ ...f.config, afterRefUpdate: async (intent) => { if (intent.kind === 'development-integration') throw new Error('Lost integration receipt'); } });
  await expect(crashed.integrate(input)).rejects.toThrow('Lost integration receipt');
  await expect(f.store.integrate(input)).rejects.toMatchObject({ code: 'UNCERTAIN_OPERATION' });
  const result = await f.store.reconcile({ scope, repositoryId: f.binding.id, repositoryRevision: 1, operationId: input.operationId }); expect(result.status).toBe('confirmed');
  expect(await git(f.repo, 'rev-parse', 'refs/heads/main')).toBe(receipt.candidateCommit);
  const originalIntent = f.intents.find((intent) => intent.kind === 'development-integration') as DevelopmentIntegrationIntent;
  await rm(operationPath(input.operationId));
  const changed = createEngineeringCandidateStore({ ...f.config, bindings: [{ ...f.binding, integrationPolicy: { ...f.binding.integrationPolicy!, policyVersion: 'changed-policy' } }] });
  await expect(changed.reconcile({ scope, repositoryId: f.binding.id, repositoryRevision: 1, operationId: input.operationId, originalIntent })).rejects.toMatchObject({ code: 'STALE_CONFIGURATION' });
});

test('observes an original legacy integration intent without inventing business authority or repeating Git effects', async () => {
  const f = await fixture(); const receipt = await f.store.publish(f.input); const input = integration(receipt);
  const legacy = { ...input.authorization }; delete legacy.businessBinding; delete legacy.workItemId; delete legacy.reviewedWorkRevision;
  await expect(f.store.integrate({ ...input, authorization: legacy })).rejects.toMatchObject({ code: 'BUSINESS_BINDING_REQUIRED' });
  await f.store.integrate(input);
  // Model a retained pre-business-binding journal. Its original fingerprint must survive schema parsing exactly.
  const path = operationPath(input.operationId); const journal = JSON.parse(await readFile(path, 'utf8'));
  journal.intent.authorization = legacy;
  const parsed = DevelopmentIntegrationIntentSchema.parse(journal.intent);
  const { fingerprint: _fingerprint, ...originalBody } = parsed;
  journal.intent = { ...originalBody, fingerprint: digest(JSON.stringify(originalBody)) };
  journal.receipt.id = `integration-${journal.intent.fingerprint}`;
  await writeFile(path, JSON.stringify(journal));
  const observed = await f.store.readIntent({ scope, repositoryId: f.binding.id, repositoryRevision: 1, operationId: input.operationId });
  expect(observed).toEqual(journal.intent);
  expect((await f.store.reconcile({ scope, repositoryId: f.binding.id, repositoryRevision: 1, operationId: input.operationId })).status).toBe('confirmed');
  expect(await git(f.repo, 'rev-parse', 'refs/heads/main')).toBe(receipt.candidateCommit);
  expect(f.intents).toHaveLength(2);
});

test('independent adapter instances serialize publication and reject symlinked operation storage', async () => {
  const f = await fixture(); const another = createEngineeringCandidateStore(f.config);
  const [first, second] = await Promise.all([f.store.publish(f.input), another.publish(f.input)]); expect(first).toEqual(second); expect(f.intents).toHaveLength(1);
  const outside = join(root, 'outside'); await mkdir(outside); const alias = join(root, 'journal-alias'); await symlink(outside, alias);
  const unsafe = createEngineeringCandidateStore({ ...f.config, root: alias });
  await expect(unsafe.publish({ ...f.input, operationId: 'other-operation' })).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
});

test('rejects schema-valid receipt provenance corruption against the original immutable intent', async () => {
  const f = await fixture(); const receipt = await f.store.publish(f.input);
  const path = operationPath(f.input.operationId); const operation = JSON.parse(await readFile(path, 'utf8'));
  operation.receipt.checkpointDigest = digest('forged checkpoint provenance'); await writeFile(path, JSON.stringify(operation));
  await expect(f.store.publish(f.input)).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
  await expect(f.store.assertReceipt(operation.receipt)).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
  await expect(f.store.reconcile({ scope, repositoryId: f.binding.id, repositoryRevision: 1, operationId: f.input.operationId })).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
  expect(await git(f.repo, 'rev-parse', engineeringCandidateRef(receipt))).toBe(receipt.candidateCommit);
});

test.each(['refs/coform', 'objects/aa', 'logs/refs/heads'] as const)('rejects symbolic Git metadata namespace %s before creating objects or refs outside the repository', async (namespace) => {
  const f = await fixture(); const outside = join(root, 'outside-metadata'); await mkdir(outside);
  const path = join(f.repo, '.git', namespace); await mkdir(join(path, '..'), { recursive: true }); await rm(path, { recursive: true, force: true }); await symlink(outside, path);
  await expect(f.store.publish(f.input)).rejects.toMatchObject({ code: 'UNSAFE_REPOSITORY' });
  expect(f.intents).toHaveLength(0);
});

test('rejects expired authority after an asynchronous callback and never starts the candidate CAS', async () => {
  const f = await fixture(); let now = new Date(fixedNow);
  const store = createEngineeringCandidateStore({ ...f.config, clock: () => now, authorize: async () => { now = new Date(f.input.checkpoint.deadlineAt); } });
  await expect(store.publish(f.input)).rejects.toMatchObject({ code: 'AUTHORITY_EXPIRED' });
  expect(await git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/coform/candidates')).toBe('');
});

test('development integration obeys the shorter execution reservation even when human authority remains valid', async () => {
  const f = await fixture(); const receipt = await f.store.publish(f.input); let now = new Date(fixedNow);
  const store = createEngineeringCandidateStore({ ...f.config, clock: () => now, executionDeadlineAt: '2026-09-09T18:00:01.000Z', afterDispatch: async () => { now = new Date('2026-09-09T18:00:02.000Z'); } });
  await expect(store.integrate(integration(receipt))).rejects.toMatchObject({ code: 'AUTHORITY_EXPIRED' });
  expect(await git(f.repo, 'rev-parse', 'refs/heads/main')).toBe(receipt.baseCommit);
});

test('candidate snapshot revalidates authority before write and refuses symlinked output ancestry', async () => {
  const f = await fixture(); const receipt = await f.store.publish(f.input);
  const input = { scope, repositoryId: f.binding.id, baseCommit: receipt.baseCommit, candidateCommit: receipt.candidateCommit, candidateReceipt: receipt };
  let calls = 0;
  const revoked = createLocalRepositoryStore(join(root, 'revoked-snapshot'), [f.binding], { validateCandidateReceipt: async (value) => { if (++calls > 1) throw new Error('Authority revoked during source read'); await f.store.assertReceipt(value); } });
  await expect(revoked.snapshot(input)).rejects.toThrow('Authority revoked during source read');
  await expect(readFile(join(root, 'revoked-snapshot'))).rejects.toMatchObject({ code: 'ENOENT' });
  const outside = join(root, 'outside-snapshot'); await mkdir(outside); await symlink(outside, join(root, 'snapshot-alias'));
  const unsafe = createLocalRepositoryStore(join(root, 'snapshot-alias', 'child'), [f.binding], { validateCandidateReceipt: (value) => f.store.assertReceipt(value) });
  await expect(unsafe.snapshot(input)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  await expect(readFile(join(outside, 'child'))).rejects.toMatchObject({ code: 'ENOENT' });
});


test.each(['afterDispatch', 'afterRefUpdate'] as const)('reconciles actual supervisor SIGKILL at %s without repeating the Git effect', async (phase) => {
  const f = await fixture(); const payload = join(root, 'child-input.json'); const helper = join(root, 'child.mjs');
  await writeFile(payload, JSON.stringify({ input: f.input, binding: f.binding, journal: f.config.root, locks: join(root, 'locks'), fixedNow, intent: join(root, 'external-intent.json') }));
  const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url));
  await writeFile(helper, `import { readFile, writeFile } from 'node:fs/promises';
import { DevelopmentIntegrationIntentSchema, createEngineeringCandidateStore, createLocalEnvironmentLock, atomicJson } from ${JSON.stringify(entry)};
const f = JSON.parse(await readFile(process.argv[2], 'utf8'));
const store = createEngineeringCandidateStore({root:f.journal,bindings:[f.binding],publisher:{id:'engineering-supervisor',kind:'service'},clock:()=>new Date(f.fixedNow),withRepositoryLock:createLocalEnvironmentLock(f.locks),authorize:async()=>{},recordIntent:async(intent)=>atomicJson(f.intent,intent),${phase}:async()=>{process.stdout.write('fault-window-ready\\n');await new Promise(()=>{});}});
await store.publish(f.input);
`);
  const child = spawn(process.execPath, ['--import', 'tsx', helper, payload], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve())); let log = '';
  child.stderr.on('data', (chunk: Buffer) => { log += chunk.toString(); });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The child did not reach its real Git fault window: ${log}`)), 10_000);
      let output = '';
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error(`The child exited before interruption: ${log}`)); });
      child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); if (output.includes('fault-window-ready\n')) { clearTimeout(timer); resolve(); } });
    });
    child.kill('SIGKILL'); await exited;
    const originalIntent = JSON.parse(await readFile(join(root, 'external-intent.json'), 'utf8')) as CandidatePublicationIntent;
    expect(originalIntent.candidateCommit).toMatch(/^[a-f0-9]{40}$/);
    const result = await f.store.reconcile({ scope, repositoryId: f.binding.id, repositoryRevision: 1, operationId: f.input.operationId, originalIntent });
    expect(result.status).toBe(phase === 'afterDispatch' ? 'not-published' : 'confirmed');
    expect(await git(f.repo, 'rev-parse', 'refs/heads/main')).toBe(f.input.checkpoint.baseCommit);
    expect(await git(f.repo, 'rev-list', '--all', '--count')).toBe(phase === 'afterDispatch' ? '1' : '2');
  } finally { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; } }
});

test('reconciliation waits for an actual in-flight orphan Git CAS after supervisor SIGKILL', async () => {
  const f = await fixture(); await git(f.repo, 'config', 'core.filesRefLockTimeout', '7000');
  const payload = join(root, 'inflight-input.json'); const helper = join(root, 'inflight-child.mjs');
  await writeFile(payload, JSON.stringify({ input: f.input, binding: f.binding, journal: f.config.root, locks: join(root, 'locks'), fixedNow, intent: join(root, 'external-intent.json') }));
  const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url));
  await writeFile(helper, `import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { DevelopmentIntegrationIntentSchema, createEngineeringCandidateStore, createLocalEnvironmentLock, atomicJson, engineeringCandidateRef } from ${JSON.stringify(entry)};
const f = JSON.parse(await readFile(process.argv[2], 'utf8'));
const store = createEngineeringCandidateStore({root:f.journal,bindings:[f.binding],publisher:{id:'engineering-supervisor',kind:'service'},clock:()=>new Date(f.fixedNow),withRepositoryLock:createLocalEnvironmentLock(f.locks),authorize:async()=>{},recordIntent:async(intent)=>atomicJson(f.intent,intent),afterDispatch:async(intent)=>{const p=join(f.binding.rootPath,'.git',engineeringCandidateRef(intent)+'.lock');await mkdir(dirname(p),{recursive:true});await writeFile(p,'controlled test contention');process.stdout.write('dispatch-ready\\n');}});
await store.publish(f.input);
`);
  const child = spawn(process.execPath, ['--import', 'tsx', helper, payload], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.resume(); child.stderr.resume(); const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  let refLock: string | undefined;
  try {
    const deadline = Date.now() + 15_000; let inFlight = false;
    while (Date.now() < deadline) {
      const processes = (await execute('ps', ['-eo', 'comm=,args='])).stdout.split('\n');
      if (processes.some((line) => /^git\s/.test(line.trim()) && line.includes(f.repo) && line.includes('update-ref --no-deref --stdin'))) { inFlight = true; break; }
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('Publication child exited before Git ref contention');
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    expect(inFlight).toBe(true);
    const originalIntent = JSON.parse(await readFile(join(root, 'external-intent.json'), 'utf8')) as CandidatePublicationIntent;
    refLock = join(f.repo, '.git', `${engineeringCandidateRef(originalIntent)}.lock`);
    child.kill('SIGKILL'); await exited;
    let settled = false;
    const recovery = f.store.reconcile({ scope, repositoryId: f.binding.id, repositoryRevision: 1, operationId: f.input.operationId, originalIntent }).finally(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(settled).toBe(false);
    await rm(refLock); refLock = undefined;
    const result = await recovery;
    const actual = await git(f.repo, 'for-each-ref', '--format=%(objectname)', engineeringCandidateRef(originalIntent));
    expect(result.status).toBe(actual === originalIntent.candidateCommit ? 'confirmed' : 'not-published');
    const frozen = actual; await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await git(f.repo, 'for-each-ref', '--format=%(objectname)', engineeringCandidateRef(originalIntent))).toBe(frozen);
  } finally {
    if (refLock) await rm(refLock, { force: true });
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
  }
}, 25_000);

test('two independently published candidates preserve the winning Git head and retain overlapping-change evidence for reviewed rework', { timeout: 20_000 }, async () => {
  const f = await fixture();
  const files = f.input.files.map(file => file.path === 'index.html' ? { ...file, body: '<h1>Second engineer alternative</h1>' } : file);
  const entries = manifest(files);
  let checkpoint = WorkspaceCheckpointSchema.parse({ ...f.input.checkpoint, id: 'checkpoint-two', runId: 'run-two', attemptId: 'attempt-two', workspaceId: 'workspace-two', workItemId: 'work-two', files: entries, sourceDigest: digest(engineeringManifestPayload(entries)), patchArtifactId: 'patch-two', patchDigest: digest('second patch'), digest: '0'.repeat(64) });
  checkpoint = { ...checkpoint, digest: digest(engineeringCheckpointPayload(checkpoint)) };
  const secondInput = { ...f.input, operationId: 'publish-two', checkpoint, files };
  const [first, second] = await Promise.all([f.store.publish(f.input), f.store.publish(secondInput)]);
  const beforeIndex = await readFile(join(f.repo, '.git/index')); const beforeFile = await readFile(join(f.repo, 'index.html'));
  await f.store.integrate(integration(first));
  const beforeIntents = f.intents.length;
  const attempted = { ...integration(second), operationId: 'integrate-second' };
  const failure = await f.store.integrate(attempted).catch(error => error);
  expect(failure).toMatchObject({ code: 'STALE_HEAD', conflict: { version: 'git-integration-conflict@1', expectedBase: first.baseCommit, currentHead: first.candidateCommit, candidateCommit: second.candidateCommit, candidateChangedPaths: ['index.html'], headChangedPaths: ['index.html'], overlappingPaths: ['index.html'], conflictingPaths: ['index.html'] } });
  const { digest: fingerprint, ...payload } = failure.conflict;
  expect(digest(JSON.stringify(payload))).toBe(fingerprint);
  expect(await git(f.repo, 'rev-parse', 'refs/heads/main')).toBe(first.candidateCommit);
  expect(await git(f.repo, 'rev-parse', engineeringCandidateRef(second))).toBe(second.candidateCommit);
  expect(f.intents).toHaveLength(beforeIntents); // Conflict inspection never dispatches a second Git intent.
  await expect(readFile(operationPath(attempted.operationId))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(f.repo, '.git/index'))).toEqual(beforeIndex); expect(await readFile(join(f.repo, 'index.html'))).toEqual(beforeFile);
});


test('adopted-base inspection requires the exact confirmed protected integration journal without changing Git', async () => {
  const f = await fixture(); const candidate = await f.store.publish(f.input);
  const receipt = await f.store.integrate(integration(candidate));
  const refs = await git(f.repo, 'show-ref'); const index = await readFile(join(f.repo, '.git/index'));
  await expect(f.store.assertIntegrationReceipt(receipt)).resolves.toBeUndefined();
  await expect(f.store.assertIntegrationReceipt({ ...receipt, verificationId: 'different-verifier-record' })).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
  await expect(f.store.assertIntegrationReceipt({ ...receipt, operationId: 'missing-operation' })).rejects.toMatchObject({ code: 'BASE_PROOF_REQUIRED' });
  await expect(f.store.assertIntegrationReceipt({ ...receipt, scope: { ...scope, clientSpaceId: 'other-space' } })).rejects.toThrow();
  expect(await git(f.repo, 'show-ref')).toBe(refs); expect(await readFile(join(f.repo, '.git/index'))).toEqual(index);
});
