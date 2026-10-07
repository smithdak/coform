import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { inventoryFixture } from './inventory-fixture.js';
import { encodeInventoryEnvironment } from './inventory-common.js';
import { validateRecoveryInspection, writeComposeInventory } from './inventory.js';
import { captureArchive, validateBindings, verifyArchive } from './archive.js';
import { LOCAL_RECOVERY_DOCKER } from './docker-transport.js';

const execute = promisify(execFile);
const images = {
  app: 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e',
  postgres: 'postgres:18.3-alpine@sha256:54451ecb8ab38c24c3ec123f2fd501303a3a1856a5c66e98cecf2460d5e1e9d7',
  temporal: 'temporalio/temporal:1.6.1@sha256:0936c35553b2d8d13c368e44f2628d4d12d4d53d45046f0673c4726499e9a3c0',
};

// This exercises actual Compose/Docker inspection of created local containers,
// not the application image, service startup or a paid provider account.
test('actual isolated Compose inspection captures every effective core service and detects container replacement before explicit refresh', { skip: process.env['COFORM_INVENTORY_COMPOSE_TEST'] !== '1', timeout: 60_000 }, async () => {
  const fixture = await inventoryFixture(), project = 'coform_inventory_' + fixture.base.split('-').at(-1)!.toLowerCase();
  fixture.selection.project = project;
  const composeFile = join(fixture.base, 'compose.json');
  const compose = async (...arguments_: string[]) => {
    try { return await execute('docker', [...LOCAL_RECOVERY_DOCKER, 'compose', '--project-name', project, '--file', composeFile, ...arguments_], { timeout: 20_000, maxBuffer: 1_000_000, env: { PATH: process.env['PATH'], HOME: fixture.base } }); }
    catch { throw new Error('Isolated Compose fixture operation failed; private settings withheld'); }
  };
  try {
    const services: Record<string, unknown> = {};
    for (const [service, oldIdentity] of Object.entries(fixture.selection.containers)) {
      const label = service === 'workflow' ? 'workflow-worker' : service;
      const descriptor = fixture.containers[oldIdentity]!;
      const envFile = join(fixture.base, `${service}.env`); await writeFile(envFile, encodeInventoryEnvironment(fixture.environments[service]!), { mode: 0o600 });
      fixture.selection.containers[service as keyof typeof fixture.selection.containers] = project + '-' + label;
      services[label] = { image: service === 'postgres' ? images.postgres : service === 'temporal' ? images.temporal : images.app, container_name: project + '-' + label, env_file: [envFile], command: descriptor.Config.Cmd, ...(!['postgres', 'temporal'].includes(service) ? { working_dir: '/app', user: 'node' } : {}), volumes: descriptor.Mounts.map(mount => ({ type: 'bind', source: mount.Source, target: mount.Destination, read_only: !mount.RW, bind: { create_host_path: false } })), ports: Object.entries(descriptor.HostConfig.PortBindings).flatMap(([port, bindings]) => (bindings ?? []).map(binding => `${binding.HostIp}:${binding.HostPort}:${port.split('/')[0]}`)) };
    }
    await writeFile(composeFile, JSON.stringify({ services }), { mode: 0o600 });
    await compose('create', '--pull', 'never', '--no-build');
    const generated = await writeComposeInventory(fixture.selection, 'generate'); assert.equal(generated.snapshots, 11);
    await validateBindings(generated.configuration); await validateRecoveryInspection(generated.configuration, {}, { requireStopped: true });
    const checked = await execute(process.execPath, ['--import', 'tsx', 'scripts/recovery/inventory-cli.ts', 'check', '--config', join(fixture.selection.directory, 'recovery.json'), '--stopped'], { timeout: 15_000, maxBuffer: 100_000 });
    assert.deepEqual(JSON.parse(checked.stdout), { status: 'current-inspection-verified', selectedWriters: 'stopped', quiescence: 'not-certified' }); assert.equal(checked.stderr, '');
    // The archive/dump adapter is deliberately synthetic here; real database
    // dump/restore evidence belongs to the PostgreSQL recovery suite.
    const archived = await captureArchive({ configuration: generated.configuration, destination: fixture.destination, sourceRevision: fixture.selection.sourceRevision, quiesced: true, adapter: fixture.adapter });
    const archive = await verifyArchive(fixture.destination, archived.manifestSha256);
    const api = JSON.parse(await readFile(join(fixture.selection.directory, 'container-api.json'), 'utf8')) as { Id: string; Config: { Env: string[] } };
    assert.ok(api.Config.Env.some(value => value.startsWith('COFORM_OIDC_CONFIG=')));
    fixture.environments['api']!['OPENAI_API_KEY'] = 'ISOLATED_ROTATED_PRIVATE_KEY'; await writeFile(join(fixture.base, 'api.env'), encodeInventoryEnvironment(fixture.environments['api']!));
    await compose('create', '--force-recreate', '--pull', 'never', '--no-build', 'api');
    await assert.rejects(validateRecoveryInspection(generated.configuration), /Current container authority/);
    const refreshed = await writeComposeInventory(fixture.selection, 'refresh'); assert.deepEqual(refreshed.configuration, generated.configuration); await validateBindings(refreshed.configuration);
    await validateBindings(archive.configuration); // Current manifest authority, not the archived observation.
    const configurationRoot = archive.configuration.roots.find(root => root.path === fixture.selection.directory)!;
    assert.equal((await readFile(join(fixture.destination, 'roots', configurationRoot.id, 'api.env'), 'utf8')).includes('ISOLATED_ROTATED_PRIVATE_KEY'), false);
    const replacement = JSON.parse(await readFile(join(fixture.selection.directory, 'container-api.json'), 'utf8')) as { Id: string }; assert.notEqual(replacement.Id, api.Id);
  } finally { try { await compose('down', '--remove-orphans', '--timeout', '1'); } finally { await fixture.cleanup(); } }
});
