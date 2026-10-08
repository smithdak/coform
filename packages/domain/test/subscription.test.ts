import { expect, test } from 'vitest';
import { SubscriptionConsentSchema, subscriptionConsentPayload } from '@coform/contracts';
import { assertSubscriptionBinding, bindSubscription, engineeringDigest, reserveBudget, dispatchBudget, markBudgetUncertain, reconcileBudget } from '../src/index.js';
import { budget, scope, now, agent, human } from './fixtures.js';

async function fixture() {
  const connection = { id: 'test-connection', ownerId: human.id, revision: 1, digest: 'a'.repeat(64) };
  const body = { id: 'test-consent', scope, revision: 1, connection, agentId: agent.id, purpose: 'document' as const, model: 'synthetic-model', limits: { runtimeSeconds: 60, attempts: 2, concurrency: 1 }, expiresAt: new Date(Date.parse(now) + 3600_000).toISOString(), enabled: true, createdAt: now, updatedAt: now };
  const consent = SubscriptionConsentSchema.parse({ ...body, digest: await engineeringDigest(subscriptionConsentPayload(body)) });
  const observation = { connection, status: 'ready' as const, planUsageEnabled: true };
  return { consent, observation, binding: await bindSubscription(consent, observation, scope, agent, 'document', now) };
}
test('binds consent independently of JSONB key ordering and never includes credential fields', async () => {
  const { consent, observation, binding } = await fixture();
  const reordered = Object.fromEntries(Object.entries(binding).reverse());
  await expect(assertSubscriptionBinding(consent, observation, reordered as typeof binding, scope, agent, 'document', now)).resolves.toBeUndefined();
  expect(JSON.stringify(binding)).not.toMatch(/accessToken|refreshToken|idToken|email/);
  expect(SubscriptionConsentSchema.safeParse({ ...consent, accessToken: 'not-accepted' }).success).toBe(false);
});
test.each(['revision', 'digest', 'owner', 'consent', 'scope', 'purpose', 'model', 'expiry'] as const)('rejects drift in the admitted %s', async change => {
  const { consent, observation, binding } = await fixture();
  const changed = structuredClone(binding);
  if (change === 'revision') changed.connection.revision++;
  if (change === 'digest') changed.connection.digest = 'b'.repeat(64);
  if (change === 'owner') changed.connection.ownerId = 'other';
  if (change === 'consent') changed.consentRevision++;
  if (change === 'scope') changed.scope.clientId = 'other-client';
  if (change === 'purpose') changed.purpose = 'participation';
  if (change === 'model') changed.model = 'another-model';
  if (change === 'expiry') changed.expiresAt = new Date(Date.parse(binding.expiresAt) + 60_000).toISOString();
  await expect(assertSubscriptionBinding(consent, observation, changed, scope, agent, 'document', now)).rejects.toThrow();
});
test('charges local execution allowances once while subscription monetary observations stay absent', async () => {
  const { binding } = await fixture();
  const held = reserveBudget({ ...budget, limitMinor: 0 }, { subscription: binding, id: 'reservation', workItemId: 'work', executionKind: 'document', executionId: 'run', attemptId: 'attempt', fencingGeneration: 1, costMinor: 0, runtimeSeconds: 60, moneyApplies: false, now });
  const running = dispatchBudget(held.budget, held.reservation, { workerId: 'worker', fencingGeneration: 1, now });
  const uncertain = markBudgetUncertain(running.budget, running.reservation, { now });
  expect(uncertain.budget).toMatchObject({ activeReservations: 1, consumedGenerations: 1, consumedRuntimeSeconds: 60, reservedMinor: 0, unknownUsage: false });
  expect(uncertain.reservation).toMatchObject({ status: 'uncertain', moneyStatus: 'not-applicable', observedMinor: null });
  expect(() => reconcileBudget(uncertain.budget, uncertain.reservation, { now, executionStopped: false, observedMinor: null, observedRuntimeSeconds: null })).toThrow('slot remains held');
  expect(() => reconcileBudget(uncertain.budget, uncertain.reservation, { now, executionStopped: true, observedMinor: 0, observedRuntimeSeconds: null })).toThrow('unmeasured');
  const stopped = reconcileBudget(uncertain.budget, uncertain.reservation, { now, executionStopped: true, observedMinor: null, observedRuntimeSeconds: null });
  expect(stopped.reservation.observedMinor).toBeNull(); expect(stopped.budget.activeReservations).toBe(0);
});
