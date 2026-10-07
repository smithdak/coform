import assert from 'node:assert/strict';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureActivationFileInventory, captureArchive, captureSourceInventory, stageRestore, verifyArchive } from './archive.js';
import { restoredPath, verifyPristineRestore } from './activation-inventory.js';
import { fixture } from './fixtures.js';

test('activation verifies every staged byte and private mode before allowing any mutation', async () => {
  const value = await fixture();
  try {
    const captured = await captureArchive(value);
    const staged = join(value.base, 'staged'); await stageRestore({ archive: value.destination, destination: staged, manifestSha256: captured.manifestSha256 });
    const input = { archive: value.destination, staged, manifestSha256: captured.manifestSha256, limits: { maxBytes: 10_000_000, maxEntities: 1000, deadline: Date.now() + 20_000 } };
    const result = await verifyPristineRestore(input); assert.match(result.stagedIdentity, /^\d+:\d+$/);
    const blob = restoredPath(value.configuration, staged, join(value.state, 'artifacts/blob'));
    assert.equal(blob, join(staged, 'roots/state/artifacts/blob'));
    await chmod(blob, 0o644); await assert.rejects(verifyPristineRestore(input), /private permissions/);
    await chmod(blob, 0o600);
    await writeFile(blob, 'tampered source bytes'); await assert.rejects(verifyPristineRestore(input), /differ from the trusted archive/);
    assert.throws(() => restoredPath(value.configuration, staged, '/outside/anything'), /outside/);
    await assert.rejects(verifyPristineRestore({ ...input, limits: { ...input.limits, signal: AbortSignal.abort() } }));
  } finally { await value.cleanup(); }
});

test('caller cancellation and overall deadline interrupt the read-only inventory passes', async () => {
  const value = await fixture();
  try {
    // Sufficient entries to keep the asynchronous inventory in flight when the
    // cancellation fires; the source's own thirty-second bound is much longer.
    value.configuration.limits.maxEntries = 5000;
    for (let offset = 0; offset < 600; offset += 50) await Promise.all(Array.from({ length: 50 }, (_, index) => writeFile(join(value.state, 'artifacts', `bounded-${offset + index}`), 'fixture bytes')));
    const abort = new AbortController(); const reason = new Error('operator cancelled in-flight inventory');
    const pending = captureSourceInventory(value.configuration, { signal: abort.signal });
    setTimeout(() => abort.abort(reason), 10);
    await assert.rejects(pending, error => error === reason || error instanceof Error && /cancelled|AbortError/.test(error.message + error.name));
    await assert.rejects(captureSourceInventory(value.configuration, { deadline: Date.now() + 5 }), /time limit/);
    const captured = await captureArchive(value);
    const archiveAbort = new AbortController();
    const inspection = verifyArchive(value.destination, captured.manifestSha256, { signal: archiveAbort.signal });
    setTimeout(() => archiveAbort.abort(reason), 10);
    await assert.rejects(inspection, error => error === reason || error instanceof Error && /cancelled|AbortError/.test(error.message + error.name));
    const staged = join(value.base, 'staged'); await stageRestore({ archive: value.destination, destination: staged, manifestSha256: captured.manifestSha256 });
    const started = Date.now();
    await assert.rejects(verifyPristineRestore({ archive: value.destination, staged, manifestSha256: captured.manifestSha256, limits: { maxBytes: 10_000_000, maxEntities: 5000, deadline: Date.now() + 5 } }), /time limit|deadline/);
    assert.ok(Date.now() - started < 1000, 'The caller deadline must bound archive hashing, not just its next phase');
  } finally { await value.cleanup(); }
});

test('activation retry inventory omits only declared Temporal contents and still pins its directory and every other byte', async () => {
  const value = await fixture();
  try {
    const limits = { deadline: Date.now() + 10_000 };
    const original = await captureActivationFileInventory(value.configuration, limits);
    assert.ok(original.some(entry => entry.path === 'roots/state/temporal'));
    assert.ok(!original.some(entry => entry.path.startsWith('roots/state/temporal/')));
    await writeFile(join(value.state, 'temporal/temporal.db'), 'owned SQLite writes after first startup');
    assert.deepEqual(await captureActivationFileInventory(value.configuration, limits), original);
    await writeFile(join(value.state, 'runner/run.json'), 'another worker changed a journal');
    assert.notDeepEqual(await captureActivationFileInventory(value.configuration, limits), original);
    await assert.rejects(captureActivationFileInventory({ ...value.configuration, temporal: { ...value.configuration.temporal, directory: join(value.state, 'configuration') } }, limits), /another declared recovery component/);
    await assert.rejects(captureActivationFileInventory(value.configuration, { ...limits, signal: AbortSignal.abort() }));
  } finally { await value.cleanup(); }
});
