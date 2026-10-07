import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import { createDatabase, listEntities, type Database } from '../packages/persistence/src/index.js';
import { installationFromEnvironment, retireGeneration } from '../packages/installation/src/index.js';
import { setupTeam, teamSettings } from './setup-team.js';

const settings = { webOrigin: 'https://coform.example', oidc: { issuer: 'https://identity.example/team', clientId: 'coform-team', clientSecret: "private ' quoted \n ${NOT_AN_ENV_REFERENCE} secret", bootstrapEmail: 'Owner@Example.com', label: 'Team account' } };
const commandFile = fileURLToPath(new URL('./setup-team.ts', import.meta.url));
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'coform-team-setup-')); const configurationFile = join(root, 'team.json');
  await writeFile(configurationFile, JSON.stringify(settings), { mode: 0o600 });
  return { root, configurationFile, options: { repositoryRoot: root, configurationFile, controlDirectory: join(root, 'control') }, clean: () => rm(root, { recursive: true, force: true }) };
}
function command(root: string, args: string[]) { return spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), commandFile, ...args], { cwd: root, env: { PATH: process.env['PATH'] }, encoding: 'utf8', timeout: 10_000 }); }

test('real team setup command creates a guarded PostgreSQL installation without sample credentials, then preserves it exactly', async () => {
  const f = await fixture();
  try {
    const first = command(f.root, ['--config', f.configurationFile, '--control-directory', f.options.controlDirectory]); assert.equal(first.status, 0, first.stderr);
    const source = await readFile(join(f.root, '.env'), 'utf8'); const environment = parseEnv(source);
    assert.equal((await stat(join(f.root, '.env'))).mode & 0o777, 0o600); assert.equal(environment['COFORM_INSTALLATION_PROFILE'], 'private-team'); assert.equal(environment['COFORM_SECURE_COOKIES'], 'true');
    assert.equal(environment['COFORM_SESSION_TOKENS'], undefined); assert.equal(environment['PGLITE_DATA_DIR'], undefined); assert.equal(environment['OPENAI_API_KEY'], undefined);
    assert.equal(new URL(environment['DATABASE_URL']!).password, environment['POSTGRES_PASSWORD']); assert.equal(environment['POSTGRES_PASSWORD']!.length, 64); assert.equal(environment['COFORM_SERVICE_TOKEN']!.length, 64);
    assert.deepEqual(JSON.parse(environment['COFORM_OIDC_CONFIG']!), teamSettings(settings).oidc); assert.equal(environment['TEMPORAL_NAMESPACE'], 'default'); assert.ok(environment['COFORM_DISPATCHER_BINDINGS']);
    await (await installationFromEnvironment(environment))!.assertActive();
    assert.equal(command(f.root, []).status, 0); assert.equal(await readFile(join(f.root, '.env'), 'utf8'), source);
    await assert.rejects(readFile(join(f.root, 'data/local-access.json')), { code: 'ENOENT' });
    for (const secret of [settings.oidc.clientSecret, environment['POSTGRES_PASSWORD']!, environment['COFORM_SERVICE_TOKEN']!]) assert.ok(!first.stdout.includes(secret) && !first.stderr.includes(secret));
  } finally { await f.clean(); }
});
test('pending publication resumes the same credentials and generation; an interrupted hard-link publication is cleaned safely', async () => {
  const f = await fixture();
  try {
    await setupTeam(f.options); const original = await readFile(join(f.root, '.env'), 'utf8'); const binding = parseEnv(original)['COFORM_INSTALLATION_BINDING'];
    await rename(join(f.root, '.env'), join(f.root, '.env.team.pending'));
    // Model a crash before lifecycle settings were appended; helper recovers its already-active binding.
    const pending = original.split('\n').filter(line => !line.startsWith('COFORM_INSTALLATION_BINDING=') && !line.startsWith('COFORM_INSTALLATION_CONTROL_DIRECTORY=')).join('\n');
    await writeFile(join(f.root, '.env.team.pending'), pending, { mode: 0o600 });
    await setupTeam(f.options); assert.equal(await readFile(join(f.root, '.env'), 'utf8'), original); assert.equal(parseEnv(original)['COFORM_INSTALLATION_BINDING'], binding);
    await link(join(f.root, '.env'), join(f.root, '.env.team.pending')); await setupTeam({ repositoryRoot: f.root });
    assert.equal((await stat(join(f.root, '.env'))).nlink, 1); await assert.rejects(readFile(join(f.root, '.env.team.pending')), { code: 'ENOENT' });
  } finally { await f.clean(); }
});
test('existing development state, permissive files, changed identities and retired installation generations remain untouched', async () => {
  const f = await fixture();
  try {
    await chmod(f.configurationFile, 0o644); await assert.rejects(setupTeam(f.options), /private/); await chmod(f.configurationFile, 0o600);
    await mkdir(join(f.root, 'data')); await writeFile(join(f.root, 'data/local-access.json'), 'retained fixture'); await assert.rejects(setupTeam(f.options), /empty data directory/); await rm(join(f.root, 'data'), { recursive: true });
    await writeFile(join(f.root, '.env'), 'COFORM_SESSION_TOKENS=retained-private-fixture\n', { mode: 0o600 }); await assert.rejects(setupTeam(f.options), /no valid team identity/); assert.equal(await readFile(join(f.root, '.env'), 'utf8'), 'COFORM_SESSION_TOKENS=retained-private-fixture\n'); await rm(join(f.root, '.env'));
    await setupTeam(f.options); const original = await readFile(join(f.root, '.env'), 'utf8');
    await writeFile(f.configurationFile, JSON.stringify({ ...settings, oidc: { ...settings.oidc, bootstrapEmail: 'different@example.com' } })); await assert.rejects(setupTeam(f.options), /identity differs/);
    const guard = (await installationFromEnvironment(parseEnv(original)))!; await retireGeneration(guard.binding, { version: 1, operationId: randomUUID(), evidenceDigest: 'b'.repeat(64) });
    await assert.rejects(setupTeam({ repositoryRoot: f.root }), /unavailable/); assert.equal(await readFile(join(f.root, '.env'), 'utf8'), original);
  } finally { await f.clean(); }
});
test('a retained private-team environment without a binding is refused before any authority is provisioned', async () => {
  const f = await fixture();
  try {
    await setupTeam(f.options); const original = await readFile(join(f.root, '.env'), 'utf8');
    const malformed = original.split('\n').filter(line => !line.startsWith('COFORM_INSTALLATION_BINDING=') && !line.startsWith('COFORM_INSTALLATION_CONTROL_DIRECTORY=')).join('\n');
    await writeFile(join(f.root, '.env'), malformed, { mode: 0o600 });
    const alternative = join(f.root, 'must-not-be-provisioned');
    await assert.rejects(setupTeam({ repositoryRoot: f.root, controlDirectory: alternative }), /no lifecycle binding/);
    await assert.rejects(stat(alternative), { code: 'ENOENT' }); assert.equal(await readFile(join(f.root, '.env'), 'utf8'), malformed);
  } finally { await f.clean(); }
});

test('configuration rejects remote HTTP origins, invalid issuers, symbolic files, and a second setup lock', async () => {
  assert.throws(() => teamSettings({ ...settings, webOrigin: 'http://team.example' }), /HTTPS origin/); assert.throws(() => teamSettings({ ...settings, oidc: { ...settings.oidc, issuer: 'http://identity.example' } }), /HTTPS discovery/);
  assert.throws(() => teamSettings({ ...settings, webOrigin: 'https://coform.example/path' }), /HTTPS origin/); assert.equal(teamSettings({ ...settings, webOrigin: 'http://127.0.0.1:3001' }).secureCookies, false);
  const f = await fixture();
  try {
    const alias = join(f.root, 'alias.json'); await symlink(f.configurationFile, alias); await assert.rejects(setupTeam({ ...f.options, configurationFile: alias }), /symbolic/);
    await writeFile(join(f.root, '.env.setup.lock'), 'retained lock', { mode: 0o600 }); await assert.rejects(setupTeam(f.options), { code: 'EEXIST' }); assert.equal(await readFile(join(f.root, '.env.setup.lock'), 'utf8'), 'retained lock');
  } finally { await f.clean(); }
});

test('Compose receives the generated private-team identity, exact literal OIDC secret and matching PostgreSQL credentials', { skip: process.env['COFORM_TEAM_TEST_COMPOSE'] !== 'true' }, async () => {
  const f = await fixture();
  try {
    await setupTeam(f.options); const environment = parseEnv(await readFile(join(f.root, '.env'), 'utf8'));
    await mkdir(join(f.root, 'deploy')); await writeFile(join(f.root, 'deploy/compose.yaml'), await readFile(new URL('../deploy/compose.yaml', import.meta.url)));
    const rendered = spawnSync('docker', ['compose', '--env-file', join(f.root, '.env'), '-f', join(f.root, 'deploy/compose.yaml'), '--profile', 'app', 'config', '--format', 'json'], { encoding: 'utf8', timeout: 15_000, maxBuffer: 100_000, env: { PATH: process.env['PATH'] } });
    assert.equal(rendered.status, 0, 'Isolated Compose configuration must render');
    const composition = JSON.parse(rendered.stdout) as { services: Record<string, { environment: Record<string, string> }> };
    const api = composition.services['api']!.environment;
    assert.deepEqual(JSON.parse(api['COFORM_OIDC_CONFIG']!), teamSettings(settings).oidc); assert.equal(api['COFORM_SESSION_TOKENS'], undefined);
    assert.equal(new URL(api['DATABASE_URL']!).password, composition.services['postgres']!.environment['POSTGRES_PASSWORD']); assert.equal(api['COFORM_INSTALLATION_BINDING'], environment['COFORM_INSTALLATION_BINDING']);
    for (const name of ['api', 'runner', 'realtime', 'workflow-worker']) assert.equal(composition.services[name]!.environment['COFORM_INSTALLATION_PROFILE'], 'private-team');
  } finally { await f.clean(); }
});

test('the generated private-team environment boots the API and runner with empty durable stores, fresh PostgreSQL, active fencing and no seeded token shortcut', { skip: !process.env['TEST_DATABASE_URL'], timeout: 30_000 }, async () => {
  const f = await fixture(); const databaseName = `coform_team_launch_${randomUUID().replaceAll('-', '')}`; let administrator: Database | undefined; let observed: Database | undefined; let child: ReturnType<typeof spawn> | undefined; let runner: ReturnType<typeof spawn> | undefined;
  try {
    await setupTeam(f.options); const environment = parseEnv(await readFile(join(f.root, '.env'), 'utf8'));
    administrator = await createDatabase({ url: process.env['TEST_DATABASE_URL']! }); await administrator.query(`CREATE DATABASE "${databaseName}"`);
    const url = new URL(process.env['TEST_DATABASE_URL']!); url.pathname = `/${databaseName}`;
    const probe = createServer(); await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve)); const address = probe.address(); assert.ok(address && typeof address === 'object'); const port = address.port; await new Promise<void>(resolve => probe.close(() => resolve()));
    let output = ''; const repository = dirname(dirname(fileURLToPath(import.meta.url)));
    child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), join(repository, 'apps/api/src/server.ts')], { cwd: f.root, env: { PATH: process.env['PATH'], ...environment, DATABASE_URL: url.href, API_HOST: '127.0.0.1', API_PORT: String(port), COFORM_ARTIFACT_DIR: join(f.root, 'artifacts') }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout!.on('data', chunk => { output += String(chunk); }); child.stderr!.on('data', chunk => { output += String(chunk); });
    const origin = `http://127.0.0.1:${port}`; let healthy = false;
    for (let attempt = 0; attempt < 200; attempt++) {
      if (child.exitCode !== null) throw new Error('The isolated API exited before readiness.');
      try { healthy = (await fetch(`${origin}/api/health`)).ok; } catch { /* Wait for this owned child only. */ }
      if (healthy) break; await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(healthy, true, 'Actual API must become healthy'); assert.match(output, /postgres/);
    assert.equal((await stat(join(f.root, 'artifacts'))).mode & 0o777, 0o700);
    assert.deepEqual(await readdir(join(f.root, 'artifacts')), [], 'Fresh artifact storage exists before any output is published');
    const runnerProbe = createServer(); await new Promise<void>(resolve => runnerProbe.listen(0, '127.0.0.1', resolve)); const runnerAddress = runnerProbe.address(); assert.ok(runnerAddress && typeof runnerAddress === 'object'); await new Promise<void>(resolve => runnerProbe.close(() => resolve()));
    const journal = join(f.root, 'runner');
    runner = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), join(repository, 'apps/runner/src/server.ts')], { cwd: f.root, env: { PATH: process.env['PATH'], ...environment, COFORM_API_URL: origin, COFORM_RUNNER_HOST: '127.0.0.1', COFORM_RUNNER_PORT: String(runnerAddress.port), COFORM_RUNNER_DATA_DIR: journal }, stdio: 'ignore' });
    let runnerHealthy = false;
    for (let attempt = 0; attempt < 200; attempt++) {
      if (runner.exitCode !== null) throw new Error('The isolated runner exited before readiness.');
      try { runnerHealthy = (await fetch(`http://127.0.0.1:${runnerAddress.port}/health`)).ok; } catch { /* Wait only for the owned fixture. */ }
      if (runnerHealthy) break; await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(runnerHealthy, true); assert.equal((await stat(journal)).mode & 0o777, 0o700);
    assert.deepEqual(await readdir(journal), [], 'Fresh journal exists without any provider invocation or fabricated receipt');
    assert.deepEqual(await (await fetch(`${origin}/api/auth/config`)).json(), { oidc: { label: 'Team account' }, localTokensEnabled: false });
    assert.equal((await fetch(`${origin}/api/auth/session`, { method: 'POST', headers: { Origin: settings.webOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'not-a-seeded-credential' }) })).status, 401);
    observed = await createDatabase({ url: url.href }); assert.deepEqual((await listEntities<{ id: string; kind: string }>(observed, 'actor')).map(actor => ({ id: actor.id, kind: actor.kind })), [{ id: 'service-worker', kind: 'service' }]); assert.deepEqual(await listEntities(observed, 'engagement'), []); assert.deepEqual(await listEntities(observed, 'membership'), []);
    const guard = (await installationFromEnvironment(environment))!; await retireGeneration(guard.binding, { version: 1, operationId: randomUUID(), evidenceDigest: 'c'.repeat(64) });
    await Promise.all([child, runner].map(process => new Promise<void>((resolve, reject) => { if (process.exitCode !== null) return resolve(); const timer = setTimeout(() => reject(new Error('Fenced service did not stop')), 8_000); process.once('exit', () => { clearTimeout(timer); resolve(); }); })));
  } finally {
    for (const process of [child, runner]) if (process && process.exitCode === null) { process.kill('SIGTERM'); await new Promise<void>(resolve => { const timer = setTimeout(() => { process.kill('SIGKILL'); resolve(); }, 5_000); process.once('exit', () => { clearTimeout(timer); resolve(); }); }); }
    await observed?.close(); if (administrator) { await administrator.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`); await administrator.close(); } await f.clean();
  }
});
