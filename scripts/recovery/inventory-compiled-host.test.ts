import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { inventoryFixture } from './inventory-fixture.js';
import { inspectCompiledHostSupervisor, inspectHostSupervisor, validateCompiledHostProcessEvidence } from './inventory-host.js';

test('observes restored host authority from exact compiled JSON without changing ordinary dotenv semantics or adopting a reused PID', async () => {
  const fixture = await inventoryFixture();
  try {
    for (const role of ['engineering', 'delivery'] as const) {
      const host = await fixture.host(role), path = join(fixture.base, `${role}.environment.json`), limits = { deadline: Date.now() + 30_000 };
      await writeFile(path, JSON.stringify(host.environment), { mode: 0o600 });
      const selection = { ...host.selected, environmentFiles: [path] };
      const observed = await inspectCompiledHostSupervisor(selection, host.environment, limits);
      assert.deepEqual(observed.environment, host.environment);
      assert.equal(observed.sourceFiles[0]?.path, path);
      assert.equal(await validateCompiledHostProcessEvidence(selection, observed.evidence, host.environment, limits), 'same-process');
      await assert.rejects(inspectHostSupervisor(selection, limits), /not proven/);
      await assert.rejects(inspectCompiledHostSupervisor(selection, { ...host.environment, COFORM_API_URL: 'http://127.0.0.1:39999' }, limits), /immutable activation plan/);
      assert.equal(await validateCompiledHostProcessEvidence(selection, { ...observed.evidence, startTime: String(BigInt(observed.evidence.startTime) + 1n) }, host.environment, limits), 'stopped');
      await host.stop();
      assert.equal(await validateCompiledHostProcessEvidence(selection, observed.evidence, host.environment, limits), 'stopped');
    }
  } finally { await fixture.cleanup(); }
});
