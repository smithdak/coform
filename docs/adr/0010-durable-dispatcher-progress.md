# Durable dispatcher progress and pending work

[Decision index](README.md) · [Operator guide](../local-dispatcher.md) · [Current status](../implementation-status.md)

> [!NOTE]
> **Recorded status:** accepted and installed; milestone closed on 10 September 2026. The [installation record](../../artifacts/dispatcher-installation-verification.json) captures the completed gate.

The [final source gate](../../artifacts/dispatcher-source-verification.json) passed 662 package tests plus three local-setup checks (665 total), strict checks/builds across 15 packages, all 183 actual PostgreSQL API cases, and the refreshed 136-case engineering boundary proof. Five PostgreSQL-only API cases are excluded from the standard PGlite count and passed on PostgreSQL. The [earlier 664-check checkpoint](../../artifacts/dispatcher-precommit-verification.json) remains historical evidence. Its initial 27-event failure exposed text-alias ordering in an SQL query; qualifying the numeric source column fixes both dispatcher ingestion and the existing raw event reader, with a dedicated regression.

This milestone preserves the preceding [reviewed dependency-plan installation](../../artifacts/dependency-installation-verification.json). It adds durable scheduling bookkeeping without changing how a human makes work Ready or how the API admits execution.

## Decision

Persist a consumer cursor and its pending work together. A cursor alone loses budget-deferred work after restart; a successful Temporal start alone does not prove that application admission succeeded. Retain one pending row per consumer/work until a fresh API observation proves the exact generation is no longer runnable.

Bind each consumer to an explicit installation identity, logical Temporal target identity, namespace, task queue, workflow type, workflow identity version and consumer profile. API startup registers only configured consumers. Existing bindings must match exactly; requests cannot create, reset or migrate a consumer. A different hostname does not establish a new logical target identity. See [local configuration](../local-dispatcher.md).

### Ingestion and pending work

Keep cursors as canonical decimal strings and SQL bigint through every boundary. Under a consumer lock and exact cursor comparison, the API selects at most 200 raw outbox events in numeric order. Validate stored columns against their envelopes, upsert each Ready generation, and advance the cursor in the same transaction. Unrelated events also advance the scan. Rollback gaps are valid. All production outbox writers must allocate sequences through `appendEvent` inside a real transaction, holding publication advisory lock 782815 through commit.

Poll at most 25 due pending rows with `SKIP LOCKED`. Persist a fixed ten-second retry deferral before returning. A newer Ready event updates its generation while preserving rotation timestamps. There is no worker-owned lease, successful-start acknowledgment, caller-selected retry time, or bookkeeping outbox event.

Observation locks the engagement before the pending row and rereads actual work metadata. Validate its complete scope, identity, revision and task mode. Delete only the exact generation when work is absent or no longer a Ready agent document task. A newer generation survives; a newer committed but not yet ingested Ready event recreates the row later. Malformed or unavailable metadata does not establish absence.

### Worker loops and current authority

The worker independently runs bounded ingestion, pending consideration and execution reconciliation loops. Four concurrent consideration slots isolate slow or failed work. HTTP and Temporal operations have ten-second deadlines and shutdown cancellation. Preserve `prepare:<workId>:<revision>`, failed-only workflow reuse, and typed AlreadyStarted handling. Keep pending work after every start outcome, including timeout and deduplication.

Queue membership grants no execution authority. Current source access, exact prerequisite receipt, suggestion target, accepted conditions, budget reservations and execution fences remain enforced by existing API admission and publication boundaries.

## Verified recovery and installation

The adopted `pnpm verify:dispatcher` command passed all three stories in the [aggregate recovery record](../../artifacts/dispatcher-recovery-verification.json). It runs them serially against actual local PostgreSQL, HTTP APIs, Temporal and production workers, using separate temporary schemas, namespaces and explicit consumer bindings. No provider credentials are passed to the child workers. Every story records successful isolated cleanup.

### Budget-deferred restart

The [budget restart proof](../../artifacts/dispatcher-budget-restart-verification.json) exhausted five budget-denied activity attempts. After the production worker stopped, the API and database pool reopened with the exact same cursor, binding and complete pending row. The restarted worker retained the same logical workflow identity. A public revision-bound capacity increase led to exactly one API run, blocked at the unconfigured provider with an undispatched reservation released and no consumed allowance. The next due poll removed pending work only after observing its non-runnable state.

### Accepted start with a lost response

The [ambiguity proof](../../artifacts/dispatcher-ambiguity-verification.json) killed a probe after ingestion and before scheduling, reopened the API and database pool, then killed another probe after Temporal accepted its start while the response was withheld. The next due poll received the SDK's AlreadyStarted result for the same workflow and Temporal run. The actual worker and unconfigured runner subsequently created one API run retaining the reviewed prerequisite receipt in its immutable context, without provider dispatch or consumed allowance.

### Queued work after authority changes

The [queued-authority proof](../../artifacts/dispatcher-authority-verification.json) stages durable pending intent before removing an agent's access to an explicitly selected accepted source and before two public handoffs stale a saved suggestion target. Actual Temporal activities receive `ACCESS_DENIED` and `STALE_SUGGESTION_TARGET`, respectively, without creating a run, grant, reservation, context or output. Both pending intents remain at their latest legitimate public Ready generations. The public handoffs advance the suggestion's work revision and emit two additional Ready events; the dispatcher uses the resulting current workflow identity and invents neither a retry identity nor another Ready event.

### Installation scope and preserved state

The initial draft recovery records are retained under [dispatcher-initial-recovery](../../artifacts/dispatcher-initial-recovery/); current record links above refer to the adopted serial run. Outbox publication ordering, numeric cursor handling, atomic cursor/pending rollback, exact cleanup and concurrent polling have actual PostgreSQL coverage. The separate [installation gate](../../artifacts/dispatcher-installation-verification.json) also passed on image `sha256:0270c7e4243ae3ffde54a4d3d933462d4507e10d8d5c84c04aff7277a5603b44`, with all 49 browser/service scenarios passing in 366.482212 seconds and no failures, flakes or skips. Its 293-file source fingerprint is `52b758813edadb9a2cd1f9d90496876e967947f77d4188cbd12d9e7fc0376543`.

Installed API restart retained cursor `732`; after browser activity, worker restart retained cursor `778` and an empty pending set. The nonempty pending and accepted-start ambiguity cases remain separately established by isolated recovery. Canonical revision 4, the accepted artifact/attribution, historical runtime registrations and the original business operations, evidence, customer decision and allowance survived. The final evaluation account at revision 163 had 3,900/4,500 charged runtime seconds and 28/30 attempts, with zero active or reserved allowance and no unknown-money holds.

Policy was unchanged. Configured browser operations added 270 seconds and two attempts; the installed missing-provider path and isolated recovery dispatched no provider and charged no execution allowance.

This profile does not implement outbox retention, cursor reset, target migration, restore certification, queue capacity policy, scheduling priorities, fairness guarantees, hierarchical budgets or long-history service objectives. The broader sustained-operation and commercial release gates remain open.
