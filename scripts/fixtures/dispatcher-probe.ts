// Child-only probe for verify-dispatcher-ambiguity.ts; requires an IPC parent.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createDispatcherApi } from '../../apps/workflow-worker/src/api.js';
import { createDispatcher } from '../../apps/workflow-worker/src/coordinator.js';
import { createDispatcherTemporal } from '../../apps/workflow-worker/src/temporal.js';
import { configuredDispatcher } from '../../apps/workflow-worker/src/config.js';

const require = createRequire(new URL('../../apps/workflow-worker/package.json', import.meta.url));
type TemporalClient = Parameters<typeof createDispatcherTemporal>[0]['client'];
type TemporalConnection = Parameters<typeof createDispatcherTemporal>[0]['connection'];
const { Client, Connection } = require('@temporalio/client') as {
  Client: new (options: { connection: TemporalConnection; namespace: string }) => TemporalClient;
  Connection: { connect(options: { address: string; connectTimeout: string }): Promise<TemporalConnection> };
};
assert.ok(process.send, 'The dispatcher probe must run under its verification parent');
const mode = process.env['COFORM_AMBIGUITY_MODE'];
assert.ok(mode === 'ingest-only' || mode === 'drop-start-response' || mode === 'observe-start-conflict');
const binding = configuredDispatcher(process.env);
const api = await createDispatcherApi({ binding, url: process.env['COFORM_API_URL']!, token: process.env['COFORM_SERVICE_TOKEN']! });
const abort = new AbortController();
let connection: Awaited<ReturnType<typeof Connection.connect>> | undefined;
const messages: Array<Record<string, unknown>> = [];
function send(value: Record<string, unknown>) { messages.push(value); process.send?.(value); }
async function holdUntilKilled(): Promise<never> {
  // Deliberately leave the parent-visible operation incomplete at a precise
  // boundary; the harness must prove the OS reports SIGKILL, not graceful exit.
  setInterval(() => undefined, 1000);
  return new Promise<never>(() => undefined);
}
try {
  if (mode !== 'ingest-only') connection = await Connection.connect({ address: process.env['TEMPORAL_ADDRESS']!, connectTimeout: '10s' });
  const client = connection ? new Client({ connection, namespace: binding.namespace }) : undefined;
  const actual = client && connection ? createDispatcherTemporal({ binding, client, connection }) : undefined;
  const dispatcher = await createDispatcher({
    binding, api,
    temporal: { async start(admission, operation) {
      assert.ok(actual && client, 'The ingest-only child must never schedule work');
      const result = await actual.start(admission, operation);
      const description = await client.workflow.getHandle(admission.workflowId).describe();
      send({ event: 'temporal-start-observed', mode, result, workflowId: admission.workflowId, temporalRunId: description.runId, status: description.status.name });
      if (mode === 'drop-start-response') {
        assert.equal(result, 'started');
        // Actual SDK start succeeded. Its result never reaches the coordinator.
        return holdUntilKilled();
      }
      assert.equal(result, 'already-started');
      return result;
    } },
    onError(failure) { send({ event: 'unexpected-dispatch-error', ...failure }); },
  });
  if (mode === 'ingest-only') {
    await dispatcher.ingestOnce(abort.signal);
    send({ event: 'ingestion-committed', mode });
    await holdUntilKilled();
  } else {
    await dispatcher.pollOnce(abort.signal);
    assert.ok(messages.some((value) => value['event'] === 'temporal-start-observed'));
    assert.ok(!messages.some((value) => value['event'] === 'unexpected-dispatch-error'));
    send({ event: 'consideration-complete', mode });
  }
} catch (error) {
  send({ event: 'child-failed', error: error instanceof Error ? error.name : 'UnknownError' });
  process.exitCode = 1;
} finally {
  abort.abort();
  if (connection) await connection.close();
  process.disconnect?.();
}
