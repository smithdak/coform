# Execution allowance operations

[Documentation](README.md) · [Current status](implementation-status.md)

Document preparation, shared agent replies, engineering, and local delivery share a persisted engagement account. The account reserves runtime, attempt allowance, and a slot before execution. First dispatch permanently charges the whole runtime allowance. Completion releases its slot; it does not refund dispatched time or an attempt. The workspace labels this **charged runtime allowance**, because it is a conservative allowance rather than a measured duration.

## Allowance at a glance

The initial private profile allows 3,600 seconds, 20 execution attempts, and two shared slots per engagement. 

| Operation | Runtime reserved | Attempt units | Shared slot |
| :--- | ---: | ---: | :--- |
| Document preparation, engineering, or build | 120 seconds | 1 | Required |
| Shared agent reply | 60 seconds | 1 | Required |
| Development integration, staging release, or reconciliation observation | 30 seconds | 0 | Required |

 The engineering → build → integration → staging path charges 300 seconds and two attempts. An admitted queue entry holds capacity and reserved allowance; it consumes no charged runtime until dispatch. An undispatched reservation expires after ten minutes. Different workers and service restarts use the same account.

### Deadlines, cancellation, and uncertainty

The API assigns a fixed deadline at dispatch. Heartbeats renew authority within that deadline. The document client aborts at the deadline or authority loss, and the trusted Docker driver enforces its remaining deadline independently of the host supervisor. A lost lease or revoked grant cannot immediately free a slot while execution may still be running.

Recovery keeps the slot until supported stop evidence or the fixed deadline. Engineering Git commands additionally retain an inherited effect lock and an independent process deadline, so an observer cannot infer an absent effect while an orphan Git operation still owns its lock. Git and HTTP work receive cancellation, and file loops stop before further reads or writes.

Filesystem synchronization and durable effect cleanup must finish before their lock is released. Observing a candidate ref does not establish that the original runtime stopped; candidate recovery receives a separate bounded reservation after the original deadline. Remote provider computation and billing may continue after the client disconnects; those charges remain unknown.

### Read the account

The **Execution allowance** panel shows charged and reserved allowance, remaining attempts and capacity, reported provider charges, and unknown monetary holds. It contains no restricted job identifiers. Accounting begins at the recorded activation time; earlier unmetered activity remains explicit. An older execution that may still be running temporarily blocks new admission, and the panel explains that hold without inventing past consumption. Local infrastructure cost is unmeasured.

## Set a policy without resetting usage

`COFORM_EXECUTION_LIMITS` is an optional API configuration object. Its initial account defaults accept `runtimeLimitSeconds`, `generationLimit`, `concurrencyLimit`, `currency`, and `limitMinor`. A separate positive `providerReservationMinor` configures the potential provider charge held for each document or shared-response dispatch. Monetary values use integer minor units of the configured currency. No prices or potential-charge estimates are supplied by Coform.

Existing accounts retain their policy and counters after environment edits or restarts. An installation administrator can update their limits with `PUT /api/engagements/:id/budget/policy`. The request binds the current account revision and cannot erase recorded usage or lower limits beneath existing charged/reserved allowance.

For the private local installation, the helper authenticates Alex's installation administrator session:

```sh
node --import tsx scripts/execution-policy.ts show eng-northstar
```

Save that JSON as `data/execution-policy.json`, edit the intended limits, and apply that exact revision:

```sh
node --import tsx scripts/execution-policy.ts set eng-northstar data/execution-policy.json
```

If concurrent execution changed the account revision, inspect it again before applying a new policy. The command does not configure a provider, create work, authorize staging, or change prior usage.

## Provider usage and verification

A missing provider follows a bounded preflight path: it records the blocker, releases its undispatched reservation, and consumes no model attempt. Paid dispatch additionally needs a positive explicit `limitMinor` on the persisted account, a positive `providerReservationMinor`, and configured provider credentials/model. Configuring credentials alone is insufficient.

The current model adapter reports token counts when available and provider monetary cost as unknown. An unknown charge retains its monetary hold and prevents further provider dispatch until an attributed receipt settles it. Local delivery can still use its own runtime/attempt allowance because it has no model-provider charge; its infrastructure cost remains unmeasured. Delayed provider receipts or overages mean this is an admission policy, not an exact final-bill guarantee.

The [reservation decision](adr/0003-execution-reservations.md) defines the accounting transitions and failure cases. The [implementation status](implementation-status.md) records actual verification. Native subscription accounting, shared parent/delegation pools, general fair scheduling, and complete provider billing conformance remain separate implementation work.
