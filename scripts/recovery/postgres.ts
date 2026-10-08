import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open, readdir, readlink } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { RecoveryAdapter, RecoveryConfiguration, RecoveryInspectionLimits } from './archive.js';
import type { SubscriptionRetirementInspection } from './subscription.js';
import { LOCAL_RECOVERY_DOCKER } from './docker-transport.js';

/** All subprocess errors are deliberately generic: stderr can contain connection secrets. */
async function execute(binary: string, args: string[], options: { environment?: NodeJS.ProcessEnv; input?: string; output?: string; timeoutMs?: number; limits?: RecoveryInspectionLimits } = {}): Promise<string> {
  options.limits?.signal?.throwIfAborted();
  if (Date.now() >= (options.limits?.deadline ?? Infinity)) throw new Error('Recovery subprocess deadline expired');
  const input = options.input ? await open(options.input, constants.O_RDONLY | constants.O_NOFOLLOW) : undefined;
  const output = options.output ? await open(options.output, 'wx', 0o600) : undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(binary, binary === 'docker' ? [...LOCAL_RECOVERY_DOCKER, ...args] : args, { shell: false, env: options.environment ?? { PATH: process.env['PATH'], LANG: 'C' }, stdio: [input?.fd ?? 'ignore', output?.fd ?? 'pipe', 'ignore'] });
      let result = ''; let failed = false;
      const stop = () => { failed = true; child.kill('SIGKILL'); };
      const timer = setTimeout(stop, Math.min(options.timeoutMs ?? 30_000, Math.max(1, (options.limits?.deadline ?? Infinity) - Date.now())));
      options.limits?.signal?.addEventListener('abort', stop, { once: true });
      const clean = () => { clearTimeout(timer); options.limits?.signal?.removeEventListener('abort', stop); };
      child.stdout?.on('data', (chunk: Buffer) => { result += chunk.toString('utf8'); if (result.length > 16_000_000) { failed = true; child.kill('SIGKILL'); } });
      child.once('error', () => { clean(); reject(new Error('Recovery subprocess could not start; inspect the installed client tools privately')); });
      child.once('close', code => { clean(); if (failed || code !== 0) reject(new Error('Recovery subprocess failed or exceeded its bound; no archive is certified')); else resolve(result); });
      if (options.limits?.signal?.aborted) stop();
    });
  } finally { await input?.close(); if (output) { await output.sync(); await output.close(); } }
}

/** Conservative Linux guard. Uninspectable processes are a blocker, not assumed quiescent. */
export async function assertNoOpenSourceFiles(roots: string[], limits: RecoveryInspectionLimits = {}): Promise<void> {
  if (process.platform !== 'linux') throw new Error('This recovery profile requires Linux /proc visibility');
  const inside = (path: string) => roots.some(root => path === root || path.startsWith(root + sep));
  let inspected = 0;
  for (const pid of await readdir('/proc')) {
    limits.signal?.throwIfAborted(); if (Date.now() >= (limits.deadline ?? Infinity)) throw new Error('Recovery process inspection deadline expired');
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
    try {
      const paths = [join('/proc', pid, 'cwd'), ...(await readdir(join('/proc', pid, 'fd'))).map(fd => join('/proc', pid, 'fd', fd))];
      for (const path of paths) {
        limits.signal?.throwIfAborted(); if (Date.now() >= (limits.deadline ?? Infinity)) throw new Error('Recovery process inspection deadline expired');
        if (++inspected > 200_000) throw new Error('Recovery process inspection exceeded its descriptor bound');
        try {
          if (inside((await readlink(path)).replace(/ \(deleted\)$/, ''))) throw new Error('A running process still uses captured state; stop all source services and editors');
        } catch (error) { if (['ENOENT', 'ESRCH', 'EINVAL'].includes((error as NodeJS.ErrnoException).code ?? '')) continue; throw error; }
      }
    } catch (error) {
      if (['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) continue;
      if (['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new Error('Cannot inspect all Linux processes; run the offline preflight with sufficient process visibility');
      throw error;
    }
  }
}

export function postgresAdapter(options: { configuration: RecoveryConfiguration; container?: string; password: string; limits?: RecoveryInspectionLimits; subscriptionRetirement?: SubscriptionRetirementInspection }, dependencies: { inspectProcesses?: typeof assertNoOpenSourceFiles } = {}): RecoveryAdapter {
  if (options.container && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(options.container)) throw new Error('Invalid PostgreSQL client container identity');
  const { configuration: config } = options;
  const environment = { PATH: process.env['PATH'], LANG: 'C', PGCONNECT_TIMEOUT: '5', PGAPPNAME: 'coform-recovery', PGPASSWORD: options.password };
  async function pg(binary: string, args: string[], io: { input?: string; output?: string } = {}): Promise<string> {
    const executable = options.container ? 'docker' : binary;
    const arguments_ = options.container ? ['exec', '-i', '--env', 'PGPASSWORD', '--env', 'PGCONNECT_TIMEOUT=5', '--env', 'PGAPPNAME=coform-recovery', options.container, binary, ...args] : args;
    return execute(executable, arguments_, { ...io, environment, timeoutMs: config.limits.timeoutMs, ...(options.limits ? { limits: options.limits } : {}) });
  }
  const connection = ['--host=127.0.0.1', `--port=${options.container ? 5432 : config.database.port}`, `--username=${config.database.user}`, `--dbname=${config.database.name}`, '--no-password'];
  return {
    async checkQuiescence() {
      if (config.inspection) await import('./inventory.js').then(module => module.validateRecoveryInspection(config, options.limits, { requireStopped: true, ...(options.subscriptionRetirement ? { subscriptionRetirement: options.subscriptionRetirement } : {}) }));
      if (options.container) {
        const published = (await execute('docker', ['port', options.container, '5432/tcp'], { ...(options.limits ? { limits: options.limits } : {}) })).trim().split('\n');
        if (!published.includes(`127.0.0.1:${config.database.port}`)) throw new Error('PostgreSQL container does not match the configured loopback database endpoint');
      }
      for (const container of config.stoppedContainers) {
        const state = (await execute('docker', ['inspect', '--format={{.State.Status}}', container], { ...(options.limits ? { limits: options.limits } : {}) })).trim();
        if (!['exited', 'created', 'dead'].includes(state)) throw new Error('A configured source service container is not stopped');
      }
      await (dependencies.inspectProcesses ?? assertNoOpenSourceFiles)([...config.roots.map(root => root.path), ...(config.subscription ? [config.subscription.credentialDirectory] : [])], options.limits);
      // Require visibility of every client and a maintenance owner capable of seeing the entire dump.
      const query = "SELECT current_database() || '|' || current_user || '|' || (SELECT rolsuper::text FROM pg_roles WHERE rolname = current_user) || '|' || (SELECT count(*)::text FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend') || '|' || current_setting('server_version_num')";
      const result = (await pg('psql', [...connection, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', query])).trim().split('|');
      if (result[0] !== config.database.name || result[1] !== config.database.user || result[2] !== 'true' || result[3] !== '0' || !/^18\d{4}$/.test(result[4] ?? '')) throw new Error('Source database must be PostgreSQL 18 with the installation owner and no other client sessions');
    },
    async dumpDatabase(_config, destination) { await pg('pg_dump', [...connection, '--format=custom', '--no-owner', '--no-privileges', '--serializable-deferrable'], { output: destination }); },
    async verifyDatabaseDump(path) { await pg('pg_restore', ['--list'], { input: path }); },
  };
}

/** Rehearsal only: the target must already be an empty, distinct disposable database. */
export async function rehearsePostgresRestore(options: { configuration: RecoveryConfiguration; archiveDump: string; targetDatabase: string; password: string; container?: string; limits?: RecoveryInspectionLimits }): Promise<{ tables: number; database: string }> {
  if (!/^coform_restore_[a-z0-9_]{8,48}$/.test(options.targetDatabase) || options.targetDatabase === options.configuration.database.name) throw new Error('Use a fresh disposable coform_restore_<unique-suffix> database');
  if (!(await lstat(options.archiveDump)).isFile()) throw new Error('Restore rehearsal requires a verified regular PostgreSQL dump');
  const config = options.configuration;
  const environment = { PATH: process.env['PATH'], LANG: 'C', PGPASSWORD: options.password, PGCONNECT_TIMEOUT: '5', PGAPPNAME: 'coform-recovery-rehearsal' };
  const connection = ['--host=127.0.0.1', `--port=${options.container ? 5432 : config.database.port}`, `--username=${config.database.user}`, `--dbname=${options.targetDatabase}`, '--no-password'];
  async function pg(binary: string, args: string[], input?: string): Promise<string> {
    return execute(options.container ? 'docker' : binary, options.container ? ['exec', '-i', '--env', 'PGPASSWORD', '--env', 'PGCONNECT_TIMEOUT=5', options.container, binary, ...args] : args, { environment, ...(input ? { input } : {}), timeoutMs: config.limits.timeoutMs, ...(options.limits ? { limits: options.limits } : {}) });
  }
  const query = "SELECT current_database() || '|' || (SELECT count(*)::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_toast' AND c.relkind IN ('r','p','v','m','S','f')) || '|' || (SELECT count(*)::text FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend')";
  const before = (await pg('psql', [...connection, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', query])).trim().split('|');
  if (before[0] !== options.targetDatabase || before[1] !== '0' || before[2] !== '0') throw new Error('Restore rehearsal target is not an empty exclusive disposable database');
  await pg('pg_restore', [...connection, '--single-transaction', '--exit-on-error', '--no-owner', '--no-privileges'], options.archiveDump);
  // Keep identity/invitation provenance, but do not resurrect pre-restore login or invitation authority.
  await pg('psql', [...connection, '-X', '-v', 'ON_ERROR_STOP=1', '-c', "DO $cleanup$ BEGIN IF to_regclass('public.sessions') IS NOT NULL THEN EXECUTE 'DELETE FROM public.sessions'; END IF; IF to_regclass('public.login_transactions') IS NOT NULL THEN EXECUTE 'DELETE FROM public.login_transactions'; END IF; IF to_regclass('public.invitations') IS NOT NULL THEN EXECUTE 'UPDATE public.invitations SET revoked_at = clock_timestamp() WHERE accepted_at IS NULL AND revoked_at IS NULL'; END IF; END $cleanup$"]);
  const after = (await pg('psql', [...connection, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', query])).trim().split('|');
  if (after[0] !== options.targetDatabase || !/^\d+$/.test(after[1] ?? '') || after[2] !== '0') throw new Error('Restore rehearsal verification failed');
  return { tables: Number(after[1]), database: options.targetDatabase };
}
