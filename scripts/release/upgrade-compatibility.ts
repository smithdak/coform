import type { Database } from '../../packages/persistence/src/index.js';
import { bounded, digest } from './common.js';
import type { UpgradeDatabaseState, UpgradeStateLimits } from './upgrade-state.js';

/** API startup rewrites service metadata timestamps. Record the complete entity
 * row content separately so forward health validation can permit only that
 * timestamp column without waiving any body/index/authority/accounting value.
 * This projection is never used by the original-release restoration bridge. */
export async function upgradeEntityContent(database: Database, limits: UpgradeStateLimits): Promise<string> {
  bounded(limits);
  const size = (await database.query<{ rows: number; bytes: string }>("SELECT count(*)::int AS rows,COALESCE(sum(octet_length((to_jsonb(e)-'updated_at')::text)),0)::text AS bytes FROM public.entities e"))[0]!;
  if (size.rows > limits.maxRows || Number(size.bytes) > limits.maxBytes) throw new Error('Upgrade entity content exceeds its declared bound');
  const rows = await database.query<{ body: string }>("SELECT (to_jsonb(e)-'updated_at')::text AS body FROM public.entities e ORDER BY (to_jsonb(e)-'updated_at')::text LIMIT $1", [limits.maxRows + 1]);
  if (rows.length !== size.rows) throw new Error('Upgrade entity content changed during capture');
  bounded(limits); return digest(rows.map(row => row.body));
}
export function assertUpgradeForwardPreservation(before: UpgradeDatabaseState, after: UpgradeDatabaseState, beforeEntities: string, afterEntities: string): void {
  const stable = (value: UpgradeDatabaseState) => ({ database: value.database, versions: value.versions, schemaDigest: value.schemaDigest, sequences: value.sequences, tables: value.tables.filter(table => table.name !== 'entities') });
  if (digest(stable(before)) !== digest(stable(after)) || beforeEntities !== afterEntities) throw new Error('Candidate changed schema, authority, accounting, recorded operations or other data; reviewed schema4 forward-preservation gate failed');
}
