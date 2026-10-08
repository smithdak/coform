import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { RecoveryConfigurationSchema } from './archive.js';
import { disposalDatabaseAction } from './disposal-host.js';
import { DisposalPlanSchema } from './disposal-plan.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const url = process.env['COFORM_ACTIVATION_TEST_DATABASE_URL'];

test('disposal quarantines and removes the exact restored underscore database without adopting a replacement', { skip: !url, timeout: 30_000 }, async () => {
  const endpoint = new URL(url!); assert.equal(endpoint.hostname, '127.0.0.1');
  const name = `coform_restore_${randomUUID().replaceAll('-', '')}`, operationId = randomUUID(), quarantine = `coform_dispose_${operationId.replaceAll('-', '')}`;
  const admin = postgres(endpoint.href, { max: 1, connect_timeout: 5, onnotice: () => {}, connection: { statement_timeout: 5000, lock_timeout: 2000 } });
  const owned = new Map<string, string>(); const observed: { name: string; oid: string; absent: boolean }[] = [];
  const remember = async (database: string) => { const rows = await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [database]); assert.equal(rows.length, 1); owned.set(database, rows[0]!.oid); return rows[0]!.oid; };
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`); const oid = await remember(name); owned.set(quarantine, oid);
    const identity = await admin.unsafe<{ system: string }[]>('SELECT system_identifier::text AS system FROM pg_control_system()');
    const configuration = RecoveryConfigurationSchema.parse({ version: 1, installationId: 'sql-disposal-fixture', database: { host: '127.0.0.1', port: Number(endpoint.port), name, user: decodeURIComponent(endpoint.username), passwordEnvironment: 'COFORM_DISPOSAL_TEST_PASSWORD' }, roots: [{ id: 'operational', path: '/tmp/unused-disposal-sql-only-root', components: ['artifacts', 'runner', 'temporal', 'configuration'] }], mounts: [], temporal: { directory: '/tmp/unused-disposal-sql-only-root', address: '127.0.0.1:7233', namespace: 'default', databaseFile: 'temporal.db' }, absent: ['harness', 'engineering', 'delivery', 'repositories'].map(component => ({ component, reason: 'not-installed' })), configuration: { environment: ['/tmp/unused-disposal-sql-only-root/env'], harness: [], engineering: [], delivery: [] }, stoppedContainers: [], limits: { maxBytes: 10_000, maxEntries: 100, timeoutMs: 20_000 } });
    // Only the database adapter runs: these parsed plan paths are never created or accessed.
    const plan = DisposalPlanSchema.parse({ version: 1, profile: 'coform-operational-decommission@1', operationId, createdAt: new Date().toISOString(), operatorUid: process.getuid!(), request: { version: 1, configuration, directory: '/tmp/unused-disposal-sql-only-retention', sourceRevision: 'a'.repeat(40), retention: { reason: 'Explicit disposable SQL regression', custodian: 'synthetic operator', reviewAfter: '2099-01-01T00:00:00.000Z', holds: 'none-confirmed-by-operator', archiveDisposition: 'retain-until-separately-reviewed' }, maxDatabaseBytes: 10_000, maxDatabaseEntries: 100, timeoutMs: 20_000 }, archive: '/tmp/unused-disposal-sql-only-archive', archiveDigest: 'a'.repeat(64), archiveId: randomUUID(), database: { systemIdentifier: identity[0]!.system, oid, name, schemaVersion: 4 }, databaseSnapshotDigest: 'a'.repeat(64), quarantinedDatabase: quarantine, sourceInventory: [], sourceInventoryDigest: 'a'.repeat(64), entryIdentities: [], containers: [], targets: [{ id: 'operational', path: '/tmp/unused-disposal-sql-only-root', identity: '1:2:3', parentIdentity: '1:2:3', type: 'directory', disposition: 'remove-operational-copy', quarantine: '/tmp/unused-disposal-sql-only-quarantine' }], effects: [], journalDigest: 'a'.repeat(64), retentionEvidence: { entities: 0, accountingDigest: 'a'.repeat(64), approvalDigest: 'a'.repeat(64) }, removal: 'operational-copies-only', retained: 'archive-lifecycle-authority-delivered-targets-and-effect-tombstones' });
    const limits = { deadline: Date.now() + 20_000, maxEntities: 100, maxBytes: 10_000 }, password = decodeURIComponent(endpoint.password);
    for (const unsupported of ['postgres', 'template0', 'template1', 'a'.repeat(64), 'unsafe/name', 'unsafe";DROP DATABASE postgres;--']) {
      await assert.rejects(disposalDatabaseAction({ ...plan, database: { ...plan.database, name: unsupported } }, password, limits, 'inspect'), /unsupported source database identity/);
    }
    assert.equal(await disposalDatabaseAction(plan, password, limits, 'inspect'), 'original');
    assert.equal(await disposalDatabaseAction(plan, password, limits, 'quarantine'), 'quarantined');
    const quarantined = await admin.unsafe<{ oid: string; connections: boolean }[]>('SELECT oid::text AS oid,datallowconn AS connections FROM pg_database WHERE datname=$1', [quarantine]);
    assert.deepEqual(quarantined.map(row => ({ ...row })), [{ oid, connections: false }]);
    await admin.unsafe(`CREATE DATABASE "${name}"`); const replacementOid = await remember(name); assert.notEqual(replacementOid, oid);
    await assert.rejects(disposalDatabaseAction(plan, password, limits, 'remove'), /different physical database/);
    assert.equal((await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [quarantine]))[0]?.oid, oid);
    // Remove only our separately created replacement before resuming the original plan.
    assert.equal((await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [name]))[0]?.oid, replacementOid);
    await admin.unsafe(`DROP DATABASE "${name}"`);
    assert.equal(await disposalDatabaseAction(plan, password, limits, 'remove'), 'absent');
    assert.equal(await disposalDatabaseAction(plan, password, limits, 'remove'), 'absent');
  } finally {
    try {
      for (const [database, oid] of owned) {
        assert.match(database, /^(?:coform_restore_|coform_dispose_)[a-f0-9]{32}$/); assert.notEqual(database, decodeURIComponent(endpoint.pathname.slice(1)));
        const rows = await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [database]);
        if (rows.length) { assert.equal(rows[0]!.oid, oid, 'Never clean an unowned replacement database'); await admin.unsafe(`DROP DATABASE "${database}"`); }
        assert.equal((await admin.unsafe('SELECT oid FROM pg_database WHERE datname=$1', [database])).length, 0); observed.push({ name: database, oid, absent: true });
      }
      console.log('DISPOSAL_SQL_FIXTURE_CLEANUP ' + JSON.stringify({ databases: observed, dockerCalls: 0, filesystemTargets: 0 }));
    } finally { await admin.end({ timeout: 1 }); }
  }
});
