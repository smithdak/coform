import { spawn } from 'node:child_process';

// CI and isolated verification supply their own database. Do not read the
// operator's local installation configuration when an explicit URL is present.
if (!process.env['TEST_DATABASE_URL']) {
  try { process.loadEnvFile('.env'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
const password = process.env['POSTGRES_PASSWORD'];
const databaseUrl = process.env['TEST_DATABASE_URL'] ?? (password ? `postgres://coform:${encodeURIComponent(password)}@127.0.0.1:5432/coform` : undefined);
if (!databaseUrl) throw new Error('Set TEST_DATABASE_URL to an isolated PostgreSQL database, or run pnpm setup:local and pnpm infra:up.');
// Test schemas share PostgreSQL advisory-lock IDs; serialize files to avoid artificial cross-suite contention.
// Individual tests still exercise their concurrent commands and transactions.
for (const packageName of ['@coform/persistence', '@coform/api']) {
  const code = await new Promise<number>((resolve) => {
    const child = spawn('pnpm', ['--filter', packageName, 'exec', 'vitest', 'run', '--fileParallelism=false', '--testTimeout=15000'], {
      stdio: 'inherit', shell: false,
      env: { ...process.env, TEST_DATABASE_URL: databaseUrl },
    });
    child.once('error', (error) => { console.error(error.message); resolve(1); });
    child.once('exit', (exitCode) => resolve(exitCode ?? 1));
  });
  if (code !== 0) { process.exitCode = code; break; }
}
