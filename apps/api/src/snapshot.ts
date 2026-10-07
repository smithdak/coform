import type { Row, SqlConnection } from '@coform/persistence';

const pointRead = 'SELECT * FROM entities WHERE kind = $1 AND id = $2';
const listReads = new Set([
  'SELECT * FROM entities WHERE kind = $1 ORDER BY created_at, id',
  'SELECT * FROM entities WHERE kind = $1 AND engagement_id = $2 ORDER BY created_at, id',
]);

/** Use only inside one READ ONLY, REPEATABLE READ transaction. This retains
 * rows, never permission decisions, and cannot survive the response lifetime. */
export function entitySnapshotReader(connection: SqlConnection): SqlConnection {
  const reads = new Map<string, Promise<Row[]>>();
  const key = (statement: string, parameters: unknown[]) => JSON.stringify([statement, parameters]);
  return {
    async query<T extends Row>(statement: string, parameters: unknown[] = []): Promise<T[]> {
      // Deliberately exclude locking reads, sessions, time-sensitive records,
      // arbitrary predicates, and mutations from this request-local cache.
      if (statement !== pointRead && !listReads.has(statement)) return connection.query<T>(statement, parameters);
      const address = key(statement, parameters);
      let retained = reads.get(address);
      if (!retained) {
        retained = connection.query(statement, parameters).then(rows => {
          if (listReads.has(statement)) for (const row of rows) {
            const point = key(pointRead, [row['kind'], row['id']]);
            if (!reads.has(point)) reads.set(point, Promise.resolve([row]));
          }
          return rows;
        });
        reads.set(address, retained);
      }
      // A caller cannot alter a later permission check by mutating a returned row.
      return structuredClone(await retained) as T[];
    },
  };
}
