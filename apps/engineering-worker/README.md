# Deterministic engineering supervisor

[Documentation](../../docs/README.md) · [Operator guide](../../docs/local-engineering.md) · [Architecture decisions](../../docs/adr/README.md)

This separate trusted process runs only operator-configured fixture replacements through `@coform/runtime-engineering`. It loads the exact registered Git base, requests fresh API authority for every broker operation and replay, publishes a durable checkpoint, and records the exact candidate intent before the Git adapter creates a private candidate. It never starts a model/native session, accepts runtime host paths, installs packages, or calls a shell on behalf of a runtime.

## Configuration

`COFORM_ENGINEERING_CONFIG` selects private operator JSON validated by `EngineeringWorkerConfigSchema`; `COFORM_ENGINEERING_SERVICE_TOKEN` is required and must differ from the runner and delivery credentials. `COFORM_API_URL` defaults to `http://127.0.0.1:3001`. Configuration supplies `installationId`, private `dataRoot`, shared `candidateJournalRoot`, trusted committer identity, repository IDs/full scopes/revisions/base commits/direct refs/private effect lock paths, and fixture replacements bound to a runtime ID, revision, adapter version, and repository. Host paths and replacement contents are not read from queued job input. A new process creates a unique worker ID.

## Dispatch and checkpoints

Before API dispatch the worker fsyncs an attempt marker. A repeated queued snapshot, missing runtime journal, or an existing server-dispatched attempt never invokes the fixture again. Polling skips an already marked queued attempt so later independent jobs can progress. The fixed API execution deadline governs the broker, Git subprocess monitor, and heartbeat cancellation. The checkpoint API call uses `complete:false`; execution settlement occurs only after the exact candidate receipt is durable and local broker/Git work has stopped. Failed or lost receipts remain uncertain and retain the conservative API execution hold until its deadline.

## Observation and recovery

The polling loop alternates new queued work with unresolved candidate discovery after the original deadline, with at most one observation attempt per job every 30 seconds. It never reruns the old fixture. `worker.reconcile(jobId, operationId)` obtains a separate 30-second, zero-generation observation reservation after the original attempt expires. It rechecks that observer's current scope/authority and original physical Git intent, restores a missing intent copy only from the other verified durable copy, and observes the actual ref under the inherited effect lock.

It never republishes a candidate or retries fixture edits. Missing both intent copies fails closed. Git uncertainty is resolved independently of the expired attempt's execution allowance.

## Verification scope

The worker tests use a synthetic control-plane client with real shared authority checks, the real filesystem broker, and fresh real Git repositories. They cover denial, deadline/heartbeat cancellation, missing journals, queue starvation, durable dispatch ordering, lost receipts, historical-intent restoration, and automatic separate observation. They do not certify a native account or replace the real API/PostgreSQL and configured service smoke tests.
