import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import { installationEnvironment, withInstallationLifecycle } from './installation-setup.js';
import { retireGeneration } from '../packages/installation/src/index.js';

test('fresh setup provides one active lifecycle and repeat setup preserves every credential and identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-setup-'));
  try {
    const original = 'COFORM_SERVICE_TOKEN=private-fixture-service-token\nPOSTGRES_PASSWORD=private-fixture-database-password\n';
    const first = await withInstallationLifecycle(original, { repositoryRoot: root, profile: 'development', controlDirectory: join(root, 'control') });
    assert.equal(first.added, true);
    assert.ok(first.configuration.startsWith(original));
    const second = await withInstallationLifecycle(first.configuration, { repositoryRoot: root, profile: 'development' });
    assert.equal(second.added, false); assert.equal(second.configuration, first.configuration); assert.deepEqual(second.binding, first.binding);
    // Recover a completed authority after an interrupted .env publication.
    const retry = await withInstallationLifecycle(original, { repositoryRoot: root, profile: 'development', controlDirectory: join(root, 'control') });
    assert.deepEqual(retry.binding, first.binding);
    await writeFile(join(root, '.env'), first.configuration, { mode: 0o600 });
    const supervisor = await installationEnvironment(root);
    assert.equal(supervisor['COFORM_INSTALLATION_BINDING'], parseEnv(first.configuration)['COFORM_INSTALLATION_BINDING']);
    assert.equal(supervisor['COFORM_SERVICE_TOKEN'], undefined); assert.equal(supervisor['POSTGRES_PASSWORD'], undefined);
    assert.equal(Object.keys(supervisor).length, 3);
    assert.ok(await readFile(supervisor['COFORM_INSTALLATION_BINDING']!, 'utf8'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('setup cannot replace a retired identity, change profiles, or silently move the control directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-setup-'));
  try {
    const first = await withInstallationLifecycle('COFORM_OIDC_CONFIG={}\n', { repositoryRoot: root, profile: 'private-team', controlDirectory: join(root, 'control') });
    await assert.rejects(withInstallationLifecycle(first.configuration, { repositoryRoot: root, profile: 'development' }), /profile differs/);
    await assert.rejects(withInstallationLifecycle(first.configuration, { repositoryRoot: root, profile: 'private-team', controlDirectory: join(root, 'different') }), /control directory differ/);
    await retireGeneration(first.binding, { version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
    await assert.rejects(withInstallationLifecycle(first.configuration, { repositoryRoot: root, profile: 'private-team' }), /unavailable/);
    await assert.rejects(withInstallationLifecycle('COFORM_OIDC_CONFIG={}\n', { repositoryRoot: root, profile: 'private-team', controlDirectory: join(root, 'control') }), /unavailable/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the real local setup command provisions and upgrades configuration without rotating credentials', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-setup-command-'));
  try {
    const command = () => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./setup-local.ts', import.meta.url))], { cwd: root, env: { PATH: process.env['PATH'], COFORM_INSTALLATION_CONTROL_DIRECTORY: join(root, 'control') }, encoding: 'utf8', timeout: 10_000 });
    assert.equal(command().status, 0, 'Fresh isolated setup must succeed');
    const initial = await readFile(join(root, '.env'), 'utf8');
    const access = await readFile(join(root, 'data', 'local-access.json'), 'utf8');
    assert.equal(command().status, 0, 'Repeated isolated setup must succeed');
    assert.equal(await readFile(join(root, '.env'), 'utf8'), initial);
    assert.equal(await readFile(join(root, 'data', 'local-access.json'), 'utf8'), access);
    // Upgrade a pre-guard configuration using the already provisioned initial
    // authority: preserve the original token/dispatcher bytes exactly.
    const legacy = initial.split('\n').filter(line => !line.startsWith('COFORM_INSTALLATION_')).join('\n');
    await writeFile(join(root, '.env'), legacy, { mode: 0o600 });
    assert.equal(command().status, 0, 'Isolated upgrade must succeed');
    assert.equal(await readFile(join(root, '.env'), 'utf8'), initial);
    const missingBinding = initial.replace(parseEnv(initial)['COFORM_INSTALLATION_BINDING']!, join(root, 'missing.json'));
    await writeFile(join(root, '.env'), missingBinding, { mode: 0o600 });
    assert.notEqual(command().status, 0);
    assert.equal(await readFile(join(root, '.env'), 'utf8'), missingBinding);
    assert.equal(await readFile(join(root, 'data', 'local-access.json'), 'utf8'), access);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Compose and the actual Linux container share the exact private read-only control identity', { skip: process.env['COFORM_INSTALLATION_TEST_DOCKER'] !== 'true' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-setup-container-'));
  try {
    const configured = await withInstallationLifecycle('POSTGRES_PASSWORD=isolated-fixture-only\n', { repositoryRoot: root, profile: 'private-team', controlDirectory: join(root, 'control') });
    await writeFile(join(root, '.env'), configured.configuration, { mode: 0o600 });
    await mkdir(join(root, 'deploy'));
    await writeFile(join(root, 'deploy', 'compose.yaml'), await readFile(new URL('../deploy/compose.yaml', import.meta.url)));
    const rendered = spawnSync('docker', ['compose', '--env-file', join(root, '.env'), '-f', join(root, 'deploy', 'compose.yaml'), '--profile', 'app', 'config', '--format', 'json'], { encoding: 'utf8', timeout: 15_000, maxBuffer: 100_000, env: { PATH: process.env['PATH'] } });
    assert.equal(rendered.status, 0, 'Isolated Compose rendering must succeed');
    const composition = JSON.parse(rendered.stdout) as { services: Record<string, { volumes: { source: string; target: string; read_only?: boolean; bind?: { create_host_path: boolean } }[]; environment: Record<string, string> }> };
    for (const name of ['api', 'runner', 'realtime', 'workflow-worker']) {
      const service = composition.services[name]!;
      const mount = service.volumes.find(value => value.source === configured.binding.controlDirectory);
      assert.equal(mount?.target, configured.binding.controlDirectory); assert.equal(mount?.read_only, true);
      // Compose releases differ in whether their normalized JSON retains false
      // booleans. An omitted create_host_path is also false in this model.
      assert.notEqual(mount?.bind?.create_host_path, true);
      assert.equal(service.environment['COFORM_INSTALLATION_BINDING'], join(configured.binding.controlDirectory, 'binding.json'));
    }
    const repository = dirname(dirname(fileURLToPath(import.meta.url)));
    const packagePath = join(repository, 'packages', 'installation');
    const nodeModules = join(repository, 'node_modules');
    const program = `import { readFile } from 'node:fs/promises'; import { createInstallationGuard } from ${JSON.stringify(`${packagePath}/src/index.ts`)}; const binding = JSON.parse(await readFile(${JSON.stringify(join(configured.binding.controlDirectory, 'binding.json'))}, 'utf8')); await createInstallationGuard(binding).assertActive(); process.stdout.write('guard-verified');`;
    const container = spawnSync('docker', ['run', '--rm', '--network', 'none', '--read-only', '--user', `${process.getuid!()}:${process.getgid!()}`, '--mount', `type=bind,src=${configured.binding.controlDirectory},dst=${configured.binding.controlDirectory},readonly`, '--mount', `type=bind,src=${packagePath},dst=${packagePath},readonly`, '--mount', `type=bind,src=${nodeModules},dst=${nodeModules},readonly`, process.env['COFORM_DELIVERY_DOCKER_IMAGE'] ?? 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e', 'node', '--input-type=module', '-e', program], { encoding: 'utf8', timeout: 20_000, maxBuffer: 20_000, env: { PATH: process.env['PATH'] } });
    assert.equal(container.status, 0, 'Actual container must validate the host physical identity without writable lifecycle access');
    assert.equal(container.stdout, 'guard-verified');
  } finally { await rm(root, { recursive: true, force: true }); }
});
