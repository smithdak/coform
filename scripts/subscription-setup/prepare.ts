import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { IdSchema, ScopeSchema, SubscriptionModelSchema, SubscriptionPurposeSchema } from '../../packages/contracts/src/index.js';
import { SubscriptionWorkerConfigurationSchema } from '../../packages/subscription-worker/src/index.js';
import type { SubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { listSubscriptionModels } from '../../packages/runtime-subscription/src/index.js';

export const SubscriptionSetupSelectionSchema = z.strictObject({ version: z.literal(1), ownerId: IdSchema, scope: ScopeSchema,
  agentIds: z.array(IdSchema).min(1).max(200).refine((values) => new Set(values).size === values.length) });
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
export async function readOperatorFile(path: string, privateOnly = false): Promise<string> {
  if (resolve(path) !== path || await realpath(dirname(path)) !== dirname(path)) throw new Error('SUBSCRIPTION_OPERATOR_PATH_INVALID');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || stat.size > 100_000 || (stat.mode & (privateOnly ? 0o077 : 0o022))) throw new Error('SUBSCRIPTION_OPERATOR_FILE_INVALID');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}
export async function prepareSubscriptionWorker(input: { auth: SubscriptionAuth; directory: string; connectionId: string; selectionFile: string; model: string; purposes: string[]; agents?: string[]; output: string }, catalog = listSubscriptionModels) {
  const selection = SubscriptionSetupSelectionSchema.parse(JSON.parse(await readOperatorFile(input.selectionFile)));
  const model = SubscriptionModelSchema.parse(input.model);
  const purposes = z.array(SubscriptionPurposeSchema).min(1).max(4).refine((values) => new Set(values).size === values.length).parse(input.purposes);
  const agents = z.array(IdSchema).min(1).max(16).refine((values) => new Set(values).size === values.length && values.every((id) => selection.agentIds.includes(id))).parse(input.agents ?? selection.agentIds);
  if (resolve(input.directory) !== input.directory || resolve(input.output) !== input.output || input.output === input.directory || input.directory.startsWith(`${input.output}/`) || input.output.startsWith(`${input.directory}/`)) throw new Error('SUBSCRIPTION_PREPARATION_PATH_INVALID');
  const current = await input.auth.observe({ ownerId: selection.ownerId, connectionId: input.connectionId });
  if (current.status !== 'ready' || !current.planUsageEnabled) throw new Error('SUBSCRIPTION_REAUTHORIZATION_REQUIRED');
  const authorize = async () => { const observed = await input.auth.observe({ ownerId: selection.ownerId, connectionId: input.connectionId });
    if (observed.status !== 'ready' || !observed.planUsageEnabled || JSON.stringify(observed.connection) !== JSON.stringify(current.connection)) throw new Error('SUBSCRIPTION_AUTHORITY_CHANGED'); };
  const choices = await catalog({ expectedConnection: current.connection, credential: (signal) => input.auth.accessToken({ expectedConnection: current.connection, signal }), authorize }, AbortSignal.timeout(20_000));
  if (!choices.some((choice) => choice.id === model)) throw new Error('SUBSCRIPTION_MODEL_UNAVAILABLE');
  const configuration = SubscriptionWorkerConfigurationSchema.parse({ version: 1, connections: [{ connection: current.connection,
    bindings: [{ scope: selection.scope, agentIds: agents, purposes, models: [model] }] }] });
  const declaration = JSON.stringify(configuration);
  if ([declaration, input.directory].some((value) => /['\r\n\0]/.test(value))) throw new Error('SUBSCRIPTION_ENVIRONMENT_ENCODING_REFUSED');
  const environment = `COFORM_SUBSCRIPTION_CONFIG='${declaration}'\nCOFORM_SUBSCRIPTION_DATA_DIR='${input.directory}'\n`;
  const files: Record<string, string> = {
    'configuration.json': `${JSON.stringify(configuration, null, 2)}\n`, 'runner.env': environment, 'engineering.env': environment,
    'compose.subscription.json': `${JSON.stringify({ services: { runner: { env_file: [join(input.output, 'runner.env')], volumes: [{ type: 'bind', source: input.directory, target: input.directory, read_only: false, bind: { create_host_path: false } }] } } }, null, 2)}\n`,
  };
  const parent = await lstat(dirname(input.output));
  if (await realpath(dirname(input.output)) !== dirname(input.output) || parent.uid !== process.getuid?.() || (parent.mode & 0o777) !== 0o700) throw new Error('SUBSCRIPTION_PREPARATION_PRIVATE_PARENT_REQUIRED');
  await authorize(); await mkdir(input.output, { mode: 0o700 });
  try {
    for (const [name, bytes] of Object.entries(files)) {
      const handle = await open(join(input.output, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    }
    await authorize();
    const manifest = { version: 1, connection: current.connection, scope: selection.scope, model, purposes, agentIds: agents,
      files: Object.entries(files).map(([name, bytes]) => ({ name, sha256: sha(bytes) })), engineeringRegistration: 'separate-required' };
    const handle = await open(join(input.output, 'PREPARED.json'), 'wx', 0o600);
    try { await handle.writeFile(`${JSON.stringify(manifest, null, 2)}\n`); await handle.sync(); } finally { await handle.close(); }
    const directory = await open(input.output, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await directory.sync(); } finally { await directory.close(); }
    return manifest;
  } catch (error) { await rm(input.output, { recursive: true, force: true }); throw error; }
}

export async function readPreparedSubscription(directory: string) {
  const manifest = z.strictObject({ version: z.literal(1), connection: z.unknown(), scope: ScopeSchema, model: SubscriptionModelSchema,
    purposes: z.array(SubscriptionPurposeSchema), agentIds: z.array(IdSchema), files: z.array(z.strictObject({ name: z.enum(['configuration.json', 'runner.env', 'engineering.env', 'compose.subscription.json']), sha256: z.string().regex(/^[a-f0-9]{64}$/) })).length(4), engineeringRegistration: z.literal('separate-required') })
    .parse(JSON.parse(await readOperatorFile(join(directory, 'PREPARED.json'), true)));
  if (new Set(manifest.files.map((file) => file.name)).size !== 4) throw new Error('SUBSCRIPTION_PREPARATION_INVALID');
  for (const file of manifest.files) if (sha(await readOperatorFile(join(directory, file.name), true)) !== file.sha256) throw new Error('SUBSCRIPTION_PREPARATION_CHANGED');
  return SubscriptionWorkerConfigurationSchema.parse(JSON.parse(await readOperatorFile(join(directory, 'configuration.json'), true)));
}
