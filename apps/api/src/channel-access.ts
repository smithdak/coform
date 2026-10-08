import { DomainError } from '@coform/domain';
import type { SqlConnection } from '@coform/persistence';

// Each walk gets a distinct connection facade. No authorization result or
// channel trace survives the walk, transaction, or concurrent request.
const observations = new WeakMap<SqlConnection, Set<string>>();
export function observeAuthorizedChannel(sql: SqlConnection, channelId: string): void {
  observations.get(sql)?.add(channelId);
}

export async function traceChannelAuthority(sql: SqlConnection, action: (reader: SqlConnection) => Promise<void>): Promise<{ channels: Set<string>; authorized: boolean }> {
  const reader: SqlConnection = { query: (query, parameters) => sql.query(query, parameters) };
  const channels = new Set<string>();
  observations.set(reader, channels);
  try {
    await action(reader);
    return { channels, authorized: true };
  } catch (error) {
    // Denied current authority stops work. Broken provenance, source outages,
    // and infrastructure errors instead abort the entire ACL transaction.
    if (error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH'].includes(error.code) || error instanceof Error && 'status' in error && [403, 404].includes(Number(error.status))) return { channels, authorized: false };
    throw error;
  } finally {
    observations.delete(reader);
  }
}
