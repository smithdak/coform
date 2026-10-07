import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { assertInstalledRuntimeSources } from './installed-runtime-source.js';

test('installed runtime evidence refuses changed dependencies, stale application bytes and omitted new source', async () => {
  const checkout = await mkdtemp(join(tmpdir(), 'coform-runtime-equivalence-'));
  const content = 'original reviewed source\n';
  const paths = ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json', 'turbo.json',
    ...['apps/api', 'apps/runner', 'apps/realtime', 'apps/workflow-worker', 'packages/contracts'].flatMap(path => [`${path}/src/main.ts`, `${path}/package.json`, `${path}/tsconfig.json`])];
  const sourceFiles = paths.map(path => ({ path, mode: '100644' as const, blob: 'a'.repeat(40), bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') }));
  try {
    for (const path of paths) { await mkdir(dirname(join(checkout, path)), { recursive: true }); await writeFile(join(checkout, path), content); }
    assert.equal(await assertInstalledRuntimeSources({ sourceFiles }, checkout), paths.length);
    for (const path of ['pnpm-lock.yaml', 'apps/realtime/src/main.ts', 'apps/runner/src/main.ts']) {
      await writeFile(join(checkout, path), 'later unbuilt implementation\n');
      await assert.rejects(assertInstalledRuntimeSources({ sourceFiles }, checkout), /fresh image with matching runtime/);
      await writeFile(join(checkout, path), content);
    }
    await writeFile(join(checkout, 'apps/realtime/src/new-runtime.ts'), content);
    await assert.rejects(assertInstalledRuntimeSources({ sourceFiles }, checkout), /fresh image with matching runtime/);
  } finally { await rm(checkout, { recursive: true, force: true }); }
});
