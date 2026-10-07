import { useQuery } from '@tanstack/react-query';
import { businessBindingPayload, ContextBundleSchema, EngineeringBaseAdoptionRefSchema, EngineeringRepositoryConfigurationSchema, EngineeringConfigurationSchema, EngineeringJobSchema, EngineeringSpecSchema, RepositoryCandidateReceiptSchema, type EngineeringJob } from '@coform/contracts';
import { api, ApiError } from './api';

const EngineeringSnapshotSchema = EngineeringConfigurationSchema.omit({ conformance: true }).extend({
  repositories: EngineeringRepositoryConfigurationSchema.extend({ baseAdoption: EngineeringBaseAdoptionRefSchema.optional() }).array(), jobs: EngineeringJobSchema.array(),
});
const EngineeringCandidateSchema = EngineeringJobSchema.pick({ id: true, scope: true, workItemId: true }).extend({ jobId: EngineeringJobSchema.shape.id, record: RepositoryCandidateReceiptSchema });
export type EngineeringSnapshot = ReturnType<typeof EngineeringSnapshotSchema.parse>;
export const engineeringWorkStatuses = new Set(['proposed', 'ready', 'blocked', 'rework']);

export function readEngineeringSnapshot(value: unknown, engagementId: string): EngineeringSnapshot {
  const parsed = EngineeringSnapshotSchema.safeParse(value);
  if (!parsed.success) throw new Error('The server returned incomplete engineering configuration or records.');
  if ([...parsed.data.repositories, ...parsed.data.runtimes, ...parsed.data.jobs].some((record) => record.scope.engagementId !== engagementId)) {
    throw new Error('The engineering configuration does not belong to this engagement.');
  }
  return parsed.data;
}

export function configuredEngineering(snapshot?: EngineeringSnapshot): boolean {
  return Boolean(snapshot?.repositories.length && snapshot.runtimes.some((runtime) => runtime.enabled && ['fixture', 'provider'].includes(runtime.mode)));
}

export function readEngineeringCandidate(value: unknown, job: EngineeringJob) {
  const envelope = value && typeof value === 'object' && 'candidate' in value ? value.candidate : undefined;
  const parsed = EngineeringCandidateSchema.safeParse(envelope);
  if (!parsed.success) throw new Error('The server returned an incomplete candidate receipt.');
  const candidate = parsed.data;
  if (candidate.id !== job.candidateReceiptId || candidate.jobId !== job.id || candidate.workItemId !== job.workItemId ||
    JSON.stringify(candidate.scope) !== JSON.stringify(job.scope) || JSON.stringify(candidate.record.scope) !== JSON.stringify(job.scope) ||
    candidate.record.id !== candidate.id || candidate.record.workItemId !== job.workItemId || candidate.record.runId !== job.id ||
    candidate.record.attemptId !== job.attemptId || candidate.record.operationId !== job.candidateOperationId ||
    candidate.record.checkpointId !== job.checkpointId || candidate.record.checkpointDigest !== job.checkpointDigest || candidate.record.candidateCommit !== job.candidateCommit) {
    throw new Error('The candidate receipt does not match this engineering request and checkpoint.');
  }
  return candidate;
}

export function readEngineeringContext(value: unknown, job: EngineeringJob) {
  if (!value || typeof value !== 'object' || !('spec' in value) || !('contextBundle' in value)) throw new Error('The engineering context response is incomplete.');
  const spec = EngineeringSpecSchema.parse(value.spec);
  const contextBundle = ContextBundleSchema.parse(value.contextBundle);
  if (spec.id !== job.specId || spec.repositoryId !== job.repositoryId || spec.runtimeId !== job.runtimeId || spec.work.budgetReservationId !== job.budgetReservationId || spec.work.executionGrantId !== job.grantId || spec.work.id !== job.workItemId || spec.work.revision !== job.workRevision || spec.contextBundleId !== contextBundle.id || spec.contextBundleDigest !== contextBundle.digest || contextBundle.runId !== job.id || contextBundle.workItemId !== job.workItemId || contextBundle.workRevision !== job.workRevision || [spec.scope, spec.work.scope, contextBundle.scope].some((scope) => JSON.stringify(scope) !== JSON.stringify(job.scope)) || Boolean(spec.work.businessBinding) !== Boolean(job.businessBinding) || (job.businessBinding && spec.work.businessBinding && businessBindingPayload(job.businessBinding) !== businessBindingPayload(spec.work.businessBinding))) throw new Error('The engineering context does not match this exact request and accepted business binding.');
  return { spec, contextBundle };
}

export function useEngineering(engagementId: string) {
  return useQuery({
    queryKey: ['engineering', engagementId],
    queryFn: async () => readEngineeringSnapshot(await api<unknown>(`/api/engagements/${encodeURIComponent(engagementId)}/engineering`), engagementId),
    staleTime: 10_000,
    retry: (count, error) => !(error instanceof ApiError && [401, 403, 404].includes(error.status)) && count < 1,
    refetchInterval: (query) => query.state.data?.jobs.some((job) => ['queued', 'running'].includes(job.status)) ? 2500 : false,
  });
}

export function engineeringStatus(job: EngineeringJob): { label: string; className: string } {
  if (job.candidateOperationId && !job.candidateOutcome && ['blocked', 'cancelled'].includes(job.status)) return { label: 'Publication unresolved', className: 'uncertain' };
  if (job.status === 'verifying') return job.checkpointId && job.checkpointDigest && job.artifactVersionId && job.candidateOutcome === 'confirmed' && job.candidateReceiptId && job.candidateCommit
    ? { label: 'Candidate recorded', className: 'succeeded' }
    : { label: 'Result incomplete', className: 'uncertain' };
  if (job.status === 'running' && job.leaseExpiresAt && Date.parse(job.leaseExpiresAt) <= Date.now()) return { label: 'Awaiting reconciliation', className: 'uncertain' };
  return { label: { queued: 'Queued', running: 'In progress', blocked: 'Blocked', cancelled: 'Cancelled' }[job.status], className: job.status };
}
