import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { openActivationDatabase } from './activation-database.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const url = process.env['COFORM_ACTIVATION_TEST_DATABASE_URL'];
const limits = () => ({ maxBytes: 1_000_000, maxEntities: 1000, deadline: Date.now() + 20_000 });

test('operator connections reject remote and ambiguous database bindings before connecting', () => {
  for (const value of ['postgres://owner:secret@remote.invalid/coform', 'postgres://owner:secret@127.0.0.1/coform?sslmode=disable', 'postgres://owner@127.0.0.1/coform']) assert.throws(() => openActivationDatabase({ url: value, role: 'source', limits: limits() }));
  assert.throws(() => openActivationDatabase({ url: 'postgres://owner:secret@127.0.0.1/coform', role: 'replacement', limits: limits() }), /distinct/);
});

test('actual operator source connection cannot mutate or migrate and cancellation rolls back a replacement transaction', { skip: !url }, async () => {
  assert.equal(new URL(url!).hostname, '127.0.0.1');
  const admin = postgres(url!, { max: 1, onnotice: () => {} });
  const name = `coform_restore_${randomUUID().replaceAll('-', '')}`;
  await admin.unsafe(`CREATE DATABASE "${name}"`);
  const endpoint = new URL(url!); endpoint.pathname = name;
  const source = openActivationDatabase({ url: endpoint.href, role: 'source', limits: limits() });
  const abort = new AbortController();
  const replacement = openActivationDatabase({ url: endpoint.href, role: 'replacement', limits: { ...limits(), signal: abort.signal } });
  try {
    assert.equal((await source.query<{ tables: number }>("SELECT count(*)::int AS tables FROM pg_tables WHERE schemaname='public'"))[0]!.tables, 0, 'Opening a source must not create application schema');
    await assert.rejects(source.query('CREATE TABLE accidental_mutation(id int)'), /read-only/);
    await replacement.query('CREATE TABLE fixture(id int)');
    const started = Date.now();
    const pending = replacement.transaction(async sql => {
      await sql.query('INSERT INTO fixture(id) VALUES(1)');
      const request = sql.query('SELECT pg_sleep(10)');
      setTimeout(() => abort.abort(), 25);
      await request;
    });
    await assert.rejects(pending);
    assert.ok(Date.now() - started < 2000, 'Cancellation terminates the outstanding SQL request without waiting for its ten-second statement limit');
    assert.equal((await source.query<{ count: number }>('SELECT count(*)::int AS count FROM fixture'))[0]!.count, 0, 'Cancelled transaction cannot partially publish');
  } finally {
    await source.close(); await replacement.close();
    await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`); await admin.end();
  }
});
