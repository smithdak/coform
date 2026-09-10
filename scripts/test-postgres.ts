import { spawn } from 'node:child_process';

process.loadEnvFile('.env');
const password = process.env['POSTGRES_PASSWORD'];
if (!password) throw new Error('Run pnpm setup:local and pnpm infra:up before PostgreSQL verification.');
// Test schemas share PostgreSQL advisory-lock IDs; serialize files to avoid artificial cross-suite contention.
// Individual tests still exercise their concurrent commands and transactions.
const child = spawn('pnpm', ['--filter', '@coform/api', 'exec', 'vitest', 'run', '--fileParallelism=false', '--testTimeout=15000'], {
  stdio: 'inherit', shell: false,
  env: { ...process.env, TEST_DATABASE_URL: process.env['TEST_DATABASE_URL'] ?? `postgres://coform:${encodeURIComponent(password)}@127.0.0.1:5432/coform` },
});
child.once('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
