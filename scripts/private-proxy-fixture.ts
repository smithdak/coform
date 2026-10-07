import assert from 'node:assert/strict';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { get } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

// Disposable loopback-only transport fixture. No environment file, installed
// Compose project, real certificate, identity account or paid provider is used.
export const nginxImage = 'nginx@sha256:0985e772fb9f729e6fa0980da05fca5d9c468e870eed43071545afa9d2e27d94';
const port = Number(process.env['COFORM_PROXY_FIXTURE_PORT'] ?? 3143);
assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65533);
assert.ok(process.env['COFORM_ONBOARDING_TEST_DATABASE_URL'], 'The HTTPS rehearsal requires an explicit disposable PostgreSQL URL.');
const root = await mkdtemp(join(tmpdir(), 'coform-private-proxy-'));
await mkdir(join(root, 'docker'), { mode: 0o700 });
const command = promisify(execFile);
const environment = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', LANG: 'C' };
const docker = (args: string[], timeout = 20_000) => command('docker', ['--config', join(root, 'docker'), '--host', 'unix:///var/run/docker.sock', ...args], { env: environment, timeout, maxBuffer: 1024 * 1024 });
let child: ChildProcess | undefined; let container: string | undefined; let closing: Promise<void> | undefined;
const interrupted = new AbortController();
let starting: Promise<void>; let output = '';
async function close() {
  return closing ??= (async () => {
    const failures: unknown[] = [];
    if (container) try { await docker(['rm', '-f', container]); } catch (error) {
      // A failed create may have no container; every other removal failure keeps
      // the private state available for inspection rather than claiming cleanup.
      if (!String((error as { stderr?: string }).stderr).includes('No such container')) failures.push(error);
    }
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'close'); child.kill('SIGTERM');
      const timer = setTimeout(() => child?.kill('SIGKILL'), 12_000);
      try { await stopped; } finally { clearTimeout(timer); }
      if (child.signalCode === 'SIGKILL') failures.push(new Error('Onboarding fixture required forced termination; database cleanup is unconfirmed.'));
      if (!output.includes('Isolated onboarding fixture cleanup complete.')) failures.push(new Error('Onboarding fixture did not confirm cleanup of its owned schema and services.'));
    }
    if (failures.length) throw new AggregateError(failures, 'Owned HTTPS fixture cleanup failed; private fixture state is retained.');
    await rm(root, { recursive: true, force: true });
  })();
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  interrupted.abort(new Error('HTTPS fixture interrupted.'));
  // Finish any bounded startup operation before inspecting/removing its owned
  // resources. In particular Docker create must not race a completed cleanup.
  void starting.catch(() => {}).then(close).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
});
async function start() {
  const deadline = Date.now() + 45_000;
  await command('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', join(root, 'key.pem'), '-out', join(root, 'cert.pem')], { env: environment, timeout: 20_000, maxBuffer: 1024 * 1024 });
  interrupted.signal.throwIfAborted();
  const template = await readFile(resolve('deploy/nginx.private-team.conf'), 'utf8');
  for (const exact of ['listen 443 ssl;', 'coform.your-domain.example', '/etc/ssl/coform/fullchain.pem', '/etc/ssl/coform/privkey.pem', '127.0.0.1:3001', '127.0.0.1:3002']) assert.ok(template.includes(exact), `The documented proxy template changed: ${exact}`);
  const server = template.replace('listen 443 ssl;', `listen 127.0.0.1:${port} ssl;`).replaceAll('coform.your-domain.example', '127.0.0.1').replace('/etc/ssl/coform/fullchain.pem', '/fixture/cert.pem').replace('/etc/ssl/coform/privkey.pem', '/fixture/key.pem').replaceAll('127.0.0.1:3001', `127.0.0.1:${port + 1}`).replaceAll('127.0.0.1:3002', `127.0.0.1:${port + 2}`);
  await writeFile(join(root, 'nginx.conf'), `pid /tmp/nginx.pid;\nerror_log stderr notice;\nevents { worker_connections 128; }\nhttp { access_log off; client_body_temp_path /tmp/client; proxy_temp_path /tmp/proxy; fastcgi_temp_path /tmp/fastcgi; uwsgi_temp_path /tmp/uwsgi; scgi_temp_path /tmp/scgi;\n${server}\n}\n`, { mode: 0o600 });
  interrupted.signal.throwIfAborted();
  child = spawn(process.execPath, ['--import', 'tsx', 'scripts/onboarding-fixture.ts'], { cwd: resolve('.'), env: { ...environment, NODE_ENV: 'test', COFORM_ONBOARDING_FIXTURE_PORT: String(port + 1), COFORM_ONBOARDING_HTTPS_ORIGIN: `https://127.0.0.1:${port}`, COFORM_ONBOARDING_REALTIME_PORT: String(port + 2), COFORM_ONBOARDING_TEST_DATABASE_URL: process.env['COFORM_ONBOARDING_TEST_DATABASE_URL'] }, stdio: ['ignore', 'pipe', 'pipe'] });
  let childError: Error | undefined;
  child.on('error', error => { childError = error; });
  child.stdout!.on('data', (data: Buffer) => { output = (output + data.toString()).slice(-16_384); });
  child.stderr!.on('data', (data: Buffer) => { output = (output + data.toString()).slice(-16_384); });
  while (!output.includes('Isolated onboarding fixture ready')) {
    if (childError || child.exitCode !== null || child.signalCode !== null) throw new Error('Isolated HTTPS API failed to start: ' + output, { cause: childError });
    if (Date.now() >= deadline) throw new Error('Isolated HTTPS API startup deadline exceeded: ' + output);
    await new Promise(done => setTimeout(done, 100));
  }
  interrupted.signal.throwIfAborted();
  // Name the owned container before dispatch so a lost create response remains
  // removable. The random name never addresses an installed Compose service.
  container = `coform-private-proxy-${randomUUID()}`;
  const created = await docker(['create', '--name', container, '--pull', 'never', '--network', 'host', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', `${process.getuid!()}:${process.getgid!()}`, '--memory', '128m', '--pids-limit', '64', '--cpus', '1', '--tmpfs', '/tmp:rw,nosuid,nodev,size=16m,mode=1777', '--mount', `type=bind,src=${root},dst=/fixture,readonly`, '--entrypoint', 'nginx', nginxImage, '-c', '/fixture/nginx.conf', '-g', 'daemon off;']);
  assert.match(created.stdout.trim(), /^[a-f0-9]{64}$/);
  interrupted.signal.throwIfAborted();
  await docker(['start', container]);
  interrupted.signal.throwIfAborted();
  const status = () => new Promise<number>((done, reject) => { const request = get(`https://127.0.0.1:${port}/api/health`, { rejectUnauthorized: false, timeout: 1000 }, response => { response.resume(); done(response.statusCode ?? 0); }); request.on('error', reject); request.on('timeout', () => request.destroy(new Error('Fixture readiness timed out'))); });
  while (await status().catch(() => 0) !== 200) {
    interrupted.signal.throwIfAborted();
    const inspected = JSON.parse((await docker(['inspect', container])).stdout) as Array<{ State: { Running: boolean } }>;
    if (!inspected[0]?.State.Running || Date.now() >= deadline) throw new Error('Owned HTTPS proxy did not become ready: ' + (await docker(['logs', container])).stderr);
    await new Promise(done => setTimeout(done, 100));
  }
  console.log(`Isolated HTTPS proxy ready at https://127.0.0.1:${port}; actual PostgreSQL, pinned Nginx, signed synthetic OIDC and self-signed fixture certificate.`);
  child.once('exit', () => { if (!closing) void close().finally(() => process.exit(1)); });
}
console.log('Isolated HTTPS proxy preparing owned loopback resources.');
starting = start();
try { await starting; }
catch (error) { try { await close(); } catch (cleanup) { console.error(cleanup); } if (!interrupted.signal.aborted) throw error; }
