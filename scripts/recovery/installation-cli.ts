import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { activateGeneration, initializeInstallation, writeInstallationBinding } from '../../packages/installation/src/index.js';

// Initial installation only. Restoring an archive requires the separate recovery
// activation receipt and must never use bootstrap to bypass the retired lineage.
async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    'control-directory': { type: 'string' }, 'timeout-ms': { type: 'string' },
    'poll-ms': { type: 'string' }, 'shutdown-timeout-ms': { type: 'string' },
    'new-installation': { type: 'boolean' },
  } });
  if (positionals.length !== 1 || positionals[0] !== 'bootstrap' || !values['control-directory'] || !values['new-installation']) throw new Error('Use bootstrap --new-installation --control-directory ABSOLUTE_PATH --timeout-ms 10000 --poll-ms 250 --shutdown-timeout-ms 5000');
  const timeoutMs = Number(values['timeout-ms']);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60_000) throw new Error('Set an overall timeout between 1000 and 60000 milliseconds');
  const abort = new AbortController();
  const cancel = () => abort.abort(new Error('Installation bootstrap cancelled'));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, cancel);
  // Filesystem operations do not all support AbortSignal. The process deadline
  // bounds even a stalled syscall; immutable publication makes interruption safe.
  const deadline = setTimeout(() => { console.error('Installation bootstrap exceeded its overall deadline; inspect its private control directory before retrying.'); process.exit(1); }, timeoutMs);
  try {
    abort.signal.throwIfAborted();
    const binding = await initializeInstallation({ controlDirectory: values['control-directory'], installationId: randomUUID(), generationId: randomUUID(), pollMs: Number(values['poll-ms']), shutdownTimeoutMs: Number(values['shutdown-timeout-ms']) });
    abort.signal.throwIfAborted();
    const bindingFile = join(binding.controlDirectory, 'binding.json');
    await writeInstallationBinding(bindingFile, binding);
    abort.signal.throwIfAborted();
    await activateGeneration(binding, { version: 1, operationId: binding.generationId, evidenceDigest: createHash('sha256').update(JSON.stringify(binding)).digest('hex') });
    abort.signal.throwIfAborted();
    console.log(JSON.stringify({ bindingFile, installationId: binding.installationId, generationId: binding.generationId, profile: 'private-team', purpose: 'fresh-installation-only' }));
  } finally {
    clearTimeout(deadline);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, cancel);
  }
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Installation bootstrap failed'); process.exitCode = 1; });
