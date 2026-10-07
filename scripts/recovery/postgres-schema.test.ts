import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createDatabase, putEntity, type Database } from '../../packages/persistence/src/index.js';
import { RecoveryConfigurationSchema } from './archive.js';
import { capturePostgresSchemaFingerprint } from './postgres-schema.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const url = process.env['COFORM_SCHEMA_TEST_DATABASE_URL'], container = process.env['COFORM_RECOVERY_TEST_CONTAINER'];
const configuration = (name: string, port: number, user: string) => RecoveryConfigurationSchema.parse({
  version: 1, installationId: 'schema-fingerprint-fixture', database: { host: '127.0.0.1', port, name, user, passwordEnvironment: 'COFORM_SCHEMA_FIXTURE_PASSWORD' },
  roots: [{ id: 'stores', path: '/tmp/coform-schema-fixture-not-read', components: ['artifacts', 'runner', 'temporal', 'configuration'] }], mounts: [],
  temporal: { directory: '/tmp/coform-schema-fixture-not-read/temporal', address: '127.0.0.1:7233', namespace: 'default', databaseFile: 'temporal.db' },
  absent: ['harness', 'engineering', 'delivery', 'repositories'].map(component => ({ component, reason: 'not-installed' })),
  configuration: { environment: ['/tmp/coform-schema-fixture-not-read/private.env'], harness: [], engineering: [], delivery: [] }, stoppedContainers: [],
  limits: { maxBytes: 1_000_000, maxEntries: 1000, timeoutMs: 15_000 },
});

test('schema fingerprint refuses invalid authority, byte bounds and cancelled calls before launching a client', async () => {
  const base = { configuration: configuration('schema-fixture', 5432, 'coform'), password: 'private-unused-fixture-password', operationId: randomUUID() };
  await assert.rejects(capturePostgresSchemaFingerprint({ ...base, operationId: 'bad' }), /^Error: Invalid private/);
  await assert.rejects(capturePostgresSchemaFingerprint({ ...base, configuration: { ...base.configuration, database: { ...base.configuration.database, host: 'remote.invalid' as never } } }), /^Error: Invalid private/);
  await assert.rejects(capturePostgresSchemaFingerprint({ ...base, maxBytes: 100_000_001 }), /^Error: Invalid schema/);
  await assert.rejects(capturePostgresSchemaFingerprint({ ...base, container: '--remote-container' }), /^Error: Invalid private/);
  const abort = new AbortController(); abort.abort(new Error('private cancellation detail must not escape'));
  await assert.rejects(capturePostgresSchemaFingerprint({ ...base, limits: { signal: abort.signal } }), { message: 'Schema fingerprint interrupted' });
  await assert.rejects(capturePostgresSchemaFingerprint({ ...base, limits: { deadline: Date.now() - 1 } }), { message: 'Schema fingerprint deadline exceeded' });
});

test('actual PostgreSQL schema dump detects column storage/statistics/replica identity and retained database metadata', { skip: !url || !container, timeout: 60_000 }, async () => {
  const endpoint = new URL(url!); assert.equal(endpoint.hostname, '127.0.0.1');
  const name = `coform-schema-${randomUUID().replaceAll('-', '')}`, admin = postgres(url!, { max: 1, onnotice: () => {}, connect_timeout: 5 });
  let database: Database | undefined, oid: string | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    oid = (await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [name]))[0]!.oid;
    const target = new URL(endpoint); target.pathname = name; database = await createDatabase({ url: target.href });
    const options = { configuration: configuration(name, Number(endpoint.port), decodeURIComponent(endpoint.username)), password: decodeURIComponent(endpoint.password), operationId: randomUUID(), container: container! };
    const capture = () => capturePostgresSchemaFingerprint({ ...options, limits: { deadline: Date.now() + 15_000 } });
    let before = await capture(); assert.deepEqual(await capture(), before); assert.equal(before.clientMajor, 18); assert.ok(before.bytes > 1000);
    for (const statement of [
      'ALTER TABLE public.entities ALTER COLUMN body SET STORAGE EXTERNAL',
      'ALTER TABLE public.entities ALTER COLUMN body SET STATISTICS 100',
      'ALTER TABLE public.entities REPLICA IDENTITY FULL',
      "COMMENT ON TABLE public.entities IS 'Private fixture comment retained only inside streamed hash'",
      `COMMENT ON DATABASE "${name}" IS 'Private database comment retained only inside streamed hash'`,
      `ALTER DATABASE "${name}" SET search_path='public'`,
      'GRANT SELECT ON public.entities TO PUBLIC',
    ]) {
      await database.query(statement); const after = await capture(); assert.notEqual(after.sha256, before.sha256); before = after;
    }
    assert.deepEqual(await capture(), before);
    // Data and sequence values remain the responsibility of the companion SQL
    // checkpoint. This helper must not be presented as a full database digest.
    await putEntity(database, 'fixture', { id: 'private-row', private: true });
    await database.query("SELECT nextval('public.outbox_sequence_seq')");
    assert.deepEqual(await capture(), before);
    await assert.rejects(capturePostgresSchemaFingerprint({ ...options, maxBytes: 1 }), /Schema fingerprint bound failure/);
    // The disposable Docker fixture may trust loopback connections, so use an
    // absent private database identity to exercise diagnostic redaction.
    const absent = `private-absent-${randomUUID().replaceAll('-', '')}`;
    await assert.rejects(capturePostgresSchemaFingerprint({ ...options, configuration: { ...options.configuration, database: { ...options.configuration.database, name: absent } } }), error => error instanceof Error && error.message === 'Schema fingerprint client failure; inspect trusted PostgreSQL tools privately' && !Object.hasOwn(error, 'cause') && !error.message.includes(absent));
    let unlock!: () => void, locked!: () => void;
    const release = new Promise<void>(resolve => { unlock = resolve; }), ready = new Promise<void>(resolve => { locked = resolve; });
    const lock = database.transaction(async sql => { await sql.query('LOCK TABLE public.entities IN ACCESS EXCLUSIVE MODE'); locked(); await release; });
    const abort = new AbortController();
    try {
      await ready;
      const started = Date.now();
      const outcome = capturePostgresSchemaFingerprint({ ...options, limits: { signal: abort.signal, deadline: Date.now() + 10_000 } }).then(value => ({ value }), error => ({ error: error as unknown }));
      let observed = false;
      while (Date.now() - started < 4000) {
        observed = (await admin.unsafe('SELECT pid FROM pg_stat_activity WHERE datname=$1 AND application_name=$2 AND wait_event_type=$3', [name, 'coform-schema-fingerprint', 'Lock'])).length > 0;
        if (observed) break;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      abort.abort(new Error('private abort reason never returned'));
      const result = await outcome;
      assert.ok(observed, 'Actual read-only dump must be blocked before cancellation');
      assert.ok('error' in result && result.error instanceof Error);
      assert.equal(result.error.message, 'Schema fingerprint interrupted failure; inspect trusted PostgreSQL tools privately');
      assert.ok(Date.now() - started < 5000, 'Cancellation must return within its caller bound');
    } finally { abort.abort(); unlock(); await lock; }
  } finally {
    await database?.close();
    if (oid) {
      const rows = await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [name]);
      assert.equal(rows.length, 1); assert.equal(rows[0]!.oid, oid); assert.match(name, /^coform-schema-[a-f0-9]{32}$/);
      await admin.unsafe(`DROP DATABASE "${name}"`);
    }
    await admin.end();
  }
});
