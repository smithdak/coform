import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { EngineeringConfigurationSchema } from '../../packages/contracts/src/index.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { readPrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { RecoveryConfigurationSchema } from '../recovery/archive.js';
import { ComposeContainerSchema, containerEnvironment, loopbackContainerPort } from '../recovery/inventory-compose.js';
import { parseInventoryEnvironment } from '../recovery/inventory-common.js';
import { RecoveryInspectionManifestSchema, validateRecoveryInspection } from '../recovery/inventory.js';
import type { InventoryDependencies } from '../recovery/inventory-profile.js';
import { digest, InstallationSchema, type DeliverySetupRequest } from './schema.js';

/** Reads effective secrets only in memory. Plans retain authority digests and
 * selected public configuration, never environment snapshots or service keys. */
export async function inspectDeliveryInstallation(request: DeliverySetupRequest, dependencies?: InventoryDependencies) {
  const configuration = RecoveryConfigurationSchema.parse(JSON.parse(await readPrivate(request.recoveryInventoryFile, 1_000_000)));
  if (!configuration.inspection || !configuration.lifecycle) throw new Error('A generated current private-team inventory with lifecycle binding is required');
  await validateRecoveryInspection(configuration, { deadline: Date.now() + 20_000 }, dependencies ? { dependencies } : {});
  await createInstallationGuard(configuration.lifecycle.binding).assertActive();
  const directory = dirname(configuration.inspection.manifestFile);
  // First registration currently targets the original Compose profile. Restored
  // installations have a distinct reviewed inventory/launch procedure.
  const manifest = RecoveryInspectionManifestSchema.parse(JSON.parse(await readPrivate(configuration.inspection.manifestFile, 1_000_000)));
  const revision = (await promisify(execFile)('git', ['rev-parse', '--verify', 'HEAD'], { cwd: process.cwd(), timeout: 5000, maxBuffer: 1024, env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout.trim();
  if (manifest.selection.sourceCheckoutDirectory !== process.cwd() || manifest.selection.sourceRevision !== revision) throw new Error('Use the exact source checkout and commit selected by the current inventory');
  const api = ComposeContainerSchema.parse(JSON.parse(await readPrivate(join(directory, 'container-api.json'), 1_000_000))), environment = containerEnvironment(api);
  if (environment['WEB_ORIGIN'] !== request.apiOrigin || environment['COFORM_INSTALLATION_PROFILE'] !== 'private-team' || environment['COFORM_INSTALLATION_BINDING'] !== configuration.lifecycle.bindingFile || environment['COFORM_INSTALLATION_CONTROL_DIRECTORY'] !== configuration.lifecycle.binding.controlDirectory) throw new Error('Product origin and lifecycle do not match the current installed API');
  if (environment['COFORM_DELIVERY_BINDINGS'] || environment['COFORM_DELIVERY_SERVICE_TOKEN'] || configuration.configuration.delivery.length || manifest.hosts.some(host => host.selection.service === 'delivery')) throw new Error('First registration cannot replace existing delivery authority');
  if (!environment['COFORM_ENGINEERING_CONFIG'] || !environment['COFORM_ENGINEERING_SERVICE_TOKEN'] || configuration.configuration.engineering.length !== 1 || manifest.hosts.filter(host => host.selection.service === 'engineering').length !== 1) throw new Error('One inspected, installed engineering worker is required before delivery registration');
  const engineering = EngineeringConfigurationSchema.parse(JSON.parse(environment['COFORM_ENGINEERING_CONFIG']));
  const worker = EngineeringWorkerConfigSchema.parse(JSON.parse(await readPrivate(configuration.configuration.engineering[0]!, 1_000_000)));
  const workerEnvironment = parseInventoryEnvironment(await readPrivate(join(directory, 'engineering.env'), 1_000_000));
  const hostApiUrl = `http://127.0.0.1:${loopbackContainerPort(api, Number(environment['API_PORT'] ?? '3001'))}`;
  if (workerEnvironment['COFORM_ENGINEERING_SERVICE_TOKEN'] !== environment['COFORM_ENGINEERING_SERVICE_TOKEN'] || workerEnvironment['COFORM_API_URL'] !== hostApiUrl || workerEnvironment['COFORM_ENGINEERING_CONFIG'] !== configuration.configuration.engineering[0] || worker.installationId !== configuration.lifecycle.binding.installationId) throw new Error('Observed engineering worker authority differs from the installed API');
  const repository = engineering.repositories.find(row => row.id === request.repositoryId && digest(row.scope) === digest(request.scope));
  const runtime = engineering.runtimes.find(row => row.id === request.runtimeId && digest(row.scope) === digest(request.scope));
  const workerRepository = worker.repositories.find(row => row.id === request.repositoryId && digest(row.scope) === digest(request.scope));
  if (!repository || !runtime?.enabled || !workerRepository || workerRepository.revision !== repository.revision || workerRepository.baseCommit !== repository.baseCommit || !['provider', 'fixture'].includes(runtime.mode)) throw new Error('Select one current enabled engineering runtime and its exact registered repository');
  const adapter = runtime.mode === 'provider' ? worker.providers?.find(row => row.runtimeId === runtime.id && row.repositoryId === repository.id && digest(row.provider) === digest(runtime.provider)) : worker.fixtures.find(row => row.runtimeId === runtime.id && row.repositoryId === repository.id);
  if (!adapter || adapter.runtimeRevision !== runtime.revision || adapter.adapterVersion !== runtime.adapterVersion) throw new Error('Engineering worker does not implement the selected runtime registration');
  return { proof: InstallationSchema.parse({ configurationDigest: digest(configuration), inspectionDigest: digest(manifest), apiContainerId: api.Id, engineeringWorkerDigest: digest(worker), binding: configuration.lifecycle.binding, bindingFile: configuration.lifecycle.bindingFile, hostApiUrl, observation: dependencies ? 'injected-containers' : 'actual-containers', repository, runtime, workerRepository, engineeringJournalRoot: worker.candidateJournalRoot }),
    protectedPaths: [...configuration.roots.map(row => row.path), configuration.lifecycle.binding.controlDirectory, process.cwd()],
  };
}
