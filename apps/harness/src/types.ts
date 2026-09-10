import type { HarnessApproval, HarnessConnection, HarnessEvent, HarnessLogin, HarnessProvider, HarnessSession, Scope } from '@coform/contracts';

export interface BridgeRequest {
  actorId: string; scope: Scope; method: string; path: string; body?: unknown; idempotencyKey?: string | undefined;
}
export interface HarnessConfiguration {
  directory: string;
  projects: { id: string; name: string; rootPath: string; scope: Scope }[];
  binaries?: Partial<Record<HarnessProvider, string | undefined>> | undefined;
  authority?: { url: string; token: string };
}
export interface ExecutionReceipt {
  turnId: string; attemptId: string; deadlineAt: string;
  status: 'not-started' | 'running' | 'stopped' | 'uncertain'; stoppedAt?: string;
}
export type NativeEvent = Omit<HarnessEvent, 'id' | 'sessionId' | 'sequence' | 'createdAt'>;
export type NativeApproval = Omit<HarnessApproval, 'id' | 'sessionId' | 'turnId' | 'revision' | 'status' | 'createdAt'>;
export interface NativeTurn {
  session: HarnessSession; turnId: string; text: string; cwd: string; profilePath: string; binary: string; signal: AbortSignal; deadlineAt: string;
  emit: (event: NativeEvent) => Promise<void>;
  onSession: (providerSessionId: string) => Promise<void>;
  approve: (request: NativeApproval) => Promise<{ decision: 'approve' | 'deny'; answers?: Record<string, string[]> }>;
}
export interface NativeProvider {
  status: (input: { binary: string; profilePath: string }) => Promise<HarnessConnection>;
  run: (input: NativeTurn) => Promise<void>;
  login: (input: { binary: string; profilePath: string; onUpdate: (state: HarnessLogin) => void }) => Promise<{ initial: HarnessLogin; cancel: () => Promise<void>; code?: (code: string) => Promise<void> }>;
}
export class HarnessError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); this.name = 'HarnessError'; }
}
