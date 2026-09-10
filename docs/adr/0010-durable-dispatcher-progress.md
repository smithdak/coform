# Durable dispatcher progress and pending work

Status: implementation in progress, 10 September 2026. Not installed or accepted as a completed milestone.

The [source checkpoint](../../artifacts/dispatcher-precommit-verification.json) passed 661 package tests plus three local-setup checks, strict checks/builds across 15 packages, and 18 focused actual PostgreSQL cases. Four PostgreSQL-only concurrency cases are excluded from the PGlite suite and passed separately on PostgreSQL. The initial 27-event failure exposed text-alias ordering in an SQL query; qualifying the numeric source column fixes both dispatcher ingestion and the existing raw event reader, with a dedicated regression.

The last installed and verified milestone is [reviewed dependency plans](0009-reviewed-dependency-plans.md). This change adds durable scheduling bookkeeping without changing how a human makes work Ready or how the API admits execution.

## Decision

Persist a consumer cursor and its pending work together. A cursor alone loses budget-deferred work after restart; a successful Temporal start alone does not prove that application admission succeeded. Retain one pending row per consumer/work until a fresh API observation proves the exact generation is no longer runnable.

Bind each consumer to an explicit installation identity, logical Temporal target identity, namespace, task queue, workflow type, workflow identity version and consumer profile. API startup registers only configured consumers. Existing bindings must match exactly; requests cannot create, reset or migrate a consumer. A different hostname does not establish a new logical target identity. See [local configuration](../local-dispatcher.md).

Keep cursors as canonical decimal strings and SQL bigint through every boundary. Under a consumer lock and exact cursor comparison, the API selects at most 200 raw outbox events in numeric order. Validate stored columns against their envelopes, upsert each Ready generation, and advance the cursor in the same transaction. Unrelated events also advance the scan. Rollback gaps are valid. All production outbox writers must allocate sequences through `appendEvent` inside a real transaction, holding publication advisory lock 782815 through commit.

Poll at most 25 due pending rows with `SKIP LOCKED`. Persist a fixed ten-second retry deferral before returning. A newer Ready event updates its generation while preserving rotation timestamps. There is no worker-owned lease, successful-start acknowledgment, caller-selected retry time, or bookkeeping outbox event.

Observation locks the engagement before the pending row and rereads actual work metadata. Validate its complete scope, identity, revision and task mode. Delete only the exact generation when work is absent or no longer a Ready agent document task. A newer generation survives; a newer committed but not yet ingested Ready event recreates the row later. Malformed or unavailable metadata does not establish absence.

The worker independently runs bounded ingestion, pending consideration and execution reconciliation loops. Four concurrent consideration slots isolate slow or failed work. HTTP and Temporal operations have ten-second deadlines and shutdown cancellation. Preserve `prepare:<workId>:<revision>`, failed-only workflow reuse, and typed AlreadyStarted handling. Keep pending work after every start outcome, including timeout and deduplication.

Queue membership grants no execution authority. Current source access, exact prerequisite receipt, suggestion target, accepted conditions, budget reservations and execution fences remain enforced by existing API admission and publication boundaries.

## Verification still required for closure

Source and focused database checks are recorded separately from installation evidence. Before closing this milestone, prove actual PostgreSQL publication ordering, cursor/pending rollback and concurrent polling/cleanup; then use isolated real Temporal/API processes to demonstrate restart before start, accepted-start response loss, and failed budget admission followed by restart and authorized capacity change under the same workflow identity. Confirm current-source/receipt/target denial, no unconfigured provider charges, and preservation of the installed historical records.

This profile does not implement outbox retention, cursor reset, target migration, restore certification, queue capacity policy, scheduling priorities, fairness guarantees, hierarchical budgets or long-history service objectives. The broader sustained-operation and commercial release gates remain open.
