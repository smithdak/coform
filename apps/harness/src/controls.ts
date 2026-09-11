import type { HarnessConnection, HarnessControls, HarnessModel, HarnessProvider } from '@coform/contracts';
import { harnessControlError } from '@coform/contracts';
import { HarnessError } from './types.js';

export const approvalPolicies: Record<HarnessProvider, NonNullable<HarnessConnection['approvalPolicies']>> = {
  codex: [
    { id: 'untrusted', name: 'Review actions', description: 'Codex asks before untrusted commands. The workspace sandbox remains enabled.' },
    { id: 'on-request', name: 'Workspace access', description: 'Codex can edit and run commands inside its workspace sandbox. Escalation still requires your approval.' },
    { id: 'never', name: 'No escalation', description: 'Codex can run permitted sandbox actions. Requests needing permissions outside the sandbox fail instead of asking.' },
  ],
  claude: [
    { id: 'default', name: 'Review actions', description: 'Claude asks before tools that require your permission.' },
    { id: 'acceptEdits', name: 'Allow file edits', description: 'Claude can edit files without asking. Other tools still use normal approval checks.' },
    { id: 'plan', name: 'Plan only', description: 'Claude explores and plans with its plan-mode restrictions enabled. Editing requires a separate permission decision.' },
  ],
};
export const defaultApprovalPolicy = { codex: 'untrusted', claude: 'default' } as const;
const modelCache = new Map<string, { checkedAt: number; result: Promise<HarnessModel[]> }>();
const catalogKey = (provider: HarnessProvider, binary: string, profile: string) => JSON.stringify([provider, binary, profile]);
export function cachedModels(provider: HarnessProvider, binary: string, profile: string, read: () => Promise<HarnessModel[]>) {
  const key = catalogKey(provider, binary, profile), cached = modelCache.get(key);
  if (cached && Date.now() - cached.checkedAt < 60_000) return cached.result;
  if (modelCache.size >= 200) modelCache.delete(modelCache.keys().next().value!);
  const result = read(); modelCache.set(key, { checkedAt: Date.now(), result }); return result;
}
export function forgetModels(provider: HarnessProvider, binary: string, profile: string) { modelCache.delete(catalogKey(provider, binary, profile)); }
export function controlsFor(current: HarnessControls, next: HarnessControls): HarnessControls {
  const result: HarnessControls = {};
  for (const field of ['model', 'reasoningEffort', 'approvalPolicy'] as const) { const value = next[field] ?? current[field]; if (value !== undefined) result[field] = value; }
  return result;
}
export function validateControls(connection: HarnessConnection, controls: HarnessControls) {
  const error = harnessControlError(connection, controls);
  if (error) throw new HarnessError(409, 'CONTROL_UNAVAILABLE', error);
}
export function nativeApprovalPolicy(provider: HarnessProvider, selection?: string) {
  const policy = !selection || selection === 'default' ? defaultApprovalPolicy[provider] : selection;
  if (!approvalPolicies[provider].some(value => value.id === policy)) throw new HarnessError(409, 'CONTROL_UNAVAILABLE', 'This approval policy is not supported by the selected provider.');
  return policy;
}
