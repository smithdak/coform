import { z } from 'zod';
import { ScopeSchema } from './core.js';

export const HarnessProviderSchema = z.enum(['codex', 'claude']);
export type HarnessProvider = z.infer<typeof HarnessProviderSchema>;
export const HarnessConnectionSchema = z.object({
  id: z.string(), provider: HarnessProviderSchema, name: z.string(),
  status: z.enum(['ready', 'sign-in-required', 'unavailable', 'connecting', 'error']),
  accountName: z.string().optional(), message: z.string().optional(),
  models: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type HarnessConnection = z.infer<typeof HarnessConnectionSchema>;
export const HarnessProjectSchema = z.object({ id: z.string(), name: z.string(), description: z.string().optional() });
export type HarnessProject = z.infer<typeof HarnessProjectSchema>;
export const HarnessCatalogSchema = z.object({
  available: z.boolean(), message: z.string().optional(), connections: z.array(HarnessConnectionSchema), projects: z.array(HarnessProjectSchema),
});
export type HarnessCatalog = z.infer<typeof HarnessCatalogSchema>;
export const HarnessSessionSchema = z.object({
  id: z.string(), scope: ScopeSchema, ownerId: z.string(), title: z.string(),
  provider: HarnessProviderSchema, connectionId: z.string(), projectId: z.string(), model: z.string().optional(),
  status: z.enum(['idle', 'running', 'waiting-approval', 'interrupted', 'failed', 'archived']),
  revision: z.number().int().positive(), createdAt: z.string(), updatedAt: z.string(),
  currentTurnId: z.string().optional(), providerSessionId: z.string().optional(),
  lastSequence: z.number().int().nonnegative(), error: z.string().optional(),
});
export type HarnessSession = z.infer<typeof HarnessSessionSchema>;
export const HarnessEventSchema = z.object({
  id: z.string(), sessionId: z.string(), sequence: z.number().int().positive(), createdAt: z.string(),
  turnId: z.string().optional(), parentId: z.string().optional(), itemId: z.string().optional(),
  kind: z.enum(['user', 'assistant', 'reasoning', 'tool', 'file-change', 'plan', 'subagent', 'approval', 'status', 'error', 'usage', 'provider']),
  title: z.string(), text: z.string().optional(),
  status: z.enum(['running', 'completed', 'failed', 'pending', 'cancelled']).optional(),
  operation: z.enum(['append', 'replace', 'event']).default('event'),
  // Native protocol records remain inspectable; normalization never invents missing events.
  data: z.unknown().optional(),
});
export type HarnessEvent = z.infer<typeof HarnessEventSchema>;
export const HarnessApprovalSchema = z.object({
  id: z.string(), sessionId: z.string(), turnId: z.string(), revision: z.number().int().positive(),
  kind: z.enum(['command', 'file-change', 'tool', 'input', 'permissions']), title: z.string(),
  description: z.string(), data: z.unknown().optional(),
  questions: z.array(z.object({ id: z.string(), question: z.string(), options: z.array(z.string()).optional() })).optional(),
  status: z.enum(['pending', 'approved', 'denied', 'expired']), createdAt: z.string(),
});
export type HarnessApproval = z.infer<typeof HarnessApprovalSchema>;
export const HarnessSessionDetailSchema = z.object({
  session: HarnessSessionSchema, events: z.array(HarnessEventSchema), approvals: z.array(HarnessApprovalSchema),
  hasEarlier: z.boolean(), firstSequence: z.number().int().nonnegative(), lastSequence: z.number().int().nonnegative(),
  executionReceipts: z.array(z.object({ turnId: z.string(), attemptId: z.string(), deadlineAt: z.string(), status: z.enum(['not-started', 'running', 'stopped', 'uncertain']), stoppedAt: z.string().optional() })).optional(),
});
export type HarnessSessionDetail = z.infer<typeof HarnessSessionDetailSchema>;
export const HarnessCreateSessionSchema = z.object({
  title: z.string().trim().min(1).max(160), connectionId: z.string().min(1), projectId: z.string().min(1), model: z.string().trim().min(1).max(200).optional(),
}).strict();
export const HarnessPromptSchema = z.object({ expectedRevision: z.number().int().positive(), text: z.string().trim().min(1).max(100_000), runtimeSeconds: z.number().int().min(30).max(3600).optional() }).strict();
export const HarnessApprovalResponseSchema = z.object({ expectedRevision: z.number().int().positive(), decision: z.enum(['approve', 'deny']), answers: z.record(z.string(), z.array(z.string())).optional() }).strict();
export const HarnessSessionUpdateSchema = z.object({ expectedRevision: z.number().int().positive(), title: z.string().trim().min(1).max(160).optional(), archived: z.boolean().optional() }).strict();
export const HarnessLoginSchema = z.object({
  id: z.string(), provider: HarnessProviderSchema, status: z.enum(['waiting', 'complete', 'failed', 'cancelled']),
  url: z.string().url().optional(), userCode: z.string().optional(), message: z.string().optional(), acceptsCode: z.boolean().optional(),
});
export type HarnessLogin = z.infer<typeof HarnessLoginSchema>;
