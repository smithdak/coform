import { beforeEach, expect, test } from 'vitest';
import { clearCreationRecoveries, creationRecovery, releaseCreationRecovery } from './creation-recovery';
import { CreationIntent } from './creation-intent';

beforeEach(clearCreationRecoveries);
test('recovers the same command after a form remount while separating actor, engagement and form', async () => {
  const key = { actorId: 'alex', engagementId: 'one', form: 'document' };
  const original = creationRecovery(key, () => ({ intent: new CreationIntent<{ id: string }>('/documents', { title: 'Private draft' }) }));
  await original.intent.execute(async <T>() => ({ id: 'saved-once' }) as T);
  const remounted = creationRecovery(key, () => ({ intent: new CreationIntent<{ id: string }>('/documents', {}) }));
  expect(remounted).toBe(original);
  expect(await remounted.intent.execute(async () => { throw new Error('Must not create again'); })).toEqual({ id: 'saved-once' });
  for (const other of [{ ...key, actorId: 'jordan' }, { ...key, engagementId: 'two' }, { ...key, form: 'work' }]) expect(creationRecovery(other, () => ({}))).not.toBe(original);
  clearCreationRecoveries();
  expect(creationRecovery(key, () => ({}))).not.toBe(original);
});

test('late cleanup cannot remove a new explicit creation intent', () => {
  const key = { actorId: 'alex', engagementId: 'one', form: 'work' };
  const original = creationRecovery(key, () => ({}));
  releaseCreationRecovery(key, original);
  const newer = creationRecovery(key, () => ({}));
  releaseCreationRecovery(key, original);
  expect(creationRecovery(key, () => ({}))).toBe(newer);
});
