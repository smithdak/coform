import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { activateGeneration, initializeInstallation, installationFromEnvironment, writeInstallationBinding, type InstallationBinding } from '../packages/installation/src/index.js';

export function defaultInstallationControlDirectory(repositoryRoot: string): string {
  const installation = createHash('sha256').update(resolve(repositoryRoot)).digest('hex').slice(0, 24);
  return join(homedir(), '.local', 'state', 'coform', installation, 'control');
}
function environmentLine(key: string, value: string) {
  if (/[\r\n'\0]/.test(value)) throw new Error('Installation paths cannot contain newline, quote, or NUL characters');
  return `${key}='${value}'\n`;
}

/** Provision only the lifecycle authority; credentials, work and service state stay untouched. */
export async function withInstallationLifecycle(configuration: string, options: { repositoryRoot: string; profile: 'development' | 'private-team'; controlDirectory?: string }): Promise<{ configuration: string; added: boolean; binding: InstallationBinding }> {
  const environment = parseEnv(configuration);
  if (environment['COFORM_INSTALLATION_PROFILE'] && environment['COFORM_INSTALLATION_PROFILE'] !== options.profile) throw new Error('The existing installation profile differs; preserve it or explicitly configure a separate installation');
  const configuredBinding = environment['COFORM_INSTALLATION_BINDING'];
  const controlDirectory = options.controlDirectory ?? environment['COFORM_INSTALLATION_CONTROL_DIRECTORY'] ?? defaultInstallationControlDirectory(options.repositoryRoot);
  if (!isAbsolute(controlDirectory) || resolve(controlDirectory) !== controlDirectory) throw new Error('Installation control directory must be absolute and canonical');
  let binding: InstallationBinding;
  let bindingFile = configuredBinding ?? join(controlDirectory, 'binding.json');
  if (configuredBinding) {
    const guard = await installationFromEnvironment({ COFORM_INSTALLATION_PROFILE: options.profile, COFORM_INSTALLATION_BINDING: configuredBinding });
    binding = guard!.binding;
    if ((options.controlDirectory || environment['COFORM_INSTALLATION_CONTROL_DIRECTORY']) && controlDirectory !== binding.controlDirectory) throw new Error('Existing lifecycle binding and requested control directory differ');
  } else {
    // An interrupted environment publication may already have completed the
    // authority. Reuse that exact active identity; never bootstrap over it.
    try {
      await readFile(bindingFile);
      binding = (await installationFromEnvironment({ COFORM_INSTALLATION_BINDING: bindingFile }))!.binding;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await mkdir(dirname(controlDirectory), { recursive: true, mode: 0o700 });
      binding = await initializeInstallation({ controlDirectory, installationId: randomUUID(), generationId: randomUUID(), pollMs: 250, shutdownTimeoutMs: 5000 });
      await writeInstallationBinding(bindingFile, binding);
      await activateGeneration(binding, { version: 1, operationId: binding.generationId, evidenceDigest: createHash('sha256').update(JSON.stringify(binding)).digest('hex') });
    }
  }
  const additions: string[] = [];
  for (const [key, value] of Object.entries({ COFORM_INSTALLATION_PROFILE: options.profile, COFORM_INSTALLATION_BINDING: bindingFile, COFORM_INSTALLATION_CONTROL_DIRECTORY: binding.controlDirectory })) {
    if (environment[key] === undefined) additions.push(environmentLine(key, value));
  }
  return { configuration: additions.length ? `${configuration.trimEnd()}\n${additions.join('')}` : configuration, added: additions.length > 0, binding };
}

/** Host supervisors receive only lifecycle settings from the shared private environment. */
export async function installationEnvironment(repositoryRoot: string): Promise<NodeJS.ProcessEnv> {
  const environment = parseEnv(await readFile(join(repositoryRoot, '.env'), 'utf8'));
  const binding = environment['COFORM_INSTALLATION_BINDING'];
  if (!binding) throw new Error('Run installation setup before starting an installed supervisor');
  const profile = environment['COFORM_INSTALLATION_PROFILE'] ?? 'private-team';
  const guard = await installationFromEnvironment({ COFORM_INSTALLATION_PROFILE: profile, COFORM_INSTALLATION_BINDING: binding });
  return { COFORM_INSTALLATION_PROFILE: profile, COFORM_INSTALLATION_BINDING: binding, COFORM_INSTALLATION_CONTROL_DIRECTORY: guard!.binding.controlDirectory };
}
