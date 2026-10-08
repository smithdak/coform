import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createApp } from '../../apps/api/src/app.js';
import type { Actor, DispatcherBinding } from '../../packages/contracts/src/index.js';
import { activateGeneration, initializeInstallation, writeInstallationBinding } from '../../packages/installation/src/index.js';
import { createDatabase, listEntities, type Database } from '../../packages/persistence/src/index.js';
import { removeRecordedFixtureContainer } from '../verification/owned-container-cleanup.js';
import { captureArchive, RecoveryConfigurationSchema, stageRestore } from './archive.js';
import { applyInstallationActivation } from './activation.js';
import { prepareInstallationActivation, type InstallationActivationRequest } from './activation-plan.js';
import { validatedActivationAuthority } from './activation-service.js';
import { RECOVERY_TEMPORAL_IMAGE } from './activation-temporal-container.js';
import { postgresAdapter } from './postgres.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const temporalRequire = createRequire(new URL('../../apps/workflow-worker/package.json', import.meta.url));
export const { Connection, Client } = temporalRequire('@temporalio/client') as typeof import('../../apps/workflow-worker/node_modules/@temporalio/client');
const execute = promisify(execFile);
export const fixtureDocker = (...args: string[]) => execute('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { timeout: 30_000, maxBuffer: 1_000_000 });
async function port() {
  const server = createServer(); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); return address.port;
}
type Authority = Awaited<ReturnType<typeof validatedActivationAuthority>>;
export type TemporalOperatorFixture = { base: string; staged: string; directory: string; authority: Authority; containers: Map<string, string | undefined> };

/** Actual PostgreSQL backup/restore, generation retirement/activation and owned
 * Temporal SQLite. Only foreign /proc writer inspection is injected. No core
 * execution workers are launched, and no provider credentials are supplied. */
export async function withTemporalOperatorFixture(databaseUrl: string, postgresContainer: string, action: (fixture: TemporalOperatorFixture) => Promise<void>) {
  const sourceUrl = new URL(databaseUrl); assert.equal(sourceUrl.hostname, '127.0.0.1');
  const password = decodeURIComponent(sourceUrl.password), suffix = randomUUID().replaceAll('-', '');
  const sourceName = `coform-source-${suffix}`, targetName = `coform_restore_${suffix}`;
  const base = await mkdtemp(join(tmpdir(), 'coform-temporal-operator-')); await chmod(base, 0o700);
  const containers = new Map<string, string | undefined>(), databases = new Map<string, number>();
  const admin = postgres(databaseUrl, { max: 1, onnotice: () => {} }); let source: Database | undefined;
  const inspectProcesses = async () => {}; // Explicit foreign-/proc fixture boundary.
  let originalFailure: unknown;
  try {
    for (const name of [sourceName, targetName]) {
      await admin.unsafe(`CREATE DATABASE "${name}"`);
      const rows = await admin<{ oid: number }[]>`SELECT oid FROM pg_database WHERE datname=${name}`;
      assert.equal(rows.length, 1); databases.set(name, rows[0]!.oid);
    }
    sourceUrl.pathname = sourceName; source = await createDatabase({ url: sourceUrl.href });
    await createApp({ database: source, sessionTokens: {}, webOrigin: 'http://localhost:5173' });
    for (const actor of (await listEntities<Actor>(source, 'actor')).filter(value => value.kind === 'human')) await source.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', ['https://fixture.invalid', actor.id, actor.id, `${actor.id}@fixture.invalid`]);
    const artifacts = join(base, 'artifacts'), runner = join(base, 'runner'), temporal = join(base, 'temporal'), application = join(base, 'release'), web = join(base, 'web');
    for (const path of [artifacts, runner, temporal, application, web]) await mkdir(path, { mode: 0o700 });
    await writeFile(join(artifacts, 'retained.txt'), 'private fixture artifact', { mode: 0o600 });
    await writeFile(join(web, 'index.html'), '<!doctype html><title>Recovery fixture</title>', { mode: 0o600 });
    await writeFile(join(application, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    await writeFile(join(application, 'package.json'), '{"name":"temporal-operator-release-fixture","private":true}\n');
    const git = (...args: string[]) => execute('git', ['-C', application, ...args], { timeout: 10_000, env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    await git('init', '--quiet'); await git('add', 'package.json', 'pnpm-lock.yaml'); await git('-c', 'user.name=Recovery', '-c', 'user.email=recovery@example.test', 'commit', '--quiet', '-m', 'Fixture release');
    const revision = (await git('rev-parse', 'HEAD')).stdout.trim();
    const old = await initializeInstallation({ controlDirectory: join(base, 'control'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 100, shutdownTimeoutMs: 1000 });
    const bindingFile = join(old.controlDirectory, 'source.binding.json'); await writeInstallationBinding(bindingFile, old); await activateGeneration(old, { version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
    const sourceTemporalName = `coform-temporal-operator-source-${randomUUID()}`; containers.set(sourceTemporalName, undefined);
    const sourceId = (await fixtureDocker('run', '--detach', '--pull', 'never', '--name', sourceTemporalName, '--user', `${process.getuid!()}:${process.getgid!()}`, '--env', 'USER=coform-recovery', '--memory', '512m', '--cpus', '1', '--publish', '127.0.0.1::7233', '--mount', `type=bind,src=${temporal},dst=/recovery`, RECOVERY_TEMPORAL_IMAGE, '--disable-config-file', '--disable-config-env', 'server', 'start-dev', '--ip', '0.0.0.0', '--db-filename', '/recovery/temporal.db', '--headless')).stdout.trim();
    assert.match(sourceId, /^[a-f0-9]{64}$/); containers.set(sourceTemporalName, sourceId);
    const address = (await fixtureDocker('port', sourceId, '7233/tcp')).stdout.trim();
    const connection = await Connection.connect({ address, connectTimeout: 20_000 }); await connection.close(); await fixtureDocker('stop', '--time', '10', sourceId);
    const dispatcher: DispatcherBinding = { schemaVersion: 1, consumerId: 'original-dispatcher', installationId: 'activation-fixture', logicalTemporalTargetId: 'original-temporal', namespace: 'default', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
    const envFile = join(base, 'installed.env');
    const environment = { DATABASE_URL: sourceUrl.href, WEB_ORIGIN: 'https://team.example.test', COFORM_SECURE_COOKIES: 'true', COFORM_OIDC_CONFIG: JSON.stringify({ issuer: 'https://fixture.invalid', clientId: 'private-fixture', clientSecret: 'synthetic-local-secret', bootstrapEmail: 'human-alex@fixture.invalid', redirectUri: 'https://team.example.test/api/auth/oidc/callback' }), COFORM_INSTALLATION_PROFILE: 'private-team', COFORM_INSTALLATION_BINDING: bindingFile, COFORM_INSTALLATION_CONTROL_DIRECTORY: old.controlDirectory, COFORM_ARTIFACT_DIR: artifacts, COFORM_RUNNER_DATA_DIR: runner, COFORM_SERVICE_TOKEN: 'synthetic-private-fixture-authority', TEMPORAL_ADDRESS: address, TEMPORAL_NAMESPACE: 'default', COFORM_DISPATCHER_BINDINGS: JSON.stringify([dispatcher]), COFORM_DISPATCHER_CONSUMER_ID: dispatcher.consumerId };
    await writeFile(envFile, Object.entries(environment).map(([key, value]) => `${key}='${value}'`).join('\n') + '\n', { mode: 0o600 });
    const configuration = RecoveryConfigurationSchema.parse({ version: 1, installationId: 'activation-fixture', lifecycle: { bindingFile, binding: old }, database: { host: '127.0.0.1', port: Number(sourceUrl.port), name: sourceName, user: decodeURIComponent(sourceUrl.username), passwordEnvironment: 'COFORM_RECOVERY_FIXTURE_PASSWORD' }, roots: [{ id: 'artifacts', path: artifacts, components: ['artifacts'] }, { id: 'runner', path: runner, components: ['runner'] }, { id: 'temporal', path: temporal, components: ['temporal'] }, { id: 'environment', path: envFile, components: ['configuration'] }], mounts: [], temporal: { directory: temporal, address, namespace: 'default', databaseFile: 'temporal.db' }, absent: ['harness', 'engineering', 'delivery', 'repositories'].map(component => ({ component, reason: 'not-installed' })), configuration: { environment: [envFile], harness: [], engineering: [], delivery: [] }, stoppedContainers: [sourceTemporalName], limits: { maxBytes: 200_000_000, maxEntries: 10_000, timeoutMs: 60_000 } });
    await source.close(); source = undefined;
    const archive = join(base, 'archive'), staged = join(base, 'replacement');
    const captured = await captureArchive({ configuration, destination: archive, sourceRevision: revision, quiesced: true, adapter: postgresAdapter({ configuration, password, container: postgresContainer }, { inspectProcesses }) });
    await stageRestore({ archive, destination: staged, manifestSha256: captured.manifestSha256 });
    const request: InstallationActivationRequest = { version: 1, archive, checksum: captured.manifestSha256, staged, targetDatabase: targetName, postgresContainer, applicationDirectory: application, webDistDirectory: web, sourceApplicationDirectory: application, sourceWebDistDirectory: web, temporalAddress: `127.0.0.1:${await port()}`, endpoints: { api: `http://127.0.0.1:${await port()}`, runner: `http://127.0.0.1:${await port()}`, realtime: `http://127.0.0.1:${await port()}` }, environmentFiles: { api: [envFile], runner: [envFile], workflow: [envFile], realtime: [envFile] }, timeoutMs: 60_000, maxDatabaseBytes: 8_000_000, maxDatabaseEntries: 10_000 };
    const prepared = await prepareInstallationActivation(request, { password, quiesced: true, inspectProcesses });
    const recoveredName = `coform-recovery-${prepared.plan.replacement.generationId}`; containers.set(recoveredName, undefined);
    await applyInstallationActivation({ staged, acceptedPlanDigest: prepared.planDigest, quiesced: true }, { password, inspectProcesses, afterPhase: async phase => {
      if (phase !== 'temporal') return;
      const [actual] = JSON.parse((await fixtureDocker('inspect', '--type', 'container', recoveredName)).stdout) as { Id: string; Name: string; Config: { Labels: Record<string, string> } }[];
      assert.equal(actual!.Name, '/' + recoveredName); assert.equal(actual!.Config.Labels['coform.recovery.plan'], prepared.planDigest); assert.match(actual!.Id, /^[a-f0-9]{64}$/); containers.set(recoveredName, actual!.Id);
    } });
    const authority = await validatedActivationAuthority(staged);
    assert.equal(authority.evidence.temporal.containerId, containers.get(recoveredName));
    await action({ base, staged, directory: join(base, 'temporal-operations'), authority, containers });
  } catch (error) { originalFailure = error; }
  const cleanup: unknown[] = [];
  try { await source?.close(); } catch (error) { cleanup.push(error); }
  for (const [name, id] of containers) try { await removeRecordedFixtureContainer({ docker: fixtureDocker, name, recordedId: async () => id }); } catch (error) { cleanup.push(error); }
  // Never remove mounted stores or a database if container identity cleanup failed.
  if (!cleanup.length) for (const [name, oid] of databases) try {
    const rows = await admin<{ oid: number }[]>`SELECT oid FROM pg_database WHERE datname=${name}`;
    assert.deepEqual(rows.map(row => row.oid), [oid], 'Fixture database identity changed');
    await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
    assert.equal((await admin`SELECT oid FROM pg_database WHERE oid=${oid} OR datname=${name}`).length, 0);
  } catch (error) { cleanup.push(error); }
  try { await admin.end(); } catch (error) { cleanup.push(error); }
  if (!cleanup.length) await rm(base, { recursive: true, force: true });
  if (cleanup.length) throw new AggregateError([...(originalFailure ? [originalFailure] : []), ...cleanup], `Temporal fixture cleanup failed; retained ${base}`);
  if (originalFailure) throw originalFailure;
  return { base, containers: [...containers].map(([name, id]) => ({ name, id })), databases: [...databases].map(([name, oid]) => ({ name, oid })), cleanupVerified: true as const };
}
