import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { ArtifactVersion, DeliverableReviewAssignment, DocumentRun, Evidence, WorkItem } from '@coform/contracts';
import { createDeliverableReviewRuntime } from '@coform/runtime-api';
import { createDatabase, getEntity, listEntities } from '../../../packages/persistence/src/index.js';
import { createApp } from '../../api/src/app.js';
import { selectAcceptedRequirement } from '../../api/tests/fixtures/requirements.js';
import { SUGGESTION_TEST_LIMITS } from '../../api/tests/fixtures/document-suggestions.js';
import { createPreparationApi, createPreparationExecutor } from './execution.js';
import { RunJournal } from './journal.js';

test('actual API and executor record a tool-free review once despite a committed publication response loss', async () => {
  const database = await createDatabase({}); let directory: string | undefined;
  const origin = 'http://review-api.invalid'; const serviceToken = 'synthetic-review-service'; let cookie = '';
  try {
    directory = await mkdtemp(join(tmpdir(), 'coform-review-runner-'));
    const app = await createApp({ database, webOrigin: origin, serviceToken, providersConfigured: true, executionLimits: SUGGESTION_TEST_LIMITS, sessionTokens: { 'synthetic-review-owner': 'human-alex' } });
    async function request(path: string, method = 'GET', body?: unknown) { return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
    async function json<T>(response: Response, status = 200): Promise<T> { const body = await response.json(); expect(response.status, JSON.stringify(body)).toBe(status); return body as T; }
    cookie = (await request('/api/auth/session', 'POST', { token: 'synthetic-review-owner' })).headers.get('set-cookie')!.split(';')[0]!;
    const created = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Review the supplied statement', assigneeId: 'human-alex' }), 201);
    const condition = await selectAcceptedRequirement(request, created.workItem, { condition: 'The document names the agreed outcome.' });
    const target = await json<{ workItem: WorkItem; artifact: ArtifactVersion }>(await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: condition.workItem.id, expectedRevision: condition.workItem.revision, body: 'The agreed outcome is a documented review process.' }), 201);
    const assigned = await json<{ assignment: DeliverableReviewAssignment; work: WorkItem }>(await request(`/api/work-items/${target.workItem.id}/reviews`, 'POST', { expectedRevision: target.workItem.revision, artifactVersionId: target.artifact.id, reviewerId: 'agent-analyst', decision: 'review-and-decide' }), 201);
    const ready = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${assigned.work.id}`, 'PATCH', { expectedRevision: assigned.work.revision, status: 'ready' }));
    const admitted = await json<{ run: DocumentRun }>(await app.request('/api/internal/runs', { method: 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ workItemId: ready.workItem.id, expectedRevision: ready.workItem.revision }) }), 201);
    const findings = { checks: [{ requirementVersion: condition.version.id, result: 'passed', summary: 'The supplied exact candidate explicitly names its agreed outcome. Synthetic transport for this integration test.' }], summary: 'Content review only; no external test execution or live provider.' };
    const providerRequests: Record<string, unknown>[] = []; let losePublication = true; let checkpoints = 0;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (raw, init) => {
      const url = String(raw);
      if (url.startsWith(`${origin}/api/internal/runs/`)) {
        const response = await app.request(url, init);
        if (url.endsWith('/checkpoint')) {
          checkpoints++; expect(response.status, await response.clone().text()).toBe(200);
          if (losePublication) { losePublication = false; throw new Error('Synthetic lost response after committed review'); }
        }
        return response;
      }
      if (url !== 'https://api.openai.com/v1/responses') throw new Error('The integration fixture refuses every other network destination.');
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>; providerRequests.push(body);
      expect(body['model']).toBe('synthetic-review-model'); expect(body['tools'] ?? []).toEqual([]);
      return Response.json({ id: 'resp_synthetic_review', model: 'synthetic-review-model', status: 'completed', output: [{ id: 'msg_review', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(findings), annotations: [] }] }], usage: { input_tokens: 45, output_tokens: 29 } });
    }));
    const journal = new RunJournal(directory); await journal.initialize();
    const config = { api: createPreparationApi({ url: origin, token: serviceToken }), journal, reviewRuntime: createDeliverableReviewRuntime({ apiKey: 'synthetic-not-a-credential', model: 'synthetic-review-model' }), workerId: 'integration-review-worker' };
    const input = { id: admitted.run.id, fencingGeneration: admitted.run.fencingGeneration };
    await expect(createPreparationExecutor(config).execute(input)).rejects.toThrow('Synthetic lost response');
    expect(providerRequests).toHaveLength(1); expect(checkpoints).toBe(1);
    const saved = await getEntity<DocumentRun>(database, 'run', input.id); expect(saved?.status).toBe('verifying');
    const retained = await journal.claim(`${input.id}:${input.fencingGeneration}`); expect(retained).toMatchObject({ result: { operation: 'deliverable.review', runId: input.id, assignmentDigest: assigned.assignment.digest } });
    expect(await createPreparationExecutor(config).execute(input)).toEqual({ status: 'verifying' });
    expect(providerRequests).toHaveLength(1); expect(checkpoints).toBe(1);
    expect(await listEntities(database, 'deliverable-review-execution')).toHaveLength(1); expect(await listEntities(database, 'decision')).toHaveLength(1);
    const evidence = await listEntities<Evidence>(database, 'evidence'); expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ result: 'passed', createdBy: { id: 'agent-analyst', kind: 'agent' }, reviewExecution: { runId: input.id, attemptId: admitted.run.attemptId, workerId: config.workerId } });
    expect((await getEntity<WorkItem>(database, 'work', target.workItem.id))?.status).toBe('completed');
    expect(saved?.usage).toEqual({ inputTokens: 45, outputTokens: 29, costMinor: null });
  } finally {
    vi.unstubAllGlobals(); await database.close(); if (directory) await rm(directory, { recursive: true, force: true });
  }
}, 15_000);
