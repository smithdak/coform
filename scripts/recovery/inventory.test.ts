import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, copyFile, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { inventoryFixture } from './inventory-fixture.js';
import { composeContainerDigest, containerEnvironment, loopbackContainerPort, resolveContainerStore } from './inventory-compose.js';
import { encodeInventoryEnvironment, inventoryObjectDigest, parseInventoryEnvironment, readInventoryFile } from './inventory-common.js';
import { inspectHostSupervisor, validateHostProcessEvidence } from './inventory-host.js';
import { validateRecoveryInspection, writeComposeInventory } from './inventory.js';
import { validateBindings } from './archive.js';

test('resolves same runtime path per service and pins authority while allowing container state changes', async () => {
  const fixture = await inventoryFixture();
  try {
    const api = await fixture.dependencies.inspectContainer(fixture.selection.containers.api), runner = await fixture.dependencies.inspectContainer(fixture.selection.containers.runner);
    assert.equal(resolveContainerStore(api, '/app/data/artifacts').path, join(fixture.rootApi, 'artifacts'));
    assert.equal(resolveContainerStore(runner, '/app/data/runner').path, join(fixture.rootRunner, 'runner'));
    const stopped = structuredClone(api); stopped.State.Status = 'exited'; assert.equal(composeContainerDigest(api), composeContainerDigest(stopped));
    stopped.Config.Env.push('OPENAI_API_KEY=changed-private-value'); assert.notEqual(composeContainerDigest(api), composeContainerDigest(stopped));
    const nested = structuredClone(api); nested.Mounts.push({ Type: 'tmpfs', Source: '', Destination: '/app/data/artifacts/nested', RW: true }); assert.throws(() => resolveContainerStore(nested, '/app/data/artifacts'), /Nested mounts/);
    const duplicate = structuredClone(api); duplicate.Config.Env.push('NODE_ENV=other'); assert.throws(() => containerEnvironment(duplicate), /ambiguous/);
    api.HostConfig.PortBindings['3001/tcp']![0]!.HostIp = '0.0.0.0'; assert.throws(() => loopbackContainerPort(api, 3001), /loopback/);
  } finally { await fixture.cleanup(); }
});

test('generates complete private snapshots, exact loopback storage and disjoint durable roots without checkout dependencies', async () => {
  const fixture = await inventoryFixture();
  try {
    const generated = await writeComposeInventory(fixture.selection, 'generate', fixture.dependencies);
    assert.equal(generated.snapshots, 11); assert.equal(generated.configuration.database.port, 35432);
    const api = parseInventoryEnvironment(await readFile(join(fixture.selection.directory, 'api.env'), 'utf8'));
    const runner = parseInventoryEnvironment(await readFile(join(fixture.selection.directory, 'runner.env'), 'utf8'));
    assert.equal(api['COFORM_ARTIFACT_DIR'], join(fixture.rootApi, 'artifacts')); assert.equal(runner['COFORM_RUNNER_DATA_DIR'], join(fixture.rootRunner, 'runner'));
    assert.equal(api['DATABASE_URL'], 'postgres://coform:PRIVATE_PASSWORD@127.0.0.1:35432/coform');
    assert.ok(generated.configuration.roots.some(root => root.path === fixture.rootApi)); assert.ok(generated.configuration.roots.some(root => root.path === fixture.rootRunner));
    assert.ok(generated.configuration.roots.every(root => !root.path.includes('/checkout') && root.path !== fixture.base && !root.path.includes('/control')));
    await validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies, sourceRevision: fixture.selection.sourceRevision });
    await assert.rejects(validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies, sourceRevision: 'b'.repeat(40) }), /attestation/);
    fixture.containers[fixture.selection.containers.api]!.State.Status = 'exited'; await validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies });
    fixture.environments['api']!['OPENAI_API_KEY'] = 'NEW_PRIVATE_CREDENTIAL'; await assert.rejects(validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies }), /Current container authority/);
    const refreshed = await writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies); assert.notEqual(refreshed.inspectionId, generated.inspectionId);
    assert.deepEqual(refreshed.configuration, generated.configuration); await validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies });
    assert.match(await readFile(join(fixture.selection.directory, 'api.env'), 'utf8'), /NEW_PRIVATE_CREDENTIAL/);
    for (const service of ['api', 'runner', 'realtime', 'workflow'] as const) fixture.containers[fixture.selection.containers[service]]!.Config.Entrypoint = service === 'api' ? null : [];
    await assert.rejects(validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies }), /Current container authority/);
    const packaged = await writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies); await validateRecoveryInspection(packaged.configuration, {}, { dependencies: fixture.dependencies });
  } finally { await fixture.cleanup(); }
});

test('PostgreSQL named volumes remain logical-only with exact PGDATA and immutable inspected mount authority', async () => {
  const fixture = await inventoryFixture();
  try {
    const postgres = fixture.containers[fixture.selection.containers.postgres]!;
    postgres.Mounts = [{ Type: 'volume', Name: 'coform_private_postgres', Driver: 'local', Source: '/var/lib/docker/volumes/coform_private_postgres/_data', Destination: '/var/lib/postgresql', RW: true }];
    const generated = await writeComposeInventory(fixture.selection, 'generate', fixture.dependencies);
    assert.ok(generated.configuration.roots.every(root => !root.path.startsWith('/var/lib/docker/volumes')));
    await validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies });
    postgres.Mounts[0]!.Name = 'substituted_postgres'; postgres.Mounts[0]!.Source = '/var/lib/docker/volumes/substituted_postgres/_data';
    await assert.rejects(validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies }), /Current container authority/);
    postgres.Mounts[0]!.Name = 'coform_private_postgres'; postgres.Mounts[0]!.Source = '/var/lib/docker/volumes/coform_private_postgres/_data';
    fixture.environments['postgres']!['PGDATA'] = '/var/lib/postgresql/other';
    await assert.rejects(writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies), /PostgreSQL 18 data directory/);
  } finally { await fixture.cleanup(); }
});

test('partial refresh refuses archival validation and explicit refresh repairs it without adopting stale snapshots', async () => {
  const fixture = await inventoryFixture();
  try {
    const generated = await writeComposeInventory(fixture.selection, 'generate', fixture.dependencies);
    fixture.environments['api']!['OPENAI_API_KEY'] = 'ROTATED_PRIVATE_CREDENTIAL';
    await assert.rejects(writeComposeInventory(fixture.selection, 'refresh', { ...fixture.dependencies, afterSnapshot: async name => { if (name === 'api.env') throw new Error('fixture interrupted publication'); } }), /interrupted publication/);
    await assert.rejects(validateBindings(generated.configuration), /refresh is incomplete/);
    await assert.rejects(validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies }), /refresh is incomplete/);
    const repaired = await writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies); await validateRecoveryInspection(repaired.configuration, {}, { dependencies: fixture.dependencies });
    const snapshot = join(fixture.selection.directory, 'api.env'); await writeFile(snapshot, (await readFile(snapshot, 'utf8')) + '\nOPENAI_MODEL=stale-file-only-model\n');
    await assert.rejects(validateRecoveryInspection(repaired.configuration, {}, { dependencies: fixture.dependencies }), /snapshots or current source authority changed/);
  } finally { await fixture.cleanup(); }
});

test('explicit operator configuration files become standalone captured roots and cannot change without refresh', async () => {
  const fixture = await inventoryFixture();
  try {
    const path = join(fixture.selection.sourceCheckoutDirectory, '.coform-team-storage.json'); await writeFile(path, '{"fixture":"private storage selection"}\n', { mode: 0o600 });
    fixture.selection.operatorConfigurationFiles = [path];
    const generated = await writeComposeInventory(fixture.selection, 'generate', fixture.dependencies);
    assert.equal(generated.sourceFiles, 1); assert.ok(generated.configuration.roots.some(root => root.path === path && root.components.join(',') === 'configuration'));
    await validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies });
    await writeFile(path, '{"fixture":"changed storage selection"}\n');
    await assert.rejects(validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies }), /current source authority changed/);
    const refreshed = await writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies); await validateRecoveryInspection(refreshed.configuration, {}, { dependencies: fixture.dependencies });
    assert.equal(refreshed.sourceFiles, 1);
  } finally { await fixture.cleanup(); }
});

test('fails closed for missing stores, unsupported native harness, omitted workers and extra mounts', async () => {
  const fixture = await inventoryFixture();
  try {
    fixture.environments['api']!['COFORM_HARNESS_URL'] = 'http://127.0.0.1:4321'; await assert.rejects(writeComposeInventory(fixture.selection, 'generate', fixture.dependencies), /Native harness/); delete fixture.environments['api']!['COFORM_HARNESS_URL'];
    fixture.containers[fixture.selection.containers.api]!.Config.WorkingDir = '/app/apps/api'; await assert.rejects(writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies), /working directory/); fixture.containers[fixture.selection.containers.api]!.Config.WorkingDir = '/app';
    fixture.containers[fixture.selection.containers.runner]!.Mounts.push({ Type: 'bind', Source: fixture.rootApi, Destination: '/other-store', RW: true }); await assert.rejects(writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies), /unaccounted mount/); fixture.containers[fixture.selection.containers.runner]!.Mounts.pop();
    fixture.environments['api']!['COFORM_ENGINEERING_CONFIG'] = '{}'; await assert.rejects(writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies), /exact observed supervisor/); delete fixture.environments['api']!['COFORM_ENGINEERING_CONFIG'];
    await rm(join(fixture.rootRunner, 'runner'), { recursive: true }); await assert.rejects(writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies), /ENOENT/);
  } finally { await fixture.cleanup(); }
});

test('captures actual host engineering and delivery roots, refuses active capture and preserves stopped observations only with unchanged source authority', async () => {
  const fixture = await inventoryFixture();
  try {
    const engineering = await fixture.host('engineering'), delivery = await fixture.host('delivery');
    const generated = await writeComposeInventory(fixture.selection, 'generate', fixture.dependencies); assert.equal(generated.snapshots, 13); assert.equal(generated.sourceFiles, 4);
    for (const path of ['engineering', 'candidate-journal', 'delivery', 'repository', 'staging']) assert.ok(generated.configuration.roots.some(root => join(fixture.state, path) === root.path), `captures ${path}`);
    assert.deepEqual(generated.configuration.absent, [{ component: 'harness', reason: 'not-installed' }]);
    await assert.rejects(validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies, requireStopped: true }), /Compose writer is still active/);
    for (const container of Object.values(fixture.containers)) container.State.Status = 'exited';
    await assert.rejects(validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies, requireStopped: true }), /still running/);
    await engineering.stop(); await delivery.stop();
    await validateRecoveryInspection(generated.configuration, {}, { dependencies: fixture.dependencies, requireStopped: true });
    const refreshed = await writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies); assert.deepEqual(refreshed.configuration, generated.configuration);
    await writeFile(engineering.sourceFile, encodeInventoryEnvironment({ ...engineering.environment, COFORM_ENGINEERING_SERVICE_TOKEN: 'CHANGED_NOT_OBSERVED' }));
    await assert.rejects(writeComposeInventory(fixture.selection, 'refresh', fixture.dependencies), /source authority changed/);
  } finally { await fixture.cleanup(); }
});

test('pins actual Linux host process start time, executable, cwd, command and sourced credentials without adopting a reused PID', async () => {
  const fixture = await inventoryFixture();
  try {
    const host = await fixture.host('engineering'), limits = { deadline: Date.now() + 30_000 };
    const observed = await inspectHostSupervisor(host.selected, limits); assert.equal(observed.evidence.environmentDigest, inventoryObjectDigest(observed.environment));
    assert.equal(await validateHostProcessEvidence(host.selected, observed.evidence, limits), 'same-process');
    assert.equal(await validateHostProcessEvidence(host.selected, { ...observed.evidence, startTime: String(BigInt(observed.evidence.startTime) + 1n) }, limits), 'stopped');
    await writeFile(host.sourceFile, encodeInventoryEnvironment({ ...host.environment, COFORM_ENGINEERING_SERVICE_TOKEN: 'PRIVATE_CHANGED_SOURCE' }));
    await assert.rejects(inspectHostSupervisor(host.selected, limits), error => error instanceof Error && /not proven/.test(error.message) && !error.message.includes('PRIVATE_CHANGED_SOURCE'));
    await host.stop(); assert.equal(await validateHostProcessEvidence(host.selected, observed.evidence, limits), 'stopped');
  } finally { await fixture.cleanup(); }
});

test('bounds cancellation and private file reads and preserves exact multiline secret encoding', async () => {
  const fixture = await inventoryFixture();
  try {
    const values = { SECRET: 'quoted "value" and apostrophe\nline2', JSON: '{"key":"value"}', HASH: 'x#y', EMPTY: '' }; assert.deepEqual(parseInventoryEnvironment(encodeInventoryEnvironment(values)), values);
    const path = join(fixture.base, 'private.env'); await writeFile(path, 'SECRET=PRIVATE\n', { mode: 0o600 }); const limits = { deadline: Date.now() + 10_000 };
    await chmod(path, 0o644); await assert.rejects(readInventoryFile(path, limits), /private/); await chmod(path, 0o600);
    await symlink(path, join(fixture.base, 'linked.env')); await assert.rejects(readInventoryFile(join(fixture.base, 'linked.env'), limits), /symbolic|Symlink|link/i);
    const controller = new AbortController(); controller.abort(new Error('fixture cancellation'));
    await assert.rejects(writeComposeInventory(fixture.selection, 'generate', fixture.dependencies, { signal: controller.signal }), /cancellation/);
    await assert.rejects(inspectHostSupervisor({ service: 'engineering', pid: process.pid, checkoutDirectory: fixture.selection.sourceCheckoutDirectory, environmentFiles: [path] }, { deadline: 1 }), /deadline/);
  } finally { await fixture.cleanup(); }
});

test('actual delivery launcher exposes an inspectable production child without inheriting ambient authority', { timeout: 15_000 }, async () => {
  const fixture = await inventoryFixture(); let launcher: ReturnType<typeof spawn> | undefined;
  try {
    const configured = await fixture.host('delivery'); await configured.stop(); const checkout = fixture.selection.sourceCheckoutDirectory;
    await mkdir(join(checkout, 'scripts')); await mkdir(join(checkout, 'data/delivery'), { recursive: true });
    await writeFile(join(checkout, 'package.json'), '{"type":"module"}\n');
    await writeFile(join(checkout, '.env'), encodeInventoryEnvironment({ COFORM_INSTALLATION_PROFILE: 'private-team', COFORM_INSTALLATION_BINDING: join(fixture.lifecycle.binding.controlDirectory, 'binding.json'), COFORM_INSTALLATION_CONTROL_DIRECTORY: fixture.lifecycle.binding.controlDirectory }), { mode: 0o600 });
    await writeFile(join(checkout, 'data/delivery/worker.env'), encodeInventoryEnvironment(configured.environment), { mode: 0o600 });
    for (const script of ['start-delivery-worker.ts', 'installation-setup.ts']) await copyFile(resolve('scripts', script), join(checkout, 'scripts', script));
    await symlink(resolve('packages'), join(checkout, 'packages'));
    await writeFile(join(checkout, 'apps/delivery-worker/src/server.ts'), "process.stdout.write(JSON.stringify({pid:process.pid})+'\\n'); setInterval(() => {}, 1000);\n");
    launcher = spawn(process.execPath, ['--import', 'tsx', 'scripts/start-delivery-worker.ts'], { cwd: checkout, env: { PATH: process.env['PATH'], OPENAI_API_KEY: 'AMBIENT_PRIVATE_PROVIDER', COFORM_SERVICE_TOKEN: 'AMBIENT_PRIVATE_SERVICE', DATABASE_URL: 'AMBIENT_PRIVATE_DATABASE', COFORM_DELIVERY_SERVICE_TOKEN: 'AMBIENT_WRONG_DELIVERY', COFORM_DELIVERY_CONFIG: '/wrong/ambient/config' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const launched = launcher;
    const [bytes] = await Promise.race([once(launched.stdout!, 'data'), once(launched, 'exit').then(() => { throw new Error('Isolated delivery launcher exited before readiness'); })]);
    const pid = (JSON.parse(String(bytes)) as { pid: number }).pid;
    const observed = await inspectHostSupervisor({ ...configured.selected, pid, environmentFiles: [join(checkout, '.env'), join(checkout, 'data/delivery/worker.env')] }, { deadline: Date.now() + 5000 });
    assert.equal(observed.environment['NODE_ENV'], 'production'); assert.equal(observed.environment['COFORM_DELIVERY_SERVICE_TOKEN'], configured.environment['COFORM_DELIVERY_SERVICE_TOKEN']);
    assert.equal(observed.environment['COFORM_DELIVERY_CONFIG'], configured.environment['COFORM_DELIVERY_CONFIG']);
    for (const name of ['OPENAI_API_KEY', 'COFORM_SERVICE_TOKEN', 'DATABASE_URL']) assert.equal(observed.environment[name], undefined);
    const exited = once(launched, 'exit'); launched.kill('SIGTERM'); await exited;
    assert.equal(await validateHostProcessEvidence({ ...configured.selected, pid }, observed.evidence, { deadline: Date.now() + 5000 }), 'stopped');
  } finally {
    if (launcher && launcher.exitCode === null && launcher.signalCode === null) { const exited = once(launcher, 'exit'); launcher.kill('SIGTERM'); await exited; }
    await fixture.cleanup();
  }
});
