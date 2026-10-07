import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ReleaseManifest } from '../release/package.js';

const rootFiles = ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json', 'turbo.json'];
const core = ['api', 'runner', 'realtime', 'workflow-worker'];
const selected = (path: string) => rootFiles.includes(path) || /^(?:apps\/(?:api|runner|realtime|workflow-worker)|packages\/[^/]+)\/(?:src\/|migrations\/|package\.json$|tsconfig\.json$)/.test(path);

/** A container rehearsal must exercise the same runtime sources as its host
 * assertions. Tooling/docs may advance independently of the immutable image. */
export async function assertInstalledRuntimeSources(manifest: Pick<ReleaseManifest, 'sourceFiles'>, checkout = process.cwd()) {
  const actual: { path: string; sha256: string }[] = [];
  async function file(path: string) {
    const bytes = await readFile(join(checkout, path));
    actual.push({ path, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  async function walk(path: string) {
    for (const entry of await readdir(join(checkout, path), { withFileTypes: true })) {
      const child = `${path}/${entry.name}`;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) await file(child);
      else throw new Error('Installed runtime comparison requires ordinary source files');
    }
  }
  const directories = [...core.map(name => `apps/${name}`)];
  for (const entry of await readdir(join(checkout, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory()) throw new Error('Installed runtime comparison requires ordinary package directories');
    directories.push(`packages/${entry.name}`);
  }
  for (const path of rootFiles) await file(path);
  for (const directory of directories) {
    for (const entry of await readdir(join(checkout, directory), { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (['src', 'migrations'].includes(entry.name)) {
        if (!entry.isDirectory()) throw new Error('Installed runtime source tree was replaced');
        await walk(path);
      } else if (['package.json', 'tsconfig.json'].includes(entry.name)) {
        if (!entry.isFile()) throw new Error('Installed runtime configuration was replaced');
        await file(path);
      }
    }
  }
  const expected = manifest.sourceFiles.filter(row => selected(row.path)).map(({ path, sha256 }) => ({ path, sha256 }));
  const sorted = (rows: typeof actual) => rows.sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(sorted(actual), sorted(expected), 'Installed restart requires a fresh image with matching runtime sources, dependencies and build configuration');
  return actual.length;
}
