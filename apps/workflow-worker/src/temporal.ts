// Wraps an already configured SDK client/connection; opens no connection itself.
import { WorkflowExecutionAlreadyStartedError, WorkflowIdConflictPolicy, WorkflowIdReusePolicy,
  type Client, type Connection } from '@temporalio/client';
import { DispatcherBindingSchema, type DispatcherBinding } from '@coform/contracts';
import type { DispatcherTemporal } from './coordinator.js';

export function createDispatcherTemporal({ binding: input, client, connection }: {
  binding: DispatcherBinding; client: Client; connection: Connection;
}): DispatcherTemporal {
  const binding = DispatcherBindingSchema.parse(input);
  if (client.options.namespace !== binding.namespace || client.connection !== connection) throw new Error('Temporal client must use the configured namespace and the same deadline-bound connection.');
  return {
    async start(admission, operation) {
      operation.signal.throwIfAborted();
      if (operation.deadline <= Date.now()) throw new DOMException('Dispatcher Temporal deadline elapsed.', 'TimeoutError');
      if (admission.workflowId !== `prepare:${admission.request.workItemId}:${admission.request.expectedRevision}` || admission.reusePolicy !== 'ALLOW_DUPLICATE_FAILED_ONLY' || admission.conflictPolicy !== 'FAIL') throw new Error('Dispatcher workflow identity or reuse policy differs from its configured profile.');
      try {
        await connection.withDeadline(operation.deadline, () => connection.withAbortSignal(operation.signal, () => client.workflow.start(binding.workflowType, {
          taskQueue: binding.taskQueue,
          workflowId: admission.workflowId,
          args: [admission.request],
          workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY,
          workflowIdConflictPolicy: WorkflowIdConflictPolicy.FAIL,
        })));
        return 'started';
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
        return 'already-started';
      }
    },
  };
}
