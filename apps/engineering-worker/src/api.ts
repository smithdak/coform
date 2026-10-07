import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { EngineeringAdmissionRejectionSchema, EngineeringAttemptSchema, EngineeringJobSchema, EngineeringObservationSchema, RepositoryCandidateReceiptSchema, WorkspaceCheckpointSchema, type EngineeringAdmissionRejection, type EngineeringObservation, type EngineeringAttempt, type EngineeringBrokerAction, type EngineeringBrokerRequest, type EngineeringFile, type EngineeringJob, type ArtifactVersion, type WorkspaceCheckpoint, type RepositoryCandidateReceipt } from '@coform/contracts';
import { CandidatePublicationIntentSchema, type CandidatePublicationIntent } from '@coform/delivery';
import { EngineeringProviderUsageSchema, type EngineeringProviderUsage } from '@coform/contracts';
import type { EngineeringAuthoritySnapshot } from '@coform/runtime-engineering';

export type CheckpointInput = { checkpoint: WorkspaceCheckpoint; patchArtifact: ArtifactVersion; files: EngineeringFile[]; complete: false };
export type CandidateObservation = { observation: EngineeringObservation; job: EngineeringJob; operationId: string; checkpoint: WorkspaceCheckpoint; intent: CandidatePublicationIntent | null };
export interface EngineeringApi {
  queued(): Promise<EngineeringJob[]>;
  recoverable(): Promise<EngineeringJob[]>;
  dispatch(job: EngineeringJob): Promise<{ job: EngineeringJob; attempt: EngineeringAttempt }>;
  authority(job: EngineeringJob): Promise<EngineeringAuthoritySnapshot>;
  brokerAuthority(job: EngineeringJob, request: EngineeringBrokerRequest, action: EngineeringBrokerAction): Promise<EngineeringAuthoritySnapshot>;
  heartbeat(job: EngineeringJob): Promise<EngineeringJob>;
  providerUsage(job: EngineeringJob, usage: EngineeringProviderUsage): Promise<EngineeringJob>;
  checkpoint(job: EngineeringJob, input: CheckpointInput): Promise<EngineeringJob>;
  candidateIntent(job: EngineeringJob, checkpointDigest: string): Promise<{ job: EngineeringJob; operationId: string; checkpoint: WorkspaceCheckpoint }>;
  candidateAuthority(job: EngineeringJob, operationId: string, effect: boolean): Promise<void>;
  candidateDispatch(job: EngineeringJob, intent: CandidatePublicationIntent): Promise<void>;
  candidate(job: EngineeringJob, receipt: RepositoryCandidateReceipt): Promise<EngineeringJob>;
  blocked(job: EngineeringJob, summary: string): Promise<EngineeringJob>;
  claimObservation(jobId: string): Promise<CandidateObservation>;
  observation(observation: EngineeringObservation): Promise<CandidateObservation>;
  restoreIntent(observation: EngineeringObservation, intent: CandidatePublicationIntent): Promise<void>;
  observed(observation: EngineeringObservation, result: { status: 'confirmed'; receipt: RepositoryCandidateReceipt } | { status: 'not-published' }): Promise<EngineeringJob>;
}
export class EngineeringApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly admission?: EngineeringAdmissionRejection) { super(message); }
}
export function createEngineeringApi(config: { apiUrl: string; token: string; workerId: string }): EngineeringApi {
  const endpoint = (id: string) => `/api/internal/engineering/jobs/${encodeURIComponent(id)}`;
  async function request(path: string, method = 'GET', body?: unknown, key: string = randomUUID()): Promise<unknown> {
    const response = await fetch(`${config.apiUrl}${path}`, { method, headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key, 'Cache-Control': 'no-store' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
    if (!response.ok) {
      const error = z.object({ error: z.object({ code: z.string(), message: z.string(), admission: z.unknown().optional() }) }).safeParse(await response.json().catch(() => ({})));
      const admission = EngineeringAdmissionRejectionSchema.safeParse(error.success ? error.data.error.admission : undefined);
      throw new EngineeringApiError(response.status, error.success ? error.data.error.code : 'ENGINEERING_API_REJECTED', error.success ? error.data.error.message : `Engineering authority rejected (${response.status})`, admission.success ? admission.data : undefined);
    }
    return response.json();
  }
  const fence = (job: EngineeringJob) => ({ workerId: config.workerId, fencingGeneration: job.fencingGeneration });
  const jobReply = (value: unknown) => z.object({ job: EngineeringJobSchema }).parse(value).job;
  const observerFence = (observation: EngineeringObservation) => ({ workerId: config.workerId, fencingGeneration: observation.fencingGeneration, operationId: observation.operationId });
  const observationReply = (value: unknown) => z.object({ observation: EngineeringObservationSchema, job: EngineeringJobSchema, operationId: z.string(), checkpoint: WorkspaceCheckpointSchema, intent: CandidatePublicationIntentSchema.nullable() }).parse(value);
  const authorityReply = (value: unknown): EngineeringAuthoritySnapshot => {
    // Every broker call independently validates the complete authority with shared domain rules.
    const reply = z.object({ authority: z.object({ attempt: EngineeringAttemptSchema, toolEffectsAllowed: z.boolean() }).passthrough() }).parse(value);
    return reply.authority as unknown as EngineeringAuthoritySnapshot;
  };
  return {
    queued: async () => z.object({ jobs: z.array(EngineeringJobSchema) }).parse(await request('/api/internal/engineering/jobs?status=queued')).jobs,
    recoverable: async () => z.object({ jobs: z.array(EngineeringJobSchema) }).parse(await request('/api/internal/engineering/jobs?status=blocked')).jobs,
    dispatch: async (job) => z.object({ job: EngineeringJobSchema, attempt: EngineeringAttemptSchema }).parse(await request(`${endpoint(job.id)}/dispatch`, 'POST', fence(job), `engineering-dispatch:${job.id}:${config.workerId}`)),
    authority: async (job) => authorityReply(await request(`${endpoint(job.id)}/authority?${new URLSearchParams({ workerId: config.workerId, fencingGeneration: String(job.fencingGeneration) })}`)),
    brokerAuthority: async (job, requestValue, action) => authorityReply(await request(`${endpoint(job.id)}/authority`, 'POST', { request: requestValue, action })),
    heartbeat: async (job) => jobReply(await request(`${endpoint(job.id)}/heartbeat`, 'POST', fence(job))),
    providerUsage: async (job, usage) => jobReply(await request(`${endpoint(job.id)}/provider-usage`, 'POST', { ...fence(job), usage: EngineeringProviderUsageSchema.parse(usage) }, `engineering-usage:${job.id}:${job.attemptId}`)),
    checkpoint: async (job, input) => jobReply(await request(`${endpoint(job.id)}/checkpoint`, 'POST', { ...fence(job), ...input }, `engineering-checkpoint:${job.id}:${input.checkpoint.digest}`)),
    candidateIntent: async (job, checkpointDigest) => z.object({ job: EngineeringJobSchema, operationId: z.string(), checkpoint: WorkspaceCheckpointSchema }).parse(await request(`${endpoint(job.id)}/candidate-intent`, 'POST', { ...fence(job), checkpointDigest }, `engineering-intent:${job.id}:${checkpointDigest}`)),
    candidateAuthority: async (job, operationId, effect) => { await request(`${endpoint(job.id)}/candidate-authority?${new URLSearchParams({ ...Object.fromEntries(Object.entries(fence(job)).map(([key, value]) => [key, String(value)])), operationId, ...(effect ? { effect: 'true' } : {}) })}`); },
    candidateDispatch: async (job, intent) => { await request(`${endpoint(job.id)}/candidate-dispatch`, 'POST', { ...fence(job), operationId: intent.operationId, intent: CandidatePublicationIntentSchema.parse(intent) }, `engineering-effect:${intent.operationId}`); },
    candidate: async (job, receipt) => jobReply(await request(`${endpoint(job.id)}/candidate`, 'POST', { ...fence(job), receipt: RepositoryCandidateReceiptSchema.parse(receipt) }, `engineering-candidate:${receipt.operationId}`)),
    blocked: async (job, summary) => jobReply(await request(`${endpoint(job.id)}/blocked`, 'POST', { ...fence(job), summary }, `engineering-blocked:${job.id}:${job.fencingGeneration}`)),
    claimObservation: async (jobId) => observationReply(await request(`${endpoint(jobId)}/candidate-reconciliation/claim`, 'POST', { workerId: config.workerId })),
    observation: async (observation) => observationReply(await request(`${endpoint(observation.jobId)}/candidate-reconciliation?${new URLSearchParams(Object.fromEntries(Object.entries(observerFence(observation)).map(([key, value]) => [key, String(value)])))}`)),
    restoreIntent: async (observation, intent) => { await request(`${endpoint(observation.jobId)}/candidate-reconciliation/intent`, 'POST', { ...observerFence(observation), intent }, `engineering-restore:${observation.id}:${intent.fingerprint}`); },
    observed: async (observation, result) => jobReply(await request(`${endpoint(observation.jobId)}/candidate-reconciliation`, 'POST', { ...observerFence(observation), result: result.status, ...(result.status === 'confirmed' ? { receipt: result.receipt } : {}) }, `engineering-observation:${observation.id}:${result.status}`)),
  };
}
