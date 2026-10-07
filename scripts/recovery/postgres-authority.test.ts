import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createDatabase, type Database } from '../../packages/persistence/src/index.js';
import { assertStockPostgresAuthority } from './postgres-authority.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const url = process.env['COFORM_ACTIVATION_TEST_DATABASE_URL'];

test('stock archive SQL authority accepts equivalent defaults and refuses ownership, grants, RLS and policy changes', { skip: !url, timeout: 30_000 }, async () => {
  const source = new URL(url!); assert.equal(source.hostname, '127.0.0.1');
  const name = `coform_authority_${randomUUID().replaceAll('-', '')}`, role = decodeURIComponent(source.username), quotedRole = `"${role.replaceAll('"', '""')}"`;
  const admin = postgres(source.href, { max: 1, onnotice: () => {} }); let database: Database | undefined, oid: string | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`); oid = (await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [name]))[0]!.oid;
    source.pathname = name; database = await createDatabase({ url: source.href });
    const inspect = () => database!.transaction(async sql => { await sql.query('SET TRANSACTION READ ONLY'); await assertStockPostgresAuthority(sql, role); });
    await inspect();
    for (const [mutation, undo] of [
      ['GRANT SELECT ON public.entities TO PUBLIC', 'REVOKE SELECT ON public.entities FROM PUBLIC'],
      ['GRANT SELECT(body) ON public.entities TO PUBLIC', 'REVOKE SELECT(body) ON public.entities FROM PUBLIC'],
      ['GRANT USAGE ON SEQUENCE public.outbox_sequence_seq TO PUBLIC', 'REVOKE USAGE ON SEQUENCE public.outbox_sequence_seq FROM PUBLIC'],
      ['GRANT CREATE ON SCHEMA public TO PUBLIC', 'REVOKE CREATE ON SCHEMA public FROM PUBLIC'],
      [`GRANT CREATE ON DATABASE "${name}" TO PUBLIC`, `REVOKE CREATE ON DATABASE "${name}" FROM PUBLIC`],
      ['ALTER TABLE public.entities OWNER TO pg_monitor', `ALTER TABLE public.entities OWNER TO ${quotedRole}`],
      [`ALTER DATABASE "${name}" OWNER TO pg_monitor`, `ALTER DATABASE "${name}" OWNER TO ${quotedRole}`],
      ['ALTER SCHEMA public OWNER TO pg_monitor', 'ALTER SCHEMA public OWNER TO pg_database_owner'],
      ['REVOKE USAGE ON TYPE public.entities FROM PUBLIC', 'GRANT USAGE ON TYPE public.entities TO PUBLIC'],
      ['ALTER TABLE public.entities ENABLE ROW LEVEL SECURITY', 'ALTER TABLE public.entities DISABLE ROW LEVEL SECURITY'],
      ['CREATE POLICY candidate_policy ON public.entities USING (true)', 'DROP POLICY candidate_policy ON public.entities'],
      ['ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC', 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM PUBLIC'],
    ] as const) {
      await database.query(mutation); await assert.rejects(inspect(), /Custom SQL/); await database.query(undo); await inspect();
    }
    await assert.rejects(database.transaction(sql => assertStockPostgresAuthority(sql, 'another-operator')), /Custom SQL database ownership/);
  } finally {
    await database?.close();
    const rows = await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [name]);
    if (rows.length) { assert.equal(rows[0]!.oid, oid); assert.match(name, /^coform_authority_[a-f0-9]{32}$/); await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`); }
    await admin.end();
  }
});
