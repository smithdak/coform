import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DeliveryCheckpointSchema, DeliveryJobSchema, DevelopmentIntegrationIntentSchema, type DeliveryJob, type DevelopmentIntegrationIntent } from '@coform/delivery';
import type { PreviewTicket } from './preview.js';

export class DeliveryApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'DeliveryApiError'; }
}
export function createDeliveryApi(config: { apiUrl: string; token: string; workerId: string }) {
  async function request(path: string, method = 'GET', body?: unknown, key: string = randomUUID()): Promise<unknown> {
    const response = await fetch(`${config.apiUrl}${path}`, {
      method, headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key, 'Cache-Control': 'no-store' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const error = z.object({ error: z.object({ code: z.string(), message: z.string() }) }).safeParse(await response.json().catch(() => ({})));
      throw new DeliveryApiError(response.status, error.success ? error.data.error.code : 'DELIVERY_API_REJECTED', error.success ? error.data.error.message : `Delivery authority rejected (${response.status})`);
    }
    return response.json();
  }
  const fence = (job: DeliveryJob) => ({ workerId: config.workerId, fencingGeneration: job.fencingGeneration });
  const jobReply = (value: unknown): DeliveryJob => z.object({ job: DeliveryJobSchema }).parse(value).job;
  return {
    async queued(): Promise<DeliveryJob[]> { return z.object({ jobs: z.array(DeliveryJobSchema) }).parse(await request('/api/internal/delivery/jobs?status=queued')).jobs; },
    async claim(job: DeliveryJob): Promise<DeliveryJob> { return jobReply(await request(`/api/internal/delivery/jobs/${encodeURIComponent(job.id)}/claim`, 'POST', { workerId: config.workerId })); },
    async authority(job: DeliveryJob, effect = false): Promise<DeliveryJob> { return jobReply(await request(`/api/internal/delivery/jobs/${encodeURIComponent(job.id)}/authority?${new URLSearchParams({ workerId: config.workerId, fencingGeneration: String(job.fencingGeneration), ...(effect ? { effect: 'true' } : {}) })}`)); },
    async heartbeat(job: DeliveryJob): Promise<DeliveryJob> { return jobReply(await request(`/api/internal/delivery/jobs/${encodeURIComponent(job.id)}/heartbeat`, 'POST', fence(job))); },
    async dispatch(job: DeliveryJob, integrationIntent?: DevelopmentIntegrationIntent): Promise<DeliveryJob> { return jobReply(await request(`/api/internal/delivery/jobs/${encodeURIComponent(job.id)}/dispatch`, 'POST', { ...fence(job), ...(integrationIntent ? { integrationIntent } : {}) }, `dispatch:${job.id}:${job.fencingGeneration}`)); },
    async integrationIntent(job: DeliveryJob): Promise<DevelopmentIntegrationIntent | null> {
      return z.object({ intent: DevelopmentIntegrationIntentSchema.nullable() }).parse(await request(`/api/internal/delivery/jobs/${encodeURIComponent(job.id)}/integration-intent?${new URLSearchParams({ workerId: config.workerId, fencingGeneration: String(job.fencingGeneration) })}`)).intent;
    },
    async recordIntegrationObservation(job: DeliveryJob, intent: DevelopmentIntegrationIntent): Promise<void> {
      await request(`/api/internal/delivery/jobs/${encodeURIComponent(job.id)}/integration-intent`, 'POST', { ...fence(job), intent }, `observe-intent:${job.id}:${job.fencingGeneration}`);
    },
    async checkpoint(job: DeliveryJob, body: Omit<z.infer<typeof DeliveryCheckpointSchema>, 'workerId' | 'fencingGeneration'>): Promise<DeliveryJob> {
      return jobReply(await request(`/api/internal/delivery/jobs/${encodeURIComponent(job.id)}/checkpoint`, 'POST', DeliveryCheckpointSchema.parse({ ...body, ...fence(job) }), `checkpoint:${job.id}:${job.fencingGeneration}:${body.status}`));
    },
    async previewAuthority(ticket: PreviewTicket) {
      return z.object({ environmentId: z.string(), operationId: z.string(), artifactDigest: z.string() }).parse(await request(`/api/internal/delivery/preview/authority?${new URLSearchParams(ticket)}`));
    },
  };
}
export type DeliveryApi = ReturnType<typeof createDeliveryApi>;
