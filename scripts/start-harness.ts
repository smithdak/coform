import { resolve } from 'node:path';

process.env['COFORM_HARNESS_CONFIG'] ??= resolve('data/harness/config.json');
await import('../apps/harness/src/server.js');
