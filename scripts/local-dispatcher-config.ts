import { randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';
import { DispatcherBindingSchema, DispatcherBindingsSchema } from '../packages/contracts/src/index.js';

/** Add a local identity once. Existing configured identities and credentials are preserved byte for byte. */
export function withLocalDispatcher(source: string): { configuration: string; added: boolean } {
  const env = parseEnv(source);
  const configured = env['COFORM_DISPATCHER_BINDINGS'];
  const selected = env['COFORM_DISPATCHER_CONSUMER_ID'];
  if (configured !== undefined || selected !== undefined) {
    if (!configured || !selected) throw new Error('Dispatcher configuration is incomplete; preserve its existing identity and supply both dispatcher settings.');
    let bindings;
    try { bindings = DispatcherBindingsSchema.parse(JSON.parse(configured)); }
    catch { throw new Error('Existing COFORM_DISPATCHER_BINDINGS is invalid; local setup will not replace it.'); }
    const binding = bindings.find((entry) => entry.consumerId === selected);
    if (!binding || binding.namespace !== env['TEMPORAL_NAMESPACE']) throw new Error('Existing dispatcher selection must match its configured Temporal namespace.');
    return { configuration: source, added: false };
  }
  // Local setup asserts this identity for the retained local Temporal volume. An
  // external target requires explicit operator configuration, never a guessed ID.
  if (env['TEMPORAL_ADDRESS'] && !/^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(env['TEMPORAL_ADDRESS'])) {
    throw new Error('Configure dispatcher identities explicitly for a non-local Temporal target; see docs/local-dispatcher.md.');
  }
  const namespace = env['TEMPORAL_NAMESPACE'] ?? 'default';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/.test(namespace)) throw new Error('Local setup requires a simple Temporal namespace; explicit dispatcher configuration is required for other names.');
  const binding = DispatcherBindingSchema.parse({
    schemaVersion: 1, consumerId: 'document-ready-local',
    installationId: `local:${randomUUID()}`, logicalTemporalTargetId: `local-temporal:${randomUUID()}`,
    namespace, taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable',
    workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1',
  });
  const additions = [
    ...(env['TEMPORAL_ADDRESS'] === undefined ? ['TEMPORAL_ADDRESS=127.0.0.1:7233'] : []),
    ...(env['TEMPORAL_NAMESPACE'] === undefined ? [`TEMPORAL_NAMESPACE=${namespace}`] : []),
    '# Retain these identities with the PostgreSQL and Temporal volumes; never regenerate them on restart.',
    `COFORM_DISPATCHER_BINDINGS='${JSON.stringify([binding])}'`,
    `COFORM_DISPATCHER_CONSUMER_ID=${binding.consumerId}`,
  ];
  return { configuration: `${source}${source.endsWith('\n') || !source ? '' : '\n'}${additions.join('\n')}\n`, added: true };
}
