import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { captureArchive, captureSourceInventory, stageRestore, verifyArchive } from '../recovery/archive.js';
import { containerEnvironment, inspectComposeContainer, type ComposeContainer } from '../recovery/inventory-compose.js';
import type { inventoryFixture } from '../recovery/inventory-fixture.js';
import { validateRecoveryInspection, writeComposeInventory } from '../recovery/inventory.js';
import { postgresAdapter } from '../recovery/postgres.js';
import { digest } from '../release/common.js';
import { captureUpgradeEntityContent, captureUpgradeSchema, captureUpgradeSourceDatabase, readUpgradePlan, type UpgradeOperationOptions } from '../release/upgrade-checkpoint.js';
import { assertUpgradeForwardPreservation } from '../release/upgrade-compatibility.js';
import { writeUpgradeRecord } from '../release/upgrade-record.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
type Docker = (...args: string[]) => Promise<{ stdout: string; stderr: string }>;
type Input = {
  fixture: Awaited<ReturnType<typeof inventoryFixture>>; project: string; composeFile: string; docker: Docker;
  apiOrigin: string; databaseUrl: string; candidatePackage: string; promotionDirectory: string;
};
const core = ['api', 'runner', 'realtime', 'workflow'] as const;
const serviceName = (service: typeof core[number]) => service === 'workflow' ? 'workflow-worker' : service;
const limits = () => ({ deadline: Date.now() + 120_000 });
async function eventually(action: () => Promise<boolean>) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) { if (await action().catch(() => false)) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error('Disposable promoted service did not become ready within its bound');
}
function authority(container: ComposeContainer) {
  const environment = containerEnvironment(container); delete environment['COFORM_INSTALLATION_MAINTENANCE'];
  return {
    name: container.Name, environment, command: container.Config.Cmd, entrypoint: container.Config.Entrypoint,
    user: container.Config.User, workingDirectory: container.Config.WorkingDir,
    mounts: container.Mounts.map(mount => ({ type: mount.Type, source: mount.Source, destination: mount.Destination, writable: mount.RW })).sort((a, b) => a.destination.localeCompare(b.destination)),
    executionPolicy: container.HostConfig,
    project: container.Config.Labels?.['com.docker.compose.project'], service: container.Config.Labels?.['com.docker.compose.service'],
  };
}

/** Test-only application of the documented manual procedure. This accepts only
 * the caller's disposable fixture project; it is not an operator deployment CLI
 * and its synthetic reopening decision is never business acceptance. */
export async function rehearseUpgradePromotion(input: Input) {
  const { fixture, project, docker } = input;
  assert.match(project, /^coform_upgrade_[a-f0-9]{12}$/);
  assert.equal(input.composeFile, join(fixture.base, 'compose.json'));
  for (const service of core) assert.equal(fixture.selection.containers[service], `${project}-${serviceName(service)}`);
  const manifest = JSON.parse(await readFile(join(input.candidatePackage, 'SOURCE-MANIFEST.json'), 'utf8')) as { revision: string };
  const image = JSON.parse(await readFile(join(input.candidatePackage, 'IMAGE-RECEIPT.json'), 'utf8')) as { imageId: string };
  const approved = JSON.parse(await readFile(join(input.promotionDirectory, 'PROMOTION-APPROVED.json'), 'utf8')) as { digest: string; imageId: string; postStateDigest: string; maintenanceOverlayDigest: string; reopenOverlayDigest: string };
  assert.equal(approved.imageId, image.imageId);
  const maintenancePath = join(input.promotionDirectory, 'promotion-maintenance.compose.json'), reopenPath = join(input.promotionDirectory, 'reopen-api.compose.json');
  assert.equal(digest(JSON.parse(await readFile(maintenancePath, 'utf8'))), approved.maintenanceOverlayDigest);
  assert.equal(digest(JSON.parse(await readFile(reopenPath, 'utf8'))), approved.reopenOverlayDigest);
  const compose = (overlay: string, ...args: string[]) => docker('compose', '--project-name', project, '--file', input.composeFile, '--file', overlay, ...args);
  const inspect = (service: typeof core[number]) => inspectComposeContainer(fixture.selection.containers[service], limits());
  const original = Object.fromEntries(await Promise.all(core.map(async service => [service, await inspect(service)] as const))) as Record<typeof core[number], ComposeContainer>;
  const plan = await readUpgradePlan(input.promotionDirectory, limits());
  const options = (): UpgradeOperationOptions => ({ limits: { ...limits(), maxRows: 100_000, maxBytes: 100_000_000 }, environment: { COFORM_UPGRADE_DATABASE: input.databaseUrl }, postgresContainer: fixture.selection.containers.postgres, inspectProcesses: async () => {} });
  const beforeDatabase = await captureUpgradeSourceDatabase(plan, options()); assert.equal(beforeDatabase.digest, approved.postStateDigest);
  const beforeEntities = await captureUpgradeEntityContent(plan, options()), beforeSchema = await captureUpgradeSchema(plan, options());
  const beforeFiles = await captureSourceInventory(plan.sourceConfiguration, limits());
  async function preservedApiState() {
    assertUpgradeForwardPreservation(beforeDatabase, await captureUpgradeSourceDatabase(plan, options()), beforeEntities, await captureUpgradeEntityContent(plan, options()));
    assert.equal(digest(await captureUpgradeSchema(plan, options())), digest(beforeSchema));
    assert.equal(digest(await captureSourceInventory(plan.sourceConfiguration, limits())), digest(beforeFiles));
  }
  const sql = postgres(input.databaseUrl, { max: 1, onnotice: () => {} });
  const retained = async () => [...await sql.unsafe("SELECT kind,id,body FROM entities WHERE id IN ('unknown-hold','revoked-source','historical-receipt') ORDER BY id")];
  try {
    const before = await retained(); assert.equal(before.length, 3);
    // The retained records are opaque history assertions inherited from the
    // base upgrade test, not valid domain-budget admission certification.
    await compose(maintenancePath, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', 'api');
    await eventually(async () => (await fetch(input.apiOrigin + '/api/health', { signal: AbortSignal.timeout(2000) })).status === 200);
    const maintenance = await inspect('api'); assert.notEqual(maintenance.Id, original.api.Id); assert.equal(maintenance.Image, image.imageId);
    assert.equal(digest(authority(maintenance)), digest(authority(original.api)));
    assert.equal(containerEnvironment(maintenance)['COFORM_INSTALLATION_MAINTENANCE'], 'true');
    const health = await fetch(input.apiOrigin + '/api/health', { signal: AbortSignal.timeout(2000) });
    assert.deepEqual(await health.json(), { status: 'healthy', service: 'coform-api', maintenance: true, ready: false, maintenanceProtocol: 1 });
    for (const path of ['/api/auth/session', '/api/bootstrap', '/api/events']) {
      const response = await fetch(input.apiOrigin + path, { signal: AbortSignal.timeout(2000), redirect: 'error' });
      assert.equal(response.status, 503); assert.equal((await response.json() as { error: { code: string } }).error.code, 'INSTALLATION_MAINTENANCE');
    }
    for (const service of core.filter(service => service !== 'api')) {
      const unchanged = await inspect(service); assert.equal(unchanged.Id, original[service].Id); assert.ok(['created', 'exited'].includes(unchanged.State.Status));
    }
    assert.deepEqual(await retained(), before);
    await assert.rejects(validateRecoveryInspection(JSON.parse(await readFile(join(fixture.selection.directory, 'recovery.json'), 'utf8')), limits()), /authority|image|settings|mounts/);
    await compose(maintenancePath, 'stop', '--timeout', '10', 'api');
    await preservedApiState();
    // Synthetic test decision, distinct from PROMOTION-APPROVED and bound to
    // the actual replacement. Production operators supply their own decision.
    await writeUpgradeRecord(join(input.promotionDirectory, 'FIXTURE-REOPENING-DECISION.json'), {
      version: 1, fixtureOnly: true, promotionDigest: approved.digest, containerId: maintenance.Id,
      imageId: image.imageId, decision: 'reopen-fixture-api-after-maintenance-verification; keep-workers-stopped',
    });
    await compose(reopenPath, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', 'api');
    await eventually(async () => {
      const response = await fetch(input.apiOrigin + '/api/health', { signal: AbortSignal.timeout(2000) });
      return response.status === 200 && digest(await response.json()) === digest({ status: 'healthy', service: 'coform-api' });
    });
    const reopened = await inspect('api'); assert.notEqual(reopened.Id, maintenance.Id); assert.equal(reopened.Image, image.imageId);
    assert.equal(digest(authority(reopened)), digest(authority(original.api))); assert.equal(containerEnvironment(reopened)['COFORM_INSTALLATION_MAINTENANCE'], undefined);
    assert.equal((await fetch(input.apiOrigin + '/api/bootstrap', { signal: AbortSignal.timeout(2000) })).status, 401);
    const dispatcher = await fetch(input.apiOrigin + '/api/internal/dispatchers/fixture-consumer', { signal: AbortSignal.timeout(2000), headers: { authorization: `Bearer ${fixture.environments['api']!['COFORM_SERVICE_TOKEN']}` } });
    await dispatcher.body?.cancel(); assert.equal(dispatcher.status, 200); assert.deepEqual(await retained(), before);
    await compose(reopenPath, 'stop', '--timeout', '10', 'api'); await preservedApiState();
    await compose(reopenPath, 'start', 'api');
    await eventually(async () => (await fetch(input.apiOrigin + '/api/health', { signal: AbortSignal.timeout(2000) })).status === 200);
    await compose(reopenPath, 'start', 'temporal');
    await eventually(async () => (await docker('exec', fixture.selection.containers.temporal, 'temporal', 'operator', 'namespace', 'describe', '--namespace', 'default')).stdout.includes('default'));
    await compose(reopenPath, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', 'runner', 'realtime', 'workflow-worker');
    await eventually(async () => {
      const output = await docker('logs', '--tail', '100', fixture.selection.containers.workflow);
      return output.stdout.split('\n').some(line => { try { return JSON.parse(line).event === 'workflow-worker.ready'; } catch { return false; } });
    });
    for (const service of core) {
      const actual = await inspect(service); assert.equal(actual.Image, image.imageId); assert.equal(actual.State.Status, 'running');
      assert.notEqual(actual.Id, original[service].Id); assert.equal(digest(authority(actual)), digest(authority(original[service])));
    }
    const runnerHealth = await docker('exec', fixture.selection.containers.runner, 'node', '-e', "fetch('http://127.0.0.1:3003/health').then(async r=>{if(r.status!==200)process.exit(1);console.log(await r.text())})");
    assert.deepEqual(JSON.parse(runnerHealth.stdout), { status: 'healthy' });
    const realtimeLogs = await docker('logs', '--tail', '100', fixture.selection.containers.realtime);
    assert.ok(realtimeLogs.stdout.split('\n').some(line => { try { return JSON.parse(line).event === 'realtime.ready'; } catch { return false; } }));
    assert.deepEqual(await retained(), before);
    await sql.end();
    const selection = { ...fixture.selection, directory: join(fixture.base, 'promoted-inspection'), sourceRevision: manifest.revision, sourceCheckoutDirectory: join(input.candidatePackage, 'source') };
    const current = await writeComposeInventory(selection, 'generate');
    await assert.rejects(validateRecoveryInspection(current.configuration, limits(), { requireStopped: true }), /still active/);
    await compose(reopenPath, 'stop', '--timeout', '10', 'api', 'runner', 'realtime', 'workflow-worker', 'temporal');
    await writeComposeInventory(selection, 'refresh'); await validateRecoveryInspection(current.configuration, limits(), { requireStopped: true, sourceRevision: manifest.revision });
    const adapter = postgresAdapter({ configuration: current.configuration, password: 'PRIVATE_PASSWORD', container: fixture.selection.containers.postgres, limits: limits() }, { inspectProcesses: async () => {} });
    const archive = join(fixture.base, 'promoted-release-archive');
    const captured = await captureArchive({ configuration: current.configuration, destination: archive, sourceRevision: manifest.revision, quiesced: true, adapter, limits: limits() });
    const verified = await verifyArchive(archive, captured.manifestSha256, limits()); assert.equal(verified.sourceRevision, manifest.revision);
    await stageRestore({ archive, destination: join(fixture.base, 'promoted-archive-staged'), manifestSha256: captured.manifestSha256 });
    return { imageId: image.imageId, sourceRevision: manifest.revision, coreServices: core.length, archiveDigest: captured.manifestSha256, checks: [
      'exact reviewed maintenance override replaces only API and preserves authority/mounts',
      'maintenance health and closed authentication/business/streaming routes',
      'both API replacements preserve full SQL state except metadata timestamps, native schema and retained filesystem bytes',
      'separate fixture reopening decision bound to observed maintenance container',
      'ordinary API environment excludes maintenance setting; anonymous reads remain denied',
      'all four core containers use new image and original service authority/physical bindings',
      'retained unknown-cost, revocation and historical operation bodies unchanged',
      'stale inventory and active-writer archive preflight refused',
      'fresh new-release inventory, stopped refresh and verified/staged PostgreSQL archive',
    ], limits: 'Disposable synthetic decision and opaque retained history; foreign process visibility injected. No optional workers, paid provider, trusted identity/TLS deployment, business acceptance or independent operator.' };
  } finally { await sql.end(); }
}
