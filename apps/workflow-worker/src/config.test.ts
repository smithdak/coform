import { describe, expect, it } from 'vitest';
import { type DispatcherBinding } from '@coform/contracts';
import { configuredDispatcher } from './config.js';

const binding: DispatcherBinding = { schemaVersion: 1, consumerId: 'selected', installationId: 'test-installation', logicalTemporalTargetId: 'test-target', namespace: 'test-namespace', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
const environment = (bindings: unknown = [binding]) => ({ COFORM_DISPATCHER_BINDINGS: JSON.stringify(bindings), COFORM_DISPATCHER_CONSUMER_ID: binding.consumerId, TEMPORAL_NAMESPACE: binding.namespace });

describe('explicit dispatcher configuration', () => {
  it('selects exactly one configured identity without defaulting to the first binding or normalizing its target', () => {
    const config = environment([{ ...binding, consumerId: 'another', namespace: 'another-namespace' }, binding]);
    expect(configuredDispatcher(config)).toEqual(binding);
    expect(() => configuredDispatcher({ ...config, COFORM_DISPATCHER_CONSUMER_ID: 'missing' })).toThrow('does not select');
  });

  it('rejects disabled, duplicate, malformed, or incomplete configuration before startup', () => {
    for (const config of [{}, { ...environment(), COFORM_DISPATCHER_CONSUMER_ID: '' }, { ...environment(), TEMPORAL_NAMESPACE: '' }, environment([]), environment([binding, binding]), environment({ binding }), { ...environment(), COFORM_DISPATCHER_BINDINGS: 'not-json-sensitive-example' }]) {
      let error: unknown;
      try { configuredDispatcher(config); } catch (caught) { error = caught; }
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain('not-json-sensitive-example');
    }
  });

  it('rejects namespace or task-queue drift rather than reusing retained progress against another target', () => {
    expect(() => configuredDispatcher({ ...environment(), TEMPORAL_NAMESPACE: 'different-live-namespace' })).toThrow('actual Temporal namespace');
    expect(() => configuredDispatcher(environment([{ ...binding, taskQueue: 'different-queue' }]))).toThrow('valid bindings');
  });
});
