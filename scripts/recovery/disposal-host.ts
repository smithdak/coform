import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import type { ActivationLimits } from './activation-state.js';
import { activationDatabaseUrl } from './activation-plan.js';
import { RecoveryConfigurationSchema } from './archive.js';
import { composeContainerDigest, inspectComposeContainer } from './inventory-compose.js';
import { LOCAL_RECOVERY_DOCKER } from './docker-transport.js';
import { disposalBounded, disposalEnsure } from './disposal-state.js';
import type { DisposalPlan } from './disposal-plan.js';

const execute = promisify(execFile);
async function docker(args: string[], limits: ActivationLimits): Promise<string> {
  disposalBounded(limits);
  try { return (await execute('docker', [...LOCAL_RECOVERY_DOCKER, ...args], { timeout: Math.min(15_000, Math.max(1, limits.deadline - Date.now())), maxBuffer: 1_000_000, env: { PATH: process.env['PATH'], LANG: 'C' }, ...(limits.signal ? { signal: limits.signal } : {}) })).stdout; }
  catch { throw new Error('Decommission container operation failed; inspect the exact local target privately'); }
}
export async function inspectDisposalContainer(target: DisposalPlan['containers'][number], limits: ActivationLimits): Promise<'present' | 'absent'> {
  // A successful daemon enumeration distinguishes absence from a Docker outage.
  const escapedName = target.name.replace(/^\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const values = (await docker(['container', 'ls', '--all', '--no-trunc', '--filter', `name=^/${escapedName}$`, '--format', '{{.ID}}'], limits)).trim().split('\n').filter(Boolean);
  disposalEnsure(values.length <= 1 && values.every(id => id === target.id), 'A service container name was replaced after the disposal plan');
  const ids = (await docker(['container', 'ls', '--all', '--no-trunc', '--filter', `id=${target.id}`, '--format', '{{.ID}}'], limits)).trim().split('\n').filter(Boolean);
  disposalEnsure(ids.length <= 1 && ids.every(id => id === target.id), 'The original service container identity became ambiguous');
  if (!ids.length) { disposalEnsure(!values.length, 'A replacement container occupies the original service name'); return 'absent'; }
  const actual = await inspectComposeContainer(target.id, limits);
  disposalEnsure(composeContainerDigest(actual) === target.digest && ['created', 'exited', 'dead'].includes(actual.State.Status), 'Service authority changed or a writer restarted after review'); return 'present';
}
export async function removeDisposalContainer(target: DisposalPlan['containers'][number], limits: ActivationLimits): Promise<void> {
  if (await inspectDisposalContainer(target, limits) === 'absent') return;
  // No force, image operation or implicit volume deletion is permitted.
  const result = (await docker(['container', 'rm', target.id], limits)).trim();
  disposalEnsure(result === target.id && await inspectDisposalContainer(target, limits) === 'absent', 'Container removal did not confirm the exact original identity');
}

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
/** PostgreSQL is quarantined under an operation-specific name before dropping.
 * Resume always checks the cluster system identifier and original database OID;
 * a newly created database at either name is never adopted. */
export async function disposalDatabaseAction(plan: DisposalPlan, password: string, limits: ActivationLimits, action: 'inspect' | 'quarantine' | 'remove'): Promise<'original' | 'quarantined' | 'absent'> {
  disposalBounded(limits);
  const name = plan.database.name, quarantine = plan.quarantinedDatabase;
  disposalEnsure(RecoveryConfigurationSchema.shape.database.shape.name.safeParse(name).success && !['postgres', 'template0', 'template1'].includes(name), 'Refusing an unsupported source database identity');
  const client = postgres(activationDatabaseUrl(plan.request.configuration, password, 'postgres'), { max: 1, connect_timeout: 5, idle_timeout: 5, onnotice: () => {}, connection: { application_name: 'coform-decommission', statement_timeout: Math.min(10_000, Math.max(1, limits.deadline - Date.now())), lock_timeout: 2000 } });
  let aborted = false;
  const stop = () => { aborted = true; void client.end({ timeout: 0 }).catch(() => {}); }; const timer = setTimeout(stop, Math.max(1, limits.deadline - Date.now())); timer.unref(); limits.signal?.addEventListener('abort', stop, { once: true });
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
  try {
    const identity = await client.unsafe<{ system: string; owner: boolean }[]>("SELECT system_identifier::text AS system,(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS owner FROM pg_control_system()");
    disposalEnsure(identity[0]?.system === plan.database.systemIdentifier && identity[0].owner, 'PostgreSQL cluster identity or maintenance authority changed');
    const inspect = async () => {
      disposalBounded(limits);
      const rows = await client.unsafe<{ name: string; oid: string; connections: boolean }[]>('SELECT datname AS name,oid::text AS oid,datallowconn AS connections FROM pg_database WHERE datname IN ($1,$2)', [name, quarantine]);
      disposalEnsure(rows.length <= 1 && rows.every(row => row.oid === plan.database.oid), 'An original or quarantine database name now belongs to a different physical database');
      const current = rows[0]; if (!current) return 'absent' as const;
      disposalEnsure(!(await client.unsafe('SELECT pid FROM pg_stat_activity WHERE datid=$1::oid AND backend_type=\'client backend\' LIMIT 1', [plan.database.oid])).length, 'The source database still has a connected writer or reader');
      if (current.name === quarantine) disposalEnsure(!current.connections, 'The quarantined database unexpectedly permits new connections');
      return current.name === name ? 'original' as const : 'quarantined' as const;
    };
    let state = await inspect();
    if (action === 'quarantine' && state === 'original') {
      await client.begin(async sql => {
        await sql.unsafe('SELECT pg_advisory_xact_lock($1::bigint)', [plan.database.oid]);
        const original = await sql.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [name]);
        disposalEnsure(original[0]?.oid === plan.database.oid, 'Database identity changed before quarantine');
        await sql.unsafe(`ALTER DATABASE ${quote(name)} ALLOW_CONNECTIONS false`);
        await sql.unsafe(`ALTER DATABASE ${quote(name)} RENAME TO ${quote(quarantine)}`);
      }); state = await inspect(); disposalEnsure(state === 'quarantined', 'Database quarantine was not confirmed');
    }
    if (action === 'remove') {
      disposalEnsure(state !== 'original', 'Database must be quarantined before logical removal');
      if (state === 'quarantined') { await client.unsafe(`DROP DATABASE ${quote(quarantine)}`); state = await inspect(); disposalEnsure(state === 'absent', 'Exact database removal was not confirmed'); }
    }
    disposalBounded(limits); disposalEnsure(!aborted, 'Decommission database action was interrupted'); return state;
  } catch (error) {
    if (error instanceof Error && error.constructor === Error) throw error;
    throw new Error('Decommission database operation failed; the original physical identity remains mandatory on retry');
  } finally { clearTimeout(timer); limits.signal?.removeEventListener('abort', stop); await client.end({ timeout: 1 }); }
}
