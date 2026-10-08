import { PGlite } from '@electric-sql/pglite';
import postgres from 'postgres';
import { readFile } from 'node:fs/promises';

export { createFileBlobStore, BlobStoreError } from './blob-store.js';
export type { BlobScope, BlobReference, FileBlobStore } from './blob-store.js';

export type Row = Record<string, unknown>;
export interface SqlConnection {
  query<T extends Row = Row>(query: string, parameters?: unknown[]): Promise<T[]>;
}
export interface Database extends SqlConnection {
  transaction<T>(action: (transaction: SqlConnection) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  kind: 'postgres' | 'pglite';
}

// Versions are an append-only prefix. Starting an older binary must not silently
// reopen a database migrated by a newer release.
const migrationFiles = ['0001_foundation.sql', '0002_document_state.sql', '0003_dispatcher.sql', '0004_identity.sql'] as const;
export const supportedDatabaseSchemaVersion = migrationFiles.length;

function assertMigrationHistory(versions: number[]): void {
  if (versions.some((version) => version > supportedDatabaseSchemaVersion)) {
    throw new Error(`Database schema is newer than this release supports (maximum ${supportedDatabaseSchemaVersion}); use the matching release or the verified restore procedure.`);
  }
  if (versions.some((version, index) => version !== index + 1)) {
    throw new Error('Database migration history is incomplete or invalid; preserve the database for operator recovery.');
  }
}

/** Both adapters execute the same PostgreSQL migrations and parameterized queries. */
export async function createDatabase(options: { url?: string; directory?: string; schema?: string } = {}): Promise<Database> {
  let database: Database;
  if (options.url) {
    if (options.schema && !/^[a-z_][a-z0-9_]*$/.test(options.schema)) throw new Error('Invalid database schema identifier');
    const sql = postgres(options.url, {
      max: 10, onnotice: () => undefined,
      // Repository parameters already encode JSON for the PostgreSQL wire protocol.
      // postgres.js normally JSON.stringify()s even strings after Describe infers
      // a jsonb OID, which would persist an escaped JSON string instead of an object.
      types: { json: {
        to: 114, from: [114, 3802],
        serialize: (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value),
        parse: (value: string) => JSON.parse(value) as unknown,
      } },
      ...(options.schema ? { connection: { search_path: options.schema } } : {}),
    });
    const connection = (executor: Pick<typeof sql, 'unsafe'>): SqlConnection => ({
      async query<T extends Row>(statement: string, parameters: unknown[] = []) {
        return await executor.unsafe(statement, parameters as never[]) as unknown as T[];
      },
    });
    database = {
      kind: 'postgres', ...connection(sql),
      async transaction<T>(action: (transaction: SqlConnection) => Promise<T>): Promise<T> {
        return await sql.begin(async (transaction) => action(connection(transaction))) as T;
      },
      async close() { await sql.end(); },
    };
  } else {
    const client = new PGlite(options.directory ?? 'memory://');
    await client.waitReady;
    const connection = (executor: Pick<PGlite, 'query'>): SqlConnection => ({
      async query<T extends Row>(statement: string, parameters: unknown[] = []) {
        return (await executor.query<T>(statement, parameters)).rows;
      },
    });
    database = {
      kind: 'pglite', ...connection(client),
      transaction: (action) => client.transaction((transaction) => action(connection(transaction))),
      close: () => client.close(),
    };
  }
  try {
    if (options.url && options.schema) await database.query(`CREATE SCHEMA IF NOT EXISTS "${options.schema}"`);
    const migrations = await Promise.all(migrationFiles.map((name) => readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8')));
    await database.transaction(async (transaction) => {
      // Read history only after serializing startup across application instances.
      await transaction.query('SELECT pg_advisory_xact_lock(782813)');
      const [existing] = await transaction.query<{ present: boolean }>("SELECT to_regclass('schema_migrations') IS NOT NULL AS present");
      const versions = existing?.present
        ? (await transaction.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')).map((row) => row.version)
        : [];
      assertMigrationHistory(versions);
      // Every pending migration and its ledger entry commit together. Migrations
      // intentionally contain no dollar-quoted procedure bodies.
      for (const migration of migrations.slice(versions.length)) {
        for (const statement of migration.split(';').filter((part) => part.trim())) await transaction.query(statement);
      }
      const resultingVersions = (await transaction.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')).map((row) => row.version);
      assertMigrationHistory(resultingVersions);
      if (resultingVersions.length !== supportedDatabaseSchemaVersion) throw new Error('Database migration did not record the expected schema version.');
    });
    return database;
  } catch (error) {
    // A failed startup has no caller to own the pool or embedded database handle.
    await database.close().catch(() => undefined);
    throw error;
  }
}

export interface StoredEntity extends Row {
  id: string;
  kind: string;
  client_id: string;
  engagement_id: string;
  revision: number;
  body: Row;
}

export async function getEntity<T>(sql: SqlConnection, kind: string, id: string, lock = false): Promise<T | undefined> {
  const rows = await sql.query<StoredEntity>(
    `SELECT * FROM entities WHERE kind = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`, [kind, id]);
  return rows[0]?.body as T | undefined;
}

export async function listEntities<T>(sql: SqlConnection, kind: string, engagementId?: string): Promise<T[]> {
  const rows = await sql.query<StoredEntity>(
    `SELECT * FROM entities WHERE kind = $1${engagementId ? ' AND engagement_id = $2' : ''} ORDER BY created_at, id`,
    engagementId ? [kind, engagementId] : [kind]);
  return rows.map((row) => row.body as T);
}

export async function putEntity<T extends {
  id: string; revision?: number | undefined; scope?: { clientId: string; engagementId: string };
}>(sql: SqlConnection, kind: string, value: T, immutable = false): Promise<void> {
  await sql.query(
    `INSERT INTO entities (kind,id,client_id,engagement_id,revision,body)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)
     ${immutable ? '' : 'ON CONFLICT (kind,id) DO UPDATE SET client_id = EXCLUDED.client_id, engagement_id = EXCLUDED.engagement_id, revision = EXCLUDED.revision, body = EXCLUDED.body, updated_at = now()'}`,
    [kind, value.id, value.scope?.clientId ?? '', value.scope?.engagementId ?? '', value.revision ?? 1, JSON.stringify(value)]);
}

export async function appendEvent(sql: SqlConnection, event: {
  type: string; scope: { clientId: string; engagementId: string }; aggregateId: string; payload: unknown;
}): Promise<string> {
  // Cursor consumers must never advance past an uncommitted lower sequence from
  // another engagement. Hold this short publication lock through transaction
  // commit so sequence allocation has the same order as committed visibility.
  await sql.query('SELECT pg_advisory_xact_lock(782815)');
  const rows = await sql.query<{ sequence: string }>(
    'INSERT INTO outbox (client_id,engagement_id,event_type,aggregate_id,body) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING sequence::text',
    [event.scope.clientId, event.scope.engagementId, event.type, event.aggregateId, JSON.stringify(event)]);
  return rows[0]!.sequence;
}
