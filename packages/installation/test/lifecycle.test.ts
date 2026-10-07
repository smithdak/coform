import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { chmod, cp, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { activateGeneration, createInstallationGuard, guardAsyncMethods, initializeInstallation, installationFromEnvironment, prepareGeneration, retireGeneration, type InstallationBinding, type LifecycleReceipt } from '../src/index.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const receipt = (): LifecycleReceipt => ({ version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
const record = (binding: InstallationBinding, name: string) => join(binding.controlDirectory, 'generations', binding.generationId, name);
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'coform-installation-')); roots.push(root);
  const binding = await initializeInstallation({ controlDirectory: join(root, 'control'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 50, shutdownTimeoutMs: 100 });
  return { root, binding };
}

describe('single-host installation generations', () => {
  it('keeps a prepared generation unavailable until its explicit activation and never reactivates a retired one', async () => {
    const { binding } = await fixture();
    const guard = createInstallationGuard(binding);
    await guard.assertStartupAllowed();
    await expect(guard.assertActive()).rejects.toMatchObject({ code: 'INSTALLATION_FENCED' });
    expect(guard.signal.aborted).toBe(false);
    const activation = receipt();
    await activateGeneration(binding, activation); await activateGeneration(binding, activation);
    await guard.assertActive();
    const retirement = receipt();
    await retireGeneration(binding, retirement); await retireGeneration(binding, retirement);
    await expect(guard.assertActive()).rejects.toMatchObject({ code: 'INSTALLATION_FENCED' });
    expect(guard.signal.aborted).toBe(true);
    await expect(activateGeneration(binding, activation)).rejects.toThrow('Retirement cannot be reversed');
  });

  it('pins exactly one successor even when two offline operators race', async () => {
    const { binding } = await fixture();
    await activateGeneration(binding, receipt());
    await expect(prepareGeneration(binding, randomUUID())).rejects.toThrow();
    await retireGeneration(binding, receipt());
    const candidates = [randomUUID(), randomUUID()];
    const outcomes = await Promise.allSettled(candidates.map(id => prepareGeneration(binding, id)));
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const winner = outcomes.find(result => result.status === 'fulfilled');
    if (!winner || winner.status !== 'fulfilled') throw new Error('No successor');
    expect(await prepareGeneration(binding, winner.value.generationId)).toEqual(winner.value);
    await activateGeneration(winner.value, receipt());
    await createInstallationGuard(winner.value).assertActive();
    await expect(createInstallationGuard(binding).assertActive()).rejects.toThrow();
  });

  it('validates retirement lineage on every check, including subsequent generations', async () => {
    const { binding } = await fixture();
    await activateGeneration(binding, receipt()); await retireGeneration(binding, receipt());
    const second = await prepareGeneration(binding, randomUUID());
    await activateGeneration(second, receipt()); await retireGeneration(second, receipt());
    const third = await prepareGeneration(second, randomUUID());
    await activateGeneration(third, receipt());
    const guard = createInstallationGuard(third); await guard.assertActive();
    await rm(record(binding, 'retired.json'));
    await expect(guard.assertActive()).rejects.toThrow();
  });

  it('refuses copied control directories and symbolic-link paths', async () => {
    const { root, binding } = await fixture(); await activateGeneration(binding, receipt());
    const copied = join(root, 'copied'); await cp(binding.controlDirectory, copied, { recursive: true });
    await expect(createInstallationGuard({ ...binding, controlDirectory: copied }).assertActive()).rejects.toThrow();
    const alias = join(root, 'alias'); await symlink(binding.controlDirectory, alias);
    await expect(createInstallationGuard({ ...binding, controlDirectory: alias }).assertActive()).rejects.toThrow();
  });

  it('refuses public or corrupt authority records and remains fenced after their replacement', async () => {
    const { binding } = await fixture(); await activateGeneration(binding, receipt());
    const guard = createInstallationGuard(binding);
    await chmod(record(binding, 'active.json'), 0o644);
    await expect(guard.assertActive()).rejects.toThrow();
    await chmod(record(binding, 'active.json'), 0o600);
    await expect(guard.assertActive()).rejects.toThrow();
    await createInstallationGuard(binding).assertActive();
    await writeFile(record(binding, 'retired.json'), '{', { mode: 0o600 });
    await expect(createInstallationGuard(binding).assertActive()).rejects.toThrow();
  });

  it('recovers a post-publication interruption only on an exact operator retry', async () => {
    const { binding } = await fixture();
    const activation = receipt(); await activateGeneration(binding, activation);
    const path = record(binding, 'active.json');
    await link(path, `${path}.pending-${randomUUID()}`);
    await expect(createInstallationGuard(binding).assertActive()).rejects.toThrow();
    await activateGeneration(binding, activation);
    await createInstallationGuard(binding).assertActive();
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(activation);
    await expect(activateGeneration(binding, receipt())).rejects.toThrow('conflicts');
  });

  it('does not repair unknown hard links as publication temporaries', async () => {
    const { root, binding } = await fixture();
    const activation = receipt(); await activateGeneration(binding, activation);
    await link(record(binding, 'active.json'), join(root, 'foreign-alias'));
    await expect(activateGeneration(binding, activation)).rejects.toThrow('unknown aliases');
    await expect(createInstallationGuard(binding).assertActive()).rejects.toThrow();
  });

  it('bounds shutdown after retirement and prevents another runtime invocation', async () => {
    const { binding } = await fixture(); await activateGeneration(binding, receipt());
    const guard = createInstallationGuard(binding);
    let invocations = 0, fenced = 0, forced = 0;
    const runtime = guardAsyncMethods(guard, { async execute() { invocations++; return 'completed'; } });
    expect(await runtime.execute()).toBe('completed');
    const stop = guard.monitor(() => { fenced++; }, { forceExit: code => { forced = code; } });
    try {
      await retireGeneration(binding, receipt());
      for (let i = 0; i < 100 && !forced; i++) await sleep(10);
      expect(fenced).toBe(1); expect(forced).toBe(1); expect(guard.signal.aborted).toBe(true);
      await expect(runtime.execute()).rejects.toThrow();
      expect(invocations).toBe(1);
    } finally { stop(); }
  });

  it('terminates a real stale process whose graceful shutdown never finishes', async () => {
    const { binding } = await fixture(); await activateGeneration(binding, receipt());
    const script = `import { createInstallationGuard } from ${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)};
      const guard = createInstallationGuard(JSON.parse(process.env.COFORM_TEST_BINDING));
      await guard.assertActive();
      guard.monitor(async () => { process.stdout.write('fenced\\n'); await new Promise(() => {}); });
      setInterval(() => {}, 1000);
      process.stdout.write('ready\\n');`;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { env: { ...process.env, COFORM_TEST_BINDING: JSON.stringify(binding) }, stdio: ['ignore', 'pipe', 'pipe'] });
    const output: string[] = []; const errors: string[] = [];
    child.stdout.on('data', chunk => output.push(String(chunk)));
    child.stderr.on('data', chunk => errors.push(String(chunk)));
    const exited = new Promise<number | null>((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
    try {
      for (let i = 0; i < 100 && !output.join('').includes('ready'); i++) await sleep(20);
      expect(output.join(''), errors.join('')).toContain('ready');
      await retireGeneration(binding, receipt());
      const outcome = await Promise.race([exited, sleep(3000).then(() => 'deadline')]);
      expect(outcome).toBe(1);
      expect(output.join('')).toContain('fenced');
    } finally { child.kill('SIGKILL'); await exited; }
  }, 10_000);

  it('enforces explicit supported startup while leaving hermetic development available', async () => {
    const { root, binding } = await fixture();
    const path = join(root, 'binding.json'); await writeFile(path, JSON.stringify(binding), { mode: 0o600 });
    expect(await installationFromEnvironment({})).toBeUndefined();
    for (const environment of [{ NODE_ENV: 'production' }, { COFORM_INSTALLATION_PROFILE: 'private-team' }, { COFORM_OIDC_CONFIG: '{}' }]) {
      await expect(installationFromEnvironment(environment)).rejects.toThrow('requires COFORM_INSTALLATION_BINDING');
    }
    await expect(installationFromEnvironment({ COFORM_INSTALLATION_PROFILE: 'unknown' })).rejects.toThrow('Unknown');
    await expect(installationFromEnvironment({ COFORM_INSTALLATION_BINDING: path })).rejects.toThrow();
    const maintenance = await installationFromEnvironment({ COFORM_INSTALLATION_BINDING: path }, { allowMaintenance: true });
    await maintenance!.assertStartupAllowed();
    await activateGeneration(binding, receipt());
    await (await installationFromEnvironment({ COFORM_INSTALLATION_BINDING: path }))!.assertActive();
    await mkdir(join(root, 'public'), { mode: 0o755 });
    const publicPath = join(root, 'public', 'binding.json'); await writeFile(publicPath, JSON.stringify(binding), { mode: 0o600 });
    await expect(installationFromEnvironment({ COFORM_INSTALLATION_BINDING: publicPath })).rejects.toThrow('private');
  });
});
