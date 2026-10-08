# Subscription scheduling workload

This separate workload exercises the production subscription runtime, API admission, dispatcher, Temporal workflow and runner journals with synthetic account observations, credentials and Responses. It does not contact an account or measure ChatGPT plan quota. The existing API-key scheduling workload stays unchanged.

The prospective profile is versioned in [`subscription-scheduling-profile.ts`](../scripts/verification/subscription-scheduling-profile.ts). Four synthetic engagements have eight reviewed parent mandates and 32 children. Two distinct owner and connection references each permit one concurrent invocation. One reference is shared across two engagements; different agent IDs do not stand in for different accounts.

The first phase explicitly starts 26 ordinary children, crossing the dispatcher's 25-row consideration page. Three shared-account children compete with that account's primary engagement. The first actual invocation in each primary engagement uses a bounded rendezvous before its ordinary 80/160/240 ms response delay. Completed intervals must overlap across the independent accounts, while all same-account intervals remain serial. The rendezvous does not grant authority or change queue order.

After all 26 results complete, the fixture starts one separate child on account B and kills its runner after actual Responses entry. It restarts the process and retries the exact old run without another invocation, then issues an explicit synthetic human stop. One new child on account A must finish before B's original 45-second deadline. A new B child must wait until that same deadline. The other three reviewed interruption siblings are deliberately never started. The complete workload expects **29 invocations: 28 completed results and one interrupted result with unknown usage**.

Limits are declared before measurement: 15 seconds for initial consideration, 120 seconds for initial completion, 60 seconds for both late probes, 180 seconds for the measured workload and five minutes for setup/execution. The overlap gate uses the existing 40-second fixture bound; runner readiness remains 15 seconds. Ordinary consent reserves 60 runtime seconds, the interruption reserves 45, and each consent permits 20 lifetime admissions and one concurrent invocation. Parent allocations cap four generations, 240 seconds and one active reservation. Engagements cap 20 generations, 2,400 seconds and two active reservations (the interruption engagement permits one).

The report retains all per-engagement budget transitions and parent usage, exact account-bound invocation intervals, consent admissions, original deadlines, sampled account reservation occupancy, explicit unused-attempt retries, token observations and current-source hashes. Sampling is not represented as a complete global transaction trace. Monetary observations remain `null`; the internal zero monetary reservation means API billing is inapplicable, not that subscription use is free. Actual plan controls remain external.

Run protocol checks without PostgreSQL or Docker:

```sh
pnpm test:subscription-scheduling
```

A configuration preflight can exercise owner consent and all reviewed mandates against a new disposable PostgreSQL schema without launching workers, Temporal or model transport:

```sh
TEST_DATABASE_URL='<disposable-loopback-postgresql-url>' \
COFORM_SUBSCRIPTION_SCHEDULING=1 \
COFORM_SUBSCRIPTION_SCHEDULING_PREFLIGHT=1 \
COFORM_SUBSCRIPTION_SCHEDULING_REPORT='/private/preflight-report.json' \
pnpm verify:subscription-scheduling
```

For the full workload, omit `COFORM_SUBSCRIPTION_SCHEDULING_PREFLIGHT`. It requires the existing workspace dependencies and locally cached pinned Temporal image used by [the original scheduling rehearsal](scheduling-performance.md); it never pulls an image. Coordinate exclusive Docker use with other recovery rehearsals because their retained event-history proofs must not be disturbed. Cleanup addresses the unique schema OID, owned runner processes, Temporal fixture and private directory. Ambiguous Temporal cleanup retains its directory for inspection.

The first complete measurement at `8f933383a5fa06f59840c0c9d097efd40c778878` passed all **29 checks** on 8 October 2026. The [retained evidence](../artifacts/subscription-scheduling-verification.json) binds 631 unchanged committed source/configuration/profile files, the raw report and the independent post-run audit. The protocol checks also passed 4/4, and the configuration preflight passed eight checks without dispatch or Docker.

| Measured fact | Result | Declared bound |
| --- | --- | --- |
| Initial consideration | 1.154 seconds maximum | 15 seconds |
| Initial 26 completions | 104.377 seconds maximum | 120 seconds |
| Late probes | 49.580 seconds maximum | 60 seconds |
| Complete measured workload | 158.946 seconds | 180 seconds |
| Selected independent-account overlap | 240 ms; arrivals 28.937 seconds apart | Strict completed-interval overlap; 40-second rendezvous |
| Invocations | 28 completed, one interrupted; three siblings unstarted | Exactly 29 invocations; no replay |

All 29 admissions and reservations retained their exact owner, consent and parent allocation bindings. The 96 accounting transitions stayed within the declared engagement and parent limits. Account A's probe returned 37.684 seconds before the original interrupted B deadline; the B probe invoked 9.044 seconds after that deadline. The interrupted scope still reported missing input/output tokens and no monetary observation. The 28 completed synthetic responses reported 2,800 input and 1,680 output tokens; all monetary observations remained `null`. There were no explicit operator retries or unexpected API responses.

Cleanup reported success. A separate agent independently recomputed source/result evidence and confirmed absence of the report-bound Temporal ID/name, schema name/OID, four runner process identities, four listening ports and private directory. That audit occurred after the run; it does not claim independent live resource observation. No live account capability, deployment-host capacity, provider latency, substantive output quality, human acceptance or R6 release pass follows from this synthetic measurement.
