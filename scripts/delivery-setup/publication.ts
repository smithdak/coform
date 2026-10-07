import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DeliveryConfigurationSchema, browserProfileDigest, browserRequirementVersions, issueTrackerProfile } from '../../packages/delivery/src/index.js';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { privateDirectory, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import type { InventoryDependencies } from '../recovery/inventory-profile.js';
import type { ProductTransport } from '../provider-setup/plan.js';
import { buildImage, digest, type DeliverySetupPlan } from './schema.js';
import { readDeliveryPlan, recheckDeliveryPlan, separatePaths } from './plan.js';

/** Independent technical profile only: this creates no condition decisions,
 * human reviews, jobs, grants, repository changes or active staging release. */
export function assembleDeliveryConfiguration(plan: Pick<DeliverySetupPlan, 'request' | 'installation' | 'operationId'>) {
  const { request, installation } = plan;
  // Operator input cannot impersonate a human actor in technical evidence. This
  // distinct service identity belongs to the fresh random setup operation.
  const profile = issueTrackerProfile(`service-delivery-verifier-${plan.operationId}`);
  const policy = { revision: 1, requirementVersions: browserRequirementVersions(profile), planRevision: 1, policyVersion: 'protected-issue-tracker-staging@1', verificationProfileDigest: browserProfileDigest(profile) };
  const configuration = DeliveryConfigurationSchema.parse({ repositories: [{ id: installation.repository.id, name: installation.repository.name, scope: request.scope, revision: installation.repository.revision, baseCommit: installation.repository.baseCommit }], environments: [{ id: request.environment.id, name: request.environment.name, scope: request.scope, ...policy, verifierActorId: profile.verifierActorId, browserProfile: profile }], previewOrigin: request.previewOrigin });
  const repository = installation.workerRepository;
  const worker = DeliveryWorkerConfigSchema.parse({ version: 1, workerId: request.worker.id, dataRoot: request.worker.dataRoot, engineeringJournalRoot: installation.engineeringJournalRoot, buildImage, buildTimeoutMs: 30_000, repositories: [{ id: repository.id, scope: repository.scope, rootPath: repository.rootPath, ref: repository.ref, revision: repository.revision, effectLockPath: repository.effectLockPath }], environments: [{ id: request.environment.id, scope: request.scope, rootPath: request.environment.rootPath, ...policy, profile }], preview: { host: '127.0.0.2', port: request.worker.previewPort } });
  return { configuration, worker };
}
export async function publishDeliverySetup(input: { directory: string; outputDirectory: string; acceptedPlanDigest: string; cookie: string; transport?: ProductTransport; inventoryDependencies?: InventoryDependencies }) {
  const plan = await readDeliveryPlan(input.directory);
  if (input.acceptedPlanDigest !== plan.digest) throw new Error('Exact reviewed plan digest is required');
  const installed = await recheckDeliveryPlan(plan, input.cookie, input.transport, input.inventoryDependencies);
  separatePaths([input.outputDirectory, input.directory, plan.request.worker.dataRoot, plan.request.environment.rootPath], installed.protectedPaths);
  const { configuration, worker } = assembleDeliveryConfiguration(plan), token = randomBytes(32).toString('hex');
  const apiEnvironment = { COFORM_DELIVERY_SERVICE_TOKEN: token, COFORM_DELIVERY_BINDINGS: JSON.stringify(configuration) };
  const workerEnvironment = { NODE_ENV: 'production', COFORM_API_URL: plan.installation.hostApiUrl, COFORM_DELIVERY_SERVICE_TOKEN: token, COFORM_DELIVERY_CONFIG: join(input.outputDirectory, 'worker.json'), COFORM_INSTALLATION_PROFILE: 'private-team', COFORM_INSTALLATION_BINDING: plan.installation.bindingFile, COFORM_INSTALLATION_CONTROL_DIRECTORY: plan.installation.binding.controlDirectory };
  // These files are used by both Compose dotenv and a minimal host shell. Keep
  // one shared literal representation; never fall back to expanding quotes.
  const environmentFile = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => {
    if (/['\r\n\0]/.test(value)) throw new Error('Environment values require a literal single-quoted representation');
    return `${key}='${value}'\n`;
  }).join('');
  const apiText = environmentFile(apiEnvironment), workerText = environmentFile(workerEnvironment);
  const body = { version: 1, planDigest: plan.digest, observation: plan.installation.observation, installed: false, businessAcceptance: 'none', providerCalls: 0, configurationDigest: digest(configuration), workerDigest: digest(worker), apiEnvironmentDigest: digest(apiEnvironment), workerEnvironmentDigest: digest(workerEnvironment), engineeringConfigurationPreservedBy: 'additive-api-only-delivery-environment', technicalRequirements: configuration.environments[0]!.requirementVersions };
  const publication = { ...body, digest: digest(body) };
  const json = { 'plan.json': plan, 'api.json': configuration, 'worker.json': worker, 'publication.json': publication, 'delivery.compose.json': { services: { api: { env_file: [join(input.outputDirectory, 'api.env')] } } } };
  await privateDirectory(dirname(input.outputDirectory), false); await mkdir(input.outputDirectory, { mode: 0o700 });
  for (const [name, value] of Object.entries(json)) await writePrivate(join(input.outputDirectory, name), JSON.stringify(value, null, 2) + '\n');
  await writePrivate(join(input.outputDirectory, 'api.env'), apiText);
  await writePrivate(join(input.outputDirectory, 'worker.env'), workerText);
  return publication;
}
