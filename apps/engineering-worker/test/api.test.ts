import { afterEach, expect, test, vi } from 'vitest';
import { EngineeringJobSchema, type EngineeringAdmissionRejection } from '@coform/contracts';
import { digest } from '@coform/delivery';
import { createEngineeringApi, EngineeringApiError } from '../src/api.js';

afterEach(() => vi.unstubAllGlobals());

test('dispatch transport retains only structurally valid unused-admission evidence', async () => {
  const now = new Date().toISOString();
  const job = EngineeringJobSchema.parse({ id: 'job', scope: { organizationId: 'organization', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'client-space', engagementId: 'engagement' }, revision: 1, workItemId: 'work', workRevision: 1, requestedBy: { id: 'owner', kind: 'human' }, specId: 'spec', runtimeId: 'runtime', repositoryId: 'repository', requirementsArtifactId: 'requirements', requirementsDigest: digest('requirements'), status: 'queued', summary: 'Transport fixture', budgetReservationId: 'reservation', attemptId: 'attempt', grantId: 'grant', workspaceId: 'workspace', fencingGeneration: 1, createdAt: now, updatedAt: now });
  const admission: EngineeringAdmissionRejection = { version: 1, status: 'not-dispatched', jobId: job.id, attemptId: job.attemptId, workerId: 'worker', fencingGeneration: 1, queuedJobDigest: digest(JSON.stringify(job)), sourceCode: 'GITHUB_UNAVAILABLE' };
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  const api = createEngineeringApi({ apiUrl: 'http://protocol.invalid', token: 'injected-token', workerId: 'worker' });
  for (const value of [admission, { ...admission, status: 'running' }, { ...admission, queuedJobDigest: 'unverified' }, undefined]) {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'ENGINEERING_ADMISSION_SOURCE_UNAVAILABLE', message: 'Source unavailable', admission: value } }), { status: 503 }));
    const error = await api.dispatch(job).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(EngineeringApiError);
    expect(error).toMatchObject({ status: 503, code: 'ENGINEERING_ADMISSION_SOURCE_UNAVAILABLE', admission: value === admission ? admission : undefined });
  }
});
