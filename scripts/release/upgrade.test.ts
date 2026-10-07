import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { inventoryFixture } from '../recovery/inventory-fixture.js';
import { encodeInventoryEnvironment } from '../recovery/inventory-common.js';
import { writeComposeInventory } from '../recovery/inventory.js';
import { rehearsePostgresRestore } from '../recovery/postgres.js';
import { stageRestore } from '../recovery/archive.js';
import { digest } from './common.js';
import { checkpointUpgrade, type UpgradeOperationOptions } from './upgrade-checkpoint.js';
import { certifyOriginalReleaseRestore, inspectUpgradeCandidate, startUpgradeCandidate, stopUpgradeCandidate, verifyUpgradeCandidate } from './upgrade-candidate.js';
import { prepareUpgradePlan, type UpgradeRequest } from './upgrade-plan.js';
import { approveUpgradePromotion } from './upgrade-promotion.js';
import { rehearseUpgradePromotion } from '../verification/upgrade-promotion-fixture.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const execute = promisify(execFile);
const oldPackage = process.env['COFORM_UPGRADE_CURRENT_PACKAGE'], nextPackage = process.env['COFORM_UPGRADE_CANDIDATE_PACKAGE'];
async function freePort() { const server = createServer(); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const value = server.address(); assert.ok(value && typeof value !== 'string'); await new Promise<void>(resolve => server.close(() => resolve())); return value.port; }
async function eventually(action: () => Promise<boolean>, milliseconds = 30_000) { const deadline = Date.now() + milliseconds; while (Date.now() < deadline) { if (await action().catch(() => false)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw new Error('Disposable upgrade fixture readiness deadline expired'); }

test('actual old/new images preserve authority in maintenance, refuse changed-state rollback, and restore an archive after pre-initialization interruption', { skip: !oldPackage || !nextPackage || process.getuid?.() !== 1000 || process.getgid?.() !== 1000, timeout: process.env['COFORM_UPGRADE_PROMOTION_TEST'] === '1' ? 900_000 : 420_000 }, async () => {
  const oldManifest = JSON.parse(await readFile(join(oldPackage!, 'SOURCE-MANIFEST.json'), 'utf8')) as { revision: string }, oldImage = JSON.parse(await readFile(join(oldPackage!, 'IMAGE-RECEIPT.json'), 'utf8')) as { imageId: string };
  const nextManifest = JSON.parse(await readFile(join(nextPackage!, 'SOURCE-MANIFEST.json'), 'utf8')) as { revision: string };
  const fixture = await inventoryFixture(), project = 'coform_upgrade_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const composeFile = join(fixture.base, 'compose.json'), candidates: { name: string; directory: string }[] = [];
  const docker = (...args: string[]) => execute('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { timeout: 30_000, maxBuffer: 1_000_000, env: { PATH: process.env['PATH'], HOME: fixture.base } });
  const compose = (...args: string[]) => docker('compose', '--project-name', project, '--file', composeFile, ...args);
  let sql: ReturnType<typeof postgres> | undefined, failure: unknown;
  try {
    fixture.selection.project = project; fixture.selection.sourceRevision = oldManifest.revision; fixture.selection.sourceCheckoutDirectory = join(oldPackage!, 'source');
    fixture.selection.limits = { maxBytes: 200_000_000, maxEntries: 10_000, timeoutMs: 60_000 };
    fixture.environments['api']!['API_HOST'] = '0.0.0.0'; fixture.environments['api']!['API_PORT'] = '3001'; fixture.environments['api']!['WEB_ORIGIN'] = 'http://127.0.0.1:5173';
    if (process.env['COFORM_UPGRADE_PROMOTION_TEST'] === '1') {
      fixture.environments['runner']!['COFORM_RUNNER_HOST'] = '0.0.0.0';
      fixture.environments['realtime']!['REALTIME_HOST'] = '0.0.0.0';
    }
    fixture.environments['temporal'] = { USER: 'coform-recovery' };
    // PG's entrypoint creates/chowns its private PGDATA child; the containing
    // bind root must remain traversable when it drops from root to postgres.
    await chmod(join(fixture.base, 'postgres-volume'), 0o755);
    for (const name of ['temporal.db', 'temporal.db-wal']) await rm(join(fixture.state, 'temporal', name));
    const ports = { api: await freePort(), postgres: await freePort(), temporal: await freePort() };
    fixture.environments['api']!['WEB_ORIGIN'] = `http://127.0.0.1:${ports.api}`;
    fixture.environments['api']!['COFORM_OIDC_CONFIG'] = JSON.stringify({ issuer: 'https://identity.example.test', clientId: 'upgrade-fixture', clientSecret: 'PRIVATE_CLIENT_SECRET', redirectUri: `http://127.0.0.1:${ports.api}/api/auth/oidc/callback`, bootstrapEmail: 'owner@example.test' });
    const services: Record<string, unknown> = {};
    for (const [service, identity] of Object.entries(fixture.selection.containers)) {
      const label = service === 'workflow' ? 'workflow-worker' : service, descriptor = fixture.containers[identity]!;
      fixture.selection.containers[service as keyof typeof fixture.selection.containers] = project + '-' + label;
      const environmentFile = join(fixture.base, service + '.env'); await writeFile(environmentFile, encodeInventoryEnvironment(fixture.environments[service]!), { mode: 0o600 });
      const image = service === 'postgres' ? 'postgres:18.3-alpine@sha256:54451ecb8ab38c24c3ec123f2fd501303a3a1856a5c66e98cecf2460d5e1e9d7' : service === 'temporal' ? 'temporalio/temporal:1.6.1@sha256:0936c35553b2d8d13c368e44f2628d4d12d4d53d45046f0673c4726499e9a3c0' : oldImage.imageId;
      services[label] = { image, container_name: project + '-' + label, env_file: [environmentFile], command: descriptor.Config.Cmd, ...(!['postgres', 'temporal'].includes(service) ? { working_dir: '/app', user: 'node' } : service === 'temporal' ? { user: '1000:1000' } : {}), volumes: descriptor.Mounts.map(mount => ({ type: 'bind', source: mount.Source, target: mount.Destination, read_only: !mount.RW, bind: { create_host_path: false } })), ports: service in ports ? [`127.0.0.1:${ports[service as keyof typeof ports]}:${service === 'api' ? 3001 : service === 'postgres' ? 5432 : 7233}`] : [] };
    }
    await writeFile(composeFile, JSON.stringify({ services }), { mode: 0o600 });
    await compose('create', '--pull', 'never', '--no-build'); await compose('start', 'postgres', 'temporal');
    const url = `postgres://coform:PRIVATE_PASSWORD@127.0.0.1:${ports.postgres}/coform`;
    sql = postgres(url, { max: 1, onnotice: () => {} }); await eventually(async () => { await sql!.unsafe('SELECT 1'); return true; });
    await eventually(async () => { const { stdout } = await docker('exec', fixture.selection.containers.temporal, 'temporal', 'operator', 'namespace', 'describe', '--namespace', 'default'); return stdout.includes('default'); });
    await compose('start', 'api'); await eventually(async () => (await fetch(`http://127.0.0.1:${ports.api}/api/health`)).status === 200);
    await compose('stop', '--timeout', '10', 'api', 'temporal');
    // Valid opaque retained history: no provider request or execution worker is
    // started by this fixture. Full values, timestamps and operation IDs count.
    await sql.unsafe("INSERT INTO entities(kind,id,client_id,engagement_id,revision,body) VALUES ('budget-reservation','unknown-hold','','',1,'{\"id\":\"unknown-hold\",\"status\":\"uncertain\",\"moneyStatus\":\"unknown\",\"costMinor\":25,\"attemptId\":\"original-attempt\"}'),('source-revocation','revoked-source','','',1,'{\"id\":\"revoked-source\",\"reason\":\"Retain human revocation\"}'),('recovery-activation','historical-receipt','','',1,'{\"id\":\"historical-receipt\",\"operationId\":\"performed-once\"}')");
    await sql.end(); sql = undefined;
    const inspection = await writeComposeInventory(fixture.selection, 'generate');
    const options = (): UpgradeOperationOptions => ({ limits: { deadline: Date.now() + 120_000, maxRows: 100_000, maxBytes: 100_000_000 }, environment: { COFORM_UPGRADE_DATABASE: url }, postgresContainer: fixture.selection.containers.postgres, inspectProcesses: async () => {} });
    // Only foreign-host /proc inspection is injected. Actual local Docker,
    // verified release images, PG dumps/catalogs and retained stores are used.
    const request = async (suffix: string): Promise<UpgradeRequest> => ({ version: 1, directory: join(fixture.base, suffix), currentPackage: oldPackage!, candidatePackage: nextPackage!, recoveryConfiguration: join(fixture.selection.directory, 'recovery.json'), candidateApiPort: await freePort(), databaseUrlEnvironment: 'COFORM_UPGRADE_DATABASE', compatibility: { currentRevision: oldManifest.revision, candidateRevision: nextManifest.revision, reviewer: 'isolated release rehearsal', rationale: 'Exact reviewed schema4 pair; retain every authority, accounting and operation value before explicit reopening.', decision: 'reviewed-forward-only', entities: 'preserve-authority-accounting-and-recorded-operations', configuration: 'preserve-service-authority-and-physical-bindings' } });
    const plan = await prepareUpgradePlan(await request('successful-candidate'), options().limits, options().environment);
    const checkpoint = await checkpointUpgrade({ directory: plan.request.directory, acceptedPlanDigest: plan.digest, quiesced: true }, options());
    await assert.rejects(startUpgradeCandidate({ directory: plan.request.directory, acceptedCheckpointDigest: '0'.repeat(64) }, options()), /acceptance/);
    candidates.push({ name: `coform-upgrade-${plan.operationId}`, directory: plan.request.directory });
    const candidate = await startUpgradeCandidate({ directory: plan.request.directory, acceptedCheckpointDigest: checkpoint.digest }, options());
    await eventually(async () => (await fetch(candidate.endpoint + '/api/health')).status === 200);
    await assert.rejects(verifyUpgradeCandidate(plan.request.directory, { ...options(), afterCandidateStopped: async () => { throw new Error('fixture interruption after maintenance candidate stop'); } }), /fixture interruption/);
    const observed = await verifyUpgradeCandidate(plan.request.directory, options());
    assert.equal(observed.originalRestoreBridge, 'refused-state-changed');
    assert.equal((await inspectUpgradeCandidate(plan.request.directory, options().limits)).state, 'exited');
    await assert.rejects(certifyOriginalReleaseRestore(plan.request.directory, options()), /changed database state/);
    const createdPath = join(plan.request.directory, 'CANDIDATE-CREATED.json'), created = await readFile(createdPath);
    await writeFile(createdPath, JSON.stringify({ ...JSON.parse(created.toString()), containerId: '0'.repeat(64) }));
    await assert.rejects(inspectUpgradeCandidate(plan.request.directory, options().limits), /was replaced/); await writeFile(createdPath, created);
    await assert.rejects(approveUpgradePromotion({ directory: plan.request.directory, acceptedVerificationDigest: '0'.repeat(64), reviewer: 'fixture' }, options()), /exact approval/);
    const approval = await approveUpgradePromotion({ directory: plan.request.directory, acceptedVerificationDigest: observed.digest, reviewer: 'isolated operator fixture' }, options());
    assert.equal(approval.originalRestoreBridge, 'permanently-closed');
    const overlay = JSON.parse(await readFile(join(plan.request.directory, 'promotion-maintenance.compose.json'), 'utf8'));
    assert.equal(overlay.services.api.environment.COFORM_INSTALLATION_MAINTENANCE, 'true'); assert.equal(overlay.services.api.image, observed.imageId);
    await assert.rejects(certifyOriginalReleaseRestore(plan.request.directory, options()), /permanently closes/);
    await assert.rejects(startUpgradeCandidate({ directory: plan.request.directory, acceptedCheckpointDigest: checkpoint.digest }, options()), /instead of replaying/);
    const later = await prepareUpgradePlan(await request('interrupted-candidate'), options().limits, options().environment);
    const stable = await checkpointUpgrade({ directory: later.request.directory, acceptedPlanDigest: later.digest, quiesced: true }, options());
    // Hold the migration lock after all preflight checks, through a fixture-only
    // polling trigger on immutable intent publication, before Docker startup.
    sql = postgres(url, { max: 1, onnotice: () => {} });
    await sql.unsafe('SELECT pg_advisory_lock(782813)');
    // The normal start preflight correctly refuses an active DB connection.
    await assert.rejects(startUpgradeCandidate({ directory: later.request.directory, acceptedCheckpointDigest: stable.digest }, options()), /no other client sessions/);
    await sql.unsafe('SELECT pg_advisory_unlock(782813)'); await sql.end(); sql = undefined;
    candidates.push({ name: `coform-upgrade-${later.operationId}`, directory: later.request.directory });
    await startUpgradeCandidate({ directory: later.request.directory, acceptedCheckpointDigest: stable.digest }, { ...options(), afterCandidateCreated: async () => { sql = postgres(url, { max: 1, onnotice: () => {} }); await sql.unsafe('SELECT pg_advisory_lock(782813)'); } });
    await eventually(async () => (await sql!.unsafe("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event='advisory'")).length === 1);
    await stopUpgradeCandidate(later.request.directory, options().limits);
    await sql!.unsafe('SELECT pg_advisory_unlock(782813)'); await sql!.end(); sql = undefined;
    const bridge = await certifyOriginalReleaseRestore(later.request.directory, options());
    assert.equal(bridge.compatibility, 'complete-original-state-unchanged-before-reopening');
    assert.equal(bridge.originalImageId, oldImage.imageId);
    const restored = join(fixture.base, 'restored-original');
    await stageRestore({ archive: stable.archive, destination: restored, manifestSha256: stable.archiveDigest });
    sql = postgres(url, { max: 1, onnotice: () => {} }); const restoredDatabase = `coform_restore_${randomUUID().replaceAll('-', '')}`;
    await sql.unsafe(`CREATE DATABASE "${restoredDatabase}"`); await sql.end(); sql = undefined;
    await rehearsePostgresRestore({ configuration: inspection.configuration, archiveDump: join(stable.archive, 'postgres.dump'), targetDatabase: restoredDatabase, password: 'PRIVATE_PASSWORD', container: fixture.selection.containers.postgres, limits: options().limits });
    const restoredUrl = new URL(url); restoredUrl.pathname = restoredDatabase;
    const restoredSql = postgres(restoredUrl.href, { max: 1, onnotice: () => {} });
    try {
      const rows = await restoredSql.unsafe("SELECT kind,id,body FROM entities WHERE id IN ('unknown-hold','revoked-source','historical-receipt') ORDER BY id");
      assert.equal(rows.length, 3); assert.equal(rows.find(row => row.id === 'unknown-hold')!.body.attemptId, 'original-attempt');
      assert.equal(rows.find(row => row.id === 'unknown-hold')!.body.moneyStatus, 'unknown'); assert.equal(rows.find(row => row.id === 'historical-receipt')!.body.operationId, 'performed-once');
    } finally { await restoredSql.end(); }
    assert.equal(inspection.configuration.lifecycle?.binding.installationId, fixture.lifecycle.binding.installationId);
    assert.equal(digest(checkpoint.database.database), digest(stable.database.database));
    if (process.env['COFORM_UPGRADE_PROMOTION_TEST'] === '1') {
      const result = await rehearseUpgradePromotion({ fixture, project, composeFile, docker, apiOrigin: `http://127.0.0.1:${ports.api}`, databaseUrl: url, candidatePackage: nextPackage!, promotionDirectory: plan.request.directory });
      console.log(JSON.stringify({ event: 'upgrade-promotion.verified', ...result }));
    }
  } catch (error) {
    failure = error;
    for (const identity of [...Object.values(fixture.selection.containers), ...candidates.map(candidate => candidate.name)]) {
      const status = await docker('inspect', '--format', '{{json .State}}', identity).catch(() => undefined);
      if (status) console.error(identity + ': ' + status.stdout.trim());
      const logs = await docker('logs', '--tail', '30', identity).catch(() => undefined);
      const errors = (logs?.stdout + '\n' + logs?.stderr).match(/(?:Error:|EACCES:|ENOENT:|EROFS:|ERR_PNPM_)[^\n]*/g);
      if (errors) console.error(errors.join('\n'));
    }
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    try { await sql?.end(); } catch (error) { cleanupErrors.push(error); }
    for (const { name, directory } of candidates) {
      try {
        const selected = (await docker('ps', '--all', '--no-trunc', '--filter', `name=^/${name}$`, '--format', '{{.ID}}')).stdout.trim();
        if (selected) {
          const receipt = JSON.parse(await readFile(join(directory, 'CANDIDATE-CREATED.json'), 'utf8')) as { containerId: string };
          assert.equal(selected, receipt.containerId, 'Fixture cleanup cannot adopt a replaced candidate');
          const actual = await inspectUpgradeCandidate(directory, { deadline: Date.now() + 60_000 });
          assert.equal(actual.containerId, receipt.containerId); await docker('rm', '--force', actual.containerId);
        }
        assert.equal((await docker('ps', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}')).stdout.trim(), '', 'Owned candidate must be absent before deleting fixture files');
      } catch (error) { cleanupErrors.push(error); }
    }
    try { await compose('down', '--remove-orphans', '--timeout', '1'); } catch (error) { cleanupErrors.push(error); }
    try { assert.equal((await docker('ps', '--all', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.ID}}')).stdout.trim(), '', 'Owned project containers must be absent before deleting fixture files'); }
    catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length) throw new AggregateError([...(failure ? [failure] : []), ...cleanupErrors], 'Upgrade fixture cleanup was not confirmed; private evidence retained');
    await docker('run', '--rm', '--pull', 'never', '--network', 'none', '--user', '0', '--mount', `type=bind,src=${join(fixture.base, 'postgres-volume')},dst=/owned-fixture`, '--entrypoint', 'chown', 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e', '-R', `${process.getuid!()}:${process.getgid!()}`, '/owned-fixture');
    await fixture.cleanup();
  }
});
