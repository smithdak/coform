import { DispatcherBindingsSchema, type DispatcherBinding } from '@coform/contracts';

export const DOCUMENT_TASK_QUEUE = 'coform-delivery-v1';

/** Select one explicit operator binding before opening any service connection. */
export function configuredDispatcher(environment: Record<string, string | undefined>): DispatcherBinding {
  const encoded = environment['COFORM_DISPATCHER_BINDINGS'];
  const consumerId = environment['COFORM_DISPATCHER_CONSUMER_ID'];
  const namespace = environment['TEMPORAL_NAMESPACE'];
  if (!encoded) throw new Error('COFORM_DISPATCHER_BINDINGS is required. Run pnpm setup:local to configure the dispatcher.');
  if (!consumerId) throw new Error('COFORM_DISPATCHER_CONSUMER_ID must select an explicitly configured dispatcher.');
  if (!namespace) throw new Error('TEMPORAL_NAMESPACE must be explicitly configured for the dispatcher.');
  let decoded: unknown;
  try { decoded = JSON.parse(encoded); }
  catch { throw new Error('COFORM_DISPATCHER_BINDINGS must contain a valid JSON array of dispatcher bindings.'); }
  const parsed = DispatcherBindingsSchema.safeParse(decoded);
  if (!parsed.success) throw new Error('COFORM_DISPATCHER_BINDINGS must contain at most 32 valid bindings with unique consumer IDs.');
  const binding = parsed.data.find((candidate) => candidate.consumerId === consumerId);
  if (!binding) throw new Error('COFORM_DISPATCHER_CONSUMER_ID does not select a configured dispatcher.');
  if (binding.namespace !== namespace || binding.taskQueue !== DOCUMENT_TASK_QUEUE) throw new Error('Selected dispatcher binding must match the actual Temporal namespace and document task queue.');
  return binding;
}
