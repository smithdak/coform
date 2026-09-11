import { afterEach, expect, test, vi } from 'vitest';
import { harnessControlError, type HarnessConnection } from '@coform/contracts';
import { cachedModels, controlsFor, forgetModels, nativeApprovalPolicy } from '../src/controls.js';
import { codexModels } from '../src/codex.js';
import { claudeModels } from '../src/claude.js';

afterEach(() => vi.useRealTimers());
const connection: HarnessConnection = { id: 'codex', name: 'Synthetic', provider: 'codex', status: 'ready', modelCatalogStatus: 'available', models: [{ id: 'wire-model', name: 'Model', isDefault: true, defaultReasoningEffort: 'low', reasoningEfforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] }], approvalPolicies: [{ id: 'untrusted', name: 'Review' }] };
test('Codex catalog uses advertised wire identities and reasoning options, and never offers hidden or invented models', () => {
  expect(codexModels({ data: [{ id: 'catalog-id', model: 'wire-model', displayName: 'Native model', description: 'Actual provider metadata', isDefault: true, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high', description: 'Native effort' }] }, { hidden: true, model: 'hidden-model' }] })).toEqual([{ id: 'wire-model', name: 'Native model', description: 'Actual provider metadata', isDefault: true, defaultReasoningEffort: 'high', reasoningEfforts: [{ id: 'high', name: 'high', description: 'Native effort' }] }]);
  expect(() => codexModels({ data: [{ id: 'not-a-wire-model', displayName: 'Incomplete' }] })).toThrow('incomplete');
});
test('Claude model options use supportedModels capabilities rather than guessing effort levels', () => {
  expect(claudeModels([{ value: 'native-alias', displayName: 'Native alias', description: 'SDK metadata', supportsEffort: true, supportedEffortLevels: ['low', 'xhigh'] }, { value: 'other-model', displayName: 'Other', description: 'No effort advertised' }])).toEqual([{ id: 'native-alias', name: 'Native alias', description: 'SDK metadata', reasoningEfforts: [{ id: 'low', name: 'low' }, { id: 'xhigh', name: 'xhigh' }] }, { id: 'other-model', name: 'Other', description: 'No effort advertised' }]);
});
test('validation binds reasoning to its model and refuses unavailable defaults or unrestricted policies', () => {
  expect(harnessControlError(connection, { model: 'wire-model', reasoningEffort: 'high', approvalPolicy: 'untrusted' })).toBeUndefined();
  for (const value of [{ model: 'invented' }, { reasoningEffort: 'max' }, { approvalPolicy: 'bypassPermissions' }]) expect(harnessControlError(connection, value)).toBeTruthy();
  expect(harnessControlError({ ...connection, models: [], modelCatalogStatus: 'unavailable' }, { model: 'default' })).toContain('defaults could not be read');
  expect(controlsFor({ model: 'wire-model', reasoningEffort: 'high', approvalPolicy: 'untrusted' }, { reasoningEffort: 'default' })).toEqual({ model: 'wire-model', reasoningEffort: 'default', approvalPolicy: 'untrusted' });
  expect(nativeApprovalPolicy('codex', 'default')).toBe('untrusted');
  expect(() => nativeApprovalPolicy('claude', 'bypassPermissions')).toThrow('not supported');
});
test('native model discovery is deduplicated, account-scoped and bounded by a cache lifetime', async () => {
  vi.useFakeTimers(); const read = vi.fn(async () => connection.models);
  await Promise.all([cachedModels('codex', 'fake', 'actor-a', read), cachedModels('codex', 'fake', 'actor-a', read)]); expect(read).toHaveBeenCalledOnce();
  await cachedModels('codex', 'fake', 'actor-b', read); expect(read).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(60_001); await cachedModels('codex', 'fake', 'actor-a', read); expect(read).toHaveBeenCalledTimes(3);
  forgetModels('codex', 'fake', 'actor-a'); await cachedModels('codex', 'fake', 'actor-a', read); expect(read).toHaveBeenCalledTimes(4);
});
