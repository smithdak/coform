import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { installationEnvironment } from './installation-setup.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const delivery = process.argv.includes('--delivery');
const values = parseEnv(await readFile(resolve(root, `data/engineering/${delivery ? 'delivery-worker' : 'worker'}.env`), 'utf8'));
const key = delivery ? 'DELIVERY' : 'ENGINEERING';
const environment: NodeJS.ProcessEnv = { PATH: `${dirname(process.execPath)}:${process.env['PATH'] ?? ''}`, NODE_ENV: 'production',
  ...await installationEnvironment(root),
  COFORM_API_URL: values['COFORM_API_URL']!, [`COFORM_${key}_SERVICE_TOKEN`]: values[`COFORM_${key}_SERVICE_TOKEN`]!, [`COFORM_${key}_CONFIG`]: values[`COFORM_${key}_CONFIG`]!,
  ...(!delivery && (values['COFORM_ENGINEERING_OPENAI_API_KEY'] ?? process.env['COFORM_ENGINEERING_OPENAI_API_KEY']) ? { COFORM_ENGINEERING_OPENAI_API_KEY: values['COFORM_ENGINEERING_OPENAI_API_KEY'] ?? process.env['COFORM_ENGINEERING_OPENAI_API_KEY']! } : {}) };
if (!environment[`COFORM_${key}_SERVICE_TOKEN`] || !environment[`COFORM_${key}_CONFIG`]) throw new Error('The requested supervisor has no separate local configuration');
const child = spawn(process.execPath, ['--import', 'tsx', `apps/${delivery ? 'delivery' : 'engineering'}-worker/src/server.ts`], { cwd: root, env: environment, stdio: 'inherit', shell: false });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => child.kill(signal));
child.once('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
