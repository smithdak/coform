import { describe, expect, it } from 'vitest';
import {
  DispatcherBindingSchema, DispatcherBindingsSchema, DispatcherConsumerSchema,
  PendingDispatchSchema, dispatcherBindingDigest, dispatcherBindingPayload,
  type DispatcherBinding,
} from '../src/dispatcher.js';

const binding: DispatcherBinding = {
  schemaVersion: 1, consumerId: 'document-dispatcher', installationId: 'installation-1',
  logicalTemporalTargetId: 'operator-registered-local-cluster', namespace: 'default',
  taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable',
  workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1',
};
const now = '2026-09-09T18:00:00.000Z';

describe('operator-configured dispatcher identities', () => {
  it('allows explicit absence and bounded unique consumers without inferred identity', () => {
    expect(DispatcherBindingsSchema.parse([])).toEqual([]);
    expect(DispatcherBindingsSchema.parse([binding])).toEqual([binding]);
    expect(DispatcherBindingsSchema.safeParse([binding, { ...binding, namespace: 'another-namespace' }]).success).toBe(false);
    expect(DispatcherBindingsSchema.safeParse(Array.from({ length: 33 }, (_, index) => ({ ...binding, consumerId: `consumer-${index}` }))).success).toBe(false);
    for (const field of Object.keys(binding)) {
      const incomplete = { ...binding } as Record<string, unknown>; delete incomplete[field];
      expect(DispatcherBindingSchema.safeParse(incomplete).success).toBe(false);
    }
  });

  it('rejects unbounded or control-character identities and undocumented routing options', () => {
    for (const patch of [{ consumerId: '' }, { consumerId: 'x'.repeat(129) }, { installationId: 'one\ntwo' }, { namespace: 'one\u0000two' }, { namespace: 'x'.repeat(256) }, { endpoint: 'http://untrusted-target' }, { retryMs: 1 }, { profileVersion: 'future' }]) {
      expect(DispatcherBindingSchema.safeParse({ ...binding, ...patch }).success).toBe(false);
    }
  });

  it('round-trips durable state without bigint coercion or scope-field omission', async () => {
    const record = { binding, bindingDigest: await dispatcherBindingDigest(binding), cursor: '9007199254740993', createdAt: now, updatedAt: now };
    expect(DispatcherConsumerSchema.parse(JSON.parse(JSON.stringify(record)))).toEqual(record);
    expect(dispatcherBindingPayload(JSON.parse(JSON.stringify(binding)))).toBe(dispatcherBindingPayload(binding));
    const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
    const pending = { consumerId: binding.consumerId, workItemId: 'work', scope, newestEventSequence: '9007199254740993', nextEligibleAt: now };
    expect(PendingDispatchSchema.parse(pending)).toEqual(pending);
    expect(PendingDispatchSchema.safeParse({ ...pending, scope: { clientId: scope.clientId, engagementId: scope.engagementId } }).success).toBe(false);
  });
});
