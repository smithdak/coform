# Worker restart authority and real deadline expiry

This extends [causal worker restart verification](worker-restart-verification.md) with five additional actual-process cases. It is technical evidence for the existing production runner; it does not itself enable runner/workflow container restart epochs or authorize an installed service restart.

| Case | Causal interruption and required result |
| --- | --- |
| Document dispatch before local claim | The real API commits dispatch, the fixture withholds that response, then kills the runner. The journal file is absent before and after restarting. The new worker refuses the old attempt and makes zero model requests. |
| Shared-response dispatch before local claim | The same response-loss boundary leaves a dispatched job without a local journal. A new worker cannot claim it; explicit dispatch returns 409 and no model request occurs. |
| Shared participation policy revoked | Kill the process during its held model response, disable the policy through the public API, and restart. The old result and new-worker dispatch refuse; re-enabling the policy does not revive the old request. |
| Shared channel archived | Kill during the held model response, archive the channel through the public API, and restart. The job is cancelled and the new worker cannot reclaim it. Restoring the channel does not restore its execution authority. |
| Original shared deadline expires | Kill during the model request, restart with the same journal and a new identity, and let the original 60-second deadline elapse. The actual production poll reaps the slot without changing the attempt, worker, deadline or unknown money. |

The fixture uses a unique PostgreSQL schema, synthetic human identities, the actual runner server, and the existing AI SDK/OpenAI adapter with an explicit local fetch transport seam. It is not operating-system network isolation. No real account, paid model, external deployment or installed configuration is involved. Direct database access inspects retained state; human revocation and fencing use product commands. No timestamps, reservation balances or job states are rewritten to accelerate expiry.

The deadline case starts first while the other independent cases run. The original timestamps must differ by exactly 60 seconds, the production poll must record reconciliation within five seconds after that deadline, and the entire fixture must finish within 150 seconds. Its expected model request count is three: one each for policy, channel and deadline cases. Both pre-claim cases require zero model requests and zero generated artifacts/messages.

Every dispatched case still consumes its original generation and runtime allowance. Even where this local fixture knows it killed the process before a model request, the production API retains its conservative unknown monetary hold after human fencing. It cannot infer that fact from a lost dispatch response. The expiry case releases the concurrency slot while retaining 50 minor units and `observedMinor: null`, one consumed generation and 60 consumed runtime seconds.

## Reproduce

Use a dependency-installed source checkout and explicitly disposable loopback PostgreSQL:

```sh
COFORM_WORKER_RESTART_TEST_DATABASE_URL='postgres://USER:PASSWORD@127.0.0.1:PORT/DISPOSABLE_DATABASE' \
  node --import tsx --test scripts/worker-restarts-extended.test.ts
```

This extension needs no Temporal container; the preceding seven-case profile supplies the real workflow-worker retry evidence. Without the explicit database variable, this test allocates no resources. `COFORM_WORKER_RESTART_EXTENDED_REPORT` selects a separate report path. The default is [worker-restart-authority-report.json](../artifacts/worker-restart-authority-report.json), containing all measured source fingerprints, fault and refusal observations, original dispatch/deadline/reap timestamps, request counts, unknown holds, and cleanup results.

The recorded run on 2026-10-07 at 23:05:43 UTC passed all five cases in 61.343 seconds with three synthetic model requests. The production poll reconciled the expired slot 180ms after the original 60-second deadline. All 124 measured source files remained unchanged and owned cleanup passed. Report SHA-256: `1b19ca911d6ec8f3c394517c6eec32a35d4eaf6fd77c5604938d0020329cffac`.

An earlier run completed the behavior checks but failed the source-fingerprint gate because an integration edit changed `package.json` during measurement. Its [failed source-change report](../artifacts/worker-restart-authority-source-change-report.json) is retained as failed evidence, not counted as a passing run.

## Operational meaning

Restart preserves existing attempts. It does not grant permission to retry an uncertain provider call, reset a deadline, clear a charge, restore a cancelled shared request, or publish another worker's local result. A live workflow retry must retain the same run, attempt and fencing generation, as checked by the preceding profile. An interrupted shared request needs a new explicit human request after current policy/access and budget reconciliation permit it.

These rehearsals do not certify live provider cancellation, account billing, or installed-host process isolation. Use the separately reviewed service launcher and its currently supported roles for actual operations; keep its explicit acceptance and generation checks. The test reports are evidence, not restart authorization.
