import { createRequire } from 'node:module';
import type { Database, Row, SqlConnection } from '../../packages/persistence/src/index.js';
import type { ActivationLimits } from './activation-state.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');

/** Operator connection without application startup, seeding, schema creation or
 * migrations. The source is read-only at PostgreSQL's session boundary too. */
export function openActivationDatabase(input: { url: string; role: 'source' | 'replacement'; limits: ActivationLimits }): Database {
  const parsed = new URL(input.url);
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || parsed.hostname !== '127.0.0.1' || parsed.search || parsed.hash || !parsed.username || !parsed.password || !parsed.pathname.slice(1)) throw new Error('Activation requires an explicit private loopback database binding');
  if (input.role === 'replacement' && !/^coform_restore_[a-z0-9_]{8,48}$/.test(decodeURIComponent(parsed.pathname.slice(1)))) throw new Error('Replacement must be a distinct coform_restore_<unique-suffix> database');
  const sql = postgres(input.url, {
    max: 1, connect_timeout: 5, idle_timeout: 5, onnotice: () => {},
    connection: { application_name: 'coform-offline-activation', default_transaction_read_only: input.role === 'source', statement_timeout: 10_000, lock_timeout: 2000 },
    types: { json: { to: 114, from: [114, 3802], serialize: (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value), parse: (value: string) => JSON.parse(value) as unknown } },
  });
  let ended = false;
  function bounded() {
    input.limits.signal?.throwIfAborted();
    if (Date.now() >= input.limits.deadline || ended) throw new Error('Activation database connection deadline expired or was closed');
  }
  const stop = () => { ended = true; void sql.end({ timeout: 0 }).catch(() => {}); };
  const timer = setTimeout(stop, Math.max(1, input.limits.deadline - Date.now())); timer.unref();
  input.limits.signal?.addEventListener('abort', stop, { once: true });
  const connection = (executor: Pick<typeof sql, 'unsafe'>): SqlConnection => ({
    async query<T extends Row>(statement: string, parameters: unknown[] = []) {
      bounded();
      const result = await executor.unsafe(statement, parameters as never[]);
      bounded(); return result as unknown as T[];
    },
  });
  return {
    kind: 'postgres', ...connection(sql),
    async transaction<T>(action: (transaction: SqlConnection) => Promise<T>): Promise<T> {
      bounded();
      return await sql.begin(async transaction => {
        const result = await action(connection(transaction)); bounded(); return result;
      }) as T;
    },
    async close() {
      ended = true; clearTimeout(timer); input.limits.signal?.removeEventListener('abort', stop);
      await sql.end({ timeout: 1 });
    },
  };
}
