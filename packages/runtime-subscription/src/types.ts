import type { SubscriptionConnectionRef } from '@coform/contracts';
export type { SubscriptionConnectionRef } from '@coform/contracts';
export interface SubscriptionCredential {
  accessToken: string; connection: SubscriptionConnectionRef; expiresAt?: string;
}
export interface SubscriptionResponseObservation {
  requestIndex: number; responseId?: string;
  status: 'started' | 'completed' | 'failed' | 'incomplete' | 'unknown';
  inputTokens?: number; outputTokens?: number;
  /** Subscription usage is not an observed API charge. */
  costMinor: null;
}
export interface SubscriptionAccountAccess {
  expectedConnection: SubscriptionConnectionRef;
  credential(signal: AbortSignal): Promise<SubscriptionCredential>;
  /** Current owner consent, original scope, input sources, and execution authority. */
  authorize(): Promise<void>;
}
export interface SubscriptionRuntimeConfiguration extends SubscriptionAccountAccess {
  model: string;
  deadlineAt: string;
  maxSteps?: number;
  maxResponseBytes?: number;
  onResponse?(observation: SubscriptionResponseObservation): Promise<void>;
}
export interface SubscriptionTransportDependencies { fetch?: typeof globalThis.fetch; now?: () => number }
export class SubscriptionRuntimeError extends Error {
  constructor(readonly code: string) { super(`ChatGPT plan execution could not complete (${code}).`); this.name = 'SubscriptionRuntimeError'; }
}
export const fail = (code: string): never => { throw new SubscriptionRuntimeError(code); };
