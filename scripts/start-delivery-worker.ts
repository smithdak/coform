import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { installationEnvironment } from './installation-setup.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const values = parseEnv(await readFile(resolve(root, 'data/delivery/worker.env'), 'utf8'));
// Only this service's reviewed configuration and installation guard reach the
// child. Ambient provider, database and human credentials are not inherited.
const childEnvironment: NodeJS.ProcessEnv = { PATH: `${dirname(process.execPath)}:${process.env['PATH'] ?? ''}`, NODE_ENV: 'production',
  ...await installationEnvironment(root),
  COFORM_API_URL: values['COFORM_API_URL'], COFORM_DELIVERY_SERVICE_TOKEN: values['COFORM_DELIVERY_SERVICE_TOKEN'], COFORM_DELIVERY_CONFIG: values['COFORM_DELIVERY_CONFIG'] };
if (!childEnvironment['COFORM_API_URL'] || !childEnvironment['COFORM_DELIVERY_SERVICE_TOKEN'] || !childEnvironment['COFORM_DELIVERY_CONFIG']) throw new Error('The delivery supervisor has no complete private configuration');
const child = spawn(process.execPath, ['--import', 'tsx', 'apps/delivery-worker/src/server.ts'], {
  cwd: root, env: childEnvironment, stdio: 'inherit', shell: false, detached: process.platform !== 'win32',
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  if (child.pid && process.platform !== 'win32') {
    try { process.kill(-child.pid, signal); } catch { child.kill(signal); }
  } else child.kill(signal);
});
child.once('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
