import type {
  Actor, ActorRef, ArtifactVersion, Channel, Decision, Evidence, MessageRevision, Scope,
  HarnessWorkUpdate, SharedDocument, WorkItem, RequirementVersion, RequirementAcceptance, BusinessBinding, Membership,
} from '@coform/contracts';

export interface ClientSpace { id: string; name: string; engagementId: string; clientId?: string; engagementName?: string }
export interface Session {
  actor: Actor;
  memberships?: Membership[];
  onboarding?: { required: boolean };
  workspaces: { id: string; name: string; clientSpaces: ClientSpace[] }[];
}
export interface EngagementData {
  scope: Scope;
  engagement: { id: string; name: string; description: string };
  members: Actor[];
  channels: Channel[];
  workItems: WorkItem[];
  documents: SharedDocument[];
  artifacts: ArtifactVersion[];
  evidence: Evidence[];
  decisions?: Decision[];
  runs: ExecutionRun[];
  harnessWorkUpdates?: HarnessWorkUpdate[];
  events: OutboxEvent[];
  requirementVersions?: RequirementVersion[];
  requirementAcceptances?: RequirementAcceptance[];
  watermark?: string;
}
export interface ExecutionRun {
  id: string;
  scope: Scope;
  workItemId: string;
  workRevision: number;
  actor: ActorRef;
  fencingGeneration: number;
  grantId: string;
  status: 'running' | 'verifying' | 'blocked' | 'cancelled';
  summary: string;
  createdAt: string;
  updatedAt: string;
  leaseExpiresAt: string;
  runtime?: string;
  usage?: { inputTokens?: number; outputTokens?: number; costMinor?: number | null };
  contextBundleId?: string;
  contextBundleDigest?: string;
  outputDocumentId?: string;
  outputProposalId?: string;
  documentTask?: WorkItem['documentTask'];
  dependencyPlanBinding?: WorkItem['dependencyPlanBinding'];
  prerequisiteBinding?: WorkItem['prerequisiteBinding'];
  budgetReservationId?: string;
  attemptId?: string;
  workerId?: string;
  executionDeadlineAt?: string;
  businessBinding?: BusinessBinding;
}
export interface MessageData { messages: MessageRevision[] }
export interface OutboxEvent { id: string; type: string; scope: Scope; aggregateId: string; payload: Record<string, unknown>; createdAt: string }

export class ApiError extends Error {
  constructor(message: string, public readonly code: string, public readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal; idempotencyKey?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.method && options.method !== 'GET') headers['Idempotency-Key'] = options.idempotencyKey ?? crypto.randomUUID();
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...(options.signal ? { signal: options.signal } : {}),
    headers,
    ...(options.method ? { method: options.method } : {}),
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  if (!response.ok) {
    if (response.status === 401 && path !== '/api/session' && path !== '/api/auth/session' && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('coform:session-expired'));
    }
    const result = await response.json().catch(() => null) as { error?: { message?: string; code?: string } } | null;
    throw new ApiError(result?.error?.message ?? `Request failed (${response.status}).`, result?.error?.code ?? 'request_failed', response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const errorMessage = (error: unknown): string => error instanceof Error ? error.message : 'Something went wrong. Please try again.';
