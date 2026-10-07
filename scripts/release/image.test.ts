import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseEnv } from 'node:util';
import { command } from './common.js';
import { assertNoImageHooks, expectedImageEnvironment, ReleaseImageReceiptSchema, verifyBuiltRelease, verifyImage } from './image.js';
import { verifyReleasePackage } from './package.js';

const directory = process.env['COFORM_RELEASE_TEST_PACKAGE'];
test('image environment requires exactly the reviewed base and generated recipe', () => {
  const base = ['PATH=/usr/local/bin:/usr/bin:/bin', 'NODE_VERSION=24.20.0'];
  const expected = ['PATH=/pnpm:/usr/local/bin:/usr/bin:/bin', 'NODE_VERSION=24.20.0', 'PNPM_HOME=/pnpm', 'DO_NOT_TRACK=1', 'TURBO_TELEMETRY_DISABLED=1'];
  expectedImageEnvironment(base, expected);
  for (const extra of ['NODE_OPTIONS=--import=/tmp/evil.js', 'NODE_PATH=/tmp/evil', 'LD_PRELOAD=/tmp/evil.so', 'PATH=/tmp:/bin']) assert.throws(() => expectedImageEnvironment(base, [...expected, extra]), /environment/);
});
test('image startup verification refuses health checks and undeclared lifecycle hooks', () => {
  assertNoImageHooks({}); assertNoImageHooks({ Healthcheck: null, OnBuild: [], Shell: [] });
  for (const config of [{ Healthcheck: { Test: ['CMD', '/unreviewed'] } }, { OnBuild: ['RUN /unreviewed'] }, { Shell: ['/unreviewed'] }, { StopSignal: 'SIGKILL' }]) assert.throws(() => assertNoImageHooks(config), /undeclared lifecycle hook/);
});

for (const privateStores of [false, true]) test(`verified image provisions fresh private-team configuration with ${privateStores ? 'private bind stores' : 'named volumes'} under the supported UID 1000 profile`, { skip: !directory || process.getuid?.() !== 1000 || process.getgid?.() !== 1000, timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-release-setup-')); await chmod(root, 0o700);
  const installation = join(root, 'installation'), controlParent = join(root, 'control-parent'), control = join(controlParent, 'installation'), settings = join(root, 'team.json');
  const dataParent = join(root, 'data-parent'), dataDirectory = join(dataParent, 'stores');
  const limits = { deadline: Date.now() + 50_000 }, name = `coform-release-setup-${randomUUID()}`;
  try {
    await mkdir(installation, { mode: 0o700 }); await mkdir(controlParent, { mode: 0o700 });
    if (privateStores) await mkdir(dataParent, { mode: 0o700 });
    await writeFile(settings, JSON.stringify({ webOrigin: 'https://coform.example', oidc: { issuer: 'https://identity.example/team', clientId: 'release-fixture', clientSecret: 'private-release-fixture-only', bootstrapEmail: 'owner@example.com', label: 'Team account' } }), { mode: 0o600 });
    const receipt = ReleaseImageReceiptSchema.parse(JSON.parse(await readFile(join(directory!, 'IMAGE-RECEIPT.json'), 'utf8')));
    let diagnostics = '';
    const setupArgs = ['--host', 'unix:///var/run/docker.sock', 'run', '--name', name, '--rm', '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--env', 'TSX_DISABLE_CACHE=1', '--user', '1000:1000', '--workdir', installation, '--mount', `type=bind,src=${installation},dst=${installation}`, '--mount', `type=bind,src=${controlParent},dst=${controlParent}`, '--mount', `type=bind,src=${settings},dst=${settings},readonly`, ...(privateStores ? ['--mount', `type=bind,src=${dataParent},dst=${dataParent}`] : []), '--entrypoint', '/usr/local/bin/node', receipt.imageId, '--import', '/app/node_modules/tsx/dist/loader.mjs', '/app/scripts/setup-team.ts', '--config', settings, '--control-directory', control, ...(privateStores ? ['--data-directory', dataDirectory] : [])];
    const output = await command('docker', setupArgs, limits, { diagnostic: bytes => { diagnostics = bytes.toString(); } }).catch(() => { throw new Error(`Synthetic setup fixture failed: ${diagnostics}`); });
    assert.ok(!output.toString().includes('private-release-fixture-only'));
    const envFile = join(installation, '.env'), environment = parseEnv(await readFile(envFile, 'utf8'));
    assert.equal((await stat(envFile)).mode & 0o777, 0o600); assert.equal(environment['COFORM_SESSION_TOKENS'], undefined); assert.equal(environment['COFORM_INSTALLATION_PROFILE'], 'private-team');
    assert.equal(JSON.parse(environment['COFORM_OIDC_CONFIG']!).clientId, 'release-fixture');
    const environmentBeforeRetry = await readFile(envFile);
    await command('docker', setupArgs, limits);
    assert.deepEqual(await readFile(envFile), environmentBeforeRetry);
    const composition = JSON.parse((await command('docker', ['--host', 'unix:///var/run/docker.sock', 'compose', '--project-name', `release-fixture-${randomUUID()}`, '--env-file', envFile, '-f', join(directory!, 'source/deploy/compose.yaml'), '-f', join(directory!, 'compose.release.yaml'), ...(privateStores ? ['-f', join(installation, '.coform-team-storage.yaml')] : []), '--profile', 'app', 'config', '--format', 'json'], limits, { env: { COFORM_RELEASE_ENV_FILE: envFile }, maximum: 100_000 })).toString()) as { services: Record<string, { image: string; build?: unknown; environment: Record<string, string>; volumes: { type: string; source: string; target: string; bind?: { create_host_path: boolean } }[] }> };
    for (const key of ['api', 'runner', 'realtime', 'workflow-worker']) { assert.equal(composition.services[key]!.image, receipt.imageId); assert.equal(composition.services[key]!.build, undefined); assert.equal(composition.services[key]!.environment['COFORM_INSTALLATION_BINDING'], environment['COFORM_INSTALLATION_BINDING']); }
    assert.equal(composition.services['postgres']!.volumes[0]!.type, 'volume');
    if (privateStores) {
      for (const service of ['api', 'runner', 'temporal']) {
        const path = join(dataDirectory, service), info = await stat(path);
        assert.equal(info.uid, 1000); assert.equal(info.gid, 1000); assert.equal(info.mode & 0o777, 0o700);
        const mount = composition.services[service]!.volumes.find(value => value.target === (service === 'temporal' ? '/home/temporal' : '/app/data'))!;
        assert.equal(mount.type, 'bind'); assert.equal(mount.source, path); assert.equal(mount.bind?.create_host_path, false);
      }
    }
  } finally {
    await command('docker', ['--host', 'unix:///var/run/docker.sock', 'rm', '--force', name], { deadline: Date.now() + 10_000 }).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
test('actual Docker verification rejects altered source, ignored shadow JS, Git leakage and a lying replacement Node without starting candidate code', { skip: !directory, timeout: 300_000 }, async () => {
  const limits = { deadline: Date.now() + 280_000 };
  const manifest = await verifyReleasePackage(directory!, limits);
  const receipt = ReleaseImageReceiptSchema.parse(JSON.parse(await readFile(join(directory!, 'IMAGE-RECEIPT.json'), 'utf8')));
  await verifyBuiltRelease(directory!, limits);
  const docker = (args: string[], input?: string) => command('docker', ['--host', 'unix:///var/run/docker.sock', ...args], limits, { ...(input ? { input } : {}), maximum: 1_000_000, env: { DOCKER_BUILDKIT: '1' } });
  assert.equal((await docker(['image', 'inspect', receipt.tag, '--format', '{{.Id}}'])).toString().trim(), receipt.imageId);
  const cases = [
    { command: "printf 'modified source\\n' > /app/apps/api/src/server.ts", message: /source bytes/ },
    { command: "printf 'ignored shadow\\n' > /app/apps/api/src/server.js", message: /undeclared executable/ },
    { command: 'mkdir /app/.git', message: /Git authority/ },
    { command: "printf '#!/bin/sh\\nprintf fabricated-evidence\\n' > /usr/local/bin/node", message: /runtime differs/ },
    { command: 'mv /app/apps/api /app/api-rebound && ln -s /app/api-rebound /app/apps/api', message: /ancestor/ },
    { command: 'true\nENV NODE_OPTIONS=--import=/unreviewed.js', message: /environment differs/ },
    { command: 'true\nHEALTHCHECK CMD /unreviewed', message: /undeclared lifecycle hook/ },
  ];
  for (const item of cases) {
    const tag = `coform-release-fixture:${randomUUID()}`; let id: string | undefined;
    try {
      id = (await docker(['build', '--quiet', '--network', 'none', '--pull=false', '--tag', tag, '-'], `FROM ${receipt.tag}\nUSER root\nRUN ${item.command}\nUSER node\n`)).toString().trim();
      assert.match(id, /^sha256:[a-f0-9]{64}$/);
      await assert.rejects(verifyImage(directory!, manifest, id, limits), item.message);
    } finally {
      if (id) await command('docker', ['--host', 'unix:///var/run/docker.sock', 'image', 'rm', '--force', tag], { deadline: Date.now() + 20_000 }, { maximum: 100_000 });
    }
  }
});
