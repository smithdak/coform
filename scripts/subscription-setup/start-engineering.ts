import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { installationFromEnvironment } from '../../packages/installation/src/index.js';
import { readOperatorFile, readPreparedSubscription } from './prepare.js';

/** Requires the separately reviewed engineering registration. Never converts a paid runtime or starts it implicitly. */
export async function subscriptionEngineeringEnvironment(input: { prepared: string; workerEnvironment: string }) {
  const declaration = await readPreparedSubscription(input.prepared);
  const selected = parseEnv(await readOperatorFile(resolve(input.prepared, 'engineering.env'), true));
  const workerBytes = await readOperatorFile(input.workerEnvironment, true), existing = parseEnv(workerBytes);
  const lifecycle = { COFORM_INSTALLATION_PROFILE: existing.COFORM_INSTALLATION_PROFILE,
    COFORM_INSTALLATION_BINDING: existing.COFORM_INSTALLATION_BINDING, COFORM_INSTALLATION_CONTROL_DIRECTORY: existing.COFORM_INSTALLATION_CONTROL_DIRECTORY };
  if (lifecycle.COFORM_INSTALLATION_PROFILE !== 'private-team' || !lifecycle.COFORM_INSTALLATION_BINDING || !lifecycle.COFORM_INSTALLATION_CONTROL_DIRECTORY
    || existing.NODE_ENV && existing.NODE_ENV !== 'production') throw new Error('SUBSCRIPTION_ENGINEERING_LIFECYCLE_REQUIRED');
  const guard = await installationFromEnvironment({ ...lifecycle, NODE_ENV: 'production' });
  if (!guard || guard.binding.controlDirectory !== lifecycle.COFORM_INSTALLATION_CONTROL_DIRECTORY) throw new Error('SUBSCRIPTION_ENGINEERING_LIFECYCLE_CHANGED');
  if (!existing.COFORM_ENGINEERING_CONFIG || !existing.COFORM_ENGINEERING_SERVICE_TOKEN || !existing.COFORM_API_URL || !selected.COFORM_SUBSCRIPTION_DATA_DIR || JSON.stringify(JSON.parse(selected.COFORM_SUBSCRIPTION_CONFIG ?? '')) !== JSON.stringify(declaration)) throw new Error('SUBSCRIPTION_ENGINEERING_CONFIGURATION_REQUIRED');
  const config = EngineeringWorkerConfigSchema.parse(JSON.parse(await readOperatorFile(existing.COFORM_ENGINEERING_CONFIG, true)));
  if (config.installationId !== guard.binding.installationId) throw new Error('SUBSCRIPTION_ENGINEERING_LIFECYCLE_CHANGED');
  if (!config.providers?.length || config.providers.some((entry) => !('authentication' in entry.provider) || !declaration.connections.some((selected) => JSON.stringify(selected.connection) === JSON.stringify('connection' in entry.provider ? entry.provider.connection : undefined)))) throw new Error('SUBSCRIPTION_ENGINEERING_REGISTRATION_REQUIRED');
  for (const entry of config.providers) {
    const repository = config.repositories.find(value => value.id === entry.repositoryId)!;
    const connection = declaration.connections.find(value => JSON.stringify(value.connection) === JSON.stringify('connection' in entry.provider ? entry.provider.connection : undefined));
    if (!connection?.bindings.some(binding => JSON.stringify(binding.scope) === JSON.stringify(repository.scope) && binding.purposes.includes('engineering') && binding.models.includes(entry.provider.model))) throw new Error('SUBSCRIPTION_ENGINEERING_BINDING_REQUIRED');
  }
  const auth = createSubscriptionAuth({ directory: selected.COFORM_SUBSCRIPTION_DATA_DIR, assertActive: () => guard.assertActive() });
  for (const selected of declaration.connections) {
    const current = await auth.observe({ ownerId: selected.connection.ownerId, connectionId: selected.connection.id });
    if (current.status !== 'ready' || !current.planUsageEnabled || JSON.stringify(current.connection) !== JSON.stringify(selected.connection)) throw new Error('SUBSCRIPTION_AUTHORITY_CHANGED');
  }
  await guard.assertActive();
  if (await readOperatorFile(input.workerEnvironment, true) !== workerBytes || JSON.stringify(await readPreparedSubscription(input.prepared)) !== JSON.stringify(declaration)) throw new Error('SUBSCRIPTION_ENGINEERING_CONFIGURATION_CHANGED');
  return { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, NODE_ENV: 'production', ...lifecycle,
    COFORM_API_URL: existing.COFORM_API_URL, COFORM_ENGINEERING_CONFIG: existing.COFORM_ENGINEERING_CONFIG,
    COFORM_ENGINEERING_SERVICE_TOKEN: existing.COFORM_ENGINEERING_SERVICE_TOKEN,
    COFORM_SUBSCRIPTION_CONFIG: JSON.stringify(declaration), COFORM_SUBSCRIPTION_DATA_DIR: selected.COFORM_SUBSCRIPTION_DATA_DIR } satisfies NodeJS.ProcessEnv;
}
async function main() {
  const values = parseArgs({ options: { prepared: { type: 'string' }, 'worker-environment': { type: 'string' } }, strict: true }).values;
  if (!values.prepared || !values['worker-environment']) throw new Error('SUBSCRIPTION_EXPLICIT_ENGINEERING_PATHS_REQUIRED');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const env = await subscriptionEngineeringEnvironment({ prepared: values.prepared, workerEnvironment: values['worker-environment'] });
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/engineering-worker/src/server.ts'], { cwd: root, env, stdio: 'inherit', shell: false });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { child.kill(signal); setTimeout(() => child.kill('SIGKILL'), 5000).unref(); });
  child.once('error', () => { process.stderr.write('SUBSCRIPTION_ENGINEERING_START_FAILED\n'); process.exitCode = 1; });
  child.once('exit', (code) => { process.exitCode = code ?? 1; });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main().catch(() => { process.stderr.write('SUBSCRIPTION_ENGINEERING_START_FAILED\n'); process.exitCode = 1; });
