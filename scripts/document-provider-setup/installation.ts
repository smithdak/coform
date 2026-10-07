import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { readPrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { RecoveryConfigurationSchema } from '../recovery/archive.js';
import { ComposeContainerSchema, containerEnvironment } from '../recovery/inventory-compose.js';
import { RecoveryInspectionManifestSchema, validateRecoveryInspection } from '../recovery/inventory.js';
import type { InventoryDependencies } from '../recovery/inventory-profile.js';
import { digest, InstallationSchema, type DocumentProviderSetupRequest } from './schema.js';

/** First registration on the original Compose profile only. All existing
 * engineering/delivery/source authority stays in its inspected environment. */
export async function inspectDocumentInstallation(request: DocumentProviderSetupRequest, dependencies?: InventoryDependencies) {
  const configuration = RecoveryConfigurationSchema.parse(JSON.parse(await readPrivate(request.recoveryInventoryFile, 1_000_000)));
  if (!configuration.inspection || !configuration.lifecycle) throw new Error('Current generated private-team recovery inventory is required');
  await validateRecoveryInspection(configuration, { deadline: Date.now() + 20_000 }, dependencies ? { dependencies } : {});
  await createInstallationGuard(configuration.lifecycle.binding).assertActive();
  const directory = dirname(configuration.inspection.manifestFile);
  const manifest = RecoveryInspectionManifestSchema.parse(JSON.parse(await readPrivate(configuration.inspection.manifestFile, 1_000_000)));
  const revision = (await promisify(execFile)('git', ['rev-parse', '--verify', 'HEAD'], { cwd: process.cwd(), timeout: 5000, maxBuffer: 1024, env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })).stdout.trim();
  if (manifest.selection.sourceCheckoutDirectory !== process.cwd() || manifest.selection.sourceRevision !== revision) throw new Error('Use the exact source checkout and commit selected by inventory');
  const containers = await Promise.all(['api', 'runner', 'realtime', 'workflow'].map(async service => ComposeContainerSchema.parse(JSON.parse(await readPrivate(join(directory, `container-${service}.json`), 1_000_000)))));
  const api = containers[0]!, runner = containers[1]!, environment = containerEnvironment(api);
  if (environment['WEB_ORIGIN'] !== request.apiOrigin || environment['COFORM_INSTALLATION_PROFILE'] !== 'private-team' || environment['COFORM_INSTALLATION_BINDING'] !== configuration.lifecycle.bindingFile || environment['COFORM_INSTALLATION_CONTROL_DIRECTORY'] !== configuration.lifecycle.binding.controlDirectory) throw new Error('Product origin and active lifecycle must match the installed API');
  for (const container of containers) {
    const values = containerEnvironment(container);
    if (['OPENAI_API_KEY', 'OPENAI_MODEL', 'COFORM_DOCUMENT_PROVIDER_CONFIG', 'COFORM_DOCUMENT_OPENAI_API_KEY'].some(key => values[key])) throw new Error('First registration cannot replace any existing document provider configuration or credential');
  }
  return {
    proof: InstallationSchema.parse({ configurationDigest: digest(configuration), inspectionDigest: digest(manifest), apiContainerId: api.Id, runnerContainerId: runner.Id, binding: configuration.lifecycle.binding, bindingFile: configuration.lifecycle.bindingFile, observation: dependencies ? 'injected-containers' : 'actual-containers' }),
    protectedPaths: [...configuration.roots.map(row => row.path), configuration.lifecycle.binding.controlDirectory, process.cwd()],
  };
}
