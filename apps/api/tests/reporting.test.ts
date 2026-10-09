import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { EngagementReportSchema, type ArtifactVersion, type BudgetReservation, type ContextBundle, type DeliverableReviewAssignment, type DeliverableReviewRuntimeInput, type DocumentRun, type EffortRevision, type EffortView, type Evidence, type Membership, type ParticipationJob, type WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';
import { githubFixture, sourceBinding, sourceCommit } from './fixtures/github-source.js';
const origin = 'http://localhost:5173', service = 'report-fixture-service';
const schema = `coform_report_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let owner: string; let member: string;
async function request(path: string, method = 'GET', body?: unknown, cookie = owner, key = randomUUID()) { return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(path.startsWith('/api/internal/') ? { Authorization: `Bearer ${service}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
async function json<T>(response: Response, status = 200): Promise<T> { const value: unknown = await response.json(); expect(response.status, JSON.stringify(value)).toBe(status); return value as T; }
const report = async (cookie = owner, suffix = '') => EngagementReportSchema.parse(await json(await request(`/api/engagements/eng-northstar/report${suffix}`, 'GET', undefined, cookie)));
const commands = (path: string, method: string, body: unknown) => request(path, method, body);
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp({ database, webOrigin: origin, serviceToken: service, sessionTokens: { 'report-owner-token': 'human-alex', 'report-member-token': 'human-jordan' }, providersConfigured: true, executionLimits: { runtimeLimitSeconds: 3600, generationLimit: 20, concurrencyLimit: 4, limitMinor: 1000, providerReservationMinor: 50 } });
  for (const who of ['owner', 'member']) { const result = await request('/api/auth/session', 'POST', { token: `report-${who}-token` }, ''); expect(result.status).toBe(200); const cookie = result.headers.get('set-cookie')!.split(';')[0]!; if (who === 'owner') owner = cookie; else member = cookie; }
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });
async function work(title = 'Reportable work', assigneeId = 'agent-analyst') {
  const created = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title, assigneeId }), 201);
  return selectAcceptedRequirement(commands, created.workItem);
}
async function publish(work: WorkItem) { return json<{ artifact: ArtifactVersion; workItem: WorkItem }>(await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: work.id, expectedRevision: work.revision, body: 'An actual human deliverable for independent review.' }), 201); }
async function effort(work: WorkItem, minutes = 35, key = randomUUID()) { return json<{ entry: EffortView }>(await request(`/api/work-items/${work.id}/effort`, 'POST', { expectedWorkRevision: work.revision, date: new Date().toISOString().slice(0, 10), minutes, category: 'review', note: 'Inspected the exact shared outcome.' }, owner, key), 201); }

test('empty reporting does not invent tokens, charges, operator time or accepted outcomes from seeded status flags', async () => {
  const before = await database.query('SELECT count(*)::int AS count FROM entities');
  const value = await report(); expect(value.provider).toMatchObject({ attempts: 0, inputTokens: null, outputTokens: null, observedMinor: null }); expect(value.effort.recordedMinutes).toBeNull(); expect(value.outcomes.total).toBe(0);
  expect(await database.query('SELECT count(*)::int AS count FROM entities')).toEqual(before);
  const permission = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!; await putEntity(database, 'membership', { ...permission, role: 'guest' });
  expect((await request('/api/engagements/eng-northstar/report', 'GET', undefined, member)).status).toBe(403);
  expect((await request('/api/engagements/eng-northstar/report?days=999')).status).toBe(400);
});

test('counts exact independent human acceptance and retained rejection history without equating a candidate with acceptance', async () => {
  const selected = await work(); const initial = await publish(selected.workItem);
  expect((await report()).outcomes.total).toBe(0);
  const rejected = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${initial.workItem.id}/decisions`, 'POST', { expectedRevision: initial.workItem.revision, artifactVersionId: initial.artifact.id, evidenceIds: [], outcome: 'rejected', reason: 'The initial outcome needs another review.' }), 201);
  expect(await report()).toMatchObject({ rework: { total: 1 }, currentReworkTasks: 1, outcomes: { total: 0 } });
  const final = await publish(rejected.workItem);
  const { evidence } = await json<{ evidence: Evidence }>(await request(`/api/work-items/${final.workItem.id}/evidence`, 'POST', { artifactVersionId: final.artifact.id, requirementVersion: selected.version.id, environment: 'independent-review', evaluatorVersion: 'human-review@1', result: 'passed', summary: 'The independent reviewer inspected the actual outcome.' }, member), 201);
  await json(await request(`/api/work-items/${final.workItem.id}/decisions`, 'POST', { expectedRevision: final.workItem.revision, artifactVersionId: final.artifact.id, evidenceIds: [evidence.id], outcome: 'accepted', reason: 'Accept this exact independently reviewed outcome.' }), 201);
  const result = await report(); expect(result.outcomes.total).toBe(1); expect(result.outcomes.rows[0]).toMatchObject({ artifactVersionId: final.artifact.id, artifactDigest: final.artifact.digest, evidenceIds: [evidence.id], requirementVersions: [selected.version.id] }); expect(result.rework.total).toBe(1); expect(result.currentReworkTasks).toBe(0);
  await putEntity(database, 'evidence', { ...evidence, result: 'failed' }); expect((await report()).outcomes.total).toBe(0);
});

test.each(['passed', 'failed'] as const)('reports the actual agent %s decision under its pinned policy and current source authority', async result => {
  const selected = await work('Agent-reviewed report outcome', 'human-alex'); const candidate = await publish(selected.workItem);
  const assigned = await json<{ assignment: DeliverableReviewAssignment; work: WorkItem }>(await request(`/api/work-items/${candidate.workItem.id}/reviews`, 'POST', { expectedRevision: candidate.workItem.revision, artifactVersionId: candidate.artifact.id, reviewerId: 'agent-analyst', decision: 'review-and-decide' }), 201);
  const ready = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${assigned.work.id}`, 'PATCH', { expectedRevision: assigned.work.revision, status: 'ready' }));
  const started = await json<{ run: DocumentRun }>(await request('/api/internal/runs', 'POST', { workItemId: ready.workItem.id, expectedRevision: ready.workItem.revision }), 201);
  const { run } = await json<{ run: DocumentRun }>(await request(`/api/internal/runs/${started.run.id}/dispatch`, 'POST', { fencingGeneration: started.run.fencingGeneration, workerId: 'report-review-worker' }));
  const current = await json<{ bundle: ContextBundle; review: DeliverableReviewRuntimeInput }>(await request(`/api/internal/runs/${run.id}`));
  await json(await request(`/api/internal/runs/${run.id}/checkpoint`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'report-review-worker', status: 'verifying', summary: 'Synthetic structured review result; no live provider.', runtime: 'synthetic-review-protocol', usage: { inputTokens: 21, outputTokens: 13, costMinor: null }, review: { assignmentDigest: assigned.assignment.digest, contextBundleDigest: current.bundle.digest, result: { checks: current.review.conditions.map(condition => ({ requirementVersion: condition.id, result, summary: 'Injected review finding over exact source bytes.' })), summary: 'Synthetic agent decision for report integration.' } } }));
  const value = await report(member); const row = result === 'passed' ? value.outcomes.rows[0] : value.rework.rows[0];
  expect(value.outcomes.total).toBe(result === 'passed' ? 1 : 0); expect(value.rework.total).toBe(result === 'failed' ? 1 : 0);
  expect(row).toMatchObject({ artifactVersionId: candidate.artifact.id, decisionActor: { id: 'agent-analyst', kind: 'agent' }, reviewPolicy: candidate.workItem.reviewPolicy });
  if (result === 'failed') {
    const [event] = await database.query<{ sequence: number; body: { payload: { decision: { reason: string } } } }>("SELECT sequence,body FROM outbox WHERE event_type='work.decision' AND body->'payload'->'decision'->>'id'=$1", [row!.decisionId]);
    expect(event).toBeDefined();
    const changed = structuredClone(event!.body); changed.payload.decision.reason = 'An outbox-only narrative must not become authorized decision provenance.';
    await database.query('UPDATE outbox SET body=$1::jsonb WHERE sequence=$2', [JSON.stringify(changed), event!.sequence]);
    const mismatched = await request('/api/engagements/eng-northstar/report'); expect(mismatched.status).toBe(503); expect(await mismatched.json()).toMatchObject({ error: { code: 'REPORT_DECISION_INVALID' } });
    await database.query('UPDATE outbox SET body=$1::jsonb WHERE sequence=$2', [JSON.stringify(event!.body), event!.sequence]);
  }
  await putEntity(database, 'artifact', { ...candidate.artifact, audience: candidate.artifact.audience.filter(id => id !== 'human-jordan') });
  const hidden = await report(member); expect(hidden.outcomes.total).toBe(0); expect(hidden.rework.total).toBe(0); expect(JSON.stringify(hidden)).not.toContain(row!.decisionId);
  const receipt = (await getEntity<{ id: string; result: { summary: string } }>(database, 'deliverable-review-execution', run.id))!;
  await putEntity(database, 'deliverable-review-execution', { ...receipt, result: { ...receipt.result, summary: 'Changed retained provider result' } });
  const refused = await request('/api/engagements/eng-northstar/report'); expect(refused.status).toBe(503); expect(await refused.json()).not.toHaveProperty('outcomes');
});

test('reports explicit human acceptance under no-additional-review without inventing evidence', async () => {
  await json(await request('/api/engagements/eng-northstar/review-policy', 'POST', { expectedPolicyDigest: null, mode: 'none' }));
  const selected = await work(); const candidate = await publish(selected.workItem);
  await json(await request(`/api/work-items/${candidate.workItem.id}/decisions`, 'POST', { expectedRevision: candidate.workItem.revision, artifactVersionId: candidate.artifact.id, evidenceIds: [], outcome: 'accepted', reason: 'Explicit synthetic human decision under the selected policy.' }), 201);
  expect((await report()).outcomes).toMatchObject({ total: 1, rows: [{ decisionActor: { id: 'human-alex', kind: 'human' }, reviewPolicy: { mode: 'none' }, evidenceIds: [] }] });
});

test('reports partial token and charge coverage from dispatched provider receipts and excludes private native attempts', async () => {
  const runs: DocumentRun[] = [];
  for (let index = 0; index < 3; index++) {
    const selected = await work(`Provider fixture ${index}`); const ready = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${selected.workItem.id}`, 'PATCH', { expectedRevision: selected.workItem.revision, status: 'ready' }));
    const started = await json<{ run: DocumentRun }>(await request('/api/internal/runs', 'POST', { workItemId: ready.workItem.id, expectedRevision: ready.workItem.revision }), 201);
    runs.push((await json<{ run: DocumentRun }>(await request(`/api/internal/runs/${started.run.id}/dispatch`, 'POST', { fencingGeneration: started.run.fencingGeneration, workerId: 'report-worker' }))).run);
  }
  for (const [index, usage] of [{ inputTokens: 120, outputTokens: 30, costMinor: 0 }, { inputTokens: 50, costMinor: null }].entries()) {
    const run = runs[index]!; await json(await request(`/api/internal/runs/${run.id}/checkpoint`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'report-worker', status: 'blocked', executionStopped: true, summary: 'Deterministic usage protocol fixture; no provider called.', usage }));
  }
  const original = (await getEntity<BudgetReservation>(database, 'budget-reservation', runs[0]!.budgetReservationId!))!;
  await putEntity(database, 'budget-reservation', { ...original, id: 'private-native-reservation', executionKind: 'harness', executionId: 'private-native-session', observedMinor: 700 });
  const value = await report(); expect(value.provider).toMatchObject({ attempts: 3, inputTokens: 170, outputTokens: 30, inputReportedAttempts: 2, outputReportedAttempts: 1, observedMinor: 0, reportedChargeAttempts: 1, unknownChargeAttempts: 1, pendingChargeAttempts: 1 });
  expect(JSON.stringify(value)).not.toContain('private-native'); expect(value.effort.recordedMinutes).toBeNull();
});

test('self-reported effort has idempotent author-only correction and void history, without inferred elapsed time', async () => {
  const { workItem } = await work(); const key = randomUUID(); const created = await effort(workItem, 35, key); expect(await effort(workItem, 35, key)).toEqual(created);
  expect((await report()).effort).toMatchObject({ recordedMinutes: 35, recordedEntries: 1, total: 1 });
  const change = { ...created.entry.version, expectedRevision: 1, minutes: 20, status: 'recorded', changeReason: 'Correct a transcription error.' };
  const { date, minutes, category, note, expectedRevision, status, changeReason } = change; const input = { date, minutes, category, note, expectedRevision, status, changeReason };
  expect((await request(`/api/effort/${created.entry.id}/revisions`, 'POST', input, member)).status).toBe(403);
  const corrected = await json<{ entry: EffortView }>(await request(`/api/effort/${created.entry.id}/revisions`, 'POST', input), 201); expect(corrected.entry.version.minutes).toBe(20);
  expect((await request(`/api/effort/${created.entry.id}/revisions`, 'POST', input)).status).toBe(409);
  await json(await request(`/api/effort/${created.entry.id}/revisions`, 'POST', { ...input, expectedRevision: 2, status: 'voided', changeReason: 'This entry duplicated another record.' }), 201);
  expect((await report()).effort).toMatchObject({ recordedMinutes: null, recordedEntries: 0, voidedEntries: 1, total: 1 });
  const history = await json<{ versions: EffortRevision[] }>(await request(`/api/effort/${created.entry.id}`)); expect(history.versions.map(version => [version.revision, version.minutes, version.status])).toEqual([[3, 20, 'voided'], [2, 20, 'recorded'], [1, 35, 'recorded']]);
  expect(await listEntities(database, 'effort')).toHaveLength(1); expect(await listEntities(database, 'effort-revision')).toHaveLength(3);
});

test('effort keeps original source authorization after a work-source change, including cached command replay and activity', async () => {
  const original = await work('Original restricted source'); const key = randomUUID(); const created = await effort(original.workItem, 35, key);
  const current = (await getEntity<WorkItem>(database, 'work', original.workItem.id))!; await selectAcceptedRequirement(commands, current);
  expect((await report(member)).effort.total).toBe(1);
  const source = (await getEntity<ArtifactVersion>(database, 'artifact', original.sourceArtifactId))!;
  await putEntity(database, 'artifact', { ...source, audience: source.audience.filter(id => !['human-alex', 'human-jordan'].includes(id)) });
  expect((await request(`/api/work-items/${current.id}/readiness`)).status).toBe(200);
  expect((await request(`/api/effort/${created.entry.id}`)).status).toBe(403);
  const body = { expectedWorkRevision: original.workItem.revision, date: created.entry.version.date, minutes: 35, category: 'review', note: 'Inspected the exact shared outcome.' };
  expect((await request(`/api/work-items/${current.id}/effort`, 'POST', body, owner, key)).status).toBe(403);
  const value = await report(member); expect(value.effort.total).toBe(0); expect(JSON.stringify(value)).not.toContain(created.entry.id);
  const snapshot = await json<{ events: { aggregateId: string }[] }>(await request('/api/engagements/eng-northstar', 'GET', undefined, member)); expect(snapshot.events.some(event => event.aggregateId === created.entry.id)).toBe(false);
});

test('a provider receipt remains bound to its original context after mutable task inputs change', async () => {
  const original = await work(); const ready = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${original.workItem.id}`, 'PATCH', { expectedRevision: original.workItem.revision, status: 'ready' }));
  const started = await json<{ run: DocumentRun }>(await request('/api/internal/runs', 'POST', { workItemId: ready.workItem.id, expectedRevision: ready.workItem.revision }), 201);
  const { run } = await json<{ run: DocumentRun }>(await request(`/api/internal/runs/${started.run.id}/dispatch`, 'POST', { fencingGeneration: started.run.fencingGeneration, workerId: 'report-worker' }));
  await json(await request(`/api/internal/runs/${run.id}/checkpoint`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'report-worker', status: 'blocked', executionStopped: true, summary: 'Deterministic receipt fixture.', usage: { inputTokens: 20, outputTokens: 10, costMinor: 5 } }));
  const current = (await getEntity<WorkItem>(database, 'work', run.workItemId))!; await selectAcceptedRequirement(commands, current);
  expect((await report(member)).provider).toMatchObject({ attempts: 1, inputTokens: 20, observedMinor: 5 });
  const source = (await getEntity<ArtifactVersion>(database, 'artifact', original.sourceArtifactId))!;
  await putEntity(database, 'artifact', { ...source, audience: source.audience.filter(id => id !== 'human-jordan') });
  expect((await request(`/api/work-items/${current.id}/readiness`, 'GET', undefined, member)).status).toBe(200);
  expect((await report(member)).provider).toMatchObject({ attempts: 0, inputTokens: null, observedMinor: null });
  const recorded = (await getEntity<DocumentRun>(database, 'run', run.id))!;
  await putEntity(database, 'run', { ...recorded, contextBundleDigest: 'f'.repeat(64) });
  expect(await json(await request('/api/engagements/eng-northstar/report'), 503)).toMatchObject({ error: { code: 'REPORT_CONTEXT_INVALID' } });
});

test('effort periods paginate authorized records and reject invalid dates or oversized estimates', async () => {
  const { workItem } = await work(); const date = new Date().toISOString().slice(0, 10);
  for (let index = 0; index < 21; index++) await effort(workItem, 1);
  const values = { expectedWorkRevision: workItem.revision, date, minutes: 8, category: 'coordination', note: '' };
  await json(await request(`/api/work-items/${workItem.id}/effort`, 'POST', { ...values, date: new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10) }), 201);
  const first = await report(); const next = await report(owner, '?effortPage=1'); expect(first.effort).toMatchObject({ total: 21, recordedMinutes: 21, recordedEntries: 21 }); expect(first.effort.rows).toHaveLength(20); expect(next.effort.rows).toHaveLength(1); expect(first.effort.rows.map(entry => entry.id)).not.toContain(next.effort.rows[0]!.id);
  expect((await report(owner, '?days=90')).effort).toMatchObject({ total: 22, recordedMinutes: 29 });
  for (const invalid of [{ date: '2026-02-31' }, { date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) }, { minutes: 481 }, { minutes: 0 }]) expect((await request(`/api/work-items/${workItem.id}/effort`, 'POST', { ...values, ...invalid })).status).toBe(400);
  expect(await listEntities(database, 'effort')).toHaveLength(22);
});

test('shared replies contribute measured usage only while the reader retains the original channel', async () => {
  await json(await request('/api/channels/channel-general/participation/agent-analyst', 'PUT', { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: true }));
  await json(await request('/api/channels/channel-general/messages', 'POST', { body: 'Please compare navigation approaches.', mentions: ['agent-analyst'] }), 201);
  const jobs = await listEntities<ParticipationJob>(database, 'participation-job'); expect(jobs).toHaveLength(1); const job = jobs[0]!;
  await json(await request(`/api/internal/participation/${job.id}/dispatch`, 'POST', { workerId: 'report-worker' }));
  await json(await request(`/api/internal/participation/${job.id}/result`, 'POST', { workerId: 'report-worker', contextDigest: job.contextDigest, result: { body: 'Compare labels, keyboard navigation and narrow-screen controls.', runtime: 'synthetic-report-fixture', usage: { inputTokens: 50, outputTokens: 15, costMinor: null } } }));
  expect((await report(member)).provider).toMatchObject({ attempts: 1, inputTokens: 50, outputTokens: 15, unknownChargeAttempts: 1, observedMinor: null });
  const permission = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!; await putEntity(database, 'membership', { ...permission, channelIds: ['channel-design'] });
  expect((await report(member)).provider).toMatchObject({ attempts: 0, inputTokens: null, outputTokens: null, observedMinor: null });
});

test('a source outage makes the report unavailable instead of silently replacing readable history with zero', async () => {
  const remote = githubFixture(); let unavailable = false;
  app = await createApp({ database, webOrigin: origin, serviceToken: service, sessionTokens: { 'report-owner-token': 'human-alex', 'report-member-token': 'human-jordan' }, githubSources: { bindings: [{ ...sourceBinding, audience: ['human-alex', 'human-jordan', 'agent-analyst'] }] }, githubCredentials: () => 'synthetic-source-test-credential-no-account', githubFetch: async (url, input) => unavailable ? Response.json({}, { status: 503 }) : remote.fetch(url, input) });
  const { artifact } = await json<{ artifact: ArtifactVersion }>(await request('/api/engagements/eng-northstar/sources/github', 'POST', { bindingId: sourceBinding.id, path: sourceBinding.paths[0], commit: sourceCommit }), 201);
  const { workItem } = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Source-backed effort', inputArtifactIds: [artifact.id] }), 201); await effort(workItem);
  expect((await report()).effort.recordedMinutes).toBe(35); unavailable = true;
  const response = await request('/api/engagements/eng-northstar/report'); expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ error: { code: 'GITHUB_UNAVAILABLE' } });
});

test('an entry aging out of the report window still permits an explicit author correction or void', async () => {
  const { workItem } = await work(); const { entry } = await effort(workItem);
  const date = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
  // Represent an unchanged durable record observed more than a year after creation.
  await putEntity(database, 'effort-revision', { ...entry.version, date });
  expect((await report(owner, '?days=365')).effort.total).toBe(0);
  await json(await request(`/api/effort/${entry.id}/revisions`, 'POST', { expectedRevision: 1, date, minutes: entry.version.minutes, category: entry.version.category, note: entry.version.note, status: 'voided', changeReason: 'Found a duplicate while inspecting the historical record.' }), 201);
  const history = await json<{ versions: EffortRevision[] }>(await request(`/api/effort/${entry.id}`)); expect(history.versions.map(version => [version.revision, version.date, version.status])).toEqual([[2, date, 'voided'], [1, date, 'recorded']]);
});

test('an oversized current inventory returns an explicit limit error rather than truncated totals', async () => {
  const { workItem } = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Bounded reporting inventory' }), 201);
  await database.query("INSERT INTO entities (kind,id,client_id,engagement_id,revision,body) SELECT 'work','report-cap-' || n::text,$1,$2,1,$3::jsonb || jsonb_build_object('id','report-cap-' || n::text) FROM generate_series(1,1000) AS n", [workItem.scope.clientId, workItem.scope.engagementId, JSON.stringify(workItem)]);
  const response = await request('/api/engagements/eng-northstar/report'); expect(response.status).toBe(503); const value = await response.json(); expect(value).toMatchObject({ error: { code: 'REPORT_LIMIT' } }); expect(value).not.toHaveProperty('outcomes'); expect(value).not.toHaveProperty('effort');
});
