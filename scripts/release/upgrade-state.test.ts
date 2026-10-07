import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createDatabase, putEntity, type Database } from '../../packages/persistence/src/index.js';
import { openActivationDatabase } from '../recovery/activation-database.js';
import { assertUpgradeStateUnchanged, captureUpgradeDatabaseState } from './upgrade-state.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const url = process.env['COFORM_UPGRADE_TEST_DATABASE_URL'];
const limits = () => ({ maxRows: 10_000, maxEntities: 10_000, maxBytes: 10_000_000, deadline: Date.now() + 30_000 });

test('actual upgrade checkpoint includes every entity timestamp, recovery receipt, identity, revoked authority and unknown hold', { skip: !url }, async () => {
  assert.equal(new URL(url!).hostname, '127.0.0.1');
  const admin = postgres(url!, { max: 1, onnotice: () => {} }), name = `coform_upgrade_${randomUUID().replaceAll('-', '')}`;
  let writer: Database | undefined, reader: Database | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`); const target = new URL(url!); target.pathname = name;
    writer = await createDatabase({ url: target.href }); reader = openActivationDatabase({ url: target.href, role: 'source', limits: limits() });
    await putEntity(writer, 'budget-reservation', { id: 'unknown-cost', status: 'uncertain', costMinor: 25, parentAllocationId: 'retained-parent' });
    await putEntity(writer, 'source-revocation', { id: 'revoked-source', revokedAt: '2026-01-01T00:00:00Z' });
    await putEntity(writer, 'recovery-activation', { id: 'retained-receipt', immutableTruth: 'completed-once' });
    await writer.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', ['https://fixture.invalid', 'owner', 'owner', 'owner@example.invalid']);
    const before = await captureUpgradeDatabaseState(reader, limits()); assert.equal(before.tables.length, 12);
    assertUpgradeStateUnchanged(before, await captureUpgradeDatabaseState(reader, limits()));
    await writer.query("UPDATE entities SET updated_at=updated_at+interval '1 second' WHERE kind='budget-reservation' AND id='unknown-cost'");
    async function afterState() { return captureUpgradeDatabaseState(reader!, limits()); }
    let after = await afterState();
    assert.throws(() => assertUpgradeStateUnchanged(before, after), /changed database state/);
    assert.notEqual(before.digest, after.digest);
    await writer.query("UPDATE entities SET updated_at=updated_at-interval '1 second' WHERE kind='budget-reservation' AND id='unknown-cost'");
    assert.deepEqual(await afterState(), before);
    await writer.query("UPDATE entities SET body=jsonb_set(body,'{immutableTruth}','\"rewritten\"') WHERE kind='recovery-activation'");
    after = await afterState(); assert.throws(() => assertUpgradeStateUnchanged(before, after), /changed database state/);
    await assert.rejects(reader.query('DELETE FROM public.entities'), /read-only/);
  } finally {
    await reader?.close(); await writer?.close(); await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); await admin.end();
  }
});

test('sequence allocation, schema changes, unknown tables, corruption and capture bounds refuse an unchanged-state bridge', { skip: !url }, async () => {
  assert.equal(new URL(url!).hostname, '127.0.0.1');
  const admin = postgres(url!, { max: 1, onnotice: () => {} }), name = `coform_upgrade_${randomUUID().replaceAll('-', '')}`;
  let database: Database | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`); const target = new URL(url!); target.pathname = name; database = await createDatabase({ url: target.href });
    const before = await captureUpgradeDatabaseState(database, limits());
    await database.query("SELECT nextval('public.outbox_sequence_seq')");
    const allocated = await captureUpgradeDatabaseState(database, limits()); assert.notEqual(before.digest, allocated.digest); assert.notEqual(before.sequences[0]!.isCalled, allocated.sequences[0]!.isCalled);
    await database.query('ALTER TABLE public.entities ADD COLUMN candidate_metadata text');
    const changed = await captureUpgradeDatabaseState(database, limits()); assert.notEqual(allocated.schemaDigest, changed.schemaDigest);
    await database.query('CREATE TABLE public.unaccounted(id int)'); await assert.rejects(captureUpgradeDatabaseState(database, limits()), /unknown or missing/); await database.query('DROP TABLE public.unaccounted');
    await database.query('CREATE SCHEMA candidate_extra'); await database.query('CREATE TABLE candidate_extra.hidden(id int)');
    await assert.rejects(captureUpgradeDatabaseState(database, limits()), /unsupported secondary/); await database.query('DROP SCHEMA candidate_extra CASCADE');
    await database.query("CREATE TYPE public.candidate_mode AS ENUM ('changed')");
    await assert.rejects(captureUpgradeDatabaseState(database, limits()), /unsupported custom types/); await database.query('DROP TYPE public.candidate_mode');
    await database.query('CREATE FUNCTION public.candidate_behavior() RETURNS int LANGUAGE SQL AS $$ SELECT 1 $$');
    await assert.rejects(captureUpgradeDatabaseState(database, limits()), /unsupported custom objects in pg_proc/); await database.query('DROP FUNCTION public.candidate_behavior()');
    const beforeComment = await captureUpgradeDatabaseState(database, limits());
    await database.query("COMMENT ON COLUMN public.entities.body IS 'Retained business provenance'");
    assert.notEqual(beforeComment.schemaDigest, (await captureUpgradeDatabaseState(database, limits())).schemaDigest);
    await database.query('COMMENT ON COLUMN public.entities.body IS NULL'); assert.deepEqual(await captureUpgradeDatabaseState(database, limits()), beforeComment);
    await database.query(`COMMENT ON DATABASE "${name}" IS 'Retained installation provenance'`);
    assert.notEqual(beforeComment.schemaDigest, (await captureUpgradeDatabaseState(database, limits())).schemaDigest);
    await database.query(`COMMENT ON DATABASE "${name}" IS NULL`); assert.deepEqual(await captureUpgradeDatabaseState(database, limits()), beforeComment);
    await database.query('CREATE STATISTICS public.candidate_statistics ON kind,id FROM public.entities');
    await assert.rejects(captureUpgradeDatabaseState(database, limits()), /unsupported custom objects in pg_statistic_ext/); await database.query('DROP STATISTICS public.candidate_statistics');
    for (const [mutation, undo] of [
      ['ALTER TABLE public.entities ALTER COLUMN body SET STORAGE EXTERNAL', 'ALTER TABLE public.entities ALTER COLUMN body SET STORAGE EXTENDED'],
      ['ALTER TABLE public.entities ALTER COLUMN body SET STATISTICS 100', 'ALTER TABLE public.entities ALTER COLUMN body SET STATISTICS -1'],
      ['ALTER TABLE public.entities REPLICA IDENTITY FULL', 'ALTER TABLE public.entities REPLICA IDENTITY DEFAULT'],
      ["ALTER TABLE public.entities ALTER COLUMN body SET COMPRESSION pglz", "ALTER TABLE public.entities ALTER COLUMN body SET COMPRESSION default"],
      ['ALTER TABLE public.entities ALTER COLUMN body SET (n_distinct=100)', 'ALTER TABLE public.entities ALTER COLUMN body RESET (n_distinct)'],
    ]) {
      const original = await captureUpgradeDatabaseState(database, limits()); await database.query(mutation!);
      assert.notEqual(original.schemaDigest, (await captureUpgradeDatabaseState(database, limits())).schemaDigest); await database.query(undo!);
    }
    const beforeSettings = await captureUpgradeDatabaseState(database, limits());
    await database.query(`ALTER DATABASE "${name}" SET search_path='pg_catalog'`);
    const changedSettings = await captureUpgradeDatabaseState(database, limits()); assert.notEqual(beforeSettings.schemaDigest, changedSettings.schemaDigest);
    await database.query(`ALTER DATABASE "${name}" RESET search_path`);
    // PostgreSQL may retain an empty settings row after RESET; that remains a
    // catalog change and cannot be silently waived by the recovery bridge.
    await assert.rejects(captureUpgradeDatabaseState(database, { ...limits(), maxBytes: 10 }), /bound/);
    await database.query('DELETE FROM public.schema_migrations WHERE version=2'); await assert.rejects(captureUpgradeDatabaseState(database, limits()), /exact schema 4/);
  } finally { await database?.close(); await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); await admin.end(); }
});
