import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import postgres from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase, supportedDatabaseSchemaVersion, type Database, type SqlConnection } from '../src/index.js';

const migrations = ['0001_foundation.sql', '0002_document_state.sql', '0003_dispatcher.sql', '0004_identity.sql'];
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function previousSchema(sql: SqlConnection, version: number) {
  for (const name of migrations.slice(0, version)) {
    const body = await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
    for (const statement of body.split(';').filter((part) => part.trim())) await sql.query(statement);
  }
}

function own(database: Database): Database { cleanups.push(() => database.close()); return database; }

async function postgresFixture() {
  const schema = `coform_upgrade_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(process.env['TEST_DATABASE_URL']!);
  // The marker permits a direct failed-startup connection-leak check without
  // inspecting or disrupting any unrelated test/service connection.
  const applicationName = `coform_upgrade_${randomUUID()}`;
  url.searchParams.set('application_name', applicationName);
  const raw = postgres(url.href, { max: 1, onnotice: () => undefined, connection: { search_path: schema } });
  await raw.unsafe(`CREATE SCHEMA "${schema}"`);
  cleanups.push(async () => { try { await raw.unsafe(`DROP SCHEMA "${schema}" CASCADE`); } finally { await raw.end(); } });
  const sql: SqlConnection = { async query(statement, parameters = []) { return await raw.unsafe(statement, parameters as never[]) as never; } };
  return { sql, options: { url: url.href, schema }, applicationName };
}

async function seedPreservedRecords(sql: SqlConnection, version: number) {
  await sql.query(`INSERT INTO entities (kind,id,client_id,engagement_id,revision,body) VALUES
    ('artifactVersion','artifact-1','client-1','engagement-1',7,'{"id":"artifact-1","revision":7,"digest":"immutable-evidence"}'),
    ('executionReservation','reservation-1','client-1','engagement-1',1,'{"id":"reservation-1","state":"unknown","reservedCost":12.5}'),
    ('membership','member-1','client-1','engagement-1',3,'{"id":"member-1","revision":3,"role":"member"}')`);
  await sql.query("INSERT INTO sessions (token_hash,actor_id,expires_at) VALUES ('existing-hash','member-1','2099-01-01T00:00:00Z')");
  await sql.query("INSERT INTO outbox (client_id,engagement_id,event_type,aggregate_id,body) VALUES ('client-1','engagement-1','preserved-event','artifact-1','{\"immutable\":true}')");
  await sql.query("INSERT INTO command_receipts (actor_id,idempotency_key,request_hash,result) VALUES ('member-1','original-key','original-request','{\"original\":true}')");
  await sql.query("INSERT INTO operation_journal (id,run_id,idempotency_key,operation,target,fencing_generation,state,receipt) VALUES ('operation-1','run-1','effect-1','integration','repository-1',2,'unknown','{\"attempt\":1}')");
  await sql.query("INSERT INTO document_updates (document_id,revision,actor_id,update_base64) VALUES ('document-1',1,'member-1','aGVsbG8=')");
  if (version >= 2) await sql.query("UPDATE document_updates SET canonical_metadata = '{\"sourceVersion\":1}'");
  if (version >= 3) {
    await sql.query("INSERT INTO dispatcher_consumers (id,binding,binding_digest,cursor) VALUES ('consumer-1','{\"consumerId\":\"consumer-1\"}',$1,1)", ['a'.repeat(64)]);
    await sql.query("INSERT INTO dispatcher_pending_work (consumer_id,work_item_id,client_id,engagement_id,scope,newest_event_sequence) VALUES ('consumer-1','work-1','client-1','engagement-1','{\"clientId\":\"client-1\",\"engagementId\":\"engagement-1\"}',1)");
  }
  if (version >= 4) {
    await sql.query("INSERT INTO identities (issuer,subject,actor_id,email) VALUES ('https://identity.example','stable-subject','member-1','member@example.test')");
    await sql.query("INSERT INTO invitations (id,token_hash,email,issuer,scope,role,channel_ids,invited_by,expires_at) VALUES ('invite-1','invitation-hash','invitee@example.test','https://identity.example','{\"engagementId\":\"engagement-1\"}','member','[\"channel-1\"]','member-1','2099-01-01T00:00:00Z')");
  }
}

async function snapshot(sql: SqlConnection, version: number) {
  const tables = ['entities', 'sessions', 'outbox', 'command_receipts', 'operation_journal'];
  if (version >= 3) tables.push('dispatcher_consumers', 'dispatcher_pending_work');
  if (version >= 4) tables.push('identities', 'invitations');
  const result: Record<string, unknown> = {};
  for (const table of tables) result[table] = await sql.query(`SELECT * FROM ${table} ORDER BY 1,2`);
  result['document_updates'] = await sql.query(`SELECT document_id,revision,actor_id,update_base64,created_at${version >= 2 ? ',canonical_metadata' : ''} FROM document_updates`);
  return result;
}

describe('embedded development schema compatibility', () => {
  it('preserves a previous schema and refuses a future schema without changing it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'coform-upgrade-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const raw = new PGlite(directory);
    await raw.waitReady;
    const sql: SqlConnection = { async query(statement, parameters = []) { return (await raw.query(statement, parameters)).rows as never; } };
    await previousSchema(sql, 1);
    await seedPreservedRecords(sql, 1);
    const before = await snapshot(sql, 1);
    await raw.close();
    const upgraded = await createDatabase({ directory });
    expect(await snapshot(upgraded, 1)).toEqual(before);
    await upgraded.query('INSERT INTO schema_migrations (version) VALUES ($1)', [supportedDatabaseSchemaVersion + 1]);
    await upgraded.close();
    await expect(createDatabase({ directory })).rejects.toThrow('newer than this release');
    const inspect = new PGlite(directory);
    try {
      expect((await inspect.query('SELECT version FROM schema_migrations ORDER BY version')).rows).toHaveLength(5);
      expect((await inspect.query("SELECT body->>'state' AS state FROM entities WHERE kind='executionReservation'")).rows).toEqual([{ state: 'unknown' }]);
    } finally { await inspect.close(); }
  });
});

describe.skipIf(!process.env['TEST_DATABASE_URL'])('supported PostgreSQL schema upgrade rehearsal', () => {
  for (const version of [1, 2, 3, 4]) it(`upgrades schema ${version} without changing records, cursor or uncertain effects`, async () => {
    const fixture = await postgresFixture();
    await previousSchema(fixture.sql, version);
    await seedPreservedRecords(fixture.sql, version);
    const before = await snapshot(fixture.sql, version);
    const history = await fixture.sql.query('SELECT * FROM schema_migrations ORDER BY version');
    const upgraded = own(await createDatabase(fixture.options));
    expect(await snapshot(upgraded, version)).toEqual(before);
    expect(await upgraded.query('SELECT * FROM schema_migrations WHERE version <= $1 ORDER BY version', [version])).toEqual(history);
    expect(await upgraded.query('SELECT version FROM schema_migrations ORDER BY version')).toEqual([1, 2, 3, 4].map((value) => ({ version: value })));
    expect(await upgraded.query('SELECT count(*)::int AS count FROM identities')).toEqual([{ count: version >= 4 ? 1 : 0 }]);
    // Startup is a no-op for already applied migrations, including timestamps.
    const finalHistory = await upgraded.query('SELECT * FROM schema_migrations ORDER BY version');
    const restarted = own(await createDatabase(fixture.options));
    expect(await restarted.query('SELECT * FROM schema_migrations ORDER BY version')).toEqual(finalHistory);
    expect(await snapshot(restarted, version)).toEqual(before);
    expect(await restarted.query("INSERT INTO outbox (client_id,engagement_id,event_type,aggregate_id,body) VALUES ('client-1','engagement-1','new-event','artifact-1','{}') RETURNING sequence::text")).toEqual([{ sequence: '2' }]);
  });

  it('rolls back all pending migrations on SQL failure, closes startup connections and permits exact retry', async () => {
    const fixture = await postgresFixture();
    await previousSchema(fixture.sql, 1);
    await seedPreservedRecords(fixture.sql, 1);
    const before = await snapshot(fixture.sql, 1);
    // An incompatible preexisting object causes migration 3 to fail after
    // migration 2 has changed both schema and ledger inside the same transaction.
    await fixture.sql.query('CREATE TABLE dispatcher_consumers (id integer PRIMARY KEY)');
    await expect(createDatabase(fixture.options)).rejects.toThrow();
    expect(await fixture.sql.query('SELECT version FROM schema_migrations ORDER BY version')).toEqual([{ version: 1 }]);
    expect(await fixture.sql.query("SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='document_updates' AND column_name='canonical_metadata'", [fixture.options.schema])).toEqual([]);
    expect(await snapshot(fixture.sql, 1)).toEqual(before);
    expect(await fixture.sql.query('SELECT count(*)::int AS count FROM pg_stat_activity WHERE application_name=$1 AND pid<>pg_backend_pid()', [fixture.applicationName])).toEqual([{ count: 0 }]);
    await fixture.sql.query('DROP TABLE dispatcher_consumers');
    const retried = own(await createDatabase(fixture.options));
    expect(await snapshot(retried, 1)).toEqual(before);
    expect(await retried.query('SELECT max(version)::int AS version FROM schema_migrations')).toEqual([{ version: 4 }]);
  });

  for (const versions of [[1, 2, 3, 4, 5], [1, 3], [-1, 1]]) it(`refuses unsupported history ${versions.join(',')} without schema or data changes`, async () => {
    const fixture = await postgresFixture();
    await previousSchema(fixture.sql, 1);
    await seedPreservedRecords(fixture.sql, 1);
    await fixture.sql.query('DELETE FROM schema_migrations');
    for (const version of versions) await fixture.sql.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
    const history = await fixture.sql.query('SELECT * FROM schema_migrations ORDER BY version');
    const before = await snapshot(fixture.sql, 1);
    await expect(createDatabase(fixture.options)).rejects.toThrow(/newer than this release|history is incomplete/);
    expect(await fixture.sql.query('SELECT * FROM schema_migrations ORDER BY version')).toEqual(history);
    expect(await snapshot(fixture.sql, 1)).toEqual(before);
    expect(await fixture.sql.query("SELECT to_regclass('identities') AS table_name")).toEqual([{ table_name: null }]);
  });

  it('serializes concurrent service startups into one upgrade without changing original receipts', async () => {
    const fixture = await postgresFixture();
    await previousSchema(fixture.sql, 2);
    await seedPreservedRecords(fixture.sql, 2);
    const before = await snapshot(fixture.sql, 2);
    const databases = await Promise.all(Array.from({ length: 4 }, async () => own(await createDatabase(fixture.options))));
    for (const database of databases) {
      expect(await snapshot(database, 2)).toEqual(before);
      expect(await database.query('SELECT version FROM schema_migrations ORDER BY version')).toEqual([1, 2, 3, 4].map((version) => ({ version })));
    }
  });

  it('rolls back after the actual startup process is killed mid-migration and allows a clean restart', async () => {
    const fixture = await postgresFixture();
    await previousSchema(fixture.sql, 1);
    await seedPreservedRecords(fixture.sql, 1);
    const before = await snapshot(fixture.sql, 1);
    // Pause inside the third migration, after its DDL and migration 2. Kill the
    // actual startup process; the database must roll back its open transaction.
    await fixture.sql.query(`CREATE FUNCTION pause_upgrade() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.version=3 THEN PERFORM pg_sleep(30); END IF; RETURN NEW; END $$`);
    await fixture.sql.query('CREATE TRIGGER pause_upgrade BEFORE INSERT ON schema_migrations FOR EACH ROW EXECUTE FUNCTION pause_upgrade()');
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      `import { createDatabase } from ${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)};
      const database = await createDatabase(JSON.parse(process.env.COFORM_UPGRADE_FIXTURE)); await database.close();`,
    ], { env: { ...process.env, COFORM_UPGRADE_FIXTURE: JSON.stringify(fixture.options) }, stdio: 'ignore' });
    const exited = once(child, 'exit');
    try {
      let reachedMigration = false;
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const waiting = await fixture.sql.query<{ pid: number }>("SELECT pid FROM pg_stat_activity WHERE application_name=$1 AND pid<>pg_backend_pid() AND wait_event='PgSleep'", [fixture.applicationName]);
        if (waiting[0]) { reachedMigration = true; break; }
        if (child.exitCode !== null) throw new Error('Upgrade child exited before the interruption point');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(reachedMigration).toBe(true);
      expect(child.kill('SIGKILL')).toBe(true);
      expect(await exited).toEqual([null, 'SIGKILL']);
    } finally { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; } }
    // The server can still be executing pg_sleep after the client process dies.
    // Cancel just that known fixture backend so it observes the closed socket.
    // No application code or pool survives to mask a partial commit.
    await fixture.sql.query('SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE application_name=$1 AND pid<>pg_backend_pid()', [fixture.applicationName]);
    expect(await fixture.sql.query('SELECT version FROM schema_migrations ORDER BY version')).toEqual([{ version: 1 }]);
    expect(await fixture.sql.query("SELECT to_regclass('dispatcher_consumers') AS table_name")).toEqual([{ table_name: null }]);
    expect(await snapshot(fixture.sql, 1)).toEqual(before);
    await fixture.sql.query('DROP TRIGGER pause_upgrade ON schema_migrations');
    const restarted = own(await createDatabase(fixture.options));
    expect(await restarted.query('SELECT max(version)::int AS version FROM schema_migrations')).toEqual([{ version: 4 }]);
    expect(await snapshot(restarted, 1)).toEqual(before);
  }, 15_000);
});
