/** Standalone trusted PID 1. Mounted as one read-only file outside candidate source. */
import { spawn } from 'node:child_process';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const timeout = Number(process.env['COFORM_BUILD_TIMEOUT_MS']);
if (process.getuid?.() !== 0 || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000) process.exit(125);
const absoluteDeadline = process.env['COFORM_BUILD_DEADLINE_MS'] === undefined ? undefined : Number(process.env['COFORM_BUILD_DEADLINE_MS']);
if (absoluteDeadline !== undefined && (!Number.isSafeInteger(absoluteDeadline) || absoluteDeadline <= Date.now())) {
  process.stderr.write('Reserved execution deadline expired before candidate startup\n'); process.exit(124);
}
const remainingMs = absoluteDeadline === undefined ? timeout : Math.min(timeout, absoluteDeadline - Date.now());
const deadline = setTimeout(() => { process.stderr.write('Build deadline exceeded\n'); process.exit(124); }, Math.max(0, remainingMs));
process.on('SIGTERM', () => process.exit(143));
const logs: Buffer[] = [];
let logBytes = 0;
if (absoluteDeadline !== undefined && absoluteDeadline <= Date.now()) process.exit(124);
const child = spawn(process.execPath, ['build.mjs'], {
  cwd: '/source', uid: 1000, gid: 1000, detached: true,
  env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp', COFORM_OUTPUT_DIR: '/output' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const streamsClosed = new Promise<void>((resolve) => child.once('close', () => resolve()));
for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => {
  logBytes += chunk.byteLength;
  if (logBytes > 250_000) { process.stderr.write('Build log limit exceeded\n'); process.exit(125); }
  logs.push(chunk);
});

async function candidateProcesses(): Promise<number[]> {
  const result: number[] = [];
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name) || name === '1') continue;
    try {
      const status = await readFile(`/proc/${name}/status`, 'utf8');
      if (/^Uid:\s+1000\s/m.test(status) && !/^State:\s+Z/m.test(status)) result.push(Number(name));
    } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
  }
  return result;
}

try {
  // Use exit, not close: detached descendants may retain stdout descriptors.
  const exitCode = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const running = await candidateProcesses();
    if (running.length === 0) break;
    for (const pid of running) { try { process.kill(pid, 'SIGKILL'); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error; } }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if ((await candidateProcesses()).length > 0) throw new Error('Candidate processes did not stop');
  await streamsClosed;
  if (exitCode !== 0) throw new Error(`Candidate build failed with exit code ${exitCode}: ${Buffer.concat(logs).toString('utf8')}`);
  const files: Array<{ path: string; body: string }> = [];
  let bytes = 0;
  let entryCount = 0;
  async function collect(directory: string, prefix = ''): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      entryCount += 1;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entryCount > 512 || path.length > 240 || path.split('/').length > 20 || !/^[A-Za-z0-9._/-]+$/.test(path) || path.split('/').some((part) => !part || part === '.' || part === '..' || part === '.git')) throw new Error('Unsupported output path or entry count');
      if (entry.isDirectory()) await collect(join(directory, entry.name), path);
      else {
        const info = await lstat(join(directory, entry.name));
        if (!info.isFile() || info.nlink !== 1 || info.size > 5_000_000) throw new Error('Output must contain bounded regular files without links');
        bytes += info.size;
        if (bytes > 5_000_000 || files.length >= 256) throw new Error('Output bundle limit exceeded');
        const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(join(directory, entry.name)));
        files.push({ path, body });
      }
    }
  }
  await collect('/output');
  if (files.length === 0) throw new Error('The candidate produced no build files');
  const serialized = JSON.stringify({ format: 'coform-node-build-output@1', exitCode: 0, files, log: Buffer.concat(logs).toString('utf8') });
  if (Buffer.byteLength(serialized) > 32_000_000) throw new Error('Serialized build output limit exceeded');
  process.stdout.write(serialized, () => { clearTimeout(deadline); process.exit(0); });
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Build failed'}\n`);
  process.exit(1);
}
