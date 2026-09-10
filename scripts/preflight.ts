import { access } from 'node:fs/promises';
import { connect } from 'node:net';

function checkPort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (result: boolean) => { socket.destroy(); resolve(result); };
    socket.setTimeout(1000);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

const major = Number(process.versions.node.split('.')[0]);
const envExists = await access('.env').then(() => true, () => false);
if (envExists) process.loadEnvFile('.env');
const deliveryExists = await access('data/delivery/worker.json').then(() => true, () => false);
const engineeringExists = await access('data/engineering/worker.json').then(() => true, () => false);
const businessExists = await access('data/business-acceptance/fixture.json').then(() => true, () => false);
const results = [
  { capability: 'Node runtime', state: major === 24 ? 'ready' : major >= 22 ? 'development-compatible' : 'blocked', detail: process.versions.node },
  { capability: 'Local access configuration', state: envExists ? 'ready' : 'needs setup', detail: envExists ? '.env exists' : 'Run pnpm setup:local' },
  { capability: 'Application API', state: await checkPort('127.0.0.1', 3001) ? 'listening' : 'stopped', detail: 'Start pnpm dev' },
  { capability: 'Temporal', state: await checkPort('127.0.0.1', 7233) ? 'listening' : 'not configured', detail: 'Required for agent execution; pnpm infra:up' },
  { capability: 'Model execution', state: process.env['OPENAI_API_KEY'] && process.env['OPENAI_MODEL'] ? 'configured; live verification required' : 'not configured', detail: 'Customer key and explicit model required' },
  { capability: 'Execution allowance policy', state: process.env['COFORM_EXECUTION_LIMITS'] ? 'operator defaults supplied; check persisted account' : 'local defaults; paid dispatch blocked', detail: 'Persisted engagement limits govern admission; environment edits do not reset counters' },
  { capability: 'Local repository delivery', state: deliveryExists ? 'configured; supervisor required' : 'not configured', detail: businessExists ? 'pnpm business-acceptance:delivery-worker; replaces prior host supervisor' : engineeringExists ? 'pnpm engineering:delivery-worker; replaces delivery:worker' : deliveryExists ? 'pnpm delivery:worker; see docs/local-delivery.md' : 'Optional: pnpm setup:delivery' },
  { capability: 'Engineering fixture', state: engineeringExists ? 'configured; no model or native account' : 'not configured', detail: businessExists ? 'pnpm business-acceptance:worker; preserves prior journals' : engineeringExists ? 'pnpm engineering:worker; see docs/local-engineering.md' : 'Optional: pnpm verify:engineering-boundary && pnpm setup:engineering' },
  { capability: 'Business acceptance fixture', state: businessExists ? 'configured; actual verification required' : 'not configured', detail: businessExists ? 'pnpm verify:business-acceptance; see docs/local-business-acceptance.md' : 'Optional: pnpm setup:business-acceptance' },
  { capability: 'Native Codex / Claude / Windows / CMS', state: 'not certified', detail: 'See docs/implementation-status.md' },
];
console.table(results);
if (major < 22) process.exitCode = 1;
