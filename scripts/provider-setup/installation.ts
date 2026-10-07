import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { createInstallationGuard, InstallationBindingSchema } from '../../packages/installation/src/index.js';
import { readPrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { RecoveryConfigurationSchema } from '../recovery/archive.js';
import { ComposeContainerSchema, containerEnvironment, loopbackContainerPort } from '../recovery/inventory-compose.js';
import { inventoryObjectDigest } from '../recovery/inventory-common.js';
import type { InventoryDependencies } from '../recovery/inventory-profile.js';
import { RecoveryInspectionManifestSchema, validateRecoveryInspection } from '../recovery/inventory.js';

export const ProviderInstallationProofSchema = z.strictObject({ configurationDigest: z.string(), inspectionDigest: z.string(), binding: InstallationBindingSchema, bindingFile: z.string(), apiContainerId: z.string(), hostApiUrl: z.url(), observation: z.enum(['actual-containers', 'injected-containers']) });
export type ProviderInstallationProof = z.infer<typeof ProviderInstallationProofSchema>;
/** Fresh observed recovery inventory binds the actual installed API, including
 * its complete environment, identity and lifecycle. No environment is emitted. */
export async function inspectProviderInstallation(input: { recoveryInventoryFile: string; apiOrigin: string; installationId: string }, dependencies?: InventoryDependencies) {
  const configuration = RecoveryConfigurationSchema.parse(JSON.parse(await readPrivate(input.recoveryInventoryFile, 1_000_000)));
  if (!configuration.inspection || !configuration.lifecycle) throw new Error('A generated effective private-team recovery inventory is required');
  await validateRecoveryInspection(configuration, { deadline: Date.now() + 20_000 }, dependencies ? { dependencies } : {});
  await createInstallationGuard(configuration.lifecycle.binding).assertActive();
  const directory = dirname(configuration.inspection.manifestFile);
  const manifest = RecoveryInspectionManifestSchema.parse(JSON.parse(await readPrivate(configuration.inspection.manifestFile, 1_000_000)));
  const revision = (await promisify(execFile)('git', ['rev-parse', '--verify', 'HEAD'], { cwd: process.cwd(), timeout: 5000, maxBuffer: 1024, env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout.trim();
  if (manifest.selection.sourceCheckoutDirectory !== process.cwd() || manifest.selection.sourceRevision !== revision) throw new Error('Run setup from the exact source release attested by the current inventory');
  const api = ComposeContainerSchema.parse(JSON.parse(await readPrivate(join(directory, 'container-api.json'), 1_000_000))), environment = containerEnvironment(api);
  if (environment['WEB_ORIGIN'] !== input.apiOrigin || environment['COFORM_INSTALLATION_PROFILE'] !== 'private-team' || environment['COFORM_INSTALLATION_BINDING'] !== configuration.lifecycle.bindingFile || environment['COFORM_INSTALLATION_CONTROL_DIRECTORY'] !== configuration.lifecycle.binding.controlDirectory || input.installationId !== configuration.lifecycle.binding.installationId) throw new Error('Selected product origin and worker must match the inspected private-team lifecycle');
  if (environment['COFORM_ENGINEERING_CONFIG'] || environment['COFORM_ENGINEERING_SERVICE_TOKEN'] || configuration.configuration.engineering.length) throw new Error('Provider setup supports first engineering registration only; preserve existing configured runtimes');
  return ProviderInstallationProofSchema.parse({ configurationDigest: inventoryObjectDigest(configuration), inspectionDigest: inventoryObjectDigest(manifest), binding: configuration.lifecycle.binding, bindingFile: configuration.lifecycle.bindingFile, apiContainerId: api.Id, hostApiUrl: `http://127.0.0.1:${loopbackContainerPort(api, Number(environment['API_PORT'] ?? '3001'))}`, observation: dependencies ? 'injected-containers' : 'actual-containers' });
}
