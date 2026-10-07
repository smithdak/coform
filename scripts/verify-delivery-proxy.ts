import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
import { chromium, expect, type Browser, type BrowserContext } from '@playwright/test';
import type { Membership } from '../packages/contracts/src/index.js';
import { getEntity } from '../packages/persistence/src/index.js';
import { createDeliveryEffectsFixture } from './verify-delivery-effects-fixture.js';

// One disposable physical delivery; no actual account, installed target or paid call.
async function main() {
const databaseUrl = process.env['TEST_DATABASE_URL'];
assert.ok(databaseUrl, 'Set TEST_DATABASE_URL to a disposable local PostgreSQL database.');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(databaseUrl).hostname));
const nginx = 'nginx@sha256:0985e772fb9f729e6fa0980da05fca5d9c468e870eed43071545afa9d2e27d94';
const reportPath = resolve(process.env['COFORM_DELIVERY_PROXY_REPORT'] ?? 'artifacts/private-delivery-proxy-report.json');
const sources = ['scripts/verify-delivery-proxy.ts', 'scripts/verify-delivery-effects-fixture.ts', 'deploy/nginx.private-preview.conf', 'apps/delivery-worker/src/preview.ts', 'apps/delivery-worker/src/worker.ts', 'apps/api/src/delivery.ts', 'examples/issue-tracker/src/client.js'];
async function sourceTree(path: string) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await sourceTree(child); else if (entry.isFile()) sources.push(child); else throw new Error('Verification source contains an unsupported alias');
  }
}
for (const parent of ['apps', 'packages']) for (const entry of await readdir(parent, { withFileTypes: true })) if (entry.isDirectory()) {
  const directory = join(parent, entry.name);
  if ((await readdir(directory)).includes('src')) await sourceTree(join(directory, 'src'));
}
sources.push('pnpm-lock.yaml', 'examples/issue-tracker/build.mjs', 'examples/issue-tracker/src/index.html', 'examples/issue-tracker/src/site.css');
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const hashes = async () => Object.fromEntries(await Promise.all([...new Set(sources)].sort().map(async path => [path, hash(await readFile(path))])));
const before = await hashes(), started = performance.now();
const shutdown = new AbortController(), interrupt = () => shutdown.abort(new Error('Delivery proxy rehearsal interrupted'));
const timer = setTimeout(interrupt, 240_000);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, interrupt);
const active = () => shutdown.signal.throwIfAborted();
let root: string | undefined;
const run = promisify(execFile), environment = { PATH: process.env['PATH'], LANG: 'C' };
const docker = (...args: string[]) => { if (!root) throw new Error('Owned proxy directory unavailable'); return run('docker', ['--host', 'unix:///var/run/docker.sock', '--config', join(root, 'docker'), ...args], { env: environment, timeout: 20_000, maxBuffer: 1_000_000 }); };
const name = `coform-delivery-proxy-${randomUUID()}`;
let listener: ReturnType<typeof createServer> | undefined;
let fixture: Awaited<ReturnType<typeof createDeliveryEffectsFixture>> | undefined, browser: Browser | undefined, fixtureStarting = false, containerCreated = false, creationConfirmed = false, passed = false;
const contexts: BrowserContext[] = [], results: Array<Record<string, unknown>> = [], cleanupErrors: string[] = [];
let failure: unknown;
try {
  active(); root = await mkdtemp('/tmp/coform-delivery-effects-proxy-'); active();
  await mkdir(join(root, 'docker'), { mode: 0o700 }); active();
  process.env['DOCKER_HOST'] = 'unix:///var/run/docker.sock'; process.env['DOCKER_CONFIG'] = join(root, 'docker'); delete process.env['DOCKER_CONTEXT'];
  listener = createServer(); await new Promise<void>((done, reject) => { listener!.once('error', reject); listener!.listen(0, '127.0.0.2', done); }); active();
  const address = listener.address(); assert.ok(address && typeof address !== 'string'); const port = address.port;
  await new Promise<void>((done, reject) => listener!.close(error => error ? reject(error) : done())); listener = undefined; active();
  const origin = `https://127.0.0.2:${port}`;
  fixtureStarting = true;
  fixture = await createDeliveryEffectsFixture(join(root, 'engagement'), databaseUrl, 'HTTPS private staging', { previewOrigin: origin, webOrigin: 'https://127.0.0.1' });
  fixtureStarting = false; active();
  await fixture.integration(); active(); assert.equal((await fixture.runWith())?.status, 'succeeded'); active();
  const release = await fixture.release(); active(); assert.equal((await fixture.runWith())?.status, 'succeeded'); active();
  const ticket = await fixture.value<{ url: string }>(`/api/delivery/jobs/${release.id}/preview`, 'POST', {}, 200);
  active();
  assert.equal(new URL(ticket.url).origin, origin);
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.2', '-addext', 'subjectAltName=IP:127.0.0.2', '-keyout', join(root, 'key.pem'), '-out', join(root, 'cert.pem')], { env: environment, timeout: 20_000 });
  active();
  let template = await readFile('deploy/nginx.private-preview.conf', 'utf8');
  for (const value of ['listen 443 ssl;', 'preview.your-domain.example', '127.0.0.2:3004', '/etc/ssl/coform-preview/fullchain.pem', '/etc/ssl/coform-preview/privkey.pem']) assert.ok(template.includes(value));
  template = template.replace('listen 443 ssl;', `listen 127.0.0.2:${port} ssl;`).replaceAll('preview.your-domain.example', '127.0.0.2').replaceAll('127.0.0.2:3004', new URL(fixture.previewBackendOrigin).host).replace('/etc/ssl/coform-preview/fullchain.pem', '/fixture/cert.pem').replace('/etc/ssl/coform-preview/privkey.pem', '/fixture/key.pem');
  await writeFile(join(root, 'nginx.conf'), `pid /tmp/nginx.pid;\nerror_log stderr notice;\nevents { worker_connections 64; }\nhttp { access_log off; client_body_temp_path /tmp/client; proxy_temp_path /tmp/proxy; fastcgi_temp_path /tmp/fastcgi; uwsgi_temp_path /tmp/uwsgi; scgi_temp_path /tmp/scgi;\n${template}\n}`, { mode: 0o600 });
  active();
  // Set ownership before creation dispatch so a lost Docker response stays removable.
  containerCreated = true;
  await docker('create', '--name', name, '--pull', 'never', '--network', 'host', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', `${process.getuid!()}:${process.getgid!()}`, '--memory', '128m', '--pids-limit', '64', '--cpus', '1', '--tmpfs', '/tmp:rw,nosuid,nodev,size=16m,mode=1777', '--mount', `type=bind,src=${root},dst=/fixture,readonly`, '--entrypoint', 'nginx', nginx, '-c', '/fixture/nginx.conf', '-g', 'daemon off;');
  creationConfirmed = true; active();
  await docker('start', name); active();
  const [schema] = await fixture.database.query<{ name: string }>('SELECT current_schema() AS name');
  active(); console.log(JSON.stringify({ event: 'delivery-proxy.started', containerName: name, resourceRoot: root, schemaName: schema!.name }));
  browser = await chromium.launch({ headless: true, timeout: 15_000 }); active();
  const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js'), axe = await readFile(axePath, 'utf8');
  for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
    active(); const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport }); contexts.push(context); active();
    context.setDefaultTimeout(15_000); context.setDefaultNavigationTimeout(15_000);
    await context.addCookies([{ name: 'coform_session', value: 'synthetic-workspace-cookie-must-stay-on-app-host', url: 'https://127.0.0.1', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    await expect.poll(async () => (await context.request.get(origin).catch(() => undefined))?.status(), { timeout: 10_000 }).toBe(403);
    assert.equal((await context.request.get(origin, { headers: { Host: 'unreviewed.example' } })).status(), 421);
    const page = await context.newPage(), errors: string[] = [], leaks: string[] = [], headerChecks: Promise<void>[] = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', request => {
      if (new URL(request.url()).origin === origin) headerChecks.push(request.allHeaders().then(headers => {
        if (headers['cookie']?.includes('coform_session=')) leaks.push('workspace-cookie');
      }).catch(() => { leaks.push('unavailable-cookie-headers'); }));
    });
    await page.goto(ticket.url);
    active();
    await expect(page.getByRole('heading', { name: 'Team issues', exact: true })).toBeVisible();
    const cookies = await context.cookies(origin), preview = cookies.find(cookie => cookie.name === 'coform_delivery_preview');
    assert.ok(preview); assert.equal(preview.secure, true); assert.equal(preview.httpOnly, true); assert.equal(preview.sameSite, 'Lax'); assert.equal(preview.domain, '127.0.0.2');
    assert.equal(cookies.some(cookie => cookie.name === 'coform_session'), false); assert.equal(await page.evaluate(() => document.cookie), '');
    const title = `Review staging on ${viewport.label}`;
    await page.getByRole('textbox', { name: 'Issue title', exact: true }).fill(title); await page.getByRole('textbox', { name: 'Issue title', exact: true }).press('Enter');
    await expect(page.getByRole('checkbox', { name: `Complete ${title}`, exact: true })).toBeVisible();
    await page.reload(); await expect(page.getByRole('checkbox', { name: `Complete ${title}`, exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: `Complete ${title}`, exact: true }).check();
    await expect(page.getByRole('status', { name: 'Issue summary' })).toContainText('1 done');
    await page.evaluate(axe);
    const violations = await page.evaluate(async () => (await (window as unknown as { axe: { run: (target: string, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run('main', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations);
    assert.deepEqual(violations, []); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await Promise.all(headerChecks);
    assert.deepEqual(errors, []); assert.deepEqual(leaks, []);
    const screenshot = `artifacts/screenshots/private-delivery-proxy-${viewport.label}.png`; await mkdir(dirname(screenshot), { recursive: true }); await page.screenshot({ path: screenshot, fullPage: true });
    const served: { path: string; sha256: string }[] = [];
    const files: Array<{ path: string; body: string }> = fixture.build.output!.files;
    for (const file of files) {
      active();
      const response = await context.request.get(`${origin}/${file.path}`); assert.equal(response.status(), 200); assert.equal(response.headers()['cache-control'], 'no-store');
      const bytes = await response.text(); assert.equal(bytes, file.body); served.push({ path: file.path, sha256: hash(bytes) });
    }
    results.push({ viewport, passed: true, persistedKeyboardEntry: true, completion: true, securePrivateCookie: true, noWorkspaceCookie: true, noAccessibilityViolations: true, noOverflow: true, served, screenshot });
  }
  const member = (await getEntity<Membership>(fixture.database, 'membership', 'membership-alex'))!;
  active();
  await fixture.value(`/api/memberships/${member.id}`, 'DELETE', { expectedRevision: member.revision }, 200);
  for (const context of contexts) {
    assert.equal((await context.request.get(origin + '/client.js')).status(), 403);
    assert.equal((await context.request.get(ticket.url, { maxRedirects: 0 })).status(), 403);
  }
  const logs = await docker('logs', name); assert.equal((logs.stdout + logs.stderr).includes(new URL(ticket.url).pathname), false);
  assert.equal((await fixture.evidence()).work?.customerAcceptance, 'pending');
  assert.deepEqual(await hashes(), before); active(); passed = true;
} catch (error) { failure = error; }
finally {
  // Signal handlers only request cancellation. Every in-flight startup operation
  // settles before this block, so Docker create cannot race completed cleanup.
  if (listener?.listening) try { await new Promise<void>((done, reject) => listener!.close(error => error ? reject(error) : done())); } catch { cleanupErrors.push('port-listener'); }
  try { await browser?.close(); } catch { cleanupErrors.push('browser'); }
  if (containerCreated) try { await docker('rm', '-f', name); } catch (error) { if (!creationConfirmed || !String((error as { stderr?: string }).stderr).includes('No such container')) cleanupErrors.push('proxy-container'); }
  try { await fixture?.close(); } catch { cleanupErrors.push('engagement-schema-and-services'); }
  if (fixtureStarting) cleanupErrors.push('engagement-initialization-unconfirmed');
  if (root && !cleanupErrors.length) try { await rm(root, { recursive: true, force: true }); } catch { cleanupErrors.push('private-directory'); }
  clearTimeout(timer);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, interrupt);
  // Error text may contain private ticket URLs; keep only a coarse result in public evidence.
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify({ schemaVersion: 1, recordedAt: new Date().toISOString(), passed: passed && !cleanupErrors.length, interrupted: shutdown.signal.aborted, durationMs: Math.round(performance.now() - started), sourceHashes: before, image: nginx, results, currentRevocationDenied: passed, ticketUrlAbsentFromLogs: passed, cleanup: { passed: !cleanupErrors.length, failedResources: cleanupErrors }, limits: ['Actual disposable PostgreSQL/API, Git, offline Docker build, protected browser verification, private staging and pinned Nginx TLS proxy.', 'Synthetic local identities and deterministic engineering fixture; self-signed loopback TLS, no paid provider or real tenant.', 'No installed proxy, trusted certificate, public DNS, external deployment or independent human/customer acceptance.'] }, null, 2) + '\n');
}
console.log(JSON.stringify({ passed: passed && !cleanupErrors.length, report: reportPath }));
if (failure || cleanupErrors.length) {
  if (failure && !shutdown.signal.aborted) { const diagnostic = '/tmp/coform-delivery-proxy-failure-' + randomUUID() + '.txt'; await writeFile(diagnostic, String((failure as Error).stack ?? failure), { mode: 0o600 }); console.error(`Private fixture diagnostic: ${diagnostic}`); }
  process.exitCode = 1;
}
}
main().catch(() => { console.error('DELIVERY_PROXY_REFUSED: Rehearsal initialization or evidence publication failed; private details are withheld.'); process.exitCode = 1; });
