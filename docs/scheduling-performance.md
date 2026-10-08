# Concurrent agent scheduling rehearsal

Run `TEST_DATABASE_URL=<disposable-local-postgres-url> pnpm verify:scheduling` from the repository root. The database must be local PostgreSQL and dedicated to verification. The command creates and removes a unique schema; it does not read `.env`, installed team records, or live account configuration. Set `COFORM_SCHEDULING_REPORT` to select the JSON report path; the default is `artifacts/release-scheduling-report.json`.

The rehearsal requires Linux, the existing workspace dependencies, a local Docker daemon at `/var/run/docker.sock`, at least 500 MB of free temporary storage, and the locally available pinned Temporal image declared in `scripts/verify-scheduling-temporal.ts`. It uses `--pull never`. Its fresh Temporal container has a private temporary filesystem, a loopback-only dynamic port, a one-CPU limit, and a 512 MB memory limit. Cleanup addresses only the invocation's random container identity, schema, temporary directories, and child processes.

## Declared workload and limits

Four synthetic engagements contain eight human-reviewed delegation mandates, each with four explicitly started document specialist children. Twenty-four children in two healthy engagements are initially eligible. Four children depend on a simulated GitHub Markdown source that initially returns an outage. A separate four-child engagement has one invocation interrupted after the provider begins; its charge remains unknown and prevents further paid admission in that engagement.

Two real dispatcher coordinator replicas consume the PostgreSQL outbox. One real Temporal worker runs the production workflow with two activity slots; an explicit transport pool sends execution to two real, single-slot runner subprocesses. The installed AI SDK and document runtime use an injected model transport with fixed 80/160/240 ms delays and structured discovery output. The interruption target delays 30 seconds so the harness can kill its process after receiving the invocation-start signal. No provider account or internet GitHub request is used.

The current profile additionally coordinates the first observed actual invocation from
each of two predefined healthy engagement cohorts to test capacity under
simultaneous demand. All 24 candidate task IDs and their engagement identities
are fixed before dispatch. Selection latches each cohort's first invocation when
its entry signal arrives, before its result is known. The first selected invocation waits for the
other cohort's first invocation to enter on a distinct runner. Later invocations
from an already represented cohort continue immediately. Both selected calls
then perform their ordinary synthetic delay. This
rendezvous has a forty-second deadline from the first entry; timeout or cancellation
fails the run. It changes no task ordering, admission policy, worker capacity or
allowance. Arrival, release and return evidence distinguish the added wait from
the configured delay. Successful concurrency requires both selected invocations
to return and their actual start/return intervals to overlap strictly. An
unmatched start cannot satisfy that check. This fixed fixture bound includes ten
seconds of coordination and the two existing fifteen-second runner-readiness
windows for the deliberately injected crashes. Restarts and same-cohort
continuations never reset the original deadline. It is not a product scheduling
guarantee and stays inside the existing completion and total measurement limits
below.

Limits are declared before measurement: 15 seconds to first consider every queued child, 120 seconds for every initially eligible child to reach independent review, 60 seconds for all source-dependent children after source access returns, and 180 seconds for the measured workload. The complete setup/execution lifetime is bounded at five minutes. Work that lacks current source access or a reconciled monetary allowance is excluded from the eligible completion denominator and remains visible in the trace.

Each leaf reserves 50 currency minor units, 120 seconds, and one generation. Each mandate caps its four children at 200 minor units, 480 seconds, four generations, and one simultaneous execution. Healthy engagements permit two simultaneous reservations; the interrupted engagement permits one. Every cap is checked against all retained accounting transitions, including intermediate parent allocation usage. Successful synthetic invocations report unknown provider cost through the real runtime; the synthetic operator later submits an explicit three-minor-unit billing receipt through the public API. The interrupted invocation keeps its unknown 50-minor-unit hold. A reservation allowance is not a measured provider bill or elapsed runtime.

## What the report proves

The report retains source hashes, Node and SDK versions, the pinned Temporal image, declared limits, actual HTTP outcomes, queue consideration order, Temporal workflow history summaries, provider invocation timestamps, all budget transitions, final reservations, and parent allocation histories. It requires two simultaneously active healthy provider invocations, so a populated queue alone does not count as concurrent execution.

The assertions cover the original 21 checks plus the selected pair's bounded,
completed overlap:

- Durable oldest-due consideration across the 25-row poll boundary, including an unavailable-source engagement placed first; both healthy engagements make progress before that source recovers.
- Concurrent admission under parent and engagement caps, and independent progress while another engagement retains unknown money.
- Duplicate and obsolete outbox payloads resolved against current API metadata; an older observation cannot remove a newer pending generation.
- Duplicate concurrent dispatch requests returning the same receipt without a second provider invocation.
- A killed process after provider start remaining uncertain across runner restart. An explicit operator stop fences the work and retains its monetary hold.
- A killed process after its checkpoint commits but before the execution response returning. A fresh runner observes the retained terminal result without calling the provider again.

Admission refusal while capacity is occupied remains a normal, classified outcome. If another invocation makes money unknown between admission and dispatch, a proven unused reservation can be released; a synthetic human explicitly retries that child and the report records this intervention. The rehearsal does not silently treat an explicit retry as automatic scheduling progress.

These are bounded development-host evidence, not a global FIFO execution/completion guarantee or a production SLA. Temporal retry timing and real provider latency can change execution order. The profile does not certify live model output quality, account billing reconciliation, external webhooks, deployment-host capacity, or browser rendering performance. Repeat it with the supported deployment profile alongside the separate HTTP and browser profiles before accepting the release capacity gate.

## Recorded development-host result

The October 7, 2026 report passed all 21 assertions in 72.3 seconds. Every queued child received its first consideration within 1.17 seconds. The healthy engagement completion maxima were 28.3 and 43.5 seconds; all four source-dependent children completed within 28.7 seconds after access returned. Healthy provider concurrency reached two, each parent allocation peaked at one, and healthy engagement reservations peaked at two. The report retains 123 accounting transitions and 29 invocations: 28 completed children and one interrupted invocation with an unknown 50-minor-unit hold. This run required no explicit retry after a proven unused reservation. Both injected process interruptions recovered as specified, and owned resource cleanup passed. The source hashes and environment details in the JSON identify the exact measured tree; a later source change requires a new run.

The uncoordinated profile was repeated at exact `bc26b96` after five measured
sources changed. That [run failed](../artifacts/current-scheduling-bc26b96.json)
the simultaneous-invocation check: actual healthy calls peaked at one. The other
20 checks passed in 54.311 measured seconds, including every latency, accounting,
once-only execution and interruption bound. The [independent audit](../artifacts/current-scheduling-bc26b96-independent-audit.json)
confirms 753 unchanged committed files and exact cleanup. This failed result is
retained; the coordinated profile above must establish its own measured result
and does not turn that earlier run into a pass.

The first coordinated attempt at `f2ac2be` also [failed](../artifacts/current-scheduling-f2ac2be.json).
It selected the first *created* task in each healthy engagement, but that task
need not be the first to execute under normal concurrent admission. One selected
call waited while the other runner completed unselected calls; the second
selected task did not enter before the ten-second deadline. The harness aborted
after 16.261 measured seconds, before evaluating the final 22 checks. The
[independent audit](../artifacts/current-scheduling-f2ac2be-independent-audit.json)
records unchanged sources and cleanup. Selecting the first actual entry per
predefined cohort removes this task-order assumption without changing dispatch
order, capacity, allowances or the deadline.

The corrected cohort profile at exact `b639561` [passed all 22 checks](../artifacts/current-scheduling-b639561.json)
in 52.754 measured seconds on Node 22.23.2. All 32 children were first considered
within 1.224 seconds; the healthy engagement completion maxima were 30.607 and
33.451 seconds, and the four source-dependent children completed within 19.194
seconds after access returned. The selected pair entered 2.919 seconds apart and
both returned, with 81 milliseconds of strict interval overlap across distinct
runners, engagements and parent allocations. All 28 eligible children completed;
123 accounting transitions stayed within the original caps, with no explicit
operator retry. The interrupted invocation retained its unknown 50-minor-unit
hold. The [independent audit](../artifacts/current-scheduling-b639561-independent-audit.json)
binds the result to all 755 unchanged committed files and independently verifies
owned-resource cleanup. The two earlier failures remain separate results.

The new scheduling CI step at `4bb5331` [passed all 22 checks](../artifacts/scheduling-ci-verification.json)
on Node 24.20.0 with two available CPUs and approximately 8 GB of memory. The
measured workload took 59.253 seconds; first consideration took at most 0.567
seconds, healthy completion at most 43.526 seconds, and source recovery 15.591
seconds. The selected pair met the rendezvous in 935 milliseconds and both
returned with 162 milliseconds of strict overlap. All 22 measured source hashes
match the pushed commit. This run contains one declared synthetic-human retry
after a proven unused reservation was released: the old attempt made zero model
calls and its replacement made one. All 125 accounting transitions stayed within
the caps, and the unknown 50-minor-unit hold remained. CI fixture cleanup reported
success; the separate local run supplies independent live-resource observation.

Recovery CI executes the declared workload against its disposable PostgreSQL
service and cached Temporal image, and uploads `scheduling-current-verification`.
The report path is separate from the retained historical report. Helper fault
checks also run through `pnpm test:scheduling-overlap` as part of the standard
test command. CI evidence remains a synthetic development-host observation;
release-host capacity and actual provider billing still require their own checks.

The recovery CI run at `7d7dc44` failed the previous ten-second rendezvous while
one selected invocation held its runner and the other runner completed two
intentional kill/restart cycles plus same-cohort work. It aborted after 17.111
measured seconds, before evaluating the final checks; cleanup passed. The
failed report remains a failure. The revised forty-second synthetic profile
accounts for those preexisting restart windows. It keeps the 15/120/60/180-second
consideration, eligible completion, source recovery and total limits, all
accounting caps, once-only execution and completed cross-engagement overlap
requirements unchanged.

The [revised-profile verification](../artifacts/scheduling-restart-budget-verification.json)
passes all22 checks in74.275 seconds. First consideration is at most1.843 seconds,
healthy completion46.698 seconds, and recovered-source completion27.477 seconds.
The selected pair enters2.839 seconds apart;123 accounting transitions retain
the original caps and the interrupted50-minor-unit unknown hold. Eleven helper
checks pass, including a fixed-clock two-restart window and late-entry refusal.
Independent post-run observation confirms the exact Temporal container, PostgreSQL
schema, private directory and API/runner listeners are absent. The earlier
failed CI trace and its unevaluated final assertions remain recorded separately.
