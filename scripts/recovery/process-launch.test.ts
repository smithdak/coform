import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const image = 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e';

/** Real Linux process inspection, with no injected callback or PID exclusion.
 * An isolated PID namespace provides full visibility for this same-UID fixture;
 * it does not certify process visibility on an ordinary shared operator host. */
test('direct absolute Node launch from a separate operator cwd passes real process inspection while a source-cwd parent is refused', { skip: process.env['COFORM_TEMPORAL_RECOVERY_TEST'] !== '1', timeout: 30_000 }, async () => {
  const base = await mkdtemp(join(tmpdir(), 'coform-recovery-process-launch-')); await chmod(base, 0o700);
  const operator = join(base, 'operator'), source = join(base, 'source'); await mkdir(operator); await mkdir(source);
  const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const loader = join(root, 'node_modules/tsx/dist/loader.mjs');
  const module = join(root, 'scripts/recovery/postgres.ts');
  const script = `import { spawn } from 'node:child_process';
import { assertNoOpenSourceFiles } from ${JSON.stringify(module)};
if (process.argv[2] === 'scan') {
  try { await assertNoOpenSourceFiles(['/source-application'], {deadline:Date.now()+5000}); process.stdout.write('passed'); }
  catch(error) { if (/running process still uses captured state/.test(error.message)) { process.stdout.write('source-parent-refused'); process.exitCode=2; } else throw error; }
} else {
  async function scan() {
    return new Promise((resolve,reject)=>{const child=spawn(process.execPath,['--import',${JSON.stringify(loader)},'/operator/check.mjs','scan'],{cwd:'/operator',env:{PATH:'/usr/local/bin:/usr/bin:/bin'},stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));});
  }
  const outside=await scan();process.chdir('/source-application');const inside=await scan();process.stdout.write(JSON.stringify({outside,inside}));
}
`;
  try {
    await writeFile(join(operator, 'check.mjs'), script, { mode: 0o600 });
    const mounts = [[operator, '/operator'], [source, '/source-application'], [join(root, 'scripts/recovery'), join(root, 'scripts/recovery')], [join(root, 'node_modules'), join(root, 'node_modules')], [join(root, 'apps'), join(root, 'apps')], [join(root, 'packages'), join(root, 'packages')], [join(root, 'package.json'), join(root, 'package.json')]];
    const result = await execute('docker', ['--host', 'unix:///var/run/docker.sock', 'run', '--rm', '--pull', 'never', '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777', '--user', `${process.getuid!()}:${process.getgid!()}`, '--workdir', '/operator', ...mounts.flatMap(([source, target]) => ['--mount', `type=bind,src=${source},dst=${target},readonly`]), image, '/usr/local/bin/node', '--import', loader, '/operator/check.mjs'], { timeout: 25_000, maxBuffer: 100_000, env: { PATH: process.env['PATH'] } });
    const { outside, inside } = JSON.parse(result.stdout) as { outside: { code: number; stdout: string; stderr: string }; inside: { code: number; stdout: string; stderr: string } };
    assert.equal(outside.stderr, ''); assert.equal(outside.code, 0); assert.equal(outside.stdout, 'passed');
    assert.equal(inside.stderr, ''); assert.equal(inside.code, 2); assert.equal(inside.stdout, 'source-parent-refused');
  } finally { await rm(base, { recursive: true, force: true }); }
});
