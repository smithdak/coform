import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ArtifactVersion, Budget, BudgetReservation, Channel, DocumentRun, Evidence, ParticipationJob, SubscriptionConsent, SubscriptionConnectionRef, WorkItem } from '../../packages/contracts/src/index.js';
import { listEntities, type Database } from '../../packages/persistence/src/index.js';
import { selectAcceptedRequirement } from '../../apps/api/tests/fixtures/requirements.js';
import { prepareSubscriptionWorker } from '../subscription-setup/prepare.js';
import { validateRecoveryInspection, writeComposeInventory } from '../recovery/inventory.js';
import type { ComposeInventorySelection } from '../recovery/inventory-profile.js';
import type { RecoveryConfiguration } from '../recovery/archive.js';
import { syntheticSubscriptionAuth } from './subscription-fixture-auth.js';
import type { bootstrapDocumentInstallationTeam } from './document-provider-installation-identity.js';

const model = 'synthetic-installation-model';
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
type Team = Awaited<ReturnType<typeof bootstrapDocumentInstallationTeam>>;
export type SubscriptionRecoveryFixtureSource = {
  credentialDirectory: string; connection: SubscriptionConnectionRef; preparedDirectory: string;
  selection: ComposeInventorySelection; configuration: RecoveryConfiguration;
  interrupted: { job: ParticipationJob; reservation: BudgetReservation };
};
export type SubscriptionSettledFixtureSource = Omit<SubscriptionRecoveryFixtureSource, 'interrupted'>;
type Input = { base: string; origin: string; team: Team; signal: AbortSignal; deadline: number; progress: (phase: string) => void;
  selection: ComposeInventorySelection; database: Database; docker: (args: string[]) => Promise<string>;
  installOverlay: (path: string, start?: boolean) => Promise<Record<string, string>>; startWorkflow: () => Promise<void>; stopWriters: () => Promise<void>;
  beforeCleanInventory?: (selection: ComposeInventorySelection, source: { credentialDirectory: string; connection: SubscriptionConnectionRef; preparedDirectory: string }) => Promise<ComposeInventorySelection>;
  settled?: { capture: (source: SubscriptionSettledFixtureSource) => Promise<Record<string, unknown>> };
  recovery?: { capture: (source: SubscriptionRecoveryFixtureSource) => Promise<Record<string, unknown>> } };

/** Public authenticated commands exercise actual installed services. Fixture
 * identity and provider transport are explicit and confer no real acceptance. */
export async function subscriptionInstallationWorkflow(input: Input) {
  const { base, team, origin, signal } = input;
  const endpoint = `/api/engagements/${team.scope.engagementId}`;
  const request = (path: string, method = 'GET', body?: unknown) => fetch(origin + path, { method, headers: { Cookie: team.cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  async function json<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await request(path, method, body); assert.ok(response.ok, `Installed command ${method} ${path} returned ${response.status}`);
    const bytes = await response.text(); assert.ok(Buffer.byteLength(bytes) <= 4_000_000); return JSON.parse(bytes) as T;
  }
  async function waitFor<T>(label: string, action: () => Promise<T | undefined>, timeout = 45_000): Promise<T> {
    const until = Math.min(input.deadline, Date.now() + timeout);
    while (Date.now() < until) { signal.throwIfAborted(); const value = await action(); if (value !== undefined) return value; await new Promise(done => setTimeout(done, 100)); }
    throw new Error(`Installed subscription ${label} timed out`);
  }
  const snapshot = () => json<{ workItems: WorkItem[]; artifacts: ArtifactVersion[]; runs: DocumentRun[]; evidence: Evidence[] }>(endpoint);
  const channels = await listEntities<Channel>(input.database, 'channel', team.scope.engagementId); assert.ok(channels.length > 0);
  const room = channels[0]!;
  input.progress('prepare-synthetic-owner-subscription');
  const authDirectory = join(base, 'subscription-credentials'), prepared = join(base, 'subscription-prepared');
  const synthetic = syntheticSubscriptionAuth(authDirectory, { ownerId: team.owner.id, connectionId: 'installed-synthetic-plan' });
  const ready = await synthetic.connect();
  const selectionFile = join(base, 'subscription-selection.json');
  await writeFile(selectionFile, JSON.stringify({ version: 1, ownerId: team.owner.id, scope: team.scope, agentIds: [team.agent.id] }), { mode: 0o600 });
  await prepareSubscriptionWorker({ auth: synthetic.auth, directory: authDirectory, connectionId: ready.connection.id, selectionFile, model, purposes: ['document', 'participation'], output: prepared }, async () => [{ id: model, label: 'Synthetic installation model' }]);
  const fixture = join(base, 'synthetic-runner-adapter'); await mkdir(fixture, { mode: 0o700 });
  const preload = await readFile(input.recovery ? 'scripts/verification/subscription-installation-recovery-preload.ts' : 'scripts/verification/subscription-installation-preload.ts');
  await writeFile(join(fixture, 'subscription-installation-preload.ts'), preload, { mode: 0o600 });
  if (input.recovery) await writeFile(join(fixture, 'profile.json'), JSON.stringify({ version: 1, phase: 'source', apiOrigin: 'http://api:3001', maximumResponses: 4 }), { mode: 0o600 });
  const ordinary = JSON.parse(await readFile(join(prepared, 'compose.subscription.json'), 'utf8')) as { services: { runner: { env_file: string[]; volumes: unknown[]; environment?: Record<string, string> } } };
  const injected = structuredClone(ordinary);
  injected.services.runner.environment = { NODE_OPTIONS: '--import tsx --import /coform-subscription-fixture/subscription-installation-preload.ts' };
  injected.services.runner.volumes.push({ type: 'bind', source: fixture, target: '/coform-subscription-fixture', read_only: true, bind: { create_host_path: false } });
  const injectedFile = join(base, 'subscription-fixture.compose.json'); await writeFile(injectedFile, JSON.stringify(injected), { mode: 0o600 });
  input.progress('install-declared-injected-runner');
  const executionIds = await input.installOverlay(injectedFile);
  const [runner] = JSON.parse(await input.docker(['inspect', executionIds.runner!])) as { Id: string; Config: { User: string; Env: string[] }; Mounts: { Type: string; Source: string; Destination: string; RW: boolean }[] }[];
  assert.equal(runner!.Id, executionIds.runner); assert.equal(runner!.Config.User, 'node');
  assert.ok(runner!.Config.Env.includes(`NODE_OPTIONS=${injected.services.runner.environment.NODE_OPTIONS}`));
  const mounted = runner!.Mounts.filter(value => value.Destination === '/coform-subscription-fixture');
  assert.equal(mounted.length, 1); assert.equal(mounted[0]!.Source, fixture); assert.equal(mounted[0]!.Type, 'bind'); assert.equal(mounted[0]!.RW, false);
  for (const role of ['api', 'realtime', 'workflow-worker']) {
    const [other] = JSON.parse(await input.docker(['inspect', executionIds[role]!])) as { Config: { Env: string[] }; Mounts: { Source: string }[] }[];
    assert.ok(!other!.Config.Env.some(value => value.startsWith('COFORM_SUBSCRIPTION_DATA_DIR=') || value.startsWith('NODE_OPTIONS=')));
    assert.ok(!other!.Mounts.some(value => value.Source === authDirectory || value.Source === fixture));
  }
  await waitFor('runner readiness', () => input.docker(['exec', '--env', 'NODE_OPTIONS=', executionIds.runner!, 'node', '-e', "fetch('http://127.0.0.1:3003/ready').then(r=>console.log(r.status))"]).then(value => value.trim() === '200' ? true : undefined).catch(() => undefined));
  const imported = await json<{ connection: unknown }>(endpoint + '/subscription-connections', 'POST', { connection: ready.connection, expectedRevision: 0, label: 'Synthetic installed owner plan', models: [{ id: model, label: 'Synthetic installation model' }] });
  assert.ok(imported.connection);
  const consents: SubscriptionConsent[] = [];
  for (const purpose of ['document', 'participation'] as const) consents.push((await json<{ consent: SubscriptionConsent }>(endpoint + '/subscription-consents', 'POST', { connection: ready.connection, agentId: team.agent.id, purpose, model, limits: { runtimeSeconds: 60, attempts: 3, concurrency: 1 }, expiresAt: new Date(Date.now() + 3600_000).toISOString(), enabled: true, expectedRevision: 0 })).consent);
  const injectedSelection = { ...input.selection, directory: join(base, 'rejected-fixture-inventory'), containers: { ...input.selection.containers, runner: executionIds.runner! } };
  await assert.rejects(writeComposeInventory(injectedSelection, 'generate'), /unsupported installation setting/, 'The test-only preload must be rejected at the supported environment boundary');
  input.progress('shared-subscription-participation');
  await json(`/api/channels/${room.id}/participation/${team.agent.id}`, 'PUT', { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: false });
  await json(`/api/channels/${room.id}/messages`, 'POST', { body: 'Give a short synthetic readiness explanation.', mentions: [team.agent.id] });
  const reply = await waitFor('shared reply', async () => (await listEntities<ParticipationJob>(input.database, 'participation-job', team.scope.engagementId)).find(job => job.status === 'replied'));
  assert.equal(reply.subscription?.connection.digest, ready.connection.digest);
  input.progress('temporal-subscription-document-delivery');
  await input.startWorkflow();
  async function readyWork(title: string) {
    const created = (await json<{ workItem: WorkItem }>(endpoint + '/work-items', 'POST', { title, objective: `${title}. Produce the exact phrase Ready for independent review.`, assigneeId: team.agent.id })).workItem;
    const accepted = await selectAcceptedRequirement(request, created, { title: 'Installed fixture condition', condition: 'The output contains the exact phrase Ready for independent review.' });
    const work = (await json<{ workItem: WorkItem }>(`/api/work-items/${created.id}`, 'PATCH', { expectedRevision: accepted.workItem.revision, status: 'ready' })).workItem;
    return { work, version: accepted.version };
  }
  const first = await readyWork('Synthetic installed subscription document');
  const produced = await waitFor('immutable document candidate', async () => {
    const state = await snapshot(), work = state.workItems.find(value => value.id === first.work.id);
    if (work?.status === 'blocked') throw new Error('Installed subscription document became blocked before publication');
    const artifact = state.artifacts.find(value => value.id === work?.artifactVersionId);
    return work?.status === 'verifying' && artifact ? { work, artifact, runs: state.runs.filter(value => value.workItemId === work.id), decisions: await listEntities(input.database, 'decision', team.scope.engagementId) } : undefined;
  });
  assert.equal(produced.work.customerAcceptance, 'pending'); assert.equal(produced.decisions.length, 0);
  assert.equal(produced.runs.length, 1); assert.equal(produced.runs[0]!.subscription?.connection.digest, ready.connection.digest);
  assert.equal(produced.artifact.createdBy.id, team.agent.id); assert.equal(produced.artifact.attributionComplete, true);
  assert.match(produced.artifact.body!, /Ready for independent review/);
  const rejected = await request(`/api/work-items/${first.work.id}/decisions`, 'POST', { expectedRevision: produced.work.revision, artifactVersionId: produced.artifact.id, evidenceIds: [], outcome: 'accepted', reason: 'Synthetic premature acceptance must be refused.' });
  assert.ok(rejected.status >= 400);
  const evidence = (await json<{ evidence: Evidence }>(`/api/work-items/${first.work.id}/evidence`, 'POST', { artifactVersionId: produced.artifact.id, requirementVersion: first.version.id, environment: 'Actual installed runner with explicit synthetic Responses preload', evaluatorVersion: 'human-review@1', result: 'passed', summary: 'Synthetic human-role fixture read the exact immutable output and observed Ready for independent review. This is not actual stakeholder acceptance.' })).evidence;
  const accepted = await json<{ workItem: WorkItem }>(`/api/work-items/${first.work.id}/decisions`, 'POST', { expectedRevision: produced.work.revision, artifactVersionId: produced.artifact.id, evidenceIds: [evidence.id], outcome: 'accepted', reason: 'Synthetic human-role protocol accepts this exact fixture output only.' });
  assert.equal(accepted.workItem.status, 'completed'); assert.equal(accepted.workItem.customerAcceptance, 'accepted');
  let revocation: { revokedWorkId: string; disabledConsentRevision: number; revokedResultPublished: false; originalDeadlineAt: string | null | undefined; heldUntilFixedDeadline: true; finalUsageUnmeasured: true } | undefined;
  if (!input.settled) {
    input.progress('revoke-during-installed-subscription-response');
    const second = await readyWork('Hold for revocation');
    await waitFor('held provider request', async () => (await input.docker(['logs', executionIds.runner!])).includes('"held":true') ? true : undefined);
    const heldRun = (await snapshot()).runs.find(value => value.workItemId === second.work.id)!;
    assert.ok(heldRun.executionDeadlineAt);
    const original = consents.find(value => value.purpose === 'document')!;
    const disabled = (await json<{ consent: SubscriptionConsent }>(endpoint + '/subscription-consents', 'POST', { connection: original.connection, agentId: original.agentId, purpose: original.purpose, model: original.model, limits: original.limits, expiresAt: original.expiresAt, enabled: false, expectedRevision: original.revision })).consent;
    assert.ok(!(await snapshot()).artifacts.some(value => value.workItemId === second.work.id));
    const heldReservation = (await listEntities<BudgetReservation>(input.database, 'budget-reservation', team.scope.engagementId)).find(value => value.id === heldRun.budgetReservationId)!;
    assert.equal(heldReservation.status, 'dispatched'); assert.equal(heldReservation.deadlineAt, heldRun.executionDeadlineAt); assert.equal(heldReservation.observedMinor, null);
    assert.equal((await json<{ budget: Budget }>(endpoint + '/budget')).budget.activeReservations, 1);
    await writeFile(join(fixture, 'release'), 'release\n', { mode: 0o600 });
    const blocked = await waitFor('revoked result refusal', async () => {
      const state = await snapshot(), work = state.workItems.find(value => value.id === second.work.id);
      return work?.status === 'blocked' || work?.status === 'cancelled' ? { work, state } : undefined;
    }, 75_000);
    assert.equal(blocked.state.runs.find(value => value.id === heldRun.id)?.executionDeadlineAt, heldRun.executionDeadlineAt);
    const finalReservation = (await listEntities<BudgetReservation>(input.database, 'budget-reservation', team.scope.engagementId)).find(value => value.id === heldReservation.id)!;
    assert.equal(finalReservation.status, 'reconciled'); assert.equal(finalReservation.deadlineAt, heldReservation.deadlineAt); assert.equal(finalReservation.observedMinor, null); assert.equal(finalReservation.observedRuntimeSeconds, null);
    assert.ok(Date.now() >= Date.parse(heldReservation.deadlineAt!));
    assert.equal(blocked.work.artifactVersionId, undefined); assert.ok(!blocked.state.artifacts.some(value => value.workItemId === second.work.id));
    revocation = { revokedWorkId: second.work.id, disabledConsentRevision: disabled.revision, revokedResultPublished: false, originalDeadlineAt: heldReservation.deadlineAt, heldUntilFixedDeadline: true, finalUsageUnmeasured: true };
  }
  const observations = (await input.docker(['logs', executionIds.runner!])).split('\n').filter(line => line.startsWith('{')).map(line => { try { return JSON.parse(line) as { event: string; sequence: number; held: boolean }; } catch { return undefined; } }).filter(value => value?.event === 'subscription.fixture.response');
  assert.equal(observations.length, input.settled ? 2 : 3); assert.deepEqual(observations.map(value => value!.sequence), input.settled ? [1, 2] : [1, 2, 3]);
  const budget = await json<{ budget: Budget; subscriptionAttempts: number }>(endpoint + '/budget');
  assert.equal(budget.subscriptionAttempts, input.settled ? 2 : 3); assert.equal(budget.budget.limitMinor, 0); assert.equal(budget.budget.observedMinor, 0);
  const report = await json<{ provider: { subscriptionAttempts: number; observedMinor: number | null } }>(endpoint + '/report');
  assert.equal(report.provider.subscriptionAttempts, input.settled ? 2 : 3); assert.equal(report.provider.observedMinor, null);
  let interrupted: SubscriptionRecoveryFixtureSource['interrupted'] | undefined;
  if (input.recovery) {
    input.progress('interrupt-fourth-response-before-recovery');
    await json(`/api/channels/${room.id}/messages`, 'POST', { body: 'Recovery interrupted response: retain this exact attempt without replay.', mentions: [team.agent.id] });
    await waitFor('fourth held recovery response', async () => (await input.docker(['logs', executionIds.runner!])).includes('"interrupted":true') ? true : undefined);
    const job = (await listEntities<ParticipationJob>(input.database, 'participation-job', team.scope.engagementId)).find(value => value.id !== reply.id && value.status === 'running')!;
    assert.ok(job?.budgetReservationId && job.subscription);
    const reservation = (await listEntities<BudgetReservation>(input.database, 'budget-reservation', team.scope.engagementId)).find(value => value.id === job.budgetReservationId)!;
    assert.equal(reservation.status, 'dispatched'); assert.equal(reservation.observedMinor, null); assert.equal(reservation.observedRuntimeSeconds, null);
    assert.ok(reservation.deadlineAt && Date.parse(reservation.deadlineAt) > Date.now());
    await input.docker(['kill', '--signal', 'KILL', executionIds.runner!]);
    const [killed] = JSON.parse(await input.docker(['inspect', executionIds.runner!])) as { Id: string; State: { Running: boolean; ExitCode: number } }[];
    assert.equal(killed!.Id, executionIds.runner); assert.equal(killed!.State.Running, false); assert.equal(killed!.State.ExitCode, 137);
    assert.deepEqual((await listEntities<BudgetReservation>(input.database, 'budget-reservation', team.scope.engagementId)).find(value => value.id === reservation.id), reservation);
    const calls = (await input.docker(['logs', executionIds.runner!])).split('\n').filter(line => line.startsWith('{')).map(line => { try { return JSON.parse(line) as { event: string; sequence: number }; } catch { return undefined; } }).filter(value => value?.event === 'subscription.fixture.response');
    assert.deepEqual(calls.map(value => value!.sequence), [1, 2, 3, 4]);
    interrupted = { job, reservation };
  }
  input.progress('remove-fixture-transport-and-inspect-clean-runner');
  await input.stopWriters();
  const cleanIds = await input.installOverlay(join(prepared, 'compose.subscription.json'), !(input.recovery || input.settled));
  assert.notEqual(cleanIds.runner, executionIds.runner);
  const [clean] = JSON.parse(await input.docker(['inspect', cleanIds.runner!])) as { State: { Status: string; Running: boolean; StartedAt: string }; Config: { Env: string[] }; Mounts: { Type: string; Source: string; Destination: string; RW: boolean }[] }[];
  if (input.recovery || input.settled) { assert.equal(clean!.State.Status, 'created'); assert.equal(clean!.State.Running, false); assert.match(clean!.State.StartedAt, /^0001-01-01T00:00:00/); }
  assert.ok(!clean!.Config.Env.some(value => value.startsWith('NODE_OPTIONS=')));
  assert.deepEqual([...clean!.Config.Env].sort(), runner!.Config.Env.filter(value => !value.startsWith('NODE_OPTIONS=')).sort(), 'Only the declared fixture preload environment changes');
  const mountAuthority = (values: { Type: string; Source: string; Destination: string; RW: boolean }[]) => values.map(({ Type, Source, Destination, RW }) => ({ Type, Source, Destination, RW })).sort((a, b) => a.Destination.localeCompare(b.Destination));
  assert.deepEqual(mountAuthority(clean!.Mounts), mountAuthority(runner!.Mounts.filter(value => value.Destination !== '/coform-subscription-fixture')), 'Only the declared fixture mount changes');
  assert.ok(!clean!.Mounts.some(value => value.Source === fixture || value.Destination === '/coform-subscription-fixture'));
  if (!input.recovery && !input.settled) await waitFor('clean runner readiness', () => input.docker(['exec', cleanIds.runner!, 'node', '-e', "fetch('http://127.0.0.1:3003/ready').then(r=>console.log(r.status))"]).then(value => value.trim() === '200' ? true : undefined).catch(() => undefined));
  let cleanSelection: ComposeInventorySelection = { ...input.selection, directory: join(base, 'clean-subscription-inventory'), containers: { ...input.selection.containers, runner: cleanIds.runner!, workflow: cleanIds['workflow-worker']! }, operatorConfigurationFiles: [...(input.selection.operatorConfigurationFiles ?? []), selectionFile, ...['PREPARED.json', 'configuration.json', 'runner.env', 'engineering.env', 'compose.subscription.json'].map(name => join(prepared, name))] };
  if (input.beforeCleanInventory) cleanSelection = await input.beforeCleanInventory(cleanSelection, { credentialDirectory: authDirectory, connection: ready.connection, preparedDirectory: prepared });
  const currentInventory = await writeComposeInventory(cleanSelection, 'generate'); await validateRecoveryInspection(currentInventory.configuration);
  const currentManifestFileSha256 = sha(await readFile(currentInventory.configuration.inspection!.manifestFile));
  const recovery = input.recovery ? await input.recovery.capture({ credentialDirectory: authDirectory, connection: ready.connection, preparedDirectory: prepared, selection: cleanSelection, configuration: currentInventory.configuration, interrupted: interrupted! }) : undefined;
  const maintenance = input.settled ? await input.settled.capture({ credentialDirectory: authDirectory, connection: ready.connection, preparedDirectory: prepared, selection: cleanSelection, configuration: currentInventory.configuration }) : undefined;
  return { ...(recovery ? { recovery } : {}), ...(maintenance ? { maintenance } : {}), provider: { identity: 'signed-synthetic-subscription', transport: 'explicit-runner-only-preload', adapterSha256: sha(preload), calls: observations.length + (interrupted ? 1 : 0), realProviderCalls: 0, auth: synthetic.counts() },
    workflow: { sharedReplyId: reply.id, workItemId: first.work.id, runId: produced.runs[0]!.id, artifactId: produced.artifact.id, artifactDigest: produced.artifact.digest, evidenceId: evidence.id, syntheticHumanAcceptance: true, ...(revocation ?? { settledProfile: 'completed-reply-and-document-only' as const, noUnfinishedAttemptCreated: true }) },
    inventory: { fixtureAdapterRefused: true, cleanRunnerRecreated: true, cleanConfigurationDigest: sha(JSON.stringify(currentInventory.configuration)), currentManifestFileSha256 },
  };
}
