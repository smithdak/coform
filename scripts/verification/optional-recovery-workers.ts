import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { EngineeringConfigurationSchema, type Scope } from '../../packages/contracts/src/index.js';
import { DeliveryConfigurationSchema, protectedStaticProfileDigest } from '../../packages/delivery/src/index.js';
import { activatedService } from '../recovery/activation-service.js';
import { encodeInventoryEnvironment } from '../recovery/inventory-common.js';
import type { HostSupervisorSelection } from '../recovery/inventory-host.js';

const execute = promisify(execFile);
const roles = ['engineering', 'delivery'] as const;
type Role = typeof roles[number];
const deadline = (milliseconds: number) => AbortSignal.timeout(milliseconds);
async function availablePreviewPort() {
  const server = createServer(); await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.2', resolve); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); return address.port;
}

/** Disposable fixture support only. The caller owns its private base and source
 * containers. Real service code runs against empty local queues; no provider,
 * build, verification, integration or deployment job is submitted. */
export async function optionalRecoveryWorkers(input: {
  base: string; releasePackage: string; pnpmStoreDirectory: string; installationId: string;
  lifecycleEnvironment: Record<string, string>; apiOrigin: string; scope: Scope; buildImage: string;
}) {
  const directory = join(input.base, 'optional-workers'), checkout = join(input.base, 'optional-host-application');
  await mkdir(directory, { mode: 0o700 }); await cp(join(input.releasePackage, 'source'), checkout, { recursive: true });
  const environment = { PATH: process.env['PATH'], HOME: directory, LANG: 'C', COREPACK_ENABLE_NETWORK: '0', CI: 'true' };
  // The selected immutable package is never modified. A separate clean checkout
  // uses frozen integrity and the package manager's existing supply-chain policy.
  // Registry metadata may be fetched; lifecycle scripts and provider calls are not run.
  try { await execute('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--store-dir', input.pnpmStoreDirectory], { cwd: checkout, env: environment, timeout: 120_000, maxBuffer: 2_000_000 }); }
  catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    await writeFile(join(directory, 'dependency-install.private.log'), String(failure.stdout ?? '') + '\n' + String(failure.stderr ?? ''), { mode: 0o600 });
    const code = /ERR_[A-Z_]+/.exec(String(failure.stdout ?? '') + String(failure.stderr ?? ''))?.[0] ?? 'DEPENDENCY_INSTALL_FAILED';
    throw new Error(`Optional recovery fixture dependency installation refused (${code}); inspect its private diagnostic`);
  }
  const status = await execute('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: checkout, env: { ...environment, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, timeout: 10_000 });
  assert.equal(status.stdout, '', 'Dependency installation must preserve the reviewed clean source checkout');
  const paths = Object.fromEntries(['engineering', 'candidate-journal', 'delivery', 'repository', 'staging', 'configuration'].map(name => [name, join(directory, name)]));
  for (const path of Object.values(paths)) await mkdir(path, { mode: 0o700 });
  await mkdir(join(paths['delivery']!, 'locks'), { mode: 0o700 });
  const repository = paths['repository']!, lock = join(paths['engineering']!, 'effect.lock');
  const git = (...args: string[]) => execute('git', args, { cwd: repository, env: { ...environment, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Recovery fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Recovery fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' }, timeout: 10_000 });
  await git('init', '--initial-branch=main'); await writeFile(join(repository, 'index.html'), '<!doctype html><title>Recovery fixture</title><main>Retained output</main>\n', { mode: 0o600 });
  await git('add', '--', 'index.html'); await git('commit', '-m', 'Create isolated recovery target'); const baseCommit = (await git('rev-parse', 'HEAD')).stdout.trim();
  await writeFile(lock, '', { mode: 0o600 });
  const binding = { id: 'optional-recovery-repository', scope: input.scope, rootPath: repository, ref: 'refs/heads/main', revision: 1, effectLockPath: lock };
  const provider = { provider: 'openai' as const, model: 'fixture-never-called', maxSteps: 1, maxOutputTokens: 128, reservationMinor: 1 };
  const runtime = { id: 'optional-recovery-provider', scope: input.scope, revision: 1, adapterId: 'openai-brokered-files', adapterVersion: 'fixture-recovery@1', mode: 'provider' as const, enabled: false,
    capabilities: { structuredOutput: true, interrupt: true, resume: 'artifact-checkpoint' as const, toolAuthorization: 'pre-execution' as const, usage: 'reported' as const, isolationProfiles: ['brokered-files@1'] },
    conformanceId: 'not-authorized-for-provider-execution', profileVersion: 'brokered-files@1' as const, provider };
  const engineering = EngineeringWorkerConfigSchema.parse({ version: 1, installationId: input.installationId, dataRoot: paths['engineering'], candidateJournalRoot: paths['candidate-journal'], committer: { committerName: 'Recovery fixture', committerEmail: 'fixture@example.invalid' }, repositories: [{ ...binding, baseCommit }], fixtures: [], providers: [{ runtimeId: runtime.id, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion, repositoryId: binding.id, provider }] });
  const profile = { version: 'static-campaign-verifier@1' as const, verifierActorId: 'optional-recovery-verifier', requiredText: ['Retained output'], navigationPath: '/index.html' };
  const target = { id: 'optional-recovery-staging', scope: input.scope, rootPath: paths['staging'], revision: 1, requirementVersions: ['optional-recovery-requirement@1'], planRevision: 1, policyVersion: 'optional-recovery@1', verificationProfileDigest: protectedStaticProfileDigest(profile), profile };
  const preview = { host: '127.0.0.2' as const, port: await availablePreviewPort() };
  const delivery = DeliveryWorkerConfigSchema.parse({ version: 1, workerId: 'optional-recovery-delivery', dataRoot: paths['delivery'], engineeringJournalRoot: paths['candidate-journal'], buildImage: input.buildImage, repositories: [binding], environments: [target], preview });
  const engineeringApi = EngineeringConfigurationSchema.parse({ repositories: [{ id: binding.id, scope: input.scope, name: 'Retained recovery application', revision: 1, baseCommit, pathPolicy: { version: 'optional-recovery@1', allowedPaths: ['index.html'], protectedPaths: [] } }], runtimes: [runtime], conformance: [] });
  const deliveryApi = DeliveryConfigurationSchema.parse({ repositories: [{ id: binding.id, scope: input.scope, name: 'Retained recovery application', revision: 1 }], environments: [{ id: target.id, scope: input.scope, name: 'Retained recovery staging', revision: target.revision, requirementVersions: target.requirementVersions, planRevision: target.planRevision, policyVersion: target.policyVersion, verificationProfileDigest: target.verificationProfileDigest, verifierActorId: profile.verifierActorId, requiredText: profile.requiredText, navigationPath: profile.navigationPath }], previewOrigin: `http://${preview.host}:${preview.port}` });
  const apiEnvironment = { COFORM_ENGINEERING_CONFIG: JSON.stringify(engineeringApi), COFORM_ENGINEERING_SERVICE_TOKEN: 'synthetic-original-engineering-authority', COFORM_DELIVERY_BINDINGS: JSON.stringify(deliveryApi), COFORM_DELIVERY_SERVICE_TOKEN: 'synthetic-original-delivery-authority' };
  const sourceEnvironments = {} as Record<Role, Record<string, string>>, sourceFiles = {} as Record<Role, string>, configurations = {} as Record<Role, string>;
  for (const role of roles) {
    const key = `COFORM_${role.toUpperCase()}`, path = join(paths['configuration']!, `${role}.json`), file = join(paths['configuration']!, `${role}.env`);
    await writeFile(path, JSON.stringify(role === 'engineering' ? engineering : delivery, null, 2) + '\n', { mode: 0o600 });
    const values = { ...input.lifecycleEnvironment, NODE_ENV: 'production', COFORM_API_URL: input.apiOrigin, [`${key}_CONFIG`]: path, [`${key}_SERVICE_TOKEN`]: apiEnvironment[`${key}_SERVICE_TOKEN` as keyof typeof apiEnvironment], ...(role === 'engineering' ? { COFORM_ENGINEERING_OPENAI_API_KEY: 'synthetic-unusable-provider-key' } : {}) };
    await writeFile(file, encodeInventoryEnvironment(values), { mode: 0o600 }); sourceEnvironments[role] = values; sourceFiles[role] = file; configurations[role] = path;
  }
  type Observed = { role: Role; child: ChildProcess; selection: HostSupervisorSelection; output: () => string };
  const observed: Observed[] = [];
  async function stopAll() {
    for (const worker of observed) if (worker.child.exitCode === null && worker.child.signalCode === null) {
      const exited = once(worker.child, 'exit'); worker.child.kill('SIGTERM');
      const force = setTimeout(() => worker.child.kill('SIGKILL'), 6_000);
      try { await exited; } finally { clearTimeout(force); }
    }
  }
  async function requireEmptyQueues(values: Record<string, string>) {
    for (const role of roles) {
      const key = `COFORM_${role.toUpperCase()}_SERVICE_TOKEN`;
      for (const status of role === 'engineering' ? ['queued', 'blocked'] : ['queued']) {
        const response = await fetch(`${values['COFORM_API_URL']}/api/internal/${role}/jobs?status=${status}`, { signal: deadline(5_000), redirect: 'error', headers: { authorization: `Bearer ${values[key]}` } });
        assert.equal(response.status, 200, 'Real optional services must recognize their explicit authority');
        assert.deepEqual(await response.json(), { jobs: [] }, 'Optional recovery fixture cannot dispatch or reconcile any job');
      }
    }
  }
  async function start(kind: 'source' | 'activated', staged?: string): Promise<HostSupervisorSelection[]> {
    assert.ok(observed.every(worker => worker.child.exitCode !== null || worker.child.signalCode !== null), 'Stop prior fixture supervisors before starting replacements');
    const services = await Promise.all(roles.map(async role => {
      if (kind === 'source') return { role, executable: process.execPath, loader: createRequire(join(checkout, 'package.json')).resolve('tsx'), entrypoint: join(checkout, 'apps', `${role}-worker`, 'src/server.ts'), environment: sourceEnvironments[role], environmentFile: sourceFiles[role] };
      const selected = await activatedService(staged!, role);
      assert.equal(selected.plan.application.directory, checkout);
      const values = JSON.parse(await readFile(join(staged!, 'activation-configuration', `${role}.environment.json`), 'utf8')) as Record<string, string>;
      return { role, executable: selected.plan.application.runtime.path, loader: selected.loader, entrypoint: selected.entrypoint, environment: values, environmentFile: join(staged!, 'activation-configuration', `${role}.environment.json`) };
    }));
    await requireEmptyQueues({ COFORM_API_URL: services[0]!.environment['COFORM_API_URL']!, COFORM_ENGINEERING_SERVICE_TOKEN: services[0]!.environment['COFORM_ENGINEERING_SERVICE_TOKEN']!, COFORM_DELIVERY_SERVICE_TOKEN: services[1]!.environment['COFORM_DELIVERY_SERVICE_TOKEN']! });
    const current: Observed[] = [];
    try {
      for (const service of services) {
        const child = spawn(service.executable, ['--import', service.loader, service.entrypoint], { cwd: checkout, env: { PATH: process.env['PATH'], LANG: 'C', ...service.environment }, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = ''; const append = (bytes: Buffer) => { output += bytes.toString('utf8'); if (output.length > 100_000) { child.kill('SIGTERM'); output = output.slice(-100_000); } };
        child.stdout!.on('data', append); child.stderr!.on('data', append);
        assert.ok(child.pid); const worker = { role: service.role, child, output: () => output, selection: { service: service.role, pid: child.pid, checkoutDirectory: checkout, environmentFiles: [service.environmentFile] } };
        observed.push(worker); current.push(worker);
        const until = Date.now() + 30_000;
        while (!output.split('\n').some(line => { try { return JSON.parse(line).event === `${service.role}.supervisor.ready`; } catch { return false; } })) {
          assert.equal(child.exitCode, null, 'Actual optional supervisor exited before readiness'); assert.equal(child.signalCode, null);
          if (Date.now() >= until) throw new Error('Actual optional supervisor did not become ready within the fixture deadline');
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      }
      await new Promise(resolve => setTimeout(resolve, 2_200));
      for (const worker of current) { assert.equal(worker.child.exitCode, null); assert.equal(worker.child.signalCode, null); assert.ok(!worker.output().includes('supervisor.retry'), 'Actual optional supervisor must poll its local empty queue successfully'); assert.ok(!worker.output().includes('job.checkpoint')); }
      await requireEmptyQueues({ COFORM_API_URL: services[0]!.environment['COFORM_API_URL']!, COFORM_ENGINEERING_SERVICE_TOKEN: services[0]!.environment['COFORM_ENGINEERING_SERVICE_TOKEN']!, COFORM_DELIVERY_SERVICE_TOKEN: services[1]!.environment['COFORM_DELIVERY_SERVICE_TOKEN']! });
      return current.map(worker => worker.selection);
    } catch (error) { await stopAll(); throw error; }
  }
  return { directory, checkout, apiEnvironment, configurations, sourceFiles, sourceEnvironments, engineering, delivery, startSource: () => start('source'), startActivated: (staged: string) => start('activated', staged), stop: stopAll };
}
