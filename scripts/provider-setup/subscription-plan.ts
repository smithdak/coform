import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { EngineeringConfigurationSchema, EngineeringSubscriptionProviderSchema, MembershipSchema, RuntimeRegistrationSchema, SubscriptionConnectionObservationSchema } from '../../packages/contracts/src/index.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { createSubscriptionAuth, type SubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { providerEngineeringCapabilities } from '../../packages/runtime-engineering/src/provider.js';
import { privateDirectory, readPrivate, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { readOperatorFile, readPreparedSubscription } from '../subscription-setup/prepare.js';
import { inspectProviderInstallation, ProviderInstallationProofSchema } from './installation.js';
import { currentAuthority, digest, ProviderSetupRequestSchema, providerSetupSourceFingerprint, repositoryProof, sha, type ProductTransport } from './plan.js';
import type { InventoryDependencies } from '../recovery/inventory-profile.js';

const path = z.string().refine(value => resolve(value) === value, 'Use an absolute canonical path');
export const SubscriptionEngineeringRequestSchema = ProviderSetupRequestSchema.omit({ provider: true, conformanceAllowance: true }).extend({
  provider: EngineeringSubscriptionProviderSchema.refine(value => value.maxSteps >= 3, 'This probe requires at least three steps'),
  preparedSubscriptionDirectory: path,
  conformanceAllowance: z.strictObject({ attempts: z.literal(1), deadlineSeconds: z.number().int().min(30).max(120), acknowledgement: z.literal('consume-selected-chatgpt-plan-allowance') }),
});
export type SubscriptionEngineeringRequest = z.infer<typeof SubscriptionEngineeringRequestSchema>;
const preparedSchema = z.strictObject({ configurationDigest: sha, manifestDigest: sha, credentialDirectory: path });
const planBody = z.strictObject({ version: z.literal(1), kind: z.literal('subscription-engineering'), operationId: z.uuid(), createdAt: z.iso.datetime(), expiresAt: z.iso.datetime(),
  request: SubscriptionEngineeringRequestSchema, authority: z.strictObject({ owner: MembershipSchema, agent: MembershipSchema }), installation: ProviderInstallationProofSchema,
  prepared: preparedSchema, authObservation: z.enum(['actual-local', 'injected-local']), sourceFingerprint: sha, repositoryIdentityDigest: sha, repositoryManifestDigest: sha });
export const SubscriptionEngineeringPlanSchema = planBody.extend({ digest: sha }).refine(value => { const { digest: expected, ...body } = value; return digest(body) === expected; }, 'Subscription plan digest mismatch');
export type SubscriptionEngineeringPlan = z.infer<typeof SubscriptionEngineeringPlanSchema>;
export type SubscriptionSetupDependencies = { transport?: ProductTransport; inventoryDependencies?: InventoryDependencies; auth?: Pick<SubscriptionAuth, 'observe' | 'accessToken'> };

export async function subscriptionSetupSourceFingerprint() {
  const paths: string[] = [];
  async function walk(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path); else if (entry.isFile()) paths.push(path); else throw new Error('Subscription proof sources must be ordinary files');
    }
  }
  for (const directory of ['packages/runtime-subscription/src', 'packages/subscription-auth/src', 'packages/subscription-auth/test', 'packages/subscription-worker/src', 'scripts/subscription-setup', 'apps/api/src']) await walk(directory);
  for (const owner of ['packages/runtime-subscription', 'packages/subscription-auth', 'packages/subscription-worker']) for (const file of ['package.json', 'tsconfig.json']) paths.push(join(owner, file));
  paths.push('scripts/delivery-setup/fixture.ts');
  const hash = createHash('sha256').update(await providerSetupSourceFingerprint());
  for (const path of paths.sort()) hash.update(path).update('\0').update(await readFile(path)).update('\0');
  return hash.digest('hex');
}
export async function subscriptionPreparation(request: SubscriptionEngineeringRequest) {
  const directory = request.preparedSubscriptionDirectory;
  const configuration = await readPreparedSubscription(directory);
  const environment = parseEnv(await readOperatorFile(join(directory, 'engineering.env'), true));
  const credentialDirectory = path.parse(environment['COFORM_SUBSCRIPTION_DATA_DIR']);
  if (digest(JSON.parse(environment['COFORM_SUBSCRIPTION_CONFIG'] ?? 'null')) !== digest(configuration) || request.provider.connection.ownerId !== request.ownerId) throw new Error('Prepared subscription declaration differs from the selected owner');
  const connection = configuration.connections.find(value => digest(value.connection) === digest(request.provider.connection));
  if (!connection?.bindings.some(value => digest(value.scope) === digest(request.scope) && value.agentIds.includes(request.agentId) && value.purposes.includes('engineering') && value.models.includes(request.provider.model))) throw new Error('Prepared subscription scope, agent, engineering purpose or model is not authorized');
  return preparedSchema.parse({ configurationDigest: digest(configuration), manifestDigest: digest(await readOperatorFile(join(directory, 'PREPARED.json'), true)), credentialDirectory });
}
export function subscriptionAuth(plan: Pick<SubscriptionEngineeringPlan, 'prepared'>, dependencies: SubscriptionSetupDependencies = {}) {
  return dependencies.auth ?? createSubscriptionAuth({ directory: plan.prepared.credentialDirectory });
}
export async function assertSubscriptionConnection(plan: Pick<SubscriptionEngineeringPlan, 'request' | 'prepared'>, dependencies: SubscriptionSetupDependencies = {}) {
  const expected = plan.request.provider.connection;
  const observation = SubscriptionConnectionObservationSchema.parse(await subscriptionAuth(plan, dependencies).observe({ ownerId: expected.ownerId, connectionId: expected.id }));
  if (observation.status !== 'ready' || !observation.planUsageEnabled || digest(observation.connection) !== digest(expected)) throw new Error('Subscription connection authority changed or became unavailable');
}
export function subscriptionRegistration(request: SubscriptionEngineeringRequest, conformanceId: string, enabled = false) {
  const repository = { id: request.repository.id, name: request.repository.name, scope: request.scope, revision: 1, baseCommit: request.repository.baseCommit, pathPolicy: request.repository.pathPolicy };
  const runtime = RuntimeRegistrationSchema.parse({ id: request.runtimeId, scope: request.scope, revision: 1, adapterId: 'openai-chatgpt-plan-brokered-files', adapterVersion: 'openai-chatgpt-plan-brokered-files@1', mode: 'provider', enabled, capabilities: providerEngineeringCapabilities, conformanceId, profileVersion: 'brokered-files@1', provider: request.provider });
  const worker = EngineeringWorkerConfigSchema.parse({ version: 1, ...request.worker, repositories: [{ id: repository.id, scope: request.scope, revision: 1, rootPath: request.repository.rootPath, ref: request.repository.ref, baseCommit: repository.baseCommit, effectLockPath: request.repository.effectLockPath }], fixtures: [], providers: [{ runtimeId: runtime.id, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion, repositoryId: repository.id, provider: request.provider }] });
  return { repository, runtime, worker };
}
export async function prepareSubscriptionEngineering(input: { request: unknown; directory: string; cookie: string } & SubscriptionSetupDependencies) {
  const request = SubscriptionEngineeringRequestSchema.parse(input.request);
  const installation = await inspectProviderInstallation({ ...request, installationId: request.worker.installationId }, input.inventoryDependencies);
  const authority = await currentAuthority(request, input.cookie, input.transport), prepared = await subscriptionPreparation(request), proof = await repositoryProof(request);
  await assertSubscriptionConnection({ request, prepared }, input);
  const body = planBody.parse({ version: 1, kind: 'subscription-engineering', operationId: randomUUID(), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), request, authority, installation, prepared, authObservation: input.auth ? 'injected-local' : 'actual-local', sourceFingerprint: await subscriptionSetupSourceFingerprint(), ...proof });
  const plan = SubscriptionEngineeringPlanSchema.parse({ ...body, digest: digest(body) });
  const pending = subscriptionRegistration(request, `conformance-${plan.operationId}`);
  await privateDirectory(dirname(input.directory), false); await mkdir(input.directory, { mode: 0o700 }); await privateDirectory(input.directory, false);
  await writePrivate(join(input.directory, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  await writePrivate(join(input.directory, 'pending-api.json'), JSON.stringify(EngineeringConfigurationSchema.parse({ repositories: [pending.repository], runtimes: [pending.runtime], conformance: [] }), null, 2) + '\n');
  await writePrivate(join(input.directory, 'pending-worker.json'), JSON.stringify(pending.worker, null, 2) + '\n');
  return plan;
}
export async function readSubscriptionPlan(directory: string) {
  await privateDirectory(directory, false);
  const plan = SubscriptionEngineeringPlanSchema.parse(JSON.parse(await readPrivate(join(directory, 'plan.json'), 100_000)));
  if (Date.parse(plan.expiresAt) <= Date.now() || plan.sourceFingerprint !== await subscriptionSetupSourceFingerprint()) throw new Error('Subscription plan expired or source changed');
  return plan;
}
export async function recheckSubscriptionPlan(plan: SubscriptionEngineeringPlan, cookie: string, dependencies: SubscriptionSetupDependencies = {}) {
  if (digest(await inspectProviderInstallation({ ...plan.request, installationId: plan.request.worker.installationId }, dependencies.inventoryDependencies)) !== digest(plan.installation)) throw new Error('Effective installation authority changed');
  if (digest(await currentAuthority(plan.request, cookie, dependencies.transport)) !== digest(plan.authority)) throw new Error('Current owner or agent authority changed');
  if (digest(await subscriptionPreparation(plan.request)) !== digest(plan.prepared)) throw new Error('Prepared subscription declaration changed');
  const proof = await repositoryProof(plan.request);
  if (proof.repositoryIdentityDigest !== plan.repositoryIdentityDigest || proof.repositoryManifestDigest !== plan.repositoryManifestDigest) throw new Error('Repository identity or exact source changed');
  await assertSubscriptionConnection(plan, dependencies);
}
