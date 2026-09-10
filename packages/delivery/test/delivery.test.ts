import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Scope } from '@coform/contracts';
import {
  assertReleaseEligible, createDockerNodeBuilder, createFilesystemStaging, createLocalRepositoryStore,
  createProtectedStaticVerifier, digest, manifest, manifestDigest, protectedStaticProfileDigest, requiredStaticChecks,
  type BuildOutput, type Candidate, type EnvironmentLock, type ReleaseAuthorization,
  type StagingEnvironment, type VerificationRecord,
} from '../src/index.js';

const execute = promisify(execFile);
const scope: Scope = { organizationId: 'organization', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const now = '2026-09-09T12:00:00.000Z';
const profile = { version: 'static-campaign-verifier@1' as const, verifierActorId: 'service-verifier', requiredText: ['<h1>Campaign two</h1>'], navigationPath: '/details.html' };
const fixedClock = (): Date => new Date(now);
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'coform-delivery-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** This test process is one supervisor. Production injects the application's database lock. */
const oneProcessLock: EnvironmentLock = async (_id, action) => action();
async function git(directory: string, ...args: string[]): Promise<string> {
  return (await execute('git', ['-C', directory, ...args], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout.trim();
}
async function repositoryFixture() {
  const directory = join(root, 'repository');
  await mkdir(join(directory, 'src'), { recursive: true });
  await git(directory, 'init', '--quiet');
  await git(directory, 'config', 'user.name', 'Coform fixture');
  await git(directory, 'config', 'user.email', 'fixture@localhost');
  await writeFile(join(directory, 'build.mjs'), `import { access, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { title } from './src/title.mjs';
const out = process.env.COFORM_OUTPUT_DIR;
if (!out) throw new Error('An isolated output directory is required');
assert.equal(process.env.OPENAI_API_KEY, undefined, 'No model credential is passed into the build');
assert.equal(process.getuid(), 1000, 'The candidate executes as the unprivileged build user');
const processStatus = await readFile('/proc/self/status', 'utf8');
assert.match(processStatus, /^CapEff:\\s+0+$/m);
assert.match(processStatus, /^CapPrm:\\s+0+$/m);
assert.throws(() => process.kill(1, 'SIGSTOP'), { code: 'EPERM' }, 'The candidate cannot stop its root deadline supervisor');
await assert.rejects(writeFile('/source/forbidden-edit', 'source mount must remain read-only'));
await assert.rejects(access('/var/run/docker.sock'));
await mkdir(out, { recursive: true });
await assert.rejects(writeFile(join(out, 'quota-test'), Buffer.alloc(9 * 1024 * 1024)), { code: 'ENOSPC' });
await rm(join(out, 'quota-test'));
const background = spawn(process.execPath, ['-e', "require('fs').writeFileSync('/output/child-started', 'ready'); setTimeout(() => require('fs').writeFileSync('/output/late.txt', 'Detached output must never survive'), 1000)"], { detached: true, stdio: 'ignore' });
background.unref();
for (let retry = 0; retry < 100; retry++) { try { await access('/output/child-started'); break; } catch { await new Promise(resolve => setTimeout(resolve, 10)); } }
await rm('/output/child-started');
await writeFile(join(out, 'index.html'), '<!doctype html><html><head><title>' + title + '</title><link rel="stylesheet" href="/site.css"></head><body><h1>' + title + '</h1><a href="/details.html">Read details</a><script src="/client.js" defer></script></body></html>');
await writeFile(join(out, 'details.html'), '<!doctype html><html><body><h1>Launch details</h1><a href="/index.html">Back</a></body></html>');
await writeFile(join(out, 'client.js'), await readFile('src/client.js'));
await writeFile(join(out, 'site.css'), await readFile('src/site.css'));
console.log('Built the actual committed website source');
`);
  await writeFile(join(directory, 'src/title.mjs'), "export const title = 'Campaign one';\n");
  await writeFile(join(directory, 'src/client.js'), "document.documentElement.dataset.ready = 'true';\n");
  await writeFile(join(directory, 'src/site.css'), 'body { font-family: sans-serif; } a:focus-visible { outline: 3px solid blue; }\n');
  await git(directory, 'add', '.'); await git(directory, 'commit', '--quiet', '-m', 'Initial static website source');
  const baseCommit = await git(directory, 'rev-parse', 'HEAD');
  await writeFile(join(directory, 'src/title.mjs'), "export const title = 'Campaign two';\n");
  await git(directory, 'add', '.'); await git(directory, 'commit', '--quiet', '-m', 'Change the campaign heading in source code');
  const candidateCommit = await git(directory, 'rev-parse', 'HEAD');
  const store = createLocalRepositoryStore(join(root, 'snapshots'), [{ id: 'repo', scope, rootPath: directory, ref: 'HEAD' }]);
  const snapshot = await store.snapshot({ scope, repositoryId: 'repo', baseCommit, candidateCommit });
  return { directory, store, snapshot };
}

function records() {
  const sourceFiles = manifest([{ path: 'source.js', body: 'export const version = 2;' }]);
  const candidate: Candidate = { id: 'candidate', scope, repositoryId: 'repo', baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40), sourceDigest: manifestDigest(sourceFiles), files: sourceFiles, snapshotRef: 'scoped-snapshot' };
  const files = [{ path: 'index.html', body: '<!doctype html><html><body><h1>Campaign two</h1><a href="/details.html">Read details</a></body></html>' }, { path: 'details.html', body: '<!doctype html><h1>Details</h1>' }];
  const entries = manifest(files);
  const output: BuildOutput = { record: { id: 'build', scope, candidateId: candidate.id, sourceDigest: candidate.sourceDigest, profileVersion: 'offline-node-build@1', imageDigest: 'c'.repeat(64), artifactDigest: manifestDigest(entries), files: entries, exitCode: 0, logDigest: digest('unit fixture') }, files, log: 'unit fixture' };
  const verification: VerificationRecord = { id: 'verification', scope, buildId: output.record.id, candidateId: candidate.id, sourceDigest: candidate.sourceDigest, artifactDigest: output.record.artifactDigest, profileVersion: 'static-campaign-verifier@1', profileDigest: protectedStaticProfileDigest(profile), verifier: { id: 'service-verifier', kind: 'service' }, checks: requiredStaticChecks.map((requirementVersion) => ({ requirementVersion, result: 'passed' })), logDigest: digest('unit fixture') };
  const environment: StagingEnvironment = { id: 'local-staging', scope, rootPath: join(root, 'staging'), revision: 1, requirementVersions: [...requiredStaticChecks], planRevision: 1, policyVersion: 'staging@1', verificationProfileDigest: verification.profileDigest };
  const authorization: ReleaseAuthorization = { id: 'authorization', scope, actor: { id: 'human-reviewer', kind: 'human' }, candidateId: candidate.id, repositoryId: candidate.repositoryId, baseCommit: candidate.baseCommit, candidateCommit: candidate.candidateCommit, sourceDigest: candidate.sourceDigest, artifactDigest: output.record.artifactDigest, verificationId: verification.id, verificationProfileVersion: verification.profileVersion, verificationProfileDigest: verification.profileDigest, environmentId: environment.id, environmentRevision: environment.revision, requirementVersions: [...requiredStaticChecks], planRevision: 1, policyVersion: environment.policyVersion, expiresAt: '2026-09-09T13:00:00.000Z', workItemId: 'work', reviewedWorkRevision: 7, businessBinding: { schemaVersion: 1, requirements: [{ requirementId: 'business-condition', versionId: 'business-condition-v1', artifactVersionId: 'condition-artifact', digest: digest('API-verified condition body'), acceptanceId: 'human-condition-acceptance' }], planRevision: 7, policyVersion: 'business@1' } };
  return { candidate, output, verification, environment, authorization };
}

describe('real local repository snapshots', () => {
  it('captures a real committed code patch and fences evidence after HEAD advances', async () => {
    const fixture = await repositoryFixture();
    expect(await readFile(join(fixture.snapshot.directory, 'src/title.mjs'), 'utf8')).toContain('Campaign two');
    expect(fixture.snapshot.candidate.baseCommit).not.toBe(fixture.snapshot.candidate.candidateCommit);
    await fixture.store.assertCurrent(fixture.snapshot.candidate);
    await writeFile(join(fixture.directory, 'src/title.mjs'), "export const title = 'Campaign three';\n");
    await git(fixture.directory, 'add', '.'); await git(fixture.directory, 'commit', '--quiet', '-m', 'Advance the integration source');
    await expect(fixture.store.assertCurrent(fixture.snapshot.candidate)).rejects.toMatchObject({ code: 'STALE_HEAD' });
    expect(await readFile(join(fixture.snapshot.directory, 'src/title.mjs'), 'utf8')).toContain('Campaign two');
  });
  it('rejects cross-client repository access and committed symbolic links', async () => {
    const fixture = await repositoryFixture();
    await expect(fixture.store.snapshot({ ...fixture.snapshot.candidate, scope: { ...scope, clientId: 'other' } })).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' });
    await symlink('/etc/passwd', join(fixture.directory, 'escape'));
    await git(fixture.directory, 'add', '.'); await git(fixture.directory, 'commit', '--quiet', '-m', 'Unsupported symbolic link fixture');
    await expect(fixture.store.snapshot({ scope, repositoryId: 'repo', baseCommit: fixture.snapshot.candidate.baseCommit, candidateCommit: await git(fixture.directory, 'rev-parse', 'HEAD') })).rejects.toMatchObject({ code: 'UNSAFE_REPOSITORY' });
  });
  it('rejects invalid UTF-8 committed blobs without substituting replacement characters', async () => {
    const fixture = await repositoryFixture();
    await writeFile(join(fixture.directory, 'invalid.bin'), Buffer.from([0xff, 0xfe, 0x80]));
    await git(fixture.directory, 'add', '.'); await git(fixture.directory, 'commit', '--quiet', '-m', 'Invalid UTF-8 binary fixture');
    await expect(fixture.store.snapshot({ scope, repositoryId: 'repo', baseCommit: fixture.snapshot.candidate.baseCommit, candidateCommit: await git(fixture.directory, 'rev-parse', 'HEAD') })).rejects.toMatchObject({ code: 'UNSUPPORTED_BINARY' });
  });
  it('keeps the configured repository authoritative despite ambient Git directory overrides', async () => {
    const fixture = await repositoryFixture();
    const original = process.env['GIT_DIR'];
    process.env['GIT_DIR'] = join(root, 'unrelated-repository');
    try { await expect(fixture.store.assertCurrent(fixture.snapshot.candidate)).resolves.toBeUndefined(); }
    finally { if (original === undefined) delete process.env['GIT_DIR']; else process.env['GIT_DIR'] = original; }
  });
  it('rejects aggregate oversized source before constructing a snapshot', async () => {
    const fixture = await repositoryFixture();
    await writeFile(join(fixture.directory, 'large-a.txt'), 'a'.repeat(3_000_000));
    await writeFile(join(fixture.directory, 'large-b.txt'), 'b'.repeat(3_000_000));
    await git(fixture.directory, 'add', '.'); await git(fixture.directory, 'commit', '--quiet', '-m', 'Oversized source fixture');
    await expect(fixture.store.snapshot({ scope, repositoryId: 'repo', baseCommit: fixture.snapshot.candidate.baseCommit, candidateCommit: await git(fixture.directory, 'rev-parse', 'HEAD') })).rejects.toMatchObject({ code: 'INVALID_BUNDLE' });
  });
});

describe('independent release policy', () => {
  it('requires exact source, build, evidence, environment, and policy bindings', () => {
    const data = records();
    const input = { ...data, build: data.output.record, now };
    expect(() => assertReleaseEligible(input)).not.toThrow();
    for (const authorization of [
      { ...data.authorization, candidateCommit: 'd'.repeat(40) },
      { ...data.authorization, artifactDigest: 'd'.repeat(64) },
      { ...data.authorization, verificationId: 'old-evidence' },
      { ...data.authorization, environmentRevision: 2 },
      { ...data.authorization, policyVersion: 'other-policy' },
      { ...data.authorization, verificationProfileDigest: 'd'.repeat(64) },
    ]) expect(() => assertReleaseEligible({ ...input, authorization })).toThrow();
  });
  it('invalidates evidence when protected verifier parameters change under the same version', () => {
    const data = records();
    const changedDigest = protectedStaticProfileDigest({ ...profile, requiredText: ['Different campaign'] });
    expect(changedDigest).not.toBe(data.verification.profileDigest);
    expect(() => assertReleaseEligible({ ...data, build: data.output.record, now, environment: { ...data.environment, verificationProfileDigest: changedDigest } })).toThrow('exact source');
    expect(() => assertReleaseEligible({ ...data, build: data.output.record, now, verification: { ...data.verification, profileDigest: changedDigest }, authorization: { ...data.authorization, verificationProfileDigest: changedDigest } })).toThrow('exact source');
  });
  it('rejects agent self-authorization, stale authority, and incomplete required checks', () => {
    const data = records(); const input = { ...data, build: data.output.record, now };
    expect(() => assertReleaseEligible({ ...input, authorization: { ...data.authorization, actor: { id: 'agent', kind: 'agent' } } })).toThrow();
    expect(() => assertReleaseEligible({ ...input, now: data.authorization.expiresAt })).toThrow('expired');
    expect(() => assertReleaseEligible({ ...input, verification: { ...data.verification, checks: [] } })).toThrow();
    const legacy = { ...data.authorization }; delete legacy.businessBinding; delete legacy.workItemId; delete legacy.reviewedWorkRevision;
    expect(() => assertReleaseEligible({ ...input, authorization: legacy })).toThrow('accepted business conditions');
  });
  it('prevents traversal and duplicate files in a build manifest', () => {
    expect(() => manifest([{ path: '../escape', body: 'bad' }])).toThrow('relative');
    expect(() => manifest([{ path: 'index.html', body: 'first' }, { path: 'index.html', body: 'second' }])).toThrow('unique');
  });
  it('does not let repository output replace a protected verification requirement', async () => {
    const data = records();
    const verifier = createProtectedStaticVerifier({ version: 'static-campaign-verifier@1', verifierActorId: 'service-verifier', requiredText: ['Required approved campaign'], navigationPath: '/details.html' });
    await expect(verifier.verify(data.candidate, data.output)).rejects.toMatchObject({ code: 'CHECK_FAILED' });
  });
});

describe('real filesystem staging and operation reconciliation', () => {
  it('promotes exact verified bytes once and checks the active deployment on read', async () => {
    const data = records();
    const staging = createFilesystemStaging({ environments: [data.environment], withLock: oneProcessLock, assertCurrentCandidate: async () => undefined, clock: fixedClock });
    const command = { ...data, operationId: 'release-1', expectedPreviousReleaseId: null, now };
    const first = await staging.promote(command);
    expect(await staging.promote(command)).toEqual(first);
    expect(first.health).toBe('filesystem-integrity-passed');
    expect((await staging.readActive({ scope, environmentId: data.environment.id }))?.files).toEqual(expect.arrayContaining(data.output.files));
    await expect(staging.readActive({ scope: { ...scope, clientId: 'other' }, environmentId: data.environment.id })).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' });
  });
  it('reconciles a pointer swap after a crash without repeating promotion', async () => {
    const data = records(); let swaps = 0;
    const config = { environments: [data.environment], withLock: oneProcessLock, assertCurrentCandidate: async () => undefined, clock: fixedClock };
    const crashing = createFilesystemStaging({ ...config, afterPointerSwap: async () => { swaps += 1; throw new Error('Injected crash after real pointer replacement'); } });
    const command = { ...data, operationId: 'release-1', expectedPreviousReleaseId: null, now };
    await expect(crashing.promote(command)).rejects.toThrow('Injected crash');
    const recovered = createFilesystemStaging(config);
    await expect(recovered.promote(command)).rejects.toMatchObject({ code: 'UNCERTAIN_OPERATION' });
    await expect(recovered.promote({ ...command, operationId: 'release-2' })).rejects.toMatchObject({ code: 'UNCERTAIN_OPERATION' });
    const receipt = await recovered.reconcile({ scope, environmentId: data.environment.id, operationId: 'release-1' });
    expect(receipt.status).toBe('confirmed'); expect(swaps).toBe(1);
    expect((await recovered.readActive({ scope, environmentId: data.environment.id }))?.receipt).toEqual(receipt);
  });
  it('rejects changed bytes after evidence and detects a changed target before promotion', async () => {
    const data = records();
    const staging = createFilesystemStaging({ environments: [data.environment], withLock: oneProcessLock, assertCurrentCandidate: async () => undefined, clock: fixedClock });
    const command = { ...data, operationId: 'release-1', expectedPreviousReleaseId: null, now };
    await expect(staging.promote({ ...command, output: { ...data.output, files: [{ path: 'index.html', body: 'changed' }] } })).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
    await staging.promote(command);
    await expect(staging.promote({ ...command, operationId: 'release-2' })).rejects.toMatchObject({ code: 'STALE_TARGET' });
  });
  it('checks the trusted clock after a delayed lock and immediately before swapping the pointer', async () => {
    const data = records(); let clockTime = now;
    const command = { ...data, operationId: 'release-expiry', expectedPreviousReleaseId: null, now };
    const delayed = createFilesystemStaging({ environments: [data.environment], assertCurrentCandidate: async () => undefined, clock: () => new Date(clockTime), withLock: async (_id, action) => { clockTime = data.authorization.expiresAt; return action(); } });
    await expect(delayed.promote(command)).rejects.toMatchObject({ code: 'AUTHORITY_EXPIRED' });
    expect(await delayed.readActive({ scope, environmentId: data.environment.id })).toBeUndefined();
    clockTime = now;
    let checks = 0;
    const staging = createFilesystemStaging({ environments: [data.environment], withLock: oneProcessLock, clock: () => new Date(clockTime), assertCurrentCandidate: async () => { checks += 1; if (checks === 2) clockTime = data.authorization.expiresAt; } });
    await expect(staging.promote(command)).rejects.toMatchObject({ code: 'AUTHORITY_EXPIRED' });
    expect(checks).toBe(2);
    expect(await staging.readActive({ scope, environmentId: data.environment.id })).toBeUndefined();
    expect(await staging.reconcile({ scope, environmentId: data.environment.id, operationId: command.operationId })).toEqual({ status: 'not-promoted', operationId: command.operationId });
  });
  it('reconciles API dispatch before any local journal only against the unchanged expected pointer', async () => {
    const data = records();
    const staging = createFilesystemStaging({ environments: [data.environment], withLock: oneProcessLock, assertCurrentCandidate: async () => undefined, clock: fixedClock });
    await expect(staging.reconcile({ scope, environmentId: data.environment.id, operationId: 'never-started' })).rejects.toMatchObject({ code: 'UNKNOWN_OPERATION' });
    await expect(staging.reconcile({ scope, environmentId: data.environment.id, operationId: 'never-started', expectedPreviousReleaseId: 'unrelated' })).rejects.toMatchObject({ code: 'UNCERTAIN_OPERATION' });
    expect(await staging.reconcile({ scope, environmentId: data.environment.id, operationId: 'never-started', expectedPreviousReleaseId: null })).toEqual({ status: 'not-promoted', operationId: 'never-started' });
    await expect(staging.promote({ ...data, operationId: 'never-started', expectedPreviousReleaseId: null })).rejects.toMatchObject({ code: 'UNCERTAIN_OPERATION' });
    await staging.promote({ ...data, operationId: 'new-human-authorized-release', expectedPreviousReleaseId: null });
    expect(await staging.reconcile({ scope, environmentId: data.environment.id, operationId: 'never-started', expectedPreviousReleaseId: null })).toEqual({ status: 'not-promoted', operationId: 'never-started' });
  });
});

it.skipIf(!process.env['COFORM_DELIVERY_DOCKER_IMAGE'])('builds committed repository source in an offline Docker container, independently verifies HTTP output, and stages a real release', async () => {
  const fixture = await repositoryFixture();
  const builder = createDockerNodeBuilder({ root: join(root, 'builds'), image: process.env['COFORM_DELIVERY_DOCKER_IMAGE']! });
  const output = await builder.build(fixture.snapshot);
  expect(output.log).toContain('actual committed website source');
  expect(output.files.find((file) => file.path === 'index.html')?.body).toContain('Campaign two');
  expect(output.files.some((file) => file.path === 'late.txt' || file.path === 'quota-test')).toBe(false);
  const verifier = createProtectedStaticVerifier(profile);
  const verification = await verifier.verify(fixture.snapshot.candidate, output);
  const data = records();
  const authorization: ReleaseAuthorization = { ...data.authorization, id: randomUUID(), candidateId: fixture.snapshot.candidate.id, baseCommit: fixture.snapshot.candidate.baseCommit, candidateCommit: fixture.snapshot.candidate.candidateCommit, sourceDigest: fixture.snapshot.candidate.sourceDigest, artifactDigest: output.record.artifactDigest, verificationId: verification.id, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  const staging = createFilesystemStaging({ environments: [data.environment], withLock: oneProcessLock, assertCurrentCandidate: fixture.store.assertCurrent });
  const receipt = await staging.promote({ operationId: randomUUID(), candidate: fixture.snapshot.candidate, output, verification, authorization, expectedPreviousReleaseId: null });
  expect(receipt.status).toBe('confirmed');
  expect((await staging.readActive({ scope, environmentId: data.environment.id }))?.files).toEqual(output.files);
}, 60_000);

it('rejects an expired reservation before starting Docker', async () => {
  const fixture = await repositoryFixture();
  const builder = createDockerNodeBuilder({ root: join(root, 'builds'), image: `sha256:${'a'.repeat(64)}`, executionDeadlineAt: new Date(Date.now() - 1_000).toISOString() });
  await expect(builder.build(fixture.snapshot)).rejects.toMatchObject({ code: 'EXECUTION_DEADLINE' });
});

it('stops protected HTTP verification at cancellation instead of continuing through its file list', async () => {
  const data = records();
  const abort = new AbortController();
  const fetchOriginal = globalThis.fetch;
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation((url, options) => {
    abort.abort(new Error('Execution allowance expired'));
    return fetchOriginal(url, options);
  });
  try {
    await expect(createProtectedStaticVerifier(profile).verify(data.candidate, data.output, abort.signal)).rejects.toThrow('Execution allowance expired');
    expect(request).toHaveBeenCalledTimes(1);
  } finally { request.mockRestore(); }
});

it.skipIf(!process.env['COFORM_DELIVERY_DOCKER_IMAGE'])('enforces the absolute reserved container deadline after its host supervisor is killed', async () => {
  const fixture = await repositoryFixture();
  await writeFile(join(fixture.directory, 'build.mjs'), "import assert from 'node:assert/strict'; assert.throws(() => process.kill(1, 'SIGSTOP'), { code: 'EPERM' }); setInterval(() => {}, 100);\n");
  await git(fixture.directory, 'add', '.'); await git(fixture.directory, 'commit', '--quiet', '-m', 'Infinite build deadline fixture');
  const snapshot = await fixture.store.snapshot({ scope, repositoryId: 'repo', baseCommit: fixture.snapshot.candidate.baseCommit, candidateCommit: await git(fixture.directory, 'rev-parse', 'HEAD') });
  const script = join(root, 'host-supervisor.mts');
  const builderPath = fileURLToPath(new URL('../src/build.ts', import.meta.url));
  await writeFile(script, `import { createDockerNodeBuilder } from ${JSON.stringify(builderPath)}; await createDockerNodeBuilder(${JSON.stringify({ root: join(root, 'builds'), image: process.env['COFORM_DELIVERY_DOCKER_IMAGE'], timeoutMs: 120_000, executionDeadlineAt: new Date(Date.now() + 3_000).toISOString() })}).build(${JSON.stringify(snapshot)});`);
  const host = spawn(process.execPath, ['--import', createRequire(import.meta.url).resolve('tsx'), script], { stdio: 'ignore' });
  let container = '';
  try {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      container = (await execute('docker', ['ps', '-q', '--filter', `label=coform.build.candidate=${snapshot.candidate.id}`])).stdout.trim();
      if (container) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(container).not.toBe('');
    host.kill('SIGKILL');
    let state = '';
    for (let attempt = 0; attempt < 100; attempt += 1) {
      state = (await execute('docker', ['inspect', '--format', '{{.State.Status}}:{{.State.ExitCode}}', container])).stdout.trim();
      if (state.startsWith('exited:')) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(state).toBe('exited:124');
  } finally {
    host.kill('SIGKILL');
    if (container) await execute('docker', ['rm', '-f', container]);
  }
}, 30_000);
