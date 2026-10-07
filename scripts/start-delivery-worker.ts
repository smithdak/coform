import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installationEnvironment } from './installation-setup.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(resolve(root, 'data/delivery/worker.env'));
const childEnvironment = { ...process.env, ...await installationEnvironment(root) };
childEnvironment['PATH'] = `${dirname(process.execPath)}:${childEnvironment['PATH'] ?? ''}`;
// The supervisor has a dedicated authority; it does not need human sessions or the model runner's authority.
for (const key of ['COFORM_SESSION_TOKENS', 'COFORM_SERVICE_TOKEN', 'OPENAI_API_KEY', 'POSTGRES_PASSWORD', 'DATABASE_URL']) delete childEnvironment[key];
const child = spawn('pnpm', ['--filter', '@coform/delivery-worker', 'start'], {
  cwd: root, env: childEnvironment, stdio: 'inherit', shell: false, detached: process.platform !== 'win32',
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  if (child.pid && process.platform !== 'win32') {
    try { process.kill(-child.pid, signal); } catch { child.kill(signal); }
  } else child.kill(signal);
});
child.once('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
