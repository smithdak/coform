import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(resolve(root, '.env'))) process.loadEnvFile(resolve(root, '.env'));
process.env['DO_NOT_TRACK'] = '1';
process.env['TURBO_TELEMETRY_DISABLED'] = '1';
const command = process.argv[2];
if (!command) throw new Error('Command required');
const child = spawn(command, process.argv.slice(3), { stdio: 'inherit', env: process.env, cwd: root, shell: false, detached: process.platform !== 'win32' });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  if (child.pid && process.platform !== 'win32') {
    try { process.kill(-child.pid, signal); } catch { child.kill(signal); }
  } else child.kill(signal);
});
child.once('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
