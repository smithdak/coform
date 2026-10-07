import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';
import { createLocalEnvironmentLock } from '../src/lock.js';
import { createPreviewServer } from '../src/preview.js';
import type { DeploymentReceipt } from '@coform/delivery';
import { createDeliveryApi } from '../src/api.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const action of cleanup.splice(0).reverse()) await action(); });

it('serializes independent supervisors through the real Linux filesystem lock', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-delivery-lock-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const firstLock = createLocalEnvironmentLock(root);
  const secondLock = createLocalEnvironmentLock(root);
  let release: () => void = () => undefined;
  let entered: () => void = () => undefined;
  const hasEntered = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = firstLock('environment', async () => { entered(); await gate; });
  await hasEntered;
  let secondEntered = false;
  const second = secondLock('environment', async () => { secondEntered = true; });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(secondEntered).toBe(false);
  release(); await first; await second;
  expect(secondEntered).toBe(true);
});

it('releases the kernel lock after its owning supervisor is killed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-delivery-lock-crash-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const script = join(root, 'supervisor.mts');
  await writeFile(script, `import { createLocalEnvironmentLock } from ${JSON.stringify(fileURLToPath(new URL('../src/lock.ts', import.meta.url)))}; await createLocalEnvironmentLock(${JSON.stringify(root)})('environment', async () => { process.stdout.write('holding\\n'); await new Promise(() => {}); });`);
  const host = spawn(process.execPath, ['--import', createRequire(import.meta.url).resolve('tsx'), script], { stdio: ['ignore', 'pipe', 'ignore'] });
  cleanup.push(async () => { host.kill('SIGKILL'); });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The lock fixture never acquired the lock')), 3_000);
    host.once('exit', () => { clearTimeout(timer); reject(new Error('The supervisor exited before holding its lock')); });
    host.stdout.on('data', (chunk: Buffer) => { if (chunk.toString().includes('holding')) { clearTimeout(timer); resolve(); } });
  });
  host.kill('SIGKILL');
  let acquired = false;
  await createLocalEnvironmentLock(root)('environment', async () => { acquired = true; });
  expect(acquired).toBe(true);
}, 5_000);

it('cancels a waiting lock without releasing another action before its durable cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-delivery-lock-abort-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const owner = new AbortController();
  const waiting = new AbortController();
  let acquired: () => void = () => undefined;
  let finish: () => void = () => undefined;
  const entered = new Promise<void>((resolve) => { acquired = resolve; });
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const first = createLocalEnvironmentLock(root, owner.signal)('environment', async () => { acquired(); await gate; });
  await entered;
  try {
    const second = createLocalEnvironmentLock(root, waiting.signal)('environment', async () => { throw new Error('The cancelled waiter must not enter'); });
    const cancelled = expect(second).rejects.toThrow('Deadline expired while waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
    waiting.abort(new Error('Deadline expired while waiting'));
    await cancelled;
    owner.abort(new Error('Stop requested during protected action'));
    let thirdEntered = false;
    const third = createLocalEnvironmentLock(root)('environment', async () => { thirdEntered = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(thirdEntered).toBe(false);
    finish(); await first; await third;
    expect(thirdEntered).toBe(true);
  } finally { finish(); await first; }
});

it('serves only the authorized active release on its own host and rechecks access for every resource', async () => {
  let allowed = true;
  let checks = 0;
  let reads = 0;
  const receipt = { operationId: 'release', environmentId: 'staging', artifactDigest: 'a'.repeat(64) } as DeploymentReceipt;
  let activeReceipt = receipt;
  const server = createPreviewServer({ host: '127.0.0.2', port: 0, authorize: async (ticket) => { checks += 1; if (!allowed || ticket.ticket !== 'a'.repeat(64)) throw new Error('Preview access revoked or expired'); return { environmentId: 'staging', operationId: 'release', artifactDigest: receipt.artifactDigest }; }, readActive: async () => { reads += 1; return { receipt: activeReceipt, files: [{ path: 'index.html', body: '<!doctype html><h1>Actual staged bytes</h1>' }, { path: 'site.css', body: 'h1 { color: blue; }' }] }; } });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.2', resolve));
  cleanup.push(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const url = `http://127.0.0.2:${(server.address() as AddressInfo).port}`;
  expect((await fetch(url)).status).toBe(403);
  expect(reads).toBe(0);
  const wrongHostStatus = await new Promise<number | undefined>((resolve, reject) => { const outgoing = request(url, { headers: { Host: 'untrusted.example' } }, (incoming) => { incoming.resume(); resolve(incoming.statusCode); }); outgoing.once('error', reject); outgoing.end(); });
  expect(wrongHostStatus).toBe(421);
  const opened = await fetch(`${url}/open/staging/release/${'a'.repeat(64)}`, { redirect: 'manual' });
  expect(opened.status).toBe(303);
  const cookie = opened.headers.get('set-cookie')!.split(';')[0]!;
  expect(opened.headers.get('set-cookie')).toContain('HttpOnly');
  const page = await fetch(url, { headers: { Cookie: cookie } });
  expect(await page.text()).toContain('Actual staged bytes');
  expect(page.headers.get('content-security-policy')).toContain("connect-src 'none'");
  expect(page.headers.get('content-security-policy')).toContain("form-action 'none'");
  expect(page.headers.get('content-security-policy')).toContain('sandbox allow-scripts allow-same-origin allow-forms');
  expect(page.headers.get('cache-control')).toBe('no-store');
  expect((await fetch(`${url}/site.css`, { headers: { Cookie: cookie } })).status).toBe(200);
  expect((await fetch(`${url}/missing.js`, { headers: { Cookie: cookie } })).status).toBe(404);
  expect(checks).toBe(4);
  activeReceipt = { ...receipt, operationId: 'another-release' };
  expect((await fetch(url, { headers: { Cookie: cookie } })).status).toBe(403);
  activeReceipt = { ...receipt, artifactDigest: 'b'.repeat(64) };
  expect((await fetch(url, { headers: { Cookie: cookie } })).status).toBe(403);
  activeReceipt = receipt;
  const readsBeforeRevocation = reads;
  allowed = false;
  expect((await fetch(`${url}/site.css`, { headers: { Cookie: cookie } })).status).toBe(403);
  expect(checks).toBe(7);
  expect(reads).toBe(readsBeforeRevocation);
});

it('preserves the API authority error code and human-readable blocker', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'STALE_FENCE', message: 'The delivery lease was replaced.' } }), { status: 409 }));
  const api = createDeliveryApi({ apiUrl: 'http://127.0.0.1:3001', token: 'dedicated-delivery-authority', workerId: 'worker' });
  await expect(api.queued()).rejects.toMatchObject({ code: 'STALE_FENCE', message: 'The delivery lease was replaced.' });
});
