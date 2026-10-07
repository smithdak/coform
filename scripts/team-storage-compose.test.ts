import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { setupTeam } from './setup-team.js';
import { TEAM_STORAGE_MANIFEST, TEAM_STORAGE_OVERLAY, TeamStorageManifestSchema } from './team-storage.js';
import { writeComposeInventory, validateRecoveryInspection } from './recovery/inventory.js';
import { type ComposeInventorySelection } from './recovery/inventory-profile.js';
import { prepareDisposal } from './recovery/disposal-plan.js';
import { applyDisposal } from './recovery/disposal.js';
import { verifyArchive } from './recovery/archive.js';
import { verifyBuiltRelease } from './release/image.js';
import { LOCAL_RECOVERY_DOCKER } from './recovery/docker-transport.js';
import { assertRetiredGeneration } from '../packages/installation/src/index.js';

const execute = promisify(execFile), selectedPackage = process.env['COFORM_TEAM_STORAGE_PACKAGE'];
const enabled = Boolean(selectedPackage) && process.platform === 'linux' && process.getuid?.() === 1000 && process.getgid?.() === 1000;
const require = createRequire(new URL('../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../packages/persistence/node_modules/postgres');
const temporalImage = 'temporalio/temporal:1.6.1@sha256:0936c35553b2d8d13c368e44f2628d4d12d4d53d45046f0673c4726499e9a3c0';

/** Actual fresh API/runner/PostgreSQL/Temporal services, inspected configuration
 * and reviewed disposal. Only foreign /proc inspection is injected. No identity
 * provider or coding provider is contacted; realtime/workflow stay created. */
test('fresh private bind-store installation reaches actual Compose inventory and reviewed operational removal', { skip: !enabled, timeout: 180_000 }, async () => {
  const base = await mkdtemp(join(tmpdir(), 'coform-private-storage-compose-')), installation = join(base, 'installation'), packageDirectory = resolve(selectedPackage!);
  const project = `coform_storage_${randomUUID().replaceAll('-', '')}`, composeFile = join(base, 'compose.yaml'), fixtureFile = join(base, 'fixture.yaml');
  await mkdir(installation, { mode: 0o700 });
  const environmentFile = join(installation, '.env'), sourceFile = join(installation, '.env.sources'), sourcesOverlay = join(installation, 'compose.sources.yaml');
  const cliEnvironment = { PATH: process.env['PATH'], HOME: base, DOCKER_CONFIG: join(base, 'docker-client'), COFORM_RELEASE_ENV_FILE: environmentFile };
  await mkdir(cliEnvironment.DOCKER_CONFIG, { mode: 0o700 });
  async function docker(args: string[], maximum = 1_000_000) {
    try { return (await execute('docker', [...LOCAL_RECOVERY_DOCKER, ...args], { env: cliEnvironment, timeout: 40_000, maxBuffer: maximum })).stdout; }
    catch { throw new Error('Private storage fixture Docker operation failed; private diagnostics withheld'); }
  }
  const composeArgs = ['compose', '--project-name', project, '--env-file', environmentFile, '-f', composeFile, '-f', join(packageDirectory, 'compose.release.yaml'), '-f', join(installation, TEAM_STORAGE_OVERLAY), '-f', sourcesOverlay, '-f', fixtureFile, '--profile', 'app'];
  const compose = (...args: string[]) => docker([...composeArgs, ...args]);
  let postgresOid: string | undefined, admin: ReturnType<typeof postgres> | undefined;
  let report: Record<string, unknown> | undefined;
  const toolingFiles = ['scripts/setup-team.ts', 'scripts/team-storage.ts', 'scripts/team-storage-compose.test.ts', 'scripts/installation-setup.ts', 'scripts/local-dispatcher-config.ts', 'scripts/recovery/inventory.ts', 'scripts/recovery/inventory-profile.ts', 'scripts/recovery/inventory-compose.ts', 'scripts/recovery/inventory-host.ts', 'scripts/recovery/disposal.ts', 'scripts/recovery/disposal-plan.ts', 'scripts/recovery/disposal-state.ts', 'scripts/recovery/disposal-files.ts', 'scripts/recovery/disposal-host.ts'];
  async function sourceDigest() { const hash = createHash('sha256'); for (const path of [...toolingFiles].sort()) hash.update(path).update('\0').update(await readFile(resolve(path))); return hash.digest('hex'); }
  const toolingDigest = await sourceDigest();
  try {
    const receipt = await verifyBuiltRelease(packageDirectory, { deadline: Date.now() + 60_000 });
    assert.match(receipt.imageId, /^sha256:[a-f0-9]{64}$/); assert.match(receipt.verification.revision, /^[a-f0-9]{40}$/);
    // Verify runtime UIDs in never-authorized ephemeral containers before any
    // service receives the freshly generated credentials or private mounts.
    for (const image of [receipt.imageId, temporalImage]) {
      const uid = await docker(['run', '--rm', '--label', `com.docker.compose.project=${project}`, '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--entrypoint', '/usr/bin/id', image, '-u']);
      const gid = await docker(['run', '--rm', '--label', `com.docker.compose.project=${project}`, '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--entrypoint', '/usr/bin/id', image, '-g']);
      assert.equal(uid.trim(), '1000'); assert.equal(gid.trim(), '1000');
    }
    const oidc = join(installation, 'team.json'); await writeFile(oidc, JSON.stringify({ webOrigin: 'https://coform.example', oidc: { issuer: 'https://identity.example', clientId: 'coform', clientSecret: 'PRIVATE_DISPOSABLE_IDENTITY_SECRET', bootstrapEmail: 'owner@example.com' } }), { mode: 0o600 });
    await setupTeam({ repositoryRoot: installation, configurationFile: oidc, controlDirectory: join(base, 'control'), dataDirectory: join(base, 'stores') });
    const storage = TeamStorageManifestSchema.parse(JSON.parse(await readFile(join(installation, TEAM_STORAGE_MANIFEST), 'utf8')));
    await writeFile(composeFile, await readFile(new URL('../deploy/compose.yaml', import.meta.url)), { mode: 0o600 });
    await writeFile(sourceFile, 'COFORM_GITHUB_SOURCES=\'{"bindings":[]}\'\nCOFORM_GITHUB_TOKEN_FIXTURE=PRIVATE_NEVER_USED_FIXTURE_TOKEN\n', { mode: 0o600 });
    await writeFile(sourcesOverlay, `services:\n  api:\n    env_file: !override\n      - ${JSON.stringify(environmentFile)}\n      - ${JSON.stringify(sourceFile)}\n`, { mode: 0o600 });
    async function freePort() { const server = createServer(); await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); const address = server.address(); assert.ok(address && typeof address !== 'string'); await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); return address.port; }
    const ports = await Promise.all(Array.from({ length: 5 }, () => freePort())); assert.equal(new Set(ports).size, 5);
    await writeFile(fixtureFile, `services:\n  postgres:\n    ports: !override ["127.0.0.1:${ports[0]}:5432"]\n  temporal:\n    ports: !override ["127.0.0.1:${ports[1]}:7233", "127.0.0.1:${ports[2]}:8233"]\n  api:\n    ports: !override ["127.0.0.1:${ports[3]}:3001"]\n  realtime:\n    ports: !override ["127.0.0.1:${ports[4]}:3002"]\n`, { mode: 0o600 });
    const rendered = JSON.parse(await compose('config', '--format', 'json')) as { services: Record<string, { image: string; environment: Record<string, string>; volumes: { type: string; source: string; target: string; bind?: { create_host_path: boolean } }[] }> };
    for (const service of ['api', 'runner', 'temporal'] as const) { const mount = rendered.services[service]!.volumes.find(value => value.target === (service === 'temporal' ? '/home/temporal' : '/app/data'))!; assert.equal(mount.type, 'bind'); assert.equal(mount.source, storage.roots[service].path); assert.equal(mount.bind?.create_host_path, false); }
    assert.equal(rendered.services['postgres']!.volumes[0]!.type, 'volume');
    for (const service of ['api', 'runner', 'realtime', 'workflow-worker']) assert.equal(rendered.services[service]!.image, receipt.imageId);
    assert.equal(rendered.services['api']!.environment['COFORM_GITHUB_TOKEN_FIXTURE'], 'PRIVATE_NEVER_USED_FIXTURE_TOKEN');
    for (const service of ['runner', 'realtime', 'workflow-worker']) assert.equal(rendered.services[service]!.environment['COFORM_GITHUB_TOKEN_FIXTURE'], undefined);
    await compose('create', '--pull', 'never', '--no-build');
    await compose('up', '-d', '--no-build', '--pull', 'never', 'postgres', 'temporal', 'api', 'runner');
    const ids: Record<string, string> = Object.fromEntries(await Promise.all(['api', 'runner', 'realtime', 'workflow-worker', 'postgres', 'temporal'].map(async service => [service, (await compose('ps', '--all', '--quiet', service)).trim()] as const)));
    for (const id of Object.values(ids)) assert.match(id, /^[a-f0-9]{64}$/); const postgresId = ids['postgres']!;
    const observed = JSON.parse(await docker(['inspect', ...Object.values(ids)])) as { Id: string; Config: { Labels: Record<string, string> }; NetworkSettings: { Ports: Record<string, { HostIp: string; HostPort: string }[]> } }[];
    for (const item of observed) assert.equal(item.Config.Labels['com.docker.compose.project'], project);
    const port = (id: string, internal: string) => { const binding = observed.find(value => value.Id === id)!.NetworkSettings.Ports[internal]![0]!; assert.equal(binding.HostIp, '127.0.0.1'); return binding.HostPort; };
    const apiOrigin = `http://127.0.0.1:${port(ids['api']!, '3001/tcp')}`;
    const expires = Date.now() + 30_000;
    for (;;) { try { if ((await fetch(`${apiOrigin}/api/health`, { signal: AbortSignal.timeout(2000) })).ok) break; } catch { /* Await this owned service. */ } if (Date.now() > expires) throw new Error('Owned private-team API failed readiness'); await new Promise(done => setTimeout(done, 100)); }
    assert.deepEqual(await (await fetch(`${apiOrigin}/api/auth/config`)).json(), { oidc: { label: 'your team account' }, localTokensEnabled: false });
    const databaseUrl = new URL(rendered.services['api']!.environment['DATABASE_URL']!); databaseUrl.hostname = '127.0.0.1'; databaseUrl.port = port(postgresId, '5432/tcp'); databaseUrl.pathname = 'postgres';
    admin = postgres(databaseUrl.href, { max: 1, onnotice: () => {} }); postgresOid = (await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', ['coform']))[0]!.oid;
    await compose('stop', '--timeout', '15', 'api', 'runner', 'realtime', 'workflow-worker', 'temporal');
    for (const path of [join(storage.roots.api.path, 'artifacts'), join(storage.roots.runner.path, 'runner'), join(storage.roots.temporal.path, 'temporal.db')]) { const info = await lstat(path); assert.equal(info.uid, 1000); }
    const selection: ComposeInventorySelection = { version: 1, installationId: 'private-storage-fixture', project, directory: join(base, 'inventory'), sourceCheckoutDirectory: join(packageDirectory, 'source'), sourceRevision: receipt.verification.revision, sourceReleaseAttestation: 'operator-reviewed-image-correspondence', containers: { api: ids['api']!, runner: ids['runner']!, realtime: ids['realtime']!, workflow: ids['workflow-worker']!, postgres: postgresId, temporal: ids['temporal']! }, hostSupervisors: [], operatorConfigurationFiles: [environmentFile, oidc, sourceFile, sourcesOverlay, ...[TEAM_STORAGE_MANIFEST, TEAM_STORAGE_OVERLAY, '.coform-team-storage.intent.json'].map(name => join(installation, name))], databasePasswordEnvironment: 'COFORM_BACKUP_PASSWORD', limits: { maxBytes: 100_000_000, maxEntries: 10_000, timeoutMs: 60_000 } };
    const generated = await writeComposeInventory(selection, 'generate'); await validateRecoveryInspection(generated.configuration, {}, { requireStopped: true });
    const options = { password: decodeURIComponent(databaseUrl.password), quiesced: true, inspectProcesses: async () => {} };
    const prepared = await prepareDisposal({ version: 1, configuration: generated.configuration, directory: join(base, 'retention'), sourceRevision: selection.sourceRevision, postgresContainer: postgresId, retention: { reason: 'Retire only the explicitly created private storage fixture.', custodian: 'Fixture operator', reviewAfter: new Date(Date.now() + 86400_000).toISOString(), holds: 'none-confirmed-by-operator', archiveDisposition: 'retain-until-separately-reviewed' }, maxDatabaseBytes: 10_000_000, maxDatabaseEntries: 10_000, timeoutMs: 60_000 }, options);
    assert.equal(prepared.plan.database.oid, postgresOid); assert.ok(prepared.plan.containers.every(value => value.id !== postgresId));
    const result = await applyDisposal({ directory: prepared.plan.request.directory, acceptedPlanDigest: prepared.digest, quiesced: true }, options); assert.equal(result.status, 'operational-copies-removed');
    await verifyArchive(prepared.plan.archive, prepared.plan.archiveDigest); await assertRetiredGeneration(storage.binding, { version: 1, operationId: prepared.plan.operationId, evidenceDigest: prepared.digest });
    for (const target of prepared.plan.targets) await assert.rejects(lstat(target.path), { code: 'ENOENT' }); assert.equal((await admin.unsafe('SELECT oid FROM pg_database WHERE datname=$1', ['coform'])).length, 0);
    assert.equal((JSON.parse(await docker(['inspect', postgresId])) as { State: { Running: boolean } }[])[0]!.State.Running, true);
    report = { schemaVersion: 1, recordedAt: new Date().toISOString(), passed: true, sourceRevision: selection.sourceRevision, imageId: receipt.imageId, imageReceiptDigest: createHash('sha256').update(await readFile(join(packageDirectory, 'IMAGE-RECEIPT.json'))).digest('hex'), storageTooling: { files: toolingFiles, digest: toolingDigest, sourcesUnchanged: true }, operator: { uid: process.getuid!(), gid: process.getgid!() }, checks: ['actual-runtime-uid-gid', 'fresh-seed-free-api', 'exact-overlay-bind-roots', 'api-only-github-configuration', 'actual-temporal-sqlite', 'effective-compose-inventory', 'reviewed-operational-removal', 'retained-archive-and-lifecycle', 'postgres-server-and-volume-preserved'], archiveDigest: prepared.plan.archiveDigest, actualLiveIdentityCalls: 0, paidProviderCalls: 0, limits: ['Foreign /proc inspection is injected; full operator process visibility is separate evidence.', 'Created realtime/workflow services stay stopped. No actual OIDC account, customer acceptance or installed deployment is certified.'] };
  } finally {
    await admin?.end();
    // This project is random, fixture-created and every remaining container is
    // rechecked by exact project label before removing its own PostgreSQL volume.
    const remaining = (await docker(['container', 'ls', '--all', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.ID}}'])).trim().split('\n').filter(Boolean);
    if (remaining.length) { const entries = JSON.parse(await docker(['inspect', ...remaining])) as { Config: { Labels: Record<string, string> } }[]; for (const value of entries) assert.equal(value.Config.Labels['com.docker.compose.project'], project); }
    // The original Compose inputs may have been logically removed. Select only
    // the UUID project's exact remaining identities and owned volume labels.
    for (const id of remaining) await docker(['rm', '--force', id]);
    for (const volume of (await docker(['volume', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Name}}'])).trim().split('\n').filter(Boolean)) { assert.ok(volume.startsWith(project + '_')); await docker(['volume', 'rm', volume]); }
    const network = (await docker(['network', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Name}}'])).trim(); if (network) { assert.equal(network, project + '_default'); await docker(['network', 'rm', network]); }
    await rm(base, { recursive: true, force: true });
  }
  assert.equal(await sourceDigest(), toolingDigest, 'Storage tooling changed during rehearsal');
  assert.ok(report); report['cleanup'] = { completed: true, fixtureContainersRemoved: true, fixtureVolumesRemoved: true, sharedInstallationTouched: false };
  await mkdir(resolve('artifacts'), { recursive: true }); await writeFile(resolve(process.env['COFORM_TEAM_STORAGE_REPORT'] ?? 'artifacts/private-storage-rehearsal.json'), JSON.stringify(report, null, 2) + '\n');
});
