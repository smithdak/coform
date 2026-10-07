# Causal worker restart verification

The `production-worker-causal-restart@1` rehearsal starts the real runner and workflow-worker entrypoints in separate Node processes against a unique disposable PostgreSQL schema and a fresh pinned Temporal container. It keeps the production worker identity, journal, fencing, dispatcher, workflow retry, and accounting behavior intact. It does not authorize a container restart or change an installation generation.

The runner uses the installed AI SDK and OpenAI Responses adapter. A fixture-only preload redirects that adapter's exact Responses POST to a local synthetic protocol service, passes through only the exact local API origin, and rejects every other fetch destination and redirects. This explicit transport seam is not operating-system network isolation. The child receives a literal synthetic key and a minimal explicit environment. No account credentials, installed configuration, or live provider service are used.

## Cases and evidence

| Interrupted process and causal boundary | Required observation after restart |
| --- | --- |
| Document runner, while the local provider holds its response | New worker refuses the dispatched old-worker attempt; one model request, no generated artifact. |
| Document runner, confirmed journal result before API checkpoint | Confirmed local bytes remain unchanged; new worker refuses publication; one model request, no generated artifact. |
| Document runner, actual API checkpoint committed but response withheld | Existing verifying result is returned; one model request and one retained generated artifact. |
| Shared-response runner, mid invocation | Actual new background poll does not reclaim the old-worker job; explicit new-worker dispatch refuses. Human cancellation fences a late old-worker result. |
| Shared-response runner, confirmed journal before result publication | Confirmed local bytes do not become new-worker authority; late result after cancellation refuses. |
| Shared-response runner, result committed but response withheld | One retained attributed response, no new request or message on restart. |
| Workflow worker, while the live runner awaits provider response | Temporal retries the execute activity after the actual worker is killed and replaced; the same live runner deduplicates two HTTP requests into one model invocation. The original Temporal run, API execution and reservation remain. |

Each crash is a real `SIGKILL` after the fixture observes the relevant event, rather than a manually edited database state. For journal boundaries the test reads and hashes the actual durable file before stopping the process. Commit boundaries wait for the real API handler to return success before withholding its response. Human fencing uses ordinary authenticated product commands with explicitly synthetic fixture identities and conditions.

All seven attempts retain their exact reservation ID, attempt, fencing generation, charged generation/runtime allowance, dispatch timestamp and fixed deadline. Unknown costs stay `null`; each engagement continues holding 50 minor units rather than reporting zero spend. No deadline is accelerated or rewritten. The workload isolates cases in separate engagements so one unknown charge does not manufacture capacity for a later case.

The declared total test budget is 240 seconds, production workflow readiness is bounded by 30 seconds, and observation of the real Temporal retry by 45 seconds. One runner process is active at a time; the workflow case has one Temporal server and one production workflow worker at a time. Its runner remains alive while that workflow worker restarts. This is a correctness workload, not a throughput benchmark.

## Reproduce

From a dependency-installed source checkout, provide an explicitly disposable loopback PostgreSQL database and a local Docker engine. The pinned Temporal image below must already be present; the fixture uses `--pull never` and removes only its newly named container and temporary directory.

```sh
docker pull temporalio/temporal:1.6.1@sha256:0936c35553b2d8d13c368e44f2628d4d12d4d53d45046f0673c4726499e9a3c0
COFORM_WORKER_RESTART_TEST_DATABASE_URL='postgres://USER:PASSWORD@127.0.0.1:PORT/DISPOSABLE_DATABASE' \
  node --import tsx --test scripts/worker-restarts.test.ts
```

Without that explicit database variable, the test allocates no resources. It never reads `.env`. Set `COFORM_WORKER_RESTART_REPORT` to choose a separate JSON report path. The report records source SHA-256 values before and after execution, Node/SDK versions, synthetic request IDs/counts, retained outcome IDs, exact deadlines, unknown holds, and owned cleanup results. The measured report is [worker-restart-report.json](../artifacts/worker-restart-report.json).

The recorded run on 2026-10-07 at 23:04:16 UTC passed all seven cases in 34.37 seconds, with seven synthetic model requests, all 122 measured source files unchanged, and successful process/listener/schema/container/directory cleanup. It used Node 22.23.2, AI SDK 7.0.94 and OpenAI adapter 4.0.62. Report SHA-256: `892031776034c9d351e7b264bbd64dc73887d34b9daa87d4b20d256d881733b3`.

These results do not prove live provider quality, real-account cancellation/billing, deadline-expiry recovery, pre-journal process death, or host/container epoch authorization. Shared-response policy/channel revocation and expiry have separate API regression coverage; this process profile specifically covers explicit cancellation after interruption. Runner restart deliberately does not recover an old worker's locally confirmed but unpublished result. That case remains uncertain and requires current human review/reconciliation; it must not be described as automatic successful resumption.
