import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { activationDigest } from './activation-state.js';
import { RecoveryConfigurationSchema } from './archive.js';
import { inventoryDigest } from './inventory-common.js';
import { inventoryFixture } from './inventory-fixture.js';
import { assertSuccessorPostgresContinuity } from './inventory-successor-postgres.js';

test('successor PostgreSQL must retain the exact activated container and image, not merely the same database volume', async () => {
  const fixture = await inventoryFixture();
  try {
    const original = fixture.containers[fixture.selection.containers.postgres]!;
    const directory = join(fixture.state, 'configuration'), path = join(directory, 'container-postgres.json');
    const content = JSON.stringify(original); await writeFile(path, content, { mode: 0o600 });
    const sourceConfiguration = RecoveryConfigurationSchema.parse({
      version: 1, installationId: 'successor-proof', roots: [
        { id: 'configuration', path: directory, components: ['configuration'] },
        { id: 'artifacts', path: join(fixture.state, 'artifacts'), components: ['artifacts'] },
        { id: 'runner', path: join(fixture.state, 'runner'), components: ['runner'] },
        { id: 'temporal', path: join(fixture.state, 'temporal'), components: ['temporal'] },
      ], mounts: [], database: { host: '127.0.0.1', port: 5432, user: 'coform', name: 'coform', passwordEnvironment: 'COFORM_BACKUP_PASSWORD' },
      temporal: { directory: join(fixture.state, 'temporal'), databaseFile: 'temporal.db', address: '127.0.0.1:7233', namespace: 'default' },
      configuration: { environment: [join(directory, 'api.env')], engineering: [], delivery: [], harness: [] },
      absent: ['harness', 'engineering', 'delivery', 'repositories'].map(component => ({ component, reason: 'not-installed' })), stoppedContainers: [],
      inspection: { manifestFile: join(directory, 'inspection.json') }, limits: fixture.selection.limits,
    });
    const sourceInventory = [{ path: 'roots/configuration/container-postgres.json', type: 'file' as const, mode: 0o600, size: Buffer.byteLength(content), sha256: inventoryDigest(content) }];
    const plan = { sourceConfiguration, sourceInventory, sourceInventoryDigest: activationDigest(sourceInventory) }, limits = { deadline: Date.now() + 30_000 };
    await assertSuccessorPostgresContinuity(plan, original, limits);
    await assertSuccessorPostgresContinuity(plan, { ...original, State: { Status: 'exited' } }, limits);
    await assert.rejects(assertSuccessorPostgresContinuity(plan, { ...original, Id: 'f'.repeat(64) }, limits), /exact activated source/);
    await assert.rejects(assertSuccessorPostgresContinuity(plan, { ...original, Image: 'sha256:' + 'e'.repeat(64) }, limits), /exact activated source/);
    await assert.rejects(assertSuccessorPostgresContinuity(plan, { ...original, Config: { ...original.Config, Cmd: ['postgres', '-c', 'fsync=off'] } }, limits), /exact activated source/);
    await writeFile(path, JSON.stringify({ ...original, Image: 'sha256:' + 'e'.repeat(64) }), { mode: 0o600 });
    await assert.rejects(assertSuccessorPostgresContinuity(plan, original, limits), /changed after activation review/);
    await writeFile(path, content, { mode: 0o600 });
    await assert.rejects(assertSuccessorPostgresContinuity({ ...plan, sourceInventoryDigest: '0'.repeat(64) }, original, limits), /exact activated source inspection/);
  } finally { await fixture.cleanup(); }
});
