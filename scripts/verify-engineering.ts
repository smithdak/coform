import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  ArtifactVersionSchema, BudgetProjectionSchema, EngineeringCommitSchema, EngineeringJobSchema, EngineeringPathPolicySchema,
  EngineeringPathSchema, RepositoryCandidateReceiptSchema, ScopeSchema, SharedDocumentSchema, WorkItemSchema,
  type ArtifactVersion, type BudgetProjection, type EngineeringJob, type RepositoryCandidateReceipt, type SharedDocument, type WorkItem,
} from '../packages/contracts/src/index.js';
import { atomicJson, DeliveryJobSchema, engineeringCandidateRef, manifest, manifestDigest, type DeliveryJob, type EnvironmentRegistration } from '../packages/delivery/src/index.js';
import { reviewSmokeCondition, selectSmokeCondition, verifySmokeConditionContext } from './business-acceptance-proof.js';

// Each mode reads only its PRIMARY synthetic fixture. Browser acceptance owns a separate repository.
const businessMode = process.argv.slice(2).includes('--business-acceptance');
assert.ok(process.argv.slice(2).every((arg) => arg === '--business-acceptance'), 'Unknown engineering verification option');
const fixtureRoot = businessMode ? 'data/business-acceptance' : 'data/engineering';
const artifactPrefix = businessMode ? 'business-acceptance' : 'engineering';
const fixture = z.object({
  description: z.string().startsWith('Synthetic '), scope: ScopeSchema, repositoryPath: z.string(),
  repositoryId: z.string(), repositoryRevision: z.number().int().positive(), environmentId: z.string(),
  runtimeId: z.string(), runtimeRevision: z.number().int().positive(), baseCommit: EngineeringCommitSchema,
  pathPolicy: EngineeringPathPolicySchema, requirementsContent: z.string(), expectedHeading: z.string(), expectedInteraction: z.string(),
  replacements: z.array(z.object({ path: EngineeringPathSchema, content: z.string() })).min(1),
  profile: z.object({ verifierActorId: z.string(), requiredText: z.array(z.string()).min(1), navigationPath: z.string().startsWith('/') }),
}).parse(JSON.parse(await readFile(join(fixtureRoot, 'fixture.json'), 'utf8')));
const installationRoot = await realpath(resolve(fixtureRoot));
assert.equal(await realpath(fixture.repositoryPath), resolve(fixture.repositoryPath), 'The fixture repository must be its canonical operator path');
assert.ok(fixture.repositoryPath.startsWith(`${installationRoot}/`), 'Only the installation-created primary engineering fixture is eligible');
const base = process.env['COFORM_API_URL'] ?? 'http://127.0.0.1:3001';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'This synthetic acceptance script requires the local API');
const origin = process.env['COFORM_TEST_ORIGIN'] ?? new URL(base).origin;
const hash = (body: string) => createHash('sha256').update(body).digest('hex');
const fixtureKey = hash(JSON.stringify([fixture.scope, fixture.repositoryId, fixture.repositoryRevision, fixture.baseCommit, fixture.runtimeId, fixture.runtimeRevision]));
const label = `${businessMode ? 'Business acceptance' : 'Engineering'} verification ${fixture.repositoryId} ${fixture.baseCommit.slice(0, 12)}`;
const objective = businessMode
  ? 'Verify the separate synthetic business condition through immutable execution context, the actual authorized file broker, private Git candidate, offline Docker build, protected checks, explicit development integration and staging, then independent browser observation and a separate synthetic customer acceptance decision. No model or native account invocation is requested.'
  : 'Verify the configured synthetic engineering fixture through the actual authorized file broker, private Git candidate, offline Docker build, protected HTTP verification, explicit human development integration, and separate private staging decision. No model or native account invocation and no customer acceptance are requested.';
const progressPath = `artifacts/${artifactPrefix}-verification-progress.json`;
const ProgressSchema = z.object({
  version: z.literal(1), fixtureKey: z.string(), label: z.string(), startedAt: z.string(), stage: z.string(), budgetBefore: BudgetProjectionSchema,
  workItemId: z.string().optional(), requirementsDocumentId: z.string().optional(), requirementsArtifactId: z.string().optional(),
  engineeringJobId: z.string().optional(), candidateReceiptId: z.string().optional(), buildJobId: z.string().optional(), integrationJobId: z.string().optional(), releaseJobId: z.string().optional(),
  requirementVersionId: z.string().optional(), conditionArtifactId: z.string().optional(), requirementAcceptanceId: z.string().optional(),
  protectedEvidenceDenied: z.boolean().optional(), businessEvidenceId: z.string().optional(), customerDecisionId: z.string().optional(),
  replayedCommands: z.array(z.string()),
});
type Progress = z.infer<typeof ProgressSchema>;
let progress: Progress | undefined;
try { progress = ProgressSchema.parse(JSON.parse(await readFile(progressPath, 'utf8'))); }
catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
if (progress) { assert.equal(progress.fixtureKey, fixtureKey, 'The saved progress belongs to another immutable fixture; do not reuse or reset its repository'); assert.equal(progress.label, label); }
// A completed smoke can be checked again after unrelated engagement work has
// consumed allowance. Retain its original effect proof and measure this replay
// against the current invocation, rather than charging that later work to it.
const completedProof = progress?.stage === 'passed' ? z.object({
  status: z.literal('passed'), workItemId: z.string(), engineeringJobId: z.string(), buildJobId: z.string(), integrationJobId: z.string(), releaseJobId: z.string(),
  budget: z.object({ id: z.string(), chargedRuntimeSeconds: z.literal(300), consumedAttempts: z.literal(2), reservations: z.array(z.object({ jobId: z.string(), reservationId: z.string(), attemptId: z.string(), deadlineAt: z.string() })).length(4) }),
}).parse(JSON.parse(await readFile(`artifacts/${artifactPrefix}-verification.json`, 'utf8'))) : undefined;
await mkdir('artifacts', { recursive: true });
async function save(changes: Partial<Progress>) {
  assert.ok(progress); progress = ProgressSchema.parse({ ...progress, ...changes, ...(completedProof ? { stage: 'passed' } : {}) }); await atomicJson(progressPath, progress);
}
const access = z.object({ tokens: z.object({ alex: z.string(), jordan: z.string().optional() }) }).parse(JSON.parse(await readFile('data/local-access.json', 'utf8')));
if (businessMode) assert.ok(access.tokens.jordan, 'The independent synthetic participant must be configured before verification');
const login = await fetch(`${base}/api/auth/session`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: access.tokens.alex }), signal: AbortSignal.timeout(15_000) });
assert.equal(login.status, 200, 'The synthetic human session must authenticate');
let cookie = login.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie);
async function request<T>(path: string, method = 'GET', body?: unknown, command?: string): Promise<T> {
  assert.ok(!completedProof || method === 'GET' || (method === 'POST' && /^\/api\/delivery\/jobs\/[^/]+\/preview$/.test(path)), 'A completed verification can only read retained records and open its preview. Restore missing history; do not originate replacement commands');
  const key = `engineering-smoke:${fixtureKey}:${command ?? hash(JSON.stringify([path, method, body ?? null]))}`;
  const response = await fetch(`${base}${path}`, { method, headers: { Cookie: cookie!, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000) });
  const result: unknown = await response.json();
  assert.ok(response.ok, `${path} returned ${response.status}: ${JSON.stringify(result).slice(0, 4_000)}`);
  return result as T;
}
const execute = promisify(execFile);
async function git(...args: string[]): Promise<string> {
  const result = await execute('git', ['--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', fixture.repositoryPath, ...args], {
    timeout: 15_000, maxBuffer: 6_000_000, encoding: 'buffer',
    env: { PATH: process.env['PATH'], LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(result.stdout);
}
type Workspace = { scope: z.infer<typeof ScopeSchema>; workItems: WorkItem[]; documents: SharedDocument[]; artifacts: ArtifactVersion[]; runs: Array<{ workItemId: string }>; decisions: Array<{ workItemId: string }> };
type DeliverySnapshot = { jobs: DeliveryJob[]; environments: EnvironmentRegistration[]; activeReleases: Array<{ environmentId: string; releaseId: string }> };
const workspace = () => request<Workspace>(`/api/engagements/${fixture.scope.engagementId}`);
const delivery = () => request<DeliverySnapshot>(`/api/engagements/${fixture.scope.engagementId}/delivery`);
const engineering = () => request<{ jobs: EngineeringJob[] }>(`/api/engagements/${fixture.scope.engagementId}/engineering`);
function unique<T>(values: T[], description: string): T | undefined { assert.ok(values.length <= 1, `Multiple ${description} records exist; this smoke will not guess or repeat an effect`); return values[0]; }
async function work(id: string): Promise<WorkItem> { const found = (await workspace()).workItems.find((entry) => entry.id === id); assert.ok(found, 'The current authorized work item is missing'); return WorkItemSchema.parse(found); }
async function waitEngineering(id: string): Promise<EngineeringJob> {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    const job = EngineeringJobSchema.parse((await request<{ job: EngineeringJob }>(`/api/engineering/jobs/${id}`)).job);
    if (job.status === 'verifying' && job.candidateOutcome === 'confirmed' && job.candidateReceiptId) return job;
    assert.ok(job.status !== 'cancelled' && !(job.status === 'blocked' && (!job.candidateOperationId || job.candidateOutcome === 'not-published')), `Engineering job ${id}: ${job.summary}`);
    await sleep(1_000);
  }
  throw new Error(`Engineering job ${id} did not finish; preserve this progress and resolve its worker or bounded observation`);
}
async function waitDelivery(id: string): Promise<DeliveryJob> {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const job = DeliveryJobSchema.parse((await request<{ job: DeliveryJob }>(`/api/delivery/jobs/${id}`)).job);
    if (job.status === 'succeeded') return job;
    assert.ok(!['blocked', 'uncertain', 'cancelled'].includes(job.status), `Delivery ${job.kind} ${id}: ${job.failureCode ?? job.status}: ${job.summary}; preserve the original operation for reconciliation`);
    await sleep(1_000);
  }
  throw new Error(`Delivery job ${id} did not finish; rerun this script after its existing supervisor operation resolves`);
}
async function replayJob(path: string, body: unknown, command: string): Promise<DeliveryJob> {
  const first = (await request<{ job: DeliveryJob }>(path, 'POST', body, command)).job;
  const replay = (await request<{ job: DeliveryJob }>(path, 'POST', body, command)).job;
  assert.equal(first.id, replay.id, `${command} replay must preserve its existing job`);
  await save({ replayedCommands: [...new Set([...progress!.replayedCommands, command])] }); return DeliveryJobSchema.parse(first);
}

const initial = await workspace(); assert.deepEqual(initial.scope, fixture.scope);
let workItem = unique(initial.workItems.filter((entry) => entry.title === label), 'primary engineering verification work');
if (completedProof) assert.equal(workItem?.id, completedProof.workItemId, 'Restore the original completed work and proof; a completed smoke cannot originate replacement work');
const replayBudgetBefore = completedProof ? BudgetProjectionSchema.parse(await request<BudgetProjection>(`/api/engagements/${fixture.scope.engagementId}/budget`)) : undefined;
if (replayBudgetBefore) assert.equal(replayBudgetBefore.budget.activeReservations, 0, 'Check a completed smoke after other engagement executions finish');
const resumingAccepted = businessMode && workItem?.customerAcceptance === 'accepted';
const assertPending = (work: WorkItem) => assert.equal(work.customerAcceptance, resumingAccepted ? 'accepted' : 'pending');
if (!progress) {
  assert.ok(!workItem, 'Existing smoke work has no saved budget baseline. Restore its progress record; do not create replacement work');
  assert.equal((await git('rev-parse', '--verify', 'refs/heads/main')).trim(), fixture.baseCommit, 'The primary base already advanced without this smoke progress; never reset or rerun it');
  const budgetBefore = BudgetProjectionSchema.parse(await request<BudgetProjection>(`/api/engagements/${fixture.scope.engagementId}/budget`));
  assert.equal(budgetBefore.budget.activeReservations, 0, 'Run this smoke serially after other engagement executions finish');
  progress = { version: 1, fixtureKey, label, startedAt: new Date().toISOString(), stage: 'requirements', budgetBefore, replayedCommands: [] };
  await atomicJson(progressPath, progress);
}
if (workItem) {
  assert.equal(workItem.executionKind, 'engineering'); assert.equal(workItem.objective, objective); assert.deepEqual(workItem.scope, fixture.scope);
  if (progress.workItemId) assert.equal(workItem.id, progress.workItemId);
}
let requirementsDocument = unique(initial.documents.filter((entry) => entry.title === `${label} requirements`), 'fixture requirements document');
if (!requirementsDocument) requirementsDocument = SharedDocumentSchema.parse((await request<{ document: SharedDocument }>(`/api/engagements/${fixture.scope.engagementId}/documents`, 'POST', { title: `${label} requirements`, content: fixture.requirementsContent }, 'requirements-document')).document);
else requirementsDocument = SharedDocumentSchema.parse((await request<{ document: SharedDocument }>(`/api/documents/${requirementsDocument.id}`)).document);
assert.equal(requirementsDocument.content, fixture.requirementsContent, 'The synthetic requirements changed; do not accept a replacement silently');
await save({ requirementsDocumentId: requirementsDocument.id });
let requirements: ArtifactVersion;
if (requirementsDocument.acceptedArtifactId) requirements = ArtifactVersionSchema.parse((await request<{ artifact: ArtifactVersion }>(`/api/artifacts/${requirementsDocument.acceptedArtifactId}`)).artifact);
else requirements = ArtifactVersionSchema.parse((await request<{ artifact: ArtifactVersion }>(`/api/documents/${requirementsDocument.id}/accept`, 'POST', { expectedRevision: requirementsDocument.revision }, 'accept-requirements')).artifact);
assert.equal(requirements.body, fixture.requirementsContent); assert.equal(requirements.digest, hash(fixture.requirementsContent));
if (progress.requirementsArtifactId) assert.equal(requirements.id, progress.requirementsArtifactId);
await save({ requirementsArtifactId: requirements.id });
if (!workItem) workItem = WorkItemSchema.parse((await request<{ workItem: WorkItem }>(`/api/engagements/${fixture.scope.engagementId}/work-items`, 'POST', { title: label, objective, assigneeId: 'agent-analyst', executionKind: 'engineering', inputArtifactIds: [requirements.id] }, 'create-work')).workItem);
assert.ok(workItem.inputArtifactIds?.includes(requirements.id)); assertPending(workItem);
const expectedBusiness = { heading: fixture.expectedHeading, interaction: fixture.expectedInteraction, navigation: fixture.profile.navigationPath };
const condition = businessMode ? await selectSmokeCondition(request, workItem, requirements, label, expectedBusiness) : undefined;
if (condition) {
  workItem = condition.workItem;
  await save({ requirementVersionId: condition.version.id, conditionArtifactId: condition.artifact.id, requirementAcceptanceId: condition.acceptance.id });
}
await save({ workItemId: workItem.id, stage: 'engineering' });

let engineeringJob = unique((await engineering()).jobs.filter((job) => job.workItemId === workItem!.id), 'engineering attempt');
if (!engineeringJob) {
  assert.equal((await git('rev-parse', '--verify', 'refs/heads/main')).trim(), fixture.baseCommit, 'Never admit engineering again after the registered base advanced');
  const body = { expectedRevision: (await work(workItem.id)).revision, repositoryId: fixture.repositoryId, repositoryRevision: fixture.repositoryRevision, baseCommit: fixture.baseCommit, pathPolicyVersion: fixture.pathPolicy.version, runtimeId: fixture.runtimeId, runtimeRevision: fixture.runtimeRevision, requirementsArtifactId: requirements.id };
  engineeringJob = (await request<{ job: EngineeringJob }>(`/api/work-items/${workItem.id}/engineering`, 'POST', body, 'engineering')).job;
  assert.equal((await request<{ job: EngineeringJob }>(`/api/work-items/${workItem.id}/engineering`, 'POST', body, 'engineering')).job.id, engineeringJob.id);
  await save({ replayedCommands: [...new Set([...progress.replayedCommands, 'engineering'])] });
}
await save({ engineeringJobId: engineeringJob.id });
console.log(JSON.stringify({ event: 'engineering.verification.source-requested', workItemId: workItem.id, jobId: engineeringJob.id }));
engineeringJob = await waitEngineering(engineeringJob.id);
const wrapper = (await request<{ candidate: { id: string; jobId: string; workItemId: string; record: RepositoryCandidateReceipt } }>(`/api/engineering/candidates/${engineeringJob.candidateReceiptId}`)).candidate;
const candidate = RepositoryCandidateReceiptSchema.parse(wrapper.record);
assert.equal(wrapper.jobId, engineeringJob.id); assert.equal(wrapper.workItemId, workItem.id); assert.equal(candidate.id, engineeringJob.candidateReceiptId);
assert.equal(candidate.mode, 'fixture'); assert.equal(candidate.baseCommit, fixture.baseCommit); assert.equal(candidate.repositoryId, fixture.repositoryId); assert.equal(candidate.repositoryRevision, fixture.repositoryRevision);
assert.equal(candidate.checkpointDigest, engineeringJob.checkpointDigest); assert.equal(candidate.createdBy.id, 'service-engineering');
assert.ok(candidate.contributors.some((actor) => actor.id === 'agent-analyst'));
assert.equal((await git('rev-parse', '--verify', engineeringCandidateRef(candidate))).trim(), candidate.candidateCommit);
assert.deepEqual((await git('rev-list', '--parents', '-n', '1', candidate.candidateCommit)).trim().split(' '), [candidate.candidateCommit, fixture.baseCommit]);
for (const replacement of fixture.replacements) assert.equal(await git('show', `${candidate.candidateCommit}:${replacement.path}`), replacement.content, `The actual candidate must contain the configured ${replacement.path} change`);
const tree = (await git('ls-tree', '-rz', '--full-tree', candidate.candidateCommit)).split('\0').filter(Boolean);
const sourceFiles: Array<{ path: string; body: string }> = [];
for (const entry of tree) {
  const matched = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/.exec(entry); assert.ok(matched, 'The actual candidate contains only regular source blobs');
  sourceFiles.push({ path: EngineeringPathSchema.parse(matched[3]), body: await git('cat-file', 'blob', matched[2]!) });
}
assert.equal(manifestDigest(manifest(sourceFiles)), candidate.sourceDigest);
const conditionContext = condition ? await verifySmokeConditionContext(request, engineeringJob, condition.binding, [condition.artifact, requirements]) : undefined;
await save({ candidateReceiptId: candidate.id, stage: 'build' });

let build = unique((await delivery()).jobs.filter((job) => job.workItemId === workItem!.id && job.kind === 'build'), 'candidate build');
if (!build) {
  assert.equal((await git('rev-parse', '--verify', 'refs/heads/main')).trim(), fixture.baseCommit, 'An already integrated candidate must resume its existing build record');
  build = await replayJob(`/api/work-items/${workItem.id}/delivery/build`, { expectedRevision: (await work(workItem.id)).revision, repositoryId: fixture.repositoryId, environmentId: fixture.environmentId, requirementsArtifactId: requirements.id, baseCommit: fixture.baseCommit, candidateCommit: candidate.candidateCommit, candidateReceiptId: candidate.id }, 'build');
}
await save({ buildJobId: build.id }); build = await waitDelivery(build.id);
assert.ok(build.candidate && build.output && build.verification && build.artifactVersionId && build.evidenceIds?.length && build.resultWorkRevision);
assert.equal(build.engineeringCandidate?.id, candidate.id); assert.equal(build.candidate.sourceDigest, candidate.sourceDigest); assert.equal(build.candidate.candidateCommit, candidate.candidateCommit);
assert.equal(build.verification.verifier.id, fixture.profile.verifierActorId); assert.equal(build.verification.verifier.kind, 'service'); assert.notEqual(build.verification.verifier.id, candidate.createdBy.id);
assert.equal(build.verification.artifactDigest, build.output.record.artifactDigest); assert.equal(manifestDigest(manifest(build.output.files)), build.output.record.artifactDigest);
assert.ok(build.requirementVersions.every((version) => build!.verification!.checks.some((check) => check.requirementVersion === version && check.result === 'passed')));
const index = build.output.files.find((file) => file.path === 'index.html')?.body; assert.ok(index);
for (const text of fixture.profile.requiredText) assert.ok(index.includes(text));
assert.ok(index.includes(`href="${fixture.profile.navigationPath}"`)); assert.ok(index.includes('id="check"') && index.includes('id="result"') && index.includes('src="/client.js"'));
const clientScript = build.output.files.find((file) => file.path === 'client.js')?.body; assert.ok(clientScript?.includes("addEventListener('click'") && clientScript.includes(fixture.expectedInteraction), 'The served fixture must retain its declared interaction wiring');
assertPending(await work(workItem.id));
if (condition) {
  assert.deepEqual(build.businessBinding, condition.binding);
  const current = await work(workItem.id);
  assert.deepEqual(current.businessBinding, condition.binding);
  assert.equal(current.planRevision, condition.binding.planRevision); assert.equal(current.policyVersion, condition.binding.policyVersion);
  assert.deepEqual(current.acceptanceRequirementVersions, [condition.version.id]);
  assert.ok(!build.requirementVersions.includes(condition.version.id));
  if (!resumingAccepted) {
    const denied = await fetch(`${base}/api/work-items/${workItem.id}/decisions`, { method: 'POST', headers: { Cookie: cookie!, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': `business-smoke:${fixtureKey}:protected-only-denial` },
      body: JSON.stringify({ expectedRevision: current.revision, artifactVersionId: build.artifactVersionId, evidenceIds: build.evidenceIds, outcome: 'accepted', reason: 'Synthetic negative check: protected service evidence must not establish business acceptance.' }), signal: AbortSignal.timeout(15_000) });
    assert.equal(denied.status, 409); assert.equal((await work(workItem.id)).customerAcceptance, 'pending');
    await save({ protectedEvidenceDenied: true });
  }
  assert.equal(progress.protectedEvidenceDenied, true, 'A completed resume must retain the original protected-only denial observation');
}
await save({ stage: 'development-integration' });

let integration = unique((await delivery()).jobs.filter((job) => job.workItemId === workItem!.id && job.kind === 'integrate' && job.sourceBuildJobId === build!.id), 'development integration');
if (!integration) integration = await replayJob(`/api/delivery/jobs/${build.id}/authorize-integration`, { expectedWorkRevision: (await work(workItem.id)).revision, reason: 'Synthetic local verification: explicitly authorize only this independently verified candidate to advance the registered development branch from its exact base. Staging promotion and customer acceptance remain separate decisions.' }, 'integration');
await save({ integrationJobId: integration.id }); integration = await waitDelivery(integration.id);
assert.ok(integration.integrationReceipt && integration.integrationAuthorization);
assert.equal(integration.integrationReceipt.operationId, integration.operationId); assert.equal(integration.integrationReceipt.authorizationId, integration.integrationAuthorization.id);
assert.equal(integration.integrationReceipt.candidateReceiptId, candidate.id); assert.equal(integration.integrationReceipt.baseCommit, fixture.baseCommit); assert.equal(integration.integrationReceipt.candidateCommit, candidate.candidateCommit);
assert.equal(integration.integrationReceipt.artifactDigest, build.output.record.artifactDigest);
if (condition) assert.deepEqual(integration.integrationAuthorization.businessBinding, condition.binding);
assert.equal((await git('rev-parse', '--verify', 'refs/heads/main')).trim(), candidate.candidateCommit, 'The actual registered development branch must equal the confirmed integrated candidate');
for (const replacement of fixture.replacements) assert.equal(await readFile(join(fixture.repositoryPath, replacement.path), 'utf8'), await git('show', `${fixture.baseCommit}:${replacement.path}`), 'Trusted Git integration must preserve the operator working tree');
build = DeliveryJobSchema.parse((await request<{ job: DeliveryJob }>(`/api/delivery/jobs/${build.id}`)).job);
assert.equal(build.integrationReceipt?.id, integration.integrationReceipt.id);
assertPending(await work(workItem.id));
await save({ stage: 'staging' });

const beforeRelease = await delivery(); const environment = beforeRelease.environments.find((entry) => entry.id === fixture.environmentId); assert.ok(environment);
let release = unique(beforeRelease.jobs.filter((job) => job.workItemId === workItem!.id && job.kind === 'release' && job.sourceBuildJobId === build!.id), 'staging release');
if (!release) {
  const previous = beforeRelease.activeReleases.find((entry) => entry.environmentId === fixture.environmentId)?.releaseId ?? null;
  assert.equal(previous, null, 'The primary synthetic staging target already contains another release; do not overwrite it');
  release = await replayJob(`/api/delivery/jobs/${build.id}/authorize-release`, { expectedWorkRevision: (await work(workItem.id)).revision, environmentId: environment.id, expectedEnvironmentRevision: environment.revision, expectedPreviousReleaseId: previous, reason: 'Synthetic local verification: separately authorize only the exact integrated candidate and protected verified artifact into the installation-created primary engineering staging target. This does not accept customer delivery or publish externally.' }, 'release');
}
await save({ releaseJobId: release.id }); release = await waitDelivery(release.id);
assert.ok(release.receipt && release.authorization && build.output && build.verification);
assert.equal(release.receipt.operationId, release.operationId); assert.equal(release.receipt.authorizationId, release.authorization.id); assert.equal(release.receipt.previousReleaseId, null);
assert.equal(release.receipt.artifactDigest, build.output.record.artifactDigest); assert.notEqual(release.authorization.id, integration.integrationAuthorization.id);
if (condition) assert.deepEqual(release.authorization.businessBinding, condition.binding);
assert.equal((await delivery()).activeReleases.find((entry) => entry.environmentId === fixture.environmentId)?.releaseId, release.receipt.operationId);
await save({ stage: 'preview-and-accounting' });

const preview = await request<{ url: string; expiresAt: string }>(`/api/delivery/jobs/${release.id}/preview`, 'POST', {}, `preview:${Date.now()}`);
const previewUrl = new URL(preview.url); const previewOrigin = previewUrl.origin;
assert.equal(previewUrl.hostname, '127.0.0.2'); assert.notEqual(previewUrl.hostname, new URL(base).hostname);
assert.equal((await fetch(previewOrigin, { signal: AbortSignal.timeout(15_000) })).status, 403);
const opened = await fetch(preview.url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) }); assert.equal(opened.status, 303);
const previewCookie = opened.headers.get('set-cookie')?.split(';')[0]; assert.ok(previewCookie); assert.ok(opened.headers.get('set-cookie')?.includes('HttpOnly'));
for (const file of build.output.files) {
  const response: Response = await fetch(`${previewOrigin}/${file.path}`, { headers: { Cookie: previewCookie }, signal: AbortSignal.timeout(15_000) });
  assert.equal(response.status, 200, `Confirmed preview asset ${file.path} must be available`); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(hash(await response.text()), hash(file.body), `Preview ${file.path} differs from its protected verified bytes`);
}
const navigation = await fetch(`${previewOrigin}${fixture.profile.navigationPath}`, { headers: { Cookie: previewCookie }, signal: AbortSignal.timeout(15_000) });
assert.equal(navigation.status, 200); assert.ok((await navigation.text()).includes('Back to campaign'));
let conditionReview: Awaited<ReturnType<typeof reviewSmokeCondition>> | undefined;
if (condition) {
  assertPending(await work(workItem.id));
  const reviewer = await fetch(`${base}/api/auth/session`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: access.tokens.jordan }), signal: AbortSignal.timeout(15_000) });
  assert.equal(reviewer.status, 200); const ownerCookie = cookie; cookie = reviewer.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie);
  try {
    const reviewPreview = await request<{ url: string }>(`/api/delivery/jobs/${release.id}/preview`, 'POST', {}, `review-preview:${Date.now()}`);
    conditionReview = await reviewSmokeCondition({ request, work: await work(workItem.id), release, ref: condition.ref, previewUrl: reviewPreview.url,
      expected: expectedBusiness, screenshotPath: 'artifacts/business-acceptance-preview.png' });
    await save({ businessEvidenceId: conditionReview.businessEvidence.id, customerDecisionId: conditionReview.customerDecisionId });
  } finally { cookie = ownerCookie; }
}
const finalWorkspace = await workspace(); const finalWork = finalWorkspace.workItems.find((entry) => entry.id === workItem.id); assert.ok(finalWork);
assert.equal(finalWork.status, businessMode ? 'completed' : 'verifying'); assert.equal(finalWork.customerAcceptance, businessMode ? 'accepted' : 'pending');
assert.equal(finalWorkspace.runs.filter((run) => run.workItemId === workItem.id).length, 0, 'Engineering fixture execution must not invoke a model run');
assert.equal(finalWorkspace.decisions.filter((decision) => decision.workItemId === workItem.id).length, businessMode ? 1 : 0, 'Only the separate business review may produce this synthetic customer acceptance decision');
const finalDelivery = (await delivery()).jobs.filter((job) => job.workItemId === workItem!.id);
for (const kind of ['build', 'integrate', 'release']) assert.equal(finalDelivery.filter((job) => job.kind === kind).length, 1);
assert.equal((await engineering()).jobs.filter((job) => job.workItemId === workItem!.id).length, 1);
const budgetAfter = BudgetProjectionSchema.parse(await request<BudgetProjection>(`/api/engagements/${fixture.scope.engagementId}/budget`));
assert.equal(budgetAfter.budget.id, progress.budgetBefore.budget.id);
const allowanceBefore = replayBudgetBefore ?? progress.budgetBefore;
assert.equal(budgetAfter.budget.id, allowanceBefore.budget.id);
assert.equal(budgetAfter.budget.consumedRuntimeSeconds - allowanceBefore.budget.consumedRuntimeSeconds, completedProof ? 0 : 300, completedProof ? 'A completed smoke replay must consume no additional runtime allowance' : 'Charge exactly 120 engineering +120 build +30 integration +30 staging seconds; run other engagement smoke/browser executions separately');
assert.equal(budgetAfter.budget.consumedGenerations - allowanceBefore.budget.consumedGenerations, completedProof ? 0 : 2);
assert.equal(budgetAfter.budget.activeReservations, allowanceBefore.budget.activeReservations);
assert.equal(budgetAfter.unknownMoneyReservations, allowanceBefore.unknownMoneyReservations);
assert.equal(budgetAfter.budget.observedMinor, allowanceBefore.budget.observedMinor, 'This local-only fixture must not invent a provider charge');
const reservations = [engineeringJob, build, integration, release].map((job) => { assert.ok(job.budgetReservationId && job.executionDeadlineAt && job.attemptId); return { jobId: job.id, reservationId: job.budgetReservationId, attemptId: job.attemptId, deadlineAt: job.executionDeadlineAt }; });
assert.equal(new Set(reservations.map((entry) => entry.reservationId)).size, 4);
if (completedProof) {
  assert.deepEqual([engineeringJob.id, build.id, integration.id, release.id], [completedProof.engineeringJobId, completedProof.buildJobId, completedProof.integrationJobId, completedProof.releaseJobId]);
  assert.equal(budgetAfter.budget.id, completedProof.budget.id);
  assert.deepEqual(reservations, completedProof.budget.reservations, 'Completed verification retains the original four reservation and attempt identities');
}
await save({ stage: 'passed' });
const evidence = {
  verifiedAt: new Date().toISOString(), startedAt: progress.startedAt, status: 'passed', syntheticFixture: true, mode: 'fixture', nativeAccountInvocation: false, modelRuns: 0, externalDeployment: false,
  workItemId: workItem.id, requirementsArtifactId: requirements.id, requirementsDigest: requirements.digest,
  engineeringJobId: engineeringJob.id, checkpointId: candidate.checkpointId, checkpointDigest: candidate.checkpointDigest, candidateReceiptId: candidate.id,
  repositoryId: fixture.repositoryId, repositoryRevision: fixture.repositoryRevision, baseCommit: fixture.baseCommit, candidateCommit: candidate.candidateCommit, sourceDigest: candidate.sourceDigest,
  buildJobId: build.id, artifactDigest: build.output.record.artifactDigest, verificationId: build.verification.id, verificationProfileDigest: build.verification.profileDigest, evidenceIds: build.evidenceIds,
  integrationJobId: integration.id, integrationAuthorizationId: integration.integrationAuthorization.id, integrationReceiptId: integration.integrationReceipt.id,
  releaseJobId: release.id, releaseAuthorizationId: release.authorization.id, releaseOperationId: release.receipt.operationId, previewOrigin,
  customerAcceptance: finalWork.customerAcceptance, workStatus: finalWork.status,
  ...(condition ? { businessAcceptance: { binding: condition.binding, conditionVersionId: condition.version.id, conditionArtifactId: condition.artifact.id,
    conditionAcceptanceId: condition.acceptance.id, context: conditionContext, protectedEvidenceDenied: progress.protectedEvidenceDenied,
    businessEvidenceId: conditionReview!.businessEvidence.id, customerDecisionId: conditionReview!.customerDecisionId, browser: conditionReview!.browser,
    pendingAfterStaging: true, syntheticHumanReview: true } } : {}),
  budget: { id: budgetAfter.budget.id, chargedRuntimeSeconds: 300, consumedAttempts: 2, reservations, activeReservations: budgetAfter.budget.activeReservations, providerMoney: 'not-applicable; infrastructure cost unmeasured', unknownMoneyReservations: budgetAfter.unknownMoneyReservations },
  replayedCommands: progress.replayedCommands,
  checks: ['Accepted synthetic requirements and explicit engineering work admission', 'Actual current-authority filesystem broker checkpoint', 'Actual attributed Git candidate with exact immutable source bytes', 'Operator working tree preserved', 'Actual offline Docker build and protected independent HTTP checks', 'Explicit human development integration and actual registered-ref receipt', 'Separate human staging authorization and durable release receipt', 'Every served asset matches its immutable verified digest',
    ...(businessMode ? ['Exact accepted condition and original source bodies in actual execution context', 'Business selection, plan and policy preserved through build and both human authorizations', 'Protected-only customer acceptance denied', 'Actual browser interaction and navigation observed with no page errors', 'Customer acceptance pending after staging, then explicit independent condition evidence and separate customer decision'] : ['Navigation and interaction wiring structurally verified; browser behavior is a separate check', 'Work remains verifying with customer acceptance pending']),
    'One engineering attempt and one build attempt; four fixed execution reservations settled', 'Safe partial-success resume without resetting or republishing the registered base'],
};
await atomicJson(`artifacts/${artifactPrefix}-verification.json`, evidence);
console.log(JSON.stringify(evidence, null, 2));
