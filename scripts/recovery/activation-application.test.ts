import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { inspectRecoveryApplication } from './activation-application.js';

const execute = promisify(execFile);
const limits = () => ({ maxBytes: 1_000_000, maxEntities: 1000, deadline: Date.now() + 30_000 });
async function fixture(run: (fixture: { directory: string; webDistDirectory: string; git: (...args: string[]) => Promise<string> }) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'coform-release-evidence-'));
  const webDistDirectory = join(directory, 'web-dist');
  const git = async (...args: string[]) => (await execute('git', ['-C', directory, ...args], { env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout.trim();
  try {
    await mkdir(join(directory, 'src')); await mkdir(webDistDirectory);
    await writeFile(join(directory, 'package.json'), '{"private":true}\n');
    await writeFile(join(directory, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    await writeFile(join(directory, 'src', 'server.ts'), 'export const release = 1;\n');
    await writeFile(join(directory, 'src', 'asset.bin'), Buffer.from([0, 1, 255, 128]));
    await writeFile(join(directory, '.gitignore'), 'web-dist/\n');
    await writeFile(join(webDistDirectory, 'index.html'), '<h1>Reviewed release</h1>');
    await git('init', '--quiet'); await git('add', '.');
    await git('-c', 'user.name=Recovery', '-c', 'user.email=recovery@example.test', 'commit', '--quiet', '-m', 'Reviewed release');
    await run({ directory, webDistDirectory, git });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('release evidence pins actual committed source, dependency selection, Node executable and separately built web bytes', async () => {
  await fixture(async input => {
    const first = await inspectRecoveryApplication({ ...input, limits: limits() });
    assert.equal(first.revision, await input.git('rev-parse', 'HEAD'));
    assert.equal(first.sourceFiles, 5);
    assert.equal(first.lockfileDigest, createHash('sha256').update(await readFile(join(input.directory, 'pnpm-lock.yaml'))).digest('hex'));
    assert.equal(first.runtime.path, await realpath(process.execPath));
    assert.equal(first.runtime.version, process.versions.node);
    assert.equal(first.runtime.sha256, createHash('sha256').update(await readFile(first.runtime.path)).digest('hex'));
    assert.equal(first.dependencyVerification, 'lockfile-only', 'A committed lock does not certify installed dependency bytes');
    assert.deepEqual(await inspectRecoveryApplication({ ...input, limits: limits() }), first);
    await writeFile(join(input.webDistDirectory, 'index.html'), '<h1>Different compiled output</h1>');
    const changed = await inspectRecoveryApplication({ ...input, limits: limits() });
    assert.equal(changed.sourceInventoryDigest, first.sourceInventoryDigest);
    assert.notEqual(changed.webInventoryDigest, first.webInventoryDigest);
  });
});

for (const flag of ['--assume-unchanged', '--skip-worktree']) {
  test(`actual source corruption is refused even when Git ${flag} hides it`, async () => {
    await fixture(async input => {
      await input.git('update-index', flag, 'src/server.ts');
      await writeFile(join(input.directory, 'src', 'server.ts'), 'export const release = 9;\n');
      assert.equal(await input.git('status', '--porcelain', '--untracked-files=no'), '');
      await assert.rejects(inspectRecoveryApplication({ ...input, limits: limits() }), /tracked source differs/);
    });
  });
}

test('Git configuration cannot conceal executable changes or a replaced tracked file', async () => {
  await fixture(async input => {
    await input.git('config', 'core.fileMode', 'false');
    await chmod(join(input.directory, 'src', 'server.ts'), 0o700);
    assert.equal(await input.git('status', '--porcelain', '--untracked-files=no'), '');
    await assert.rejects(inspectRecoveryApplication({ ...input, limits: limits() }), /tracked source differs/);
    await chmod(join(input.directory, 'src', 'server.ts'), 0o600);
    await input.git('update-index', '--skip-worktree', 'src/server.ts');
    await rm(join(input.directory, 'src', 'server.ts'));
    await symlink(join(input.directory, 'package.json'), join(input.directory, 'src', 'server.ts'));
    await assert.rejects(inspectRecoveryApplication({ ...input, limits: limits() }), /link or special file/);
  });
});

test('ignored JavaScript cannot shadow reviewed TypeScript source during recovery', async () => {
  await fixture(async input => {
    await writeFile(join(input.directory, '.git', 'info', 'exclude'), '*.js\n');
    await writeFile(join(input.directory, 'src', 'server.js'), 'export const release = 9;\n');
    assert.equal(await input.git('status', '--porcelain'), '');
    await assert.rejects(inspectRecoveryApplication({ ...input, limits: limits() }), /untracked file/);
  });
});

test('committed symlinks and missing dependency locks are outside the supported release profile', async () => {
  await fixture(async input => {
    await symlink('server.ts', join(input.directory, 'src', 'alias.ts'));
    await input.git('add', 'src/alias.ts');
    await input.git('-c', 'user.name=Recovery', '-c', 'user.email=recovery@example.test', 'commit', '--quiet', '-m', 'Unsupported link');
    await assert.rejects(inspectRecoveryApplication({ ...input, limits: limits() }), /unsupported tracked path, link or submodule/);
    await input.git('rm', 'src/alias.ts', 'pnpm-lock.yaml');
    await input.git('-c', 'user.name=Recovery', '-c', 'user.email=recovery@example.test', 'commit', '--quiet', '-m', 'Missing lock');
    await assert.rejects(inspectRecoveryApplication({ ...input, limits: limits() }), /dependency lockfile/);
  });
});

test('release evidence refuses writable source ancestors and obeys cancellation before reading application files', async () => {
  await fixture(async input => {
    await chmod(join(input.directory, 'src'), 0o777);
    await assert.rejects(inspectRecoveryApplication({ ...input, limits: limits() }), /not writable by others/);
    await chmod(join(input.directory, 'src'), 0o700);
    await assert.rejects(inspectRecoveryApplication({ ...input, limits: { ...limits(), deadline: 0 } }), /deadline expired/);
    await assert.rejects(inspectRecoveryApplication({ ...input, limits: { ...limits(), signal: AbortSignal.abort() } }), { name: 'AbortError' });
  });
});
