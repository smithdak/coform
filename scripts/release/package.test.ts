import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { bounded, command, digest, sha256 } from './common.js';
import { composeOverlay } from './image.js';
import { stageRelease, verifyReleasePackage } from './package.js';
import { verifyImageSource, type ImageReader } from './verifier.js';

const execute = promisify(execFile);
const limits = () => ({ deadline: Date.now() + 60_000 });
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'coform-release-test-')); await chmod(directory, 0o700);
  const repository = join(directory, 'repository'); await mkdir(repository, { mode: 0o700 });
  const git = async (...args: string[]) => (await execute('git', ['-C', repository, ...args], { env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' } })).stdout.trim();
  await git('init', '--template='); await mkdir(join(repository, 'src')); await mkdir(join(repository, 'apps/web'), { recursive: true });
  await writeFile(join(repository, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@11.22.0' }));
  await writeFile(join(repository, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n'); await writeFile(join(repository, '.env.example'), 'EXAMPLE=1\n');
  await writeFile(join(repository, '.gitignore'), '.env\n*.js\nnode_modules\n'); await writeFile(join(repository, 'src/main.ts'), 'export const version = 1;\n');
  await writeFile(join(repository, 'prior.txt'), 'Prior release only\n'); await git('add', '.'); await git('commit', '-qm', 'Prior'); const prior = await git('rev-parse', 'HEAD');
  await git('rm', 'prior.txt'); await git('commit', '-qm', 'Selected'); const revision = await git('rev-parse', 'HEAD');
  return { directory, repository, revision, prior, git, destination: join(directory, 'release') };
}

test('staging is deterministic from exact Git objects, excludes local secrets and history, and retains original commit identity', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.repository, '.env'), 'PRIVATE_TOKEN=never-copy\n'); await writeFile(join(f.repository, 'src/main.js'), 'ignored shadow');
    await writeFile(join(f.repository, 'src/main.ts'), 'dirty working copy'); await symlink('/missing', join(f.repository, 'node_modules'));
    const a = await stageRelease({ ...f, limits: limits() });
    const b = await stageRelease({ ...f, destination: join(f.directory, 'second'), limits: limits() });
    assert.equal(a.digest, b.digest); assert.equal(await readFile(join(f.destination, 'source/src/main.ts'), 'utf8'), 'export const version = 1;\n');
    await assert.rejects(lstat(join(f.destination, 'source/.env')), { code: 'ENOENT' }); await assert.rejects(lstat(join(f.destination, 'source/src/main.js')), { code: 'ENOENT' });
    assert.equal((await execute('git', ['-C', join(f.destination, 'source'), 'rev-parse', 'HEAD'])).stdout.trim(), f.revision);
    assert.equal((await execute('git', ['-C', join(f.destination, 'source'), 'status', '--porcelain'])).stdout.trim(), '');
    await assert.rejects(execute('git', ['-C', join(f.destination, 'source'), 'cat-file', '-e', f.prior]));
    assert.deepEqual(await verifyReleasePackage(f.destination, limits()), a);
    await assert.rejects(stageRelease({ ...f, limits: limits() }), /already exists/);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('source-byte, executable-mode, recipe, and undeclared-file tampering are refused independently of Git index flags', async () => {
  const f = await fixture();
  try {
    await stageRelease({ ...f, limits: limits() }); const source = join(f.destination, 'source'), path = join(source, 'src/main.ts');
    await execute('git', ['-C', source, 'read-tree', 'HEAD']); await execute('git', ['-C', source, 'update-index', '--assume-unchanged', 'src/main.ts']);
    const original = await readFile(path); await writeFile(path, 'changed'); await assert.rejects(verifyReleasePackage(f.destination, limits()), /source bytes/);
    await writeFile(path, original); await chmod(path, 0o700); await assert.rejects(verifyReleasePackage(f.destination, limits()), /executable modes/); await chmod(path, 0o600);
    await writeFile(join(source, 'src/main.js'), 'shadow'); await assert.rejects(verifyReleasePackage(f.destination, limits()), /undeclared/); await rm(join(source, 'src/main.js'));
    await writeFile(join(f.destination, 'Dockerfile.dockerignore'), ''); await assert.rejects(verifyReleasePackage(f.destination, limits()), /ignore override/); await rm(join(f.destination, 'Dockerfile.dockerignore'));
    const recipe = await readFile(join(f.destination, 'Dockerfile')); await writeFile(join(f.destination, 'Dockerfile'), Buffer.concat([recipe, Buffer.from('RUN echo modified\n')])); await assert.rejects(verifyReleasePackage(f.destination, limits()), /recipe changed/);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('tracked secrets, symbolic links, mutable refs and unsafe destinations fail before publication', async () => {
  for (const kind of ['secret', 'symlink', 'npmrc', 'nested-npmrc'] as const) {
    const f = await fixture();
    try {
      if (kind === 'secret') { await writeFile(join(f.repository, '.env.production'), 'token'); await f.git('add', '-f', '.env.production'); }
      else if (kind === 'symlink') { await symlink('main.ts', join(f.repository, 'src/link')); await f.git('add', 'src/link'); }
      else { const path = kind === 'nested-npmrc' ? 'src/.npmrc' : '.npmrc'; await writeFile(join(f.repository, path), '//registry.example/:_authToken=token\n'); await f.git('add', path); }
      await f.git('commit', '-qm', 'Unsupported'); const revision = await f.git('rev-parse', 'HEAD');
      await assert.rejects(stageRelease({ ...f, revision, limits: limits() }), /private|links|credential/); await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
      await assert.rejects(stageRelease({ ...f, revision: 'HEAD', limits: limits() }), /exact committed/);
      await assert.rejects(stageRelease({ ...f, destination: join(f.repository, 'release'), limits: limits() }), /outside/);
    } finally { await rm(f.directory, { recursive: true, force: true }); }
  }
});

test('cancellation and deadlines terminate bounded subprocesses and leave no published package', async () => {
  const f = await fixture(); const controller = new AbortController(); controller.abort();
  try {
    await assert.rejects(stageRelease({ ...f, limits: { ...limits(), signal: controller.signal } }));
    await assert.rejects(command(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { deadline: Date.now() + 50 }), /deadline/);
    assert.throws(() => bounded({ deadline: 0 }), /deadline/); await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('trusted-host image verifier rejects missing, modified and shadowed source without executing candidate code', async () => {
  const f = await fixture();
  try {
    const manifest = await stageRelease({ ...f, limits: limits() }); const source = join(f.destination, 'source');
    const files = new Map(await Promise.all(manifest.sourceFiles.map(async file => [file.path, await readFile(join(source, file.path))] as const)));
    let gitPresent = false;
    const reader: ImageReader = async (_container, path) => {
      const name = path.slice('/app/'.length);
      if (path === '/app' || (path !== '/app/src' && [...files.keys()].some(file => file.startsWith(name + '/')))) return { stat: { name, mode: 0x80000000 | 0o700, size: 0, linkTarget: '' }, entries: [] };
      if (name === '.git') return gitPresent ? { stat: { name: '.git', mode: 0x80000000 | 0o700, size: 0, linkTarget: '' }, entries: [] } : undefined;
      if (name === 'src') return { stat: { name: 'src', mode: 0x80000000 | 0o700, size: 0, linkTarget: '' }, entries: [...files].filter(([key]) => key.startsWith('src/')).map(([path, bytes]) => ({ path, bytes, mode: 0o600, directory: false })) };
      const bytes = files.get(name); if (!bytes) return undefined;
      return { stat: { name, mode: 0o600, size: bytes.length, linkTarget: '' }, entries: [{ path: name.split('/').at(-1)!, mode: 0o600, bytes, directory: false }] };
    };
    await verifyImageSource('fixture', manifest, limits(), reader);
    gitPresent = true; await assert.rejects(verifyImageSource('fixture', manifest, limits(), reader), /must not contain Git/); gitPresent = false;
    for (const kind of ['missing', 'modified', 'shadowed'] as const) {
      const original = files.get('src/main.ts')!;
      if (kind === 'missing') files.delete('src/main.ts'); else if (kind === 'modified') files.set('src/main.ts', Buffer.from('changed')); else files.set('src/main.js', Buffer.from('shadow'));
      await assert.rejects(verifyImageSource('fixture', manifest, limits(), reader), /missing|differ from selected|undeclared executable/);
      files.set('src/main.ts', original); files.delete('src/main.js');
    }
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('generated Compose overlay pins immutable IDs and removes build and source checkout environment references', async () => {
  const f = await fixture();
  try {
    const id = `sha256:${'a'.repeat(64)}`, overlay = composeOverlay(id);
    await writeFile(join(f.directory, 'base.yaml'), 'services:\n  api:\n    build: /missing/build\n    image: coform:local\n    env_file: /missing/private.env\n  realtime:\n    image: coform:local\n  runner:\n    image: coform:local\n  workflow-worker:\n    image: coform:local\n');
    await writeFile(join(f.directory, 'overlay.yaml'), overlay); await writeFile(join(f.directory, 'private.env'), 'FIXTURE=one\n');
    const { stdout } = await execute('docker', ['compose', '-f', join(f.directory, 'base.yaml'), '-f', join(f.directory, 'overlay.yaml'), 'config', '--format', 'json'], { env: { PATH: process.env['PATH'], COFORM_RELEASE_ENV_FILE: join(f.directory, 'private.env') } });
    const services = (JSON.parse(stdout) as { services: Record<string, { image: string; build?: unknown; pull_policy: string; environment: Record<string, string> }> }).services;
    for (const service of Object.values(services)) { assert.equal(service.image, id); assert.equal(service.build, undefined); assert.equal(service.pull_policy, 'never'); assert.equal(service.environment['FIXTURE'], 'one'); }
    assert.equal(sha256(overlay).length, 64); assert.equal(digest(overlay), digest(composeOverlay(id)));
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
