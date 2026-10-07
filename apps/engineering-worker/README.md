# Engineering supervisor

[Documentation](../../docs/README.md) · [Operator guide](../../docs/local-engineering.md) · [Architecture decisions](../../docs/adr/README.md)

This separate trusted process runs operator-configured fixture replacements or an explicitly registered OpenAI provider through `@coform/runtime-engineering`. It loads the exact registered Git base, requests fresh API authority for every broker operation and replay, publishes a durable checkpoint, and records the exact candidate intent before the Git adapter creates a private candidate. Provider execution uses `@coform/runtime-api`'s bounded AI SDK tool loop. It exposes no native session, host paths, shell, package installation, Git, deployment, or approval tool to the model.

## Configuration

`COFORM_ENGINEERING_CONFIG` selects private operator JSON validated by `EngineeringWorkerConfigSchema`; `COFORM_ENGINEERING_SERVICE_TOKEN` is required and must differ from the runner and delivery credentials. `COFORM_API_URL` defaults to `http://127.0.0.1:3001`. Configuration supplies `installationId`, private `dataRoot`, shared `candidateJournalRoot`, trusted committer identity, repository IDs/full scopes/revisions/base commits/direct refs/private effect lock paths, and fixture replacements bound to a runtime ID, revision, adapter version, and repository. Host paths and replacement contents are not read from queued job input. A new process creates a unique worker ID.

An optional `providers` array registers `{runtimeId,runtimeRevision,adapterVersion,repositoryId,provider}` entries. `provider` is `{provider:"openai",model,maxSteps,maxOutputTokens,reservationMinor}` and must exactly match the API runtime and conformance settings. Model IDs are operator selected. Providers require a dedicated `COFORM_ENGINEERING_OPENAI_API_KEY`; the key remains in the supervisor environment, outside queued jobs, context, and model tools. At least one fixture or provider binding is required, with no duplicate repository/runtime pairs. Native account runtimes remain disabled.

Provider execution permits at most 12 model steps, 8,192 output tokens per step, 31 serialized model tool calls plus the final supervisor checkpoint, and 500,000 UTF-8 bytes of model messages per request. The API's original 120-second deadline, abort signal, and current authority apply throughout; automatic model retries are disabled. Read-before-edit digests prevent blind overwrite. A truncated loop, no change, missing credential, or denied tool blocks the attempt; the supervisor alone creates its final checkpoint.

API admission requires an explicit positive engagement monetary limit and reserves the configured `reservationMinor`. Reported tokens are informational: no price is inferred, and provider cost remains `null`. Even a successful candidate retains the monetary reservation as unknown usage until an operator records the actual provider receipt. This reservation is an admission/accounting allowance, not a claim of a provider-enforced billing cap.

## Dispatch and checkpoints

Before API dispatch the worker fsyncs an attempt marker. A repeated queued snapshot, missing runtime journal, or an existing server-dispatched attempt never invokes the fixture again. Polling skips an already marked queued attempt so later independent jobs can progress. The fixed API execution deadline governs the broker, Git subprocess monitor, and heartbeat cancellation. The checkpoint API call uses `complete:false`; execution settlement occurs only after the exact candidate receipt is durable and local broker/Git work has stopped. Failed or lost receipts remain uncertain and retain the conservative API execution hold until its deadline.

The only retryable marker is `admission-rejected`, backed by the API's explicit `not-dispatched` receipt for the complete canonical queued-job digest, original worker and fence. The API issues it only after rollback and a fresh locked check of an untouched reservation and absent execution attempt. A restarted supervisor may make a fresh dispatch request for that unchanged job; current authority is still required and the original expiry does not change. A missing, malformed or mismatched receipt, ordinary 503 response, lost response, or interrupted retry remains non-reinvocable. No journal is deleted to enable retry.

## Observation and recovery

The polling loop alternates new queued work with unresolved candidate discovery after the original deadline, with at most one observation attempt per job every 30 seconds. It never reruns the old fixture. `worker.reconcile(jobId, operationId)` obtains a separate 30-second, zero-generation observation reservation after the original attempt expires. It rechecks that observer's current scope/authority and original physical Git intent, restores a missing intent copy only from the other verified durable copy, and observes the actual ref under the inherited effect lock.

It never republishes a candidate or retries fixture edits. Missing both intent copies fails closed. Git uncertainty is resolved independently of the expired attempt's execution allowance.

## Verification scope

The worker tests use a synthetic control-plane client with real shared authority checks, the real filesystem broker, and fresh real Git repositories. They cover denial, deadline/heartbeat cancellation, missing journals, queue starvation, durable dispatch ordering, lost receipts, historical-intent restoration, automatic separate observation, provider edits, and provider configuration mismatch. SDK tests inject a language-model adapter to exercise real tool-loop sequencing without network calls. These tests do not certify a live provider account or replace the real API/PostgreSQL and configured service smoke tests.
