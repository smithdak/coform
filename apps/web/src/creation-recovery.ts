export interface CreationRecoveryKey { actorId: string; engagementId: string; form: string }
const recoveries = new Map<string, unknown>();
const keyOf = (key: CreationRecoveryKey) => JSON.stringify([key.actorId, key.engagementId, key.form]);

/** Memory only; a session reset drops every retained private form and result. */
export function creationRecovery<T>(key: CreationRecoveryKey, initialize: () => T): T {
  const id = keyOf(key);
  if (!recoveries.has(id)) recoveries.set(id, initialize());
  return recoveries.get(id) as T;
}

export function releaseCreationRecovery(key: CreationRecoveryKey, expected: unknown): void {
  const id = keyOf(key);
  if (recoveries.get(id) === expected) recoveries.delete(id);
}

export function clearCreationRecoveries(): void { recoveries.clear(); }
