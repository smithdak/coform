import { spawn, type ChildProcess } from 'node:child_process';
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { once } from 'node:events';
import { withInstallationLifecycle } from '../installation-setup.js';
import { fixture } from './fixtures.js';
import { ComposeContainerSchema, type ComposeContainer } from './inventory-compose.js';
import { encodeInventoryEnvironment } from './inventory-common.js';
import type { ComposeInventorySelection } from './inventory-profile.js';

/** All state, authority and processes belong to this disposable fixture. */
export async function inventoryFixture() {
  const context = await fixture(), checkout = join(context.base, 'checkout'); await mkdir(checkout, { mode: 0o700 });
  const lifecycle = await withInstallationLifecycle('', { repositoryRoot: checkout, profile: 'private-team', controlDirectory: join(context.base, 'control') });
  const lifecycleEnvironment = Object.fromEntries(Object.entries(parseEnv(lifecycle.configuration)).filter((entry): entry is [string, string] => entry[1] !== undefined));
  const dispatchers = JSON.stringify([{ schemaVersion: 1, consumerId: 'fixture-consumer', installationId: 'fixture-installation', logicalTemporalTargetId: 'fixture-temporal', namespace: 'default', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' }]);
  const shared = { ...lifecycleEnvironment, NODE_ENV: 'production', COFORM_SERVICE_TOKEN: 'fixture-private-service-token', TEMPORAL_NAMESPACE: 'default', COFORM_DISPATCHER_BINDINGS: dispatchers, COFORM_DISPATCHER_CONSUMER_ID: 'fixture-consumer' };
  const environments: Record<string, Record<string, string>> = {
    api: { ...shared, DATABASE_URL: 'postgres://coform:PRIVATE_PASSWORD@postgres:5432/coform', COFORM_RUNNER_URL: 'http://runner:3003', COFORM_OIDC_CONFIG: JSON.stringify({ issuer: 'https://identity.example.test', clientId: 'fixture', clientSecret: 'PRIVATE_CLIENT_SECRET', redirectUri: 'http://127.0.0.1:33001/api/auth/callback', bootstrapEmail: 'owner@example.test' }) },
    runner: { ...shared, COFORM_API_URL: 'http://api:3001' }, realtime: { ...shared, COFORM_API_URL: 'http://api:3001' },
    workflow: { ...shared, COFORM_API_URL: 'http://api:3001', COFORM_RUNNER_URL: 'http://runner:3003', TEMPORAL_ADDRESS: 'temporal:7233' },
    postgres: { POSTGRES_USER: 'coform', POSTGRES_PASSWORD: 'PRIVATE_PASSWORD', POSTGRES_DB: 'coform', PGDATA: '/var/lib/postgresql/18/docker' }, temporal: {},
  };
  const rootApi = join(context.base, 'api-volume'), rootRunner = join(context.base, 'runner-volume'), rootPostgres = join(context.base, 'postgres-volume');
  for (const directory of [rootApi, join(rootApi, 'artifacts'), rootRunner, join(rootRunner, 'runner'), rootPostgres]) await mkdir(directory, { mode: 0o700 });
  const selection: ComposeInventorySelection = { version: 1, installationId: 'fixture-installation', project: 'coform_inventory_fixture', directory: join(context.base, 'inspection'), sourceCheckoutDirectory: checkout, sourceRevision: 'a'.repeat(40), sourceReleaseAttestation: 'operator-reviewed-image-correspondence', containers: { api: 'fixture-api', runner: 'fixture-runner', realtime: 'fixture-realtime', workflow: 'fixture-workflow', postgres: 'fixture-postgres', temporal: 'fixture-temporal' }, hostSupervisors: [], databasePasswordEnvironment: 'COFORM_BACKUP_PASSWORD', limits: { maxBytes: 10_000_000, maxEntries: 1000, timeoutMs: 30_000 } };
  const containers: Record<string, ComposeContainer> = {};
  const mount = (Source: string, Destination: string, RW = true) => ({ Type: 'bind', Source, Destination, RW });
  let index = 1;
  for (const [service, identity] of Object.entries(selection.containers)) containers[identity] = ComposeContainerSchema.parse({ Id: String(index++).repeat(64), Name: '/' + identity, Image: 'sha256:' + 'b'.repeat(64), Config: { Env: [], WorkingDir: service === 'postgres' ? '' : service === 'temporal' ? '/' : '/app', Cmd: service === 'postgres' ? ['postgres'] : service === 'temporal' ? ['server', 'start-dev', '--ip', '0.0.0.0', '--db-filename', '/home/temporal/temporal.db', '--ui-ip', '0.0.0.0'] : ['pnpm', '--filter', `@coform/${service === 'workflow' ? 'workflow-worker' : service}`, 'start'], Entrypoint: [service === 'temporal' ? 'temporal' : 'docker-entrypoint.sh'], User: ['postgres', 'temporal'].includes(service) ? '' : 'node', Labels: { 'com.docker.compose.project': selection.project, 'com.docker.compose.service': service === 'workflow' ? 'workflow-worker' : service, 'com.docker.compose.oneoff': 'False' } }, HostConfig: { Privileged: false, NetworkMode: selection.project + '_default', PortBindings: service === 'api' ? { '3001/tcp': [{ HostIp: '127.0.0.1', HostPort: '33001' }] } : service === 'postgres' ? { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '35432' }] } : service === 'temporal' ? { '7233/tcp': [{ HostIp: '127.0.0.1', HostPort: '37233' }] } : {} }, NetworkSettings: { Networks: { [selection.project + '_default']: { Aliases: [service] } } }, Mounts: service === 'postgres' ? [mount(rootPostgres, '/var/lib/postgresql')] : service === 'temporal' ? [mount(join(context.state, 'temporal'), '/home/temporal')] : [...(service === 'api' ? [mount(rootApi, '/app/data')] : service === 'runner' ? [mount(rootRunner, '/app/data')] : []), mount(lifecycle.binding.controlDirectory, lifecycle.binding.controlDirectory, false)], State: { Status: 'running' } });
  const dependencies = { inspectContainer: async (identity: string) => { const current = containers[identity]; if (!current) throw new Error('Unknown fixture container'); const service = Object.entries(selection.containers).find(([, selected]) => selected === identity)![0]; return structuredClone({ ...current, Config: { ...current.Config, Env: Object.entries(environments[service]!).map(([key, value]) => `${key}=${value}`) } }); } };
  const children: ChildProcess[] = [];
  async function host(service: 'engineering' | 'delivery') {
    const path = context.configuration.configuration[service][0]!; await chmod(path, 0o600);
    const directory = join(checkout, 'apps', `${service}-worker`, 'src'); await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, 'server.ts'), "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);\n");
    try { await symlink(resolve('node_modules'), join(checkout, 'node_modules')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const key = `COFORM_${service.toUpperCase()}`;
    const environment = { ...lifecycleEnvironment, NODE_ENV: 'production', COFORM_API_URL: 'http://127.0.0.1:33001', [`${key}_SERVICE_TOKEN`]: `fixture-${service}-token`, [`${key}_CONFIG`]: path };
    const sourceFile = join(context.state, 'configuration', service + '.env'); await writeFile(sourceFile, encodeInventoryEnvironment(environment), { mode: 0o600 });
    environments['api']![`${key}_SERVICE_TOKEN`] = environment[`${key}_SERVICE_TOKEN`]!;
    environments['api']![service === 'engineering' ? 'COFORM_ENGINEERING_CONFIG' : 'COFORM_DELIVERY_BINDINGS'] = JSON.stringify(service === 'engineering' ? { repositories: [], runtimes: [], conformance: [] } : { repositories: [], environments: [] });
    const child = spawn(process.execPath, ['--import', 'tsx', `apps/${service}-worker/src/server.ts`], { cwd: checkout, env: { PATH: process.env['PATH'], ...environment }, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(child);
    await Promise.race([once(child.stdout!, 'data'), once(child, 'exit').then(() => { throw new Error('Isolated fixture process exited before readiness'); })]);
    const selected = { service, pid: child.pid!, checkoutDirectory: checkout, environmentFiles: [sourceFile] }; selection.hostSupervisors.push(selected);
    return { child, selected, sourceFile, environment, config: JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>, stop: async () => { if (child.exitCode === null && child.signalCode === null) { const stopped = once(child, 'exit'); child.kill('SIGTERM'); await stopped; } } };
  }
  return { ...context, selection, containers, environments, dependencies, lifecycle, rootApi, rootRunner, host, cleanup: async () => { for (const child of children) if (child.exitCode === null && child.signalCode === null) { const stopped = once(child, 'exit'); child.kill('SIGTERM'); await stopped; } await context.cleanup(); } };
}
