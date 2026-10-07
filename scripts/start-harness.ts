import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installationEnvironment } from './installation-setup.js';

Object.assign(process.env, await installationEnvironment(resolve(dirname(fileURLToPath(import.meta.url)), '..')));
process.env['COFORM_HARNESS_CONFIG'] ??= resolve('data/harness/config.json');
await import('../apps/harness/src/server.js');
