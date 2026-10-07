import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const require = createRequire(new URL('../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../packages/persistence/node_modules/postgres');
const run = promisify(execFile);

test('SIGTERM after the actual HTTPS preview starts cleans its exact proxy, PostgreSQL schema and private files', { skip: !databaseUrl, timeout: 150_000 }, async t => {
  const url = new URL(databaseUrl!);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.search && !url.hash);
  const root = await mkdtemp('/tmp/coform-delivery-proxy-interruption-'), report = join(root, 'report.json');
  const sql = postgres(databaseUrl!, { max: 1, connect_timeout: 5, onnotice: () => {} });
  const sourcePaths = ['scripts/verify-delivery-proxy.ts', 'scripts/delivery-proxy-interruption.test.ts'];
  const hashes = async () => Object.fromEntries(await Promise.all(sourcePaths.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
  const before = await hashes(), started = Date.now();
  let owned: { containerName: string; resourceRoot: string; schemaName: string } | undefined, sent = false;
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/verify-delivery-proxy.ts'], { cwd: resolve('.'), env: { PATH: process.env['PATH'], LANG: 'C', TEST_DATABASE_URL: databaseUrl!, COFORM_DELIVERY_PROXY_REPORT: report, ...(process.env['PLAYWRIGHT_BROWSERS_PATH'] ? { PLAYWRIGHT_BROWSERS_PATH: process.env['PLAYWRIGHT_BROWSERS_PATH'] } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let buffer = '';
  child.stdout.on('data', (chunk: Buffer) => {
    buffer = (buffer + chunk.toString()).slice(-32_768);
    while (buffer.includes('\n')) {
      const split = buffer.indexOf('\n'), line = buffer.slice(0, split); buffer = buffer.slice(split + 1);
      let value: Record<string, unknown>; try { value = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      if (value['event'] !== 'delivery-proxy.started' || sent) continue;
      const { containerName, resourceRoot, schemaName } = value;
      if (typeof containerName !== 'string' || !/^coform-delivery-proxy-[a-f0-9-]{36}$/.test(containerName) || typeof resourceRoot !== 'string' || !/^\/tmp\/coform-delivery-effects-proxy-[a-zA-Z0-9]+$/.test(resourceRoot) || typeof schemaName !== 'string' || !/^coform_effects_[a-f0-9]{32}$/.test(schemaName)) continue;
      owned = { containerName, resourceRoot, schemaName }; sent = child.kill('SIGTERM');
    }
  });
  // Drain diagnostics privately; assertions never print ticket-bearing errors.
  child.stderr.on('data', () => {});
  const graceful = setTimeout(() => child.kill('SIGTERM'), 100_000), forced = setTimeout(() => child.kill('SIGKILL'), 135_000);
  try {
    const [code, signal] = await once(child, 'close') as [number | null, NodeJS.Signals | null];
    assert.ok(sent && owned, 'The interruption must follow the owned proxy startup observation');
    assert.equal(signal, null, 'The child must handle SIGTERM and finish cleanup without forced termination'); assert.equal(code, 1, 'An interrupted verification cannot report success');
    const evidence = JSON.parse(await readFile(report, 'utf8')) as { passed: boolean; interrupted: boolean; cleanup: { passed: boolean; failedResources: string[] } };
    assert.equal(evidence.passed, false); assert.equal(evidence.interrupted, true); assert.deepEqual(evidence.cleanup, { passed: true, failedResources: [] });
    const containers = await run('docker', ['--host', 'unix:///var/run/docker.sock', '--config', root, 'ps', '--all', '--filter', `name=^/${owned.containerName}$`, '--format', '{{.Names}}'], { env: { PATH: process.env['PATH'], LANG: 'C' }, timeout: 10_000, maxBuffer: 10_000 });
    assert.equal(containers.stdout.trim(), '', 'The exact owned proxy must be removed');
    const rows = await sql<{ schema_name: string }[]>`SELECT schema_name FROM information_schema.schemata WHERE schema_name = ${owned.schemaName}`;
    assert.equal(rows.length, 0, 'The exact owned PostgreSQL schema must be removed');
    await assert.rejects(lstat(owned.resourceRoot), { code: 'ENOENT' });
    assert.deepEqual(await hashes(), before);
    const record = { version: 1, observedAt: new Date().toISOString(), passed: true, durationMs: Date.now() - started, sourceHashes: before, signal: 'SIGTERM', interruptedAfter: 'owned-nginx-started', childHandledSignal: true, removed: ['exact-owned-proxy-container', 'exact-owned-postgresql-schema', 'owned-private-resource-root'], browserAcceptance: 'not-run-by-interruption-check', providerCalls: 0, installedChanges: 0 };
    await mkdir('artifacts', { recursive: true }); await writeFile('artifacts/private-delivery-proxy-interruption-report.json', JSON.stringify(record, null, 2) + '\n');
    t.diagnostic(JSON.stringify({ passed: true, durationMs: record.durationMs, signal: record.signal, cleanup: record.removed }));
  } finally {
    clearTimeout(graceful); clearTimeout(forced);
    if (child.exitCode === null && child.signalCode === null) { const closed = once(child, 'close'); child.kill('SIGTERM'); const bound = setTimeout(() => child.kill('SIGKILL'), 15_000); try { await closed; } finally { clearTimeout(bound); } }
    try { await sql.end({ timeout: 5 }); } finally { await rm(root, { recursive: true, force: true }); }
  }
});
