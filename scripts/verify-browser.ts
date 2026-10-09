import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Own the fixture lifetime and its private access file. This command never
// loads .env or points browser mutations at an installed workspace.
const directory = await mkdtemp(join(tmpdir(), 'coform-browser-verification-'));
const accessFile = join(directory, 'access.json');
const port = 3101;
const origin = `http://127.0.0.1:${port}`;
const environment = {
  ...process.env,
  COFORM_FIXTURE_PORT: String(port),
  COFORM_FIXTURE_REALTIME_PORT: '3002',
  COFORM_FIXTURE_ACCESS_FILE: accessFile,
  COFORM_TEST_ACCESS_FILE: accessFile,
  COFORM_TEST_CLIENT_WORK: '1',
  COFORM_TEST_URL: origin,
  PLAYWRIGHT_JSON_OUTPUT_NAME: process.env['PLAYWRIGHT_JSON_OUTPUT_NAME'] ?? 'artifacts/release-browser-report.json',
};
const defaultCases = [
  'e2e/workspace.spec.ts',
  'e2e/accessibility-ux.spec.ts',
  'e2e/harness-work.spec.ts',
  'e2e/harness-sharing.spec.ts',
  'e2e/guided-work.spec.ts',
  'e2e/artifact-comparison.spec.ts',
  'e2e/integration-queue.spec.ts',
  'e2e/client-work-navigation.spec.ts',
  'e2e/panel-layout-settings.spec.ts',
  'e2e/settings-navigation.spec.ts',
];
const children: ChildProcess[] = [];
let closing: Promise<void> | undefined;
async function close() {
  closing ??= (async () => {
    for (const child of children.toReversed()) {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) continue;
      const stopped = once(child, 'exit');
      child.kill('SIGTERM');
      const timeout = setTimeout(() => child.kill('SIGKILL'), 15_000);
      timeout.unref();
      try { await stopped; } finally { clearTimeout(timeout); }
    }
    await rm(directory, { recursive: true, force: true });
  })();
  return closing;
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  void close().then(() => process.exit(signal === 'SIGINT' ? 130 : 143));
});

try {
  await mkdir('artifacts', { recursive: true });
  const fixture = spawn(process.execPath, ['--import', 'tsx', 'scripts/client-work-fixture.ts'], { env: environment, stdio: 'inherit' });
  children.push(fixture);
  let startupError: Error | undefined;
  fixture.once('error', error => { startupError = error; });
  const deadline = Date.now() + 60_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (startupError) throw startupError;
    if (fixture.exitCode !== null || fixture.signalCode !== null) throw new Error('The isolated browser fixture stopped before it was ready.');
    try {
      const access = JSON.parse(await readFile(accessFile, 'utf8')) as { fixture?: boolean; url?: string; realtimeUrl?: string };
      if (access.fixture !== true || access.url !== origin || access.realtimeUrl !== 'ws://127.0.0.1:3002/collaboration') throw new Error('Unexpected browser fixture identity.');
      ready = true;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await delay(100);
  }
  if (!ready) throw new Error('The isolated browser fixture did not become ready within 60 seconds.');
  const requested = process.argv.slice(2);
  const browser = spawn('pnpm', ['exec', 'playwright', 'test', ...(requested.length ? requested : defaultCases), '--forbid-only', '--reporter=list,html,json'], { env: environment, stdio: 'inherit', shell: false });
  children.push(browser);
  const [code, signal] = await once(browser, 'exit') as [number | null, NodeJS.Signals | null];
  if (signal) throw new Error(`Browser verification stopped with ${signal}.`);
  process.exitCode = code ?? 1;
} finally {
  await close();
}
