import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { test } from 'node:test';

const databaseUrl = process.env['COFORM_ONBOARDING_TEST_DATABASE_URL'];
const require = createRequire(new URL('../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../packages/persistence/node_modules/postgres');
async function occupied() {
  const server = createServer(); await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  return { port: address.port, close: () => new Promise<void>((ready, reject) => server.close(error => error ? reject(error) : ready())) };
}
async function run(environment: Record<string, string>, proxy = false) {
  const child = spawn(process.execPath, ['--import', 'tsx', proxy ? 'scripts/private-proxy-fixture.ts' : 'scripts/onboarding-fixture.ts'], {
    cwd: resolve('.'), env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', NODE_ENV: 'test', COFORM_ONBOARDING_TEST_DATABASE_URL: databaseUrl!, ...environment }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '', interrupted = false;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data: Buffer) => {
    output = (output + data.toString()).slice(-32_768);
    if (proxy && !interrupted && output.includes('Isolated HTTPS proxy preparing owned loopback resources.')) { interrupted = true; child.kill('SIGTERM'); }
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 25_000);
  try { const [code, signal] = await once(child, 'close') as [number | null, NodeJS.Signals | null]; return { code, signal, output, interrupted }; }
  finally { clearTimeout(timer); }
}

test('optional realtime/API bind failures and early proxy interruption remove only owned fixture resources', { skip: !databaseUrl, timeout: 80_000 }, async () => {
  const url = new URL(databaseUrl!);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname === '127.0.0.1' && !url.search && !url.hash && url.username && url.password && url.pathname !== '/');
  const sql = postgres(databaseUrl!, { max: 1, connect_timeout: 5, onnotice: () => {} });
  const schemas = async () => new Set((await sql<{ schema_name: string }[]>`SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'coform_browser_%'`).map(row => row.schema_name));
  try {
    for (const target of ['realtime', 'api']) {
      const bound = await occupied(), free = await occupied(); await free.close(); const before = await schemas();
      try {
        const result = await run({ COFORM_ONBOARDING_FIXTURE_PORT: String(target === 'api' ? bound.port : free.port), COFORM_ONBOARDING_REALTIME_PORT: String(target === 'realtime' ? bound.port : free.port), COFORM_ONBOARDING_HTTPS_ORIGIN: 'https://127.0.0.1:3143' });
        assert.equal(result.code, 1, result.output); assert.equal(result.signal, null); assert.match(result.output, /EADDRINUSE/); assert.match(result.output, /Isolated onboarding fixture cleanup complete/);
        assert.deepEqual([...await schemas()].filter(value => !before.has(value)), [], `${target} startup left a new schema`);
      } finally { await bound.close(); }
    }
    const beforeDirectories = new Set((await readdir('/tmp')).filter(name => name.startsWith('coform-private-proxy-'))), before = await schemas();
    const result = await run({ COFORM_PROXY_FIXTURE_PORT: '3243' }, true);
    assert.ok(result.interrupted); assert.equal(result.code, 0, result.output); assert.equal(result.signal, null);
    assert.deepEqual((await readdir('/tmp')).filter(name => name.startsWith('coform-private-proxy-') && !beforeDirectories.has(name)), []);
    assert.deepEqual([...await schemas()].filter(value => !before.has(value)), []);
  } finally { await sql.end({ timeout: 5 }); }
});
