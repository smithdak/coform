import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseEnv } from 'node:util';
import { installationFromEnvironment, retireGeneration } from '../packages/installation/src/index.js';
import { setupTeam } from './setup-team.js';
import { assertTeamStorageOperator, TEAM_STORAGE_MANIFEST, TEAM_STORAGE_OVERLAY, TeamStorageManifestSchema } from './team-storage.js';

const unsupported = process.platform !== 'linux' || process.getuid?.() !== 1000 || process.getgid?.() !== 1000;
async function fixture() {
  const parent = await mkdtemp(join(tmpdir(), 'coform-private-storage-')), installation = join(parent, 'installation'), dataDirectory = join(parent, 'stores');
  await mkdir(installation, { mode: 0o700 });
  const configurationFile = join(installation, 'oidc.json'); await writeFile(configurationFile, JSON.stringify({ webOrigin: 'https://coform.example', oidc: { issuer: 'https://identity.example', clientId: 'coform', clientSecret: 'PRIVATE_TEST_SECRET', bootstrapEmail: 'owner@example.com' } }), { mode: 0o600 });
  return { parent, installation, dataDirectory, options: { repositoryRoot: installation, configurationFile, controlDirectory: join(parent, 'control'), dataDirectory }, cleanup: () => rm(parent, { recursive: true, force: true }) };
}

test('unsupported runtime ownership is rejected without provisioning', () => {
  assert.throws(() => assertTeamStorageOperator(0, 0), /1000:1000/); assert.throws(() => assertTeamStorageOperator(1000, 0), /1000:1000/);
});

test('fresh private storage is separate, mode0700, bound to the generation and preserved exactly across setup retry', { skip: unsupported }, async () => {
  const f = await fixture();
  try {
    await setupTeam(f.options); const env = await readFile(join(f.installation, '.env')), manifestBytes = await readFile(join(f.installation, TEAM_STORAGE_MANIFEST)), overlayBytes = await readFile(join(f.installation, TEAM_STORAGE_OVERLAY));
    const manifest = TeamStorageManifestSchema.parse(JSON.parse(manifestBytes.toString('utf8')));
    assert.equal(manifest.directory.path, f.dataDirectory);
    for (const root of Object.values(manifest.roots)) { const stat = await lstat(root.path); assert.equal(stat.uid, 1000); assert.equal(stat.gid, 1000); assert.equal(stat.mode & 0o777, 0o700); }
    const overlay = JSON.parse(overlayBytes.toString('utf8')); assert.deepEqual(Object.keys(overlay.services).sort(), ['api', 'runner', 'temporal']);
    assert.equal(overlay.services.api.volumes[0].bind.create_host_path, false); assert.equal(overlay.services.api.volumes[0].target, '/app/data'); assert.equal(overlay.services.runner.volumes[0].target, '/app/data'); assert.equal(overlay.services.temporal.volumes[0].target, '/home/temporal');
    await setupTeam({ repositoryRoot: f.installation }); assert.deepEqual(await readFile(join(f.installation, '.env')), env); assert.deepEqual(await readFile(join(f.installation, TEAM_STORAGE_MANIFEST)), manifestBytes); assert.deepEqual(await readFile(join(f.installation, TEAM_STORAGE_OVERLAY)), overlayBytes);
    // The exact completed manifest resumes publication of the same overlay.
    await rm(join(f.installation, TEAM_STORAGE_OVERLAY)); await setupTeam({ repositoryRoot: f.installation }); assert.deepEqual(await readFile(join(f.installation, TEAM_STORAGE_OVERLAY)), overlayBytes);
    await assert.rejects(setupTeam({ ...f.options, dataDirectory: join(f.parent, 'replacement') }), /retained physical profile/); await assert.rejects(lstat(join(f.parent, 'replacement')), { code: 'ENOENT' });
    const guard = (await installationFromEnvironment(parseEnv(env.toString('utf8'))))!; await retireGeneration(guard.binding, { version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) }); await assert.rejects(setupTeam(f.options), /unavailable/);
  } finally { await f.cleanup(); }
});

test('named-volume installations, changed roots and incomplete storage publication cannot be silently adopted', { skip: unsupported }, async () => {
  const old = await fixture(), fresh = await fixture(), partial = await fixture();
  try {
    const { dataDirectory: _, ...legacy } = old.options; await setupTeam(legacy); const environment = await readFile(join(old.installation, '.env'));
    await assert.rejects(setupTeam(old.options), /storage migration/); assert.deepEqual(await readFile(join(old.installation, '.env')), environment); await assert.rejects(lstat(old.dataDirectory), { code: 'ENOENT' });
    await setupTeam(fresh.options); const manifest = TeamStorageManifestSchema.parse(JSON.parse(await readFile(join(fresh.installation, TEAM_STORAGE_MANIFEST), 'utf8')));
    await rename(manifest.roots.api.path, join(fresh.dataDirectory, 'original-api')); await mkdir(manifest.roots.api.path, { mode: 0o700 }); await writeFile(join(manifest.roots.api.path, 'unrelated'), 'preserve replacement', { mode: 0o600 });
    await assert.rejects(setupTeam(fresh.options), /replaced/); assert.equal(await readFile(join(manifest.roots.api.path, 'unrelated'), 'utf8'), 'preserve replacement');
    await setupTeam(partial.options); await rename(join(partial.installation, '.env'), join(partial.installation, '.env.team.pending')); await rm(join(partial.installation, TEAM_STORAGE_MANIFEST)); await rm(join(partial.installation, TEAM_STORAGE_OVERLAY));
    await assert.rejects(setupTeam(partial.options), /Interrupted storage provisioning/); await assert.rejects(readFile(join(partial.installation, '.env')), { code: 'ENOENT' });
  } finally { await Promise.all([old.cleanup(), fresh.cleanup(), partial.cleanup()]); }
});

test('storage parents must already be private and data cannot overlap configuration or lifecycle authority', { skip: unsupported }, async () => {
  const f = await fixture();
  try {
    await chmod(f.parent, 0o755); await assert.rejects(setupTeam(f.options), /mode 0700/); await assert.rejects(lstat(f.dataDirectory), { code: 'ENOENT' }); await chmod(f.parent, 0o700);
    await assert.rejects(setupTeam({ ...f.options, dataDirectory: join(f.installation, 'data') }), /separate/);
    await assert.rejects(setupTeam({ ...f.options, dataDirectory: join(f.options.controlDirectory, 'data') }), /separate/);
  } finally { await f.cleanup(); }
});
