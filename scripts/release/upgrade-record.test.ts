import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readUpgradeRecord, writeUpgradeRecord } from './upgrade-record.js';

test('upgrade journals recover only reserved interrupted publication aliases and preserve their immutable winner', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-upgrade-record-')); await chmod(directory, 0o700);
  const file = join(directory, 'CANDIDATE-CREATED.json'), record = { intentDigest: 'a'.repeat(64), containerId: 'b'.repeat(64) };
  const limits = { deadline: Date.now() + 10_000 };
  try {
    await writeFile(file + '.pending-' + randomUUID(), '{"partial":', { mode: 0o600 });
    await writeUpgradeRecord(file, record); assert.deepEqual(await readdir(directory), ['CANDIDATE-CREATED.json']);
    const interruptedAlias = file + '.pending-' + randomUUID(); await link(file, interruptedAlias); assert.equal((await lstat(file)).nlink, 2);
    assert.deepEqual(JSON.parse((await readUpgradeRecord(file, 100_000, limits)).toString()), record);
    assert.equal((await lstat(file)).nlink, 1); await assert.rejects(lstat(interruptedAlias), { code: 'ENOENT' });
    await assert.rejects(writeUpgradeRecord(file, { ...record, containerId: 'c'.repeat(64) }), /cannot be replaced/);
    const unrelated = join(directory, 'unrelated.json'); await link(file, unrelated);
    await assert.rejects(readUpgradeRecord(file, 100_000, limits), /without links/);
    assert.equal((await lstat(unrelated)).nlink, 2);
    await assert.rejects(readUpgradeRecord(file, 100_000, { deadline: 0 }), /deadline/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
