import { z } from 'zod';
import { ActorRefSchema, DigestSchema, ScopeSchema } from './core.js';

export const HarnessWorkLinkSchema = z.object({
  workItemId: z.string().min(1).max(128).nullable(), shareResults: z.boolean(), revision: z.number().int().positive(),
});
export type HarnessWorkLink = z.infer<typeof HarnessWorkLinkSchema>;

export const HarnessProviderSchema = z.enum(['codex', 'claude']);
export type HarnessProvider = z.infer<typeof HarnessProviderSchema>;
export const HarnessControlOptionSchema = z.object({ id: z.string().min(1).max(200), name: z.string(), description: z.string().optional() });
export const HarnessModelSchema = HarnessControlOptionSchema.extend({
  reasoningEfforts: z.array(HarnessControlOptionSchema).optional(), defaultReasoningEffort: z.string().optional(), isDefault: z.boolean().optional(),
});
export type HarnessModel = z.infer<typeof HarnessModelSchema>;
export const HarnessControlsSchema = z.object({
  model: z.string().trim().min(1).max(200).optional(), reasoningEffort: z.string().trim().min(1).max(64).optional(),
  approvalPolicy: z.string().trim().min(1).max(64).optional(),
});
export type HarnessControls = z.infer<typeof HarnessControlsSchema>;
export const HarnessConnectionSchema = z.object({
  id: z.string(), provider: HarnessProviderSchema, name: z.string(),
  status: z.enum(['ready', 'sign-in-required', 'unavailable', 'connecting', 'error']),
  accountName: z.string().optional(), message: z.string().optional(),
  models: z.array(HarnessModelSchema), modelCatalogStatus: z.enum(['available', 'unavailable']).optional(), modelCatalogMessage: z.string().optional(),
  approvalPolicies: z.array(HarnessControlOptionSchema).optional(), defaultApprovalPolicy: z.string().optional(),
});
export type HarnessConnection = z.infer<typeof HarnessConnectionSchema>;
/** A selection is valid only when this connection advertised it; "default" is a reset, not a model ID. */
export function harnessControlError(connection: HarnessConnection, controls: HarnessControls): string | undefined {
  const modelId = controls.model ?? 'default';
  const model = modelId === 'default' ? connection.models.find(value => value.isDefault || value.id === 'default') : connection.models.find(value => value.id === modelId);
  if (connection.provider === 'codex' && connection.modelCatalogStatus === 'unavailable' && (controls.model === 'default' || controls.reasoningEffort === 'default')) return 'Codex defaults could not be read. Refresh the model catalog before resetting this turn’s model or reasoning.';
  if (connection.provider === 'codex' && connection.modelCatalogStatus === 'available' && modelId === 'default' && !model) return 'Codex did not identify its default model. Choose an available model explicitly.';
  if (modelId !== 'default' && !model) return 'The selected model is no longer available from this connection. Refresh its models and choose again.';
  if (controls.reasoningEffort && controls.reasoningEffort !== 'default' && !model?.reasoningEfforts?.some(value => value.id === controls.reasoningEffort)) return 'The selected reasoning level is not available for this model. Review the model and reasoning controls.';
  if (controls.approvalPolicy && controls.approvalPolicy !== 'default' && !connection.approvalPolicies?.some(value => value.id === controls.approvalPolicy)) return 'The selected approval policy is not supported by this connection. Review its permissions.';
  return undefined;
}
export const HarnessProjectSchema = z.object({ id: z.string(), name: z.string(), description: z.string().optional() });
export type HarnessProject = z.infer<typeof HarnessProjectSchema>;
export const HarnessBranchesSchema = z.object({
  projectId: z.string(), branches: z.array(z.object({ name: z.string(), commit: z.string().regex(/^[a-f0-9]{40,64}$/), current: z.boolean() })),
  currentBranch: z.string().optional(), headCommit: z.string().regex(/^[a-f0-9]{40,64}$/),
});
export type HarnessBranches = z.infer<typeof HarnessBranchesSchema>;
export const HarnessCatalogSchema = z.object({
  available: z.boolean(), message: z.string().optional(), connections: z.array(HarnessConnectionSchema), projects: z.array(HarnessProjectSchema),
});
export type HarnessCatalog = z.infer<typeof HarnessCatalogSchema>;
export const HarnessSessionSchema = z.object({
  id: z.string(), scope: ScopeSchema, ownerId: z.string(), title: z.string(),
  provider: HarnessProviderSchema, connectionId: z.string(), projectId: z.string(), ...HarnessControlsSchema.shape,
  branch: z.string().optional(), baseCommit: z.string().regex(/^[a-f0-9]{40,64}$/).optional(),
  status: z.enum(['idle', 'running', 'waiting-approval', 'interrupted', 'failed', 'archived']),
  revision: z.number().int().positive(), createdAt: z.string(), updatedAt: z.string(),
  currentTurnId: z.string().optional(), providerSessionId: z.string().optional(),
  lastSequence: z.number().int().nonnegative(), error: z.string().optional(),
  workLink: HarnessWorkLinkSchema.optional(),
  pendingApprovalCount: z.number().int().nonnegative().optional(), pendingApprovalId: z.string().optional(),
});
export type HarnessSession = z.infer<typeof HarnessSessionSchema>;
export const HarnessEventSchema = z.object({
  id: z.string(), sessionId: z.string(), sequence: z.number().int().positive(), createdAt: z.string(),
  turnId: z.string().optional(), parentId: z.string().optional(), itemId: z.string().optional(),
  responseId: z.string().optional(), responsePhase: z.enum(['commentary', 'final_answer']).optional(), responseScope: z.enum(['session', 'subagent']).optional(),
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
  title: z.string().trim().min(1).max(160), connectionId: z.string().min(1), projectId: z.string().min(1), ...HarnessControlsSchema.shape,
  branch: z.string().min(1).max(240).optional(), baseCommit: z.string().regex(/^[a-f0-9]{40,64}$/).optional(),
  workItemId: z.string().min(1).max(128).optional(), expectedWorkRevision: z.number().int().positive().optional(), shareResults: z.boolean().optional(),
}).strict();
export const HarnessWorkLinkUpdateSchema = z.object({
  expectedSessionRevision: z.number().int().positive(), expectedLinkRevision: z.number().int().nonnegative(),
  workItemId: z.string().min(1).max(128).nullable(), expectedWorkRevision: z.number().int().positive().optional(), shareResults: z.boolean(),
}).strict();
export const HarnessWorkPhaseSchema = z.enum(['starting', 'running', 'waiting-approval', 'completed', 'failed', 'interrupted', 'unconfirmed']);
export type HarnessWorkPhase = z.infer<typeof HarnessWorkPhaseSchema>;
export const HarnessWorkProgressSchema = z.object({
  sessionId: z.string().min(1).max(128), turnId: z.string().min(1).max(128), attemptId: z.string().min(1).max(128),
  deadlineAt: z.iso.datetime(), sequence: z.number().int().positive(), phase: HarnessWorkPhaseSchema.exclude(['starting']),
  result: z.object({ body: z.string().min(1).max(500_000), sourceEventIds: z.array(z.string().min(1).max(128)).min(1).max(100) }).strict().optional(),
  resultUnavailable: z.enum(['no-final-response', 'too-large']).optional(),
}).strict();
export type HarnessWorkProgress = z.infer<typeof HarnessWorkProgressSchema>;
export const HarnessWorkUpdateSchema = z.object({
  id: z.string(), scope: ScopeSchema, workItemId: z.string(), actor: ActorRefSchema, provider: HarnessProviderSchema,
  phase: HarnessWorkPhaseSchema, sequence: z.number().int().nonnegative(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  result: z.object({ body: z.string(), mediaType: z.literal('text/markdown'), digest: DigestSchema, sourceEventIds: z.array(z.string()), completedAt: z.iso.datetime() }).optional(),
  resultUnavailable: z.enum(['no-final-response', 'too-large']).optional(),
});
export type HarnessWorkUpdate = z.infer<typeof HarnessWorkUpdateSchema>;
export const HarnessPromptSchema = z.object({ expectedRevision: z.number().int().positive(), text: z.string().trim().min(1).max(100_000), runtimeSeconds: z.number().int().min(30).max(3600).optional(), ...HarnessControlsSchema.shape }).strict();
export const HarnessApprovalResponseSchema = z.object({ expectedRevision: z.number().int().positive(), decision: z.enum(['approve', 'deny']), answers: z.record(z.string(), z.array(z.string())).optional() }).strict();
export const HarnessSessionUpdateSchema = z.object({ expectedRevision: z.number().int().positive(), title: z.string().trim().min(1).max(160).optional(), archived: z.boolean().optional() }).strict();
export const HarnessLoginSchema = z.object({
  id: z.string(), provider: HarnessProviderSchema, status: z.enum(['waiting', 'complete', 'failed', 'cancelled']),
  url: z.string().url().optional(), userCode: z.string().optional(), message: z.string().optional(), acceptsCode: z.boolean().optional(),
});
export type HarnessLogin = z.infer<typeof HarnessLoginSchema>;
