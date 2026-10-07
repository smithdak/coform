import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { RecoveryConfigurationSchema, type RecoveryConfiguration, type RecoveryInspectionLimits } from './archive.js';
import { LOCAL_RECOVERY_DOCKER } from './docker-transport.js';

export const PostgresSchemaFingerprintSchema = z.strictObject({
  version: z.literal(1), clientMajor: z.literal(18),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().positive().max(100_000_000),
});
export type PostgresSchemaFingerprint = z.infer<typeof PostgresSchemaFingerprintSchema>;
export type PostgresSchemaFingerprintOptions = {
  configuration: RecoveryConfiguration; password: string; operationId: string;
  container?: string; limits?: RecoveryInspectionLimits; maxBytes?: number;
};

/** Comparison-only PostgreSQL 18 schema fingerprint. Never write, return or
 * execute the generated SQL. The fixed restrict key makes repeated output for
 * one operation deterministic; it is unsuitable for an executable backup.
 * https://www.postgresql.org/docs/18/app-pgdump.html
 *
 * Includes all dumpable schema and database properties via --create, including
 * owners, ACLs, comments and security labels. No output lines are filtered.
 * This supplements row/sequence/role/settings checkpoints; schema-only excludes
 * table data, sequence values and optimizer statistics. The caller must prove
 * all writers are stopped before and after capture and pin the same operation,
 * database identity and client transport for comparison. */
export async function capturePostgresSchemaFingerprint(options: PostgresSchemaFingerprintOptions): Promise<PostgresSchemaFingerprint> {
  const parsed = RecoveryConfigurationSchema.safeParse(options.configuration);
  if (!parsed.success || !/^[A-Za-z0-9_-]{8,128}$/.test(options.operationId) || typeof options.password !== 'string' || !options.password || options.password.includes('\0') || options.container !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(options.container)) throw new Error('Invalid private schema fingerprint configuration');
  const config = parsed.data, maxBytes = options.maxBytes ?? Math.min(config.limits.maxBytes, 16_000_000);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 100_000_000) throw new Error('Invalid schema fingerprint byte bound');
  const deadline = Math.min(options.limits?.deadline ?? Infinity, Date.now() + Math.min(config.limits.timeoutMs, 60_000));
  if (!Number.isFinite(deadline)) throw new Error('Invalid schema fingerprint deadline');
  const check = () => { if (options.limits?.signal?.aborted) throw new Error('Schema fingerprint interrupted'); if (Date.now() >= deadline) throw new Error('Schema fingerprint deadline exceeded'); };
  check();
  const remaining = Math.max(1, Math.floor(deadline - Date.now()));
  const environment: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'], LANG: 'C', LC_ALL: 'C', PGPASSWORD: options.password,
    PGCONNECT_TIMEOUT: String(Math.max(1, Math.min(5, Math.ceil(remaining / 1000)))),
    PGAPPNAME: 'coform-schema-fingerprint', PGPASSFILE: '/dev/null',
    PGOPTIONS: `-c default_transaction_read_only=on -c statement_timeout=${remaining} -c lock_timeout=${Math.min(5000, remaining)}`,
  };
  const forwarded = ['PGPASSWORD', 'PGCONNECT_TIMEOUT', 'PGAPPNAME', 'PGPASSFILE', 'PGOPTIONS', 'LANG', 'LC_ALL'];
  async function run(arguments_: string[], bound: number, consume: (bytes: Buffer) => void): Promise<void> {
    check();
    await new Promise<void>((resolve, reject) => {
      let failed: 'interrupted' | 'deadline' | 'bound' | 'process' | undefined, outputBytes = 0, diagnostics = false;
      const args = options.container ? [...LOCAL_RECOVERY_DOCKER, 'exec', ...forwarded.flatMap(key => ['--env', key]), options.container, 'pg_dump', ...arguments_] : arguments_;
      // No shell, inherited connection settings, raw diagnostic output, or SQL files.
      const child = spawn(options.container ? 'docker' : 'pg_dump', args, { shell: false, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
      const stop = (reason: NonNullable<typeof failed>) => { failed ??= reason; child.kill('SIGKILL'); };
      const abort = () => stop('interrupted'), timer = setTimeout(() => stop('deadline'), Math.max(1, deadline - Date.now()));
      const clean = () => { clearTimeout(timer); options.limits?.signal?.removeEventListener('abort', abort); };
      options.limits?.signal?.addEventListener('abort', abort, { once: true });
      child.stdout.on('data', (chunk: Buffer) => {
        if (failed) return; outputBytes += chunk.length;
        if (outputBytes > bound) { stop('bound'); return; }
        consume(chunk);
      });
      child.stderr.on('data', () => { diagnostics = true; });
      child.once('error', () => { clean(); reject(new Error('Schema fingerprint client could not start')); });
      child.once('close', code => {
        clean();
        if (failed || code !== 0 || diagnostics || !outputBytes) reject(new Error(`Schema fingerprint ${failed ?? 'client'} failure; inspect trusted PostgreSQL tools privately`));
        else resolve();
      });
      if (options.limits?.signal?.aborted) abort();
    });
    check();
  }
  let version = '';
  await run(['--version'], 1024, chunk => { version += chunk.toString('utf8'); });
  if (!/^pg_dump \(PostgreSQL\) 18(?:\.|\s|$)/.test(version)) throw new Error('Schema fingerprint requires the trusted PostgreSQL 18 client');
  const restrictKey = createHash('sha256').update('coform-schema-fingerprint@1\0').update(options.operationId).digest('hex');
  const hash = createHash('sha256'); let bytes = 0;
  await run([
    '--host=127.0.0.1', `--port=${options.container ? 5432 : config.database.port}`,
    `--username=${config.database.user}`, `--dbname=${config.database.name}`, '--no-password',
    '--schema-only', '--create', '--format=plain', `--restrict-key=${restrictKey}`,
    '--serializable-deferrable', `--lock-wait-timeout=${Math.min(5000, remaining)}`,
  ], maxBytes, chunk => { bytes += chunk.length; hash.update(chunk); });
  return PostgresSchemaFingerprintSchema.parse({ version: 1, clientMajor: 18, sha256: hash.digest('hex'), bytes });
}
