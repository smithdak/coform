import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, cp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Scope } from '@coform/contracts';
import { createProtectedBrowserVerifier } from '../src/browser-verification.js';
import { ProtectedBrowserProfileSchema, BrowserStepSchema, browserProfileDigest, browserRequirementVersions, supportedBrowserImage } from '../src/browser-profile.js';
import { issueTrackerProfile } from '../src/issue-tracker-profile.js';
import { createDockerNodeBuilder } from '../src/build.js';
import { createLocalRepositoryStore } from '../src/repository.js';
import { digest, manifest, manifestDigest } from '../src/shared.js';
import type { BuildOutput, Candidate } from '../src/contracts.js';

const execute = promisify(execFile);
const scope: Scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const profile = issueTrackerProfile('independent-browser-verifier');
const example = fileURLToPath(new URL('../../../examples/issue-tracker/', import.meta.url));
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'coform-browser-verifier-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
async function records(change?: (files: { path: string; body: string }[]) => void): Promise<{ candidate: Candidate; output: BuildOutput }> {
  const files = await Promise.all(['index.html', 'client.js', 'site.css'].map(async path => ({ path, body: await readFile(join(example, 'src', path), 'utf8') })));
  change?.(files); const entries = manifest(files);
  const candidate: Candidate = { id: 'candidate', scope, repositoryId: 'repository', baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40), files: entries, sourceDigest: manifestDigest(entries), snapshotRef: 'isolated-snapshot' };
  return { candidate, output: { record: { id: 'build', scope, candidateId: candidate.id, sourceDigest: candidate.sourceDigest, profileVersion: 'offline-node-build@1', imageDigest: 'c'.repeat(64), artifactDigest: manifestDigest(entries), files: entries, exitCode: 0, logDigest: digest('synthetic-build-record') }, files, log: 'synthetic-build-record' } };
}
test('binds scenarios, dependency/image versions, viewports, and assertion order into the immutable profile', () => {
  const changed = structuredClone(profile); changed.scenarios[0]!.steps.reverse();
  expect(() => browserProfileDigest(changed)).toThrow('start by navigating');
  const viewport = structuredClone(profile); viewport.scenarios[0]!.viewport.width = 1200;
  expect(browserProfileDigest(viewport)).not.toBe(browserProfileDigest(profile));
  const body = structuredClone(profile); body.scenarios[0]!.steps[1] = { action: 'fill', target: { role: 'textbox', name: 'Issue title' }, value: 'Different accepted behavior' };
  expect(browserProfileDigest(body)).not.toBe(browserProfileDigest(profile));
  expect(ProtectedBrowserProfileSchema.safeParse({ ...profile, browserImage: 'mcr.microsoft.com/playwright:latest' }).success).toBe(false);
  expect(ProtectedBrowserProfileSchema.safeParse({ ...profile, playwrightVersion: '1.1.0' }).success).toBe(false);
  expect(ProtectedBrowserProfileSchema.safeParse({ ...profile, scenarios: [profile.scenarios[0]] }).success).toBe(false);
  expect(browserRequirementVersions(profile)).toEqual(['issue-lifecycle@1', 'issue-mobile-search@1', 'issue-keyboard@1', 'contained-browser-requests@1', 'browser-runtime-errors@1']);
});
test.each([{ action: 'shell', command: 'anything' }, { action: 'navigate', path: 'https://example.com' }, { action: 'navigate', path: '/../coform/input.json' }, { action: 'evaluate', script: 'arbitrary' }, { action: 'click', target: { role: 'button', name: 'Go', selector: '*' } }])('does not permit arbitrary execution or navigation in protected scenario input', value => {
  expect(BrowserStepSchema.safeParse(value).success).toBe(false);
});
test('refuses changed artifact bytes, cross-scope source, pre-cancellation and expired fixed deadline before browser dispatch', async () => {
  const { candidate, output } = await records(); const verifier = createProtectedBrowserVerifier(profile, { root });
  await expect(verifier.verify(candidate, { ...output, files: [{ ...output.files[0]!, body: 'changed' }] })).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
  await expect(verifier.verify({ ...candidate, scope: { ...scope, clientId: 'other' } }, output)).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' });
  const abort = new AbortController(); abort.abort(new Error('Revoked'));
  await expect(verifier.verify(candidate, output, abort.signal)).rejects.toThrow('Revoked');
  await expect(createProtectedBrowserVerifier(profile, { root, executionDeadlineAt: new Date(Date.now() - 1000).toISOString() }).verify(candidate, output)).rejects.toMatchObject({ code: 'EXECUTION_DEADLINE' });
});

const browserTest = test.skipIf(process.env['COFORM_TEST_BROWSER'] !== '1');
browserTest('builds the actual committed issue tracker then independently exercises desktop, mobile, keyboard, persistence and accessibility in offline Docker', async () => {
  const repository = join(root, 'repository'); await cp(example, repository, { recursive: true });
  const git = async (...args: string[]) => (await execute('git', ['-C', repository, ...args], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout.trim();
  await git('init', '-q', '-b', 'main'); await git('config', 'user.name', 'Independent verification test'); await git('config', 'user.email', 'test@invalid.local'); await git('add', '.'); await git('commit', '-qm', 'Representative issue tracker');
  const baseCommit = await git('rev-parse', 'HEAD');
  await writeFile(join(repository, 'src', 'client.js'), `${await readFile(join(repository, 'src', 'client.js'), 'utf8')}\n// Candidate revision under independent test.\n`);
  await git('add', '.'); await git('commit', '-qm', 'Candidate revision'); const candidateCommit = await git('rev-parse', 'HEAD');
  const snapshot = await createLocalRepositoryStore(join(root, 'snapshots'), [{ id: 'repo', scope, rootPath: repository, ref: 'refs/heads/main' }]).snapshot({ scope, repositoryId: 'repo', baseCommit, candidateCommit });
  const imageRef = process.env['COFORM_DELIVERY_DOCKER_IMAGE'] ?? 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e';
  expect(imageRef).toMatch(/@sha256:[a-f0-9]{64}$/);
  const image = (await execute('docker', ['image', 'inspect', '--format', '{{.Id}}', imageRef])).stdout.trim();
  const output = await createDockerNodeBuilder({ root, image }).build(snapshot);
  const result = await createProtectedBrowserVerifier(profile, { root, executionDeadlineAt: new Date(Date.now() + 90_000).toISOString() }).verify(snapshot.candidate, output);
  expect(result).toMatchObject({ profileVersion: profile.version, profileDigest: browserProfileDigest(profile), artifactDigest: output.record.artifactDigest });
  expect(result.checks.map(check => check.requirementVersion)).toEqual(browserRequirementVersions(profile));
  expect(result.protectedLog).toContain('axe-core: 4.14.0'); expect(result.logDigest).toBe(digest(result.protectedLog!));
  const report = process.env['COFORM_BROWSER_VERIFICATION_REPORT'];
  if (report) {
    await mkdir(dirname(report), { recursive: true });
    await writeFile(report, `${JSON.stringify({ format: 'coform-browser-application-evidence@1', verifiedAt: new Date().toISOString(), status: 'passed', scope: 'representative-build-and-browser-scenarios-only', source: 'Temporary committed issue-tracker example', providerExecution: false, externalDeployment: false, humanAcceptance: false, buildImage: imageRef, candidate: snapshot.candidate, build: output.record, profile, verification: result }, null, 2)}\n`);
  }
}, 120_000);
browserTest.each(['broken-script', 'lost-persistence', 'external-request', 'native-form-submit', 'inaccessible-control'] as const)('rejects a %s artifact that still contains the static heading and HTML', async kind => {
  const { candidate, output } = await records(files => {
    const script = files.find(file => file.path === 'client.js')!; const page = files.find(file => file.path === 'index.html')!;
    if (kind === 'broken-script') script.body = 'throw new Error("No application behavior");';
    if (kind === 'lost-persistence') script.body = script.body.replace('localStorage.setItem(storageKey, JSON.stringify(issues))', 'void 0');
    if (kind === 'external-request') script.body += '\nfetch("https://unapproved.example/collect").catch(() => {});';
    if (kind === 'native-form-submit') script.body += '\nelements["new-issue"].addEventListener("submit", () => HTMLFormElement.prototype.submit.call(elements["new-issue"]));';
    if (kind === 'inaccessible-control') page.body = page.body.replace('</main>', '<button></button></main>');
  });
  const expected = { 'broken-script': /No application behavior/, 'lost-persistence': /Complete Fix team sign-in|Expected checked state/, 'external-request': /Content Security Policy|network destination|violates/, 'native-form-submit': /form-action|violates/, 'inaccessible-control': /Automated accessibility violations:.*button-name/ }[kind];
  await expect(createProtectedBrowserVerifier(profile, { root }).verify(candidate, output)).rejects.toThrow(expected);
  expect(output.files.find(file => file.path === 'index.html')!.body).toContain('<h1>Team issues</h1>');
}, 90_000);
browserTest('the production image is selected by an observed immutable manifest, with no runtime image pull', async () => {
  expect((await execute('docker', ['image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', supportedBrowserImage])).stdout.trim()).toBe('linux/amd64');
});

browserTest('cancels an in-flight browser supervisor and removes its container before returning', async () => {
  const containers = async () => (await execute('docker', ['ps', '-a', '--filter', 'name=coform-browser-', '--format', '{{.Names}}'])).stdout.trim().split('\n').filter(Boolean);
  const before = new Set(await containers());
  const { candidate, output } = await records(files => { files.find(file => file.path === 'client.js')!.body = 'while (true) {}'; });
  const controller = new AbortController();
  const verification = createProtectedBrowserVerifier(profile, { root }).verify(candidate, output, controller.signal);
  const result = expect(verification).rejects.toMatchObject({ name: 'AbortError' });
  try {
    const until = Date.now() + 10_000;
    while (!(await containers()).some(name => !before.has(name)) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
    expect((await containers()).some(name => !before.has(name))).toBe(true);
  } finally { controller.abort(new Error('Explicit supervisor cancellation')); }
  await result;
  expect((await containers()).filter(name => !before.has(name))).toEqual([]);
}, 30_000);
