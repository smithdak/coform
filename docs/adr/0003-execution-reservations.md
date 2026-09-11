# Persist shared execution reservations before dispatch

[Decision index](README.md) · [Operator guide](../execution-limits.md) · [Current status](../implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Problem and existing boundaries](#problem-and-existing-boundaries)
- [Decision](#decision)
- [Shared contracts and invariants](#shared-contracts-and-invariants)
- [Authoritative transitions and existing route integration](#authoritative-transitions-and-existing-route-integration)
- [Persistence, scheduling, and recovery](#persistence-scheduling-and-recovery)
- [Monetary uncertainty and historical installation state](#monetary-uncertainty-and-historical-installation-state)
- [Smallest complete vertical path and failure evidence](#smallest-complete-vertical-path-and-failure-evidence)

</details>

> [!NOTE]
> **Recorded status:** accepted, 9 September 2026.

<details>
<summary><strong>Status detail and verification evidence</strong></summary>

Shared contracts and pure transitions are implemented, with 57 passing domain tests and strict contract/domain typechecks. API, worker, and browser integration are being verified separately; those passing failure tests are required before declaring the limits enforced in the product. This change does not enable a model provider or establish the complete sustained-operation gate.

</details>

## Problem and existing boundaries

Document preparation and local repository delivery now reach real execution boundaries. They need one authoritative resource account for the same engagement. Starting a different worker, work item, retry, or execution kind must not restore the engagement's allowance.

The existing [budget contracts](../../packages/contracts/src/execution.ts) and [pure budget policy](../../packages/domain/src/budget.ts) provide a starting point, but the original policy checks only outstanding runtime reservations. Settlement subtracts reserved runtime without accumulating consumed runtime. Sequential executions can therefore keep reusing that allowance. Its single reconciled state also conflates execution completion with monetary reporting. The original grant-subset check limits each child individually; it does not reserve a shared balance across siblings.

Before this slice, the actual [document API routes](../../apps/api/src/app.ts) and [delivery routes](../../apps/api/src/delivery.ts) issued separate narrow grant shapes. The document runner's in-memory capacity guard and the delivery supervisor's sequential loop applied to one process. The pure [runnable-work selector](../../packages/domain/src/planning.ts) checks dependencies and readiness, but does not acquire cross-process capacity. These controls alone do not establish a persisted engagement-wide reservation.

The document adapter currently allows one model step, no automatic provider retries, at most 4,096 output tokens, and a 120-second client invocation timeout. It reports provider monetary cost as `null`. Delivery has a 60-second worker lease, a five-second heartbeat, and a protected Docker driver with an independent bounded deadline. Those controls remain useful, but are not cumulative resource accounting or an exact provider spend cap. See the specification's [execution and budget requirements](../../Coform-Architecture.md) and [ADR 0002](0002-context-and-delivery-boundaries.md).

## Decision

Use the API's PostgreSQL command boundary for admission, dispatch, renewal, settlement, and accounting reconciliation. Both execution paths reference the same scoped budget account. Runners report observations; they do not choose limits, mint reservations, refund themselves, or alter prior usage.

The first slice conservatively charges the entire admitted runtime allowance when execution dispatch becomes durable. It does not refund unused execution time after dispatch. This makes the cumulative policy enforceable without pretending that an unavailable process clock is a measured duration. Record actual observed duration separately when available. The UI calls the consumed value **charged runtime allowance**, and generation counters **execution attempts**.

An execution attempt is distinct from a fencing generation. A new document preparation or repository build consumes one generation unit. Release and reconciliation consume bounded runtime and capacity but zero generation units. A Temporal activity retry, heartbeat, repeated HTTP request, receipt replay, or reattachment to the same physical attempt consumes no additional generation. A genuinely new attempt needs a new reservation and inherits the same engagement account. No counter resets on service restart, handoff, work revision, or actor change.

## Shared contracts and invariants

Extend `Budget` with `revision`, `accountingStartedAt`, `historicalUsage: none | unmetered`, `consumedRuntimeSeconds`, `generationLimit`, `reservedGenerations`, and `consumedGenerations`. Retain the existing currency, monetary hold, observed charge, runtime, and slot fields. Do not silently parse old records as if they had zero consumed time or known historical costs.

Extend `BudgetReservation` with its own revision, the execution kind, logical execution ID, attempt ID, fencing generation, first-dispatch worker ID, generation units, monetary status, observed runtime, and `dispatchedAt`/`deadlineAt`. Its execution status is `reserved`, `dispatched`, `uncertain`, `reconciled`, or `released`. Monetary status is separately `not-applicable`, `reserved`, `unknown`, or `reported`. The implemented profile admits positive integer runtime allowances up to 120 seconds and requires the deadline to equal dispatch time plus that allowance exactly.

| Dimension | Admission and settlement rule |
| --- | --- |
| Runtime | `consumed + reserved + requested <= limit`. First dispatch moves the full allowance from reserved to consumed exactly once. Later settlement does not reduce consumed allowance. |
| Execution attempts | `consumed + reserved + requested units <= limit`. Charge units once at dispatch; fencing epochs do not affect this count. |
| Shared slots | Reserve a slot before execution. Keep it through uncertain termination. Release it only on trusted completion/stop evidence or the qualified fixed deadline. |
| Provider currency | Known reported charges and held potential charges must fit the configured admission policy. An unreported charge retains its monetary hold; never coerce it to zero. |
| Independent authority | Scope, current grant, work/source visibility, attempt identity, worker ownership, and fencing must pass independently of resource availability. A balance is not an execution grant. |

Every reservation binds the full organization/workspace/client/client-space/engagement scope. An attempt cannot settle another scope's account. All counter changes require the matching account and reservation revision/state. At minimum, the repository enforces unique reservation identity per execution kind/logical execution/attempt and unique accounting event identity per transition or provider receipt.

### Pure transitions and fresh dispatch checks

The pure domain exports `reserveBudget`, `dispatchBudget`, `markBudgetUncertain`, `reconcileBudget`, `releaseBudget`, `settleUnknownUsage`, `assertReservationAuthority`, and `projectBudget`. They compute transitions and reject invalid accounting; API authentication and trusted evidence collection remain outside pure policy.

Dispatch rechecks current limits and monetary uncertainty after admission. If a sibling reports unknown provider usage while another reservation waits, that waiting reservation cannot start a paid invocation. Local-only work still obeys time, attempt, and slot limits while bypassing provider-money uncertainty. Policy changes cannot turn earlier admission into irrevocable dispatch authority.

## Authoritative transitions and existing route integration

| Boundary | Required durable transition |
| --- | --- |
| Human queues work/build | Record intended work and its immutable inputs. Delivery build, release authorization, and reconciliation commands reserve their full allowance and a slot immediately. Queue residence does not charge consumed runtime, but its held allowance/capacity is unavailable to other work. An undispatched reservation expires after ten minutes. |
| `POST /api/internal/runs` | Recheck ready work and sources; atomically reserve the document allowance, create the run/attempt/grant, and attach `budgetReservationId`. A capacity denial must not produce an executable run or an unbacked grant. |
| New `POST /api/internal/runs/:id/dispatch` | Bind the first worker ID and operation identity; charge runtime/generation and persist the fixed execution deadline before any provider request. A generic running heartbeat cannot substitute for this transition. |
| Delivery `POST .../jobs/:id/claim` | Recheck the reservation created by the queue command, atomically charge its full allowance, and bind the worker and absolute deadline before snapshot/build/verification work. Existing release `.../dispatch` separately records the irreversible promotion intent. |
| Heartbeat or effect authority | Recheck reservation identity, worker, grant/fence, scope, and fixed deadline. Renew the short lease only within the already purchased execution window. No renewal adds runtime, attempts, or money. |
| Successful or blocked checkpoint | Record process completion evidence and observations with the result. Release a held slot once; release a known monetary hold once, or retain it as explicitly unknown. Publication still needs current work/source authority. |
| Cancellation, handoff, or lost lease | Fence execution immediately and stop further actions. A revoked grant or lost HTTP connection alone does not prove that a provider/container stopped; retain the slot and mark uncertain until the stop/deadline condition is satisfied. |
| Accounting/receipt reconciliation | Accept deduplicated historical usage and stop evidence through an effect-free accounting path even after publication authority expires. It cannot publish an artifact, mint a new execution, repeat a promotion, or grant customer acceptance. |

### Worker deadlines and dispatch receipts

The API returns the canonical reservation and deadline. The document runner checks readiness before provider dispatch: a missing provider creates a known not-dispatched result and releases the reservation without charging a generation. Once dispatch was recorded, losing the response or the local invocation journal cannot authorize another provider call. Repeated dispatch requests first inspect durable state and return reconciliation status; a cached success response is not a fresh start permit. Preserve the existing provider invocation journal, and fsync its directory publication before treating it as durable crash evidence.

The supervisor's local Docker/OS controls must honor the remaining canonical allowance, rather than restarting the full configured timeout after a delayed claim. Include preparation, verification, and child work in the declared profile's accounting boundary; bound sequential subprocess work as well as the Docker child. Unsupported adapters must not advertise a hard physical runtime limit merely because the API stops accepting heartbeats.

The deadline is assigned once from the API clock. A worker uses a monotonic timer for its remaining local window; wall-clock observations do not enlarge it. A lease is a shorter liveness check, not a replenishable budget. For the supported local Docker profile, the independent driver provides the physical stop boundary. A model client's cancellation does not prove that the remote provider stopped computing or billing: monetary uncertainty remains, and the UI must not describe a released local supervisor slot as proof about the provider's process.

## Persistence, scheduling, and recovery

Add a shared API reservation service and persisted account/reservation/immutable ledger records using the existing PostgreSQL repository first. The repository must lock the account before reading availability and commit the reservation, counter updates, run/job transition, command receipt, and outbox event together. A later dedicated-table migration may strengthen database constraints without changing domain behavior.

Use a consistent order within one engagement command: engagement advisory lock, applicable account/capacity rows in stable ID order, execution/work rows, then the existing outbox publication lock. Recovery uses the same order. Future workspace or installation-wide caps add shared parent accounts; they cannot be approximated by summing unlocked per-worker counters. Child execution reserves against the same root account and any narrower child account, so siblings cannot each spend the parent's full allowance.

### Scheduling and admission resumption

Keep the existing workflow and supervisor transports. `runnableWork` proposes eligible work; the transaction decides admission. Polling or Temporal retries reuse the same logical intent and cannot allocate a second reservation. Capacity shortages defer an unclaimed job with a typed reason; they must not monopolize polling ahead of other eligible scopes. Budget exhaustion requires a policy change or a separately authorized future accounting period, not an automatic retry that invents new allowance.

The document dispatcher retains work IDs learned from the durable `work.ready` outbox and periodically rereads their canonical state, considering at most 25 candidates per tick with a ten-second per-item cooldown. It reuses `prepare:<work ID>:<revision>` and Temporal's explicit `ALLOW_DUPLICATE_FAILED_ONLY` policy, so a workflow that failed admission can resume after capacity or policy changes without a new ready event.

Active or completed workflows remain deduplicated. Nonready/nonagent work is removed; budget events can accelerate reconsideration. This is admission resumption, not a new grant or provider invocation permission. Its eight focused scheduler tests pass alongside the two existing workflow tests.

### Separate stop, effect, and charge recovery

Before dispatch, a cancelled/expired reservation can release its runtime, generation, slot, and monetary hold because no external attempt began. After dispatch, the conservative runtime/generation charge remains even if the outcome is uncertain. Completion and currency reporting settle independently. If a process may still be alive, keep its slot through the fixed deadline or until trusted stop evidence; do not free capacity just because a new fencing generation exists. An implementation must state the supported deadline/stop evidence profile, rather than treating arbitrary stale records as stopped.

Recovery distinguishes three facts: whether the local execution stopped, whether an external operation took effect, and whether its monetary charge is known. A stopped Docker process may release execution capacity while its staging effect remains uncertain. A confirmed document response may release capacity while its provider charge remains unknown. Neither situation permits replaying the old side effect. Existing staging locks and exact historical target bindings remain required.

Cancellation, fencing, passive receipt ingestion, and accounting settlement remain available when allowance is exhausted. A new filesystem inspection job still needs a bounded recovery allowance or an explicit operator supplement; do not give agents an unlimited reconciliation exemption. A separately configured recovery pool is a later extension if the initial allowance proves operationally inadequate.

## Monetary uncertainty and historical installation state

No provider prices or monetary estimates are invented by this change. A provider-enabled dispatch needs an explicitly configured potential-charge reservation policy. Even with a configured estimate, delayed reporting means the UI must describe an admission limit rather than promise an exact final bill. If no bounded policy is configured, paid dispatch stays blocked. No provider is enabled for this slice.

The current adapter returns `costMinor: null`. After a real invocation, that remains an unresolved provider charge with its hold retained. Known late receipts are immutable, source-attributed, and deduplicated; they may record an amount larger than the prior estimate. Record that overage and stop further spending rather than clamping history to the cap. A receipt cannot clear other unresolved reservations. An administrator's acknowledged uncertainty is not a fabricated provider receipt or zero charge.

Once an attempt has been marked monetarily unknown, execution settlement passes `observedMinor: null`; a subsequent `settleUnknownUsage` transition receives the complete remaining unknown holds under the same lock. This separates freeing a stopped execution slot from clearing a reported currency hold. Local-only execution also uses a null monetary observation, with `moneyStatus: not-applicable`, so the projection cannot manufacture a measured infrastructure charge.

Local repository execution has no model-provider charge, so it can bypass the provider-money admission gate while still consuming shared runtime, attempts, and slots. Its host electricity, storage, and infrastructure costs remain unmetered. Displaying `not-applicable` for provider charges must not turn into a total delivery cost of zero.

### Historical accounts and projections

Initial account activation records `accountingStartedAt` and whether earlier activity was unmetered. Inspect existing runs/jobs before admitting new work. Already active or dispatched historical executions need explicit adoption with a conservative hold or reconciliation; they are not silently imported as zero usage. Settled older activity stays visibly outside the new accounting period. Changing a policy revision does not erase counters; a reset requires an explicit, separately recorded accounting period or operator adjustment.

The read-only projection is `GET /api/engagements/:id/budget` returning `{ budget, availableRuntimeSeconds, availableGenerations, availableConcurrency, unknownMoneyReservations }`. It contains aggregate counts only, with no restricted work, actor, job, or reservation identifiers. The sidebar describes a shared engagement allowance. It separates charged runtime allowance, outstanding reservations, observed provider charges, unknown held charges, earlier unmetered activity, and unmetered infrastructure.

When activation finds earlier potentially active executions, the API also supplies `activeLegacyHolds` and exposes zero available concurrency while those holds remain. Those quarantines are distinct from newly metered reservations; they must not fabricate measured historical consumption or silently count old activity as free capacity.

## Smallest complete vertical path and failure evidence

Implement the shared schema/pure transitions, API persistence/admission/settlement, canonical deadline propagation in the existing two workers, and the aggregate UI together. Reuse the local synthetic repository fixture and the unconfigured document path. A real provider call is unnecessary to prove shared admission and accounting, and monetary receipt fixtures must be labeled protocol tests.

Required tests include:

1. Two independent PostgreSQL connections race a document admission and a delivery claim against one available slot; exactly one succeeds and only one reservation/outbox transition exists. Repeat with separate engagements sharing a configured parent cap when that feature is implemented.
2. Sequential dispatched attempts exhaust cumulative runtime/generation despite completion, service restart, fresh work IDs, or newer fencing generations. A heartbeat never restores allowance.
3. Concurrent duplicate commands, lost dispatch replies, and repeated terminal/usage receipts produce one charge and one slot release. A cached start result cannot re-invoke a journal-lost provider attempt.
4. Missing model configuration releases a not-dispatched reservation with no provider generation or fabricated monetary observation. The actual local Docker path consumes the same account and remains eligible when only provider charges are unknown.
5. Crash before dispatch releases a reservation safely. Crash after dispatch holds the slot before the fixed deadline, charges the full allowance, and leaves unknown provider charges held. Reconciliation after the supported stop/deadline proof releases capacity without restoring consumed attempts.
6. A late, authenticated usage receipt settles the original account after grant expiry without granting publication or another effect. Duplicate and cross-client receipts fail; an overage remains visible and blocks further paid admission.
7. A build/promotion result lost after the external effect is reconciled once against the original target. Accounting settlement does not repeat promotion or convert staging authorization into customer acceptance.
8. Startup with historical unmetered or active rows does not default to zero. Projection tests verify that a member cannot infer restricted job IDs from budget responses.

This path establishes shared resource admission for the implemented document and offline delivery profiles. General delegation scheduling, native subscription accounting, provider billing conformance, host-wide resource metering, and the complete sustained engagement/failure matrix remain unfinished until separately implemented and verified.
