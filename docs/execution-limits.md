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

Existing accounts retain their policy and counters after environment edits or restarts. Sign in with your configured team OIDC account, select the engagement, and open **Settings → Agents & execution → Execution limits**. An authorized human administrator can review the current allowance revision, enter the intended limits, and choose **Save limits**. The request binds that revision and cannot erase recorded usage or lower limits beneath existing charged/reserved allowance. This uses your same-origin browser session; a fresh team needs no local seed token.

The following helper is only for the seeded development fixture. It authenticates Alex's local development session and does not apply to a fresh OIDC team:

```sh
node --import tsx scripts/execution-policy.ts show eng-northstar
```

Save that JSON as `data/execution-policy.json`, edit the intended limits, and apply that exact revision:

```sh
node --import tsx scripts/execution-policy.ts set eng-northstar data/execution-policy.json
```

If concurrent execution changed the account revision, inspect it again before applying a new policy. The command does not configure a provider, create work, authorize staging, or change prior usage.

## Reconcile an unknown provider charge

The same OIDC administrator opens **Settings → Agents & execution → Provider receipts**. The unknown-charge list contains only shared document, engineering and participation attempts whose original sources are still readable by that administrator. The aggregate allowance can contain additional private or inaccessible holds. Private harness accounting is deliberately excluded from this shared receipt route; this panel grants no private-session access. A legacy shared assignment whose original work revision changed without a complete retained source graph is also omitted rather than inferring historical access.

1. Wait for the execution to be confirmed stopped. An uncertain execution remains visible with a stop warning and cannot be settled by a financial receipt. Use the documented execution recovery procedure first.
2. Identify the exact execution and attempt shown in the panel. Obtain the final charge attributed to that attempt from the provider's billing evidence. Coform does not fetch invoices, estimate a charge, or independently certify your attribution. If the charge is missing or cannot be attributed, leave it unknown.
3. Choose **Review charge**, enter the actual charge in integer minor units of the displayed currency, and enter a nonsecret receipt reference. For USD, `125` means $1.25. Enter `0` only when the provider confirmed zero charge. Do not paste credentials or invoice contents. A reference is allocated once per engagement account; give each separately attributed charge a distinct reference.
4. Confirm that you reviewed the final charge for this exact attempt, then choose **Record provider receipt**. A changed allowance revision requires refreshing and reviewing again. If the response is lost, **Retry exact receipt** retains the original attempt, revision, amount, reference and idempotency key, including after navigation within this signed-in session. A later permission refusal does not prove the earlier request failed. Restore legitimate access or inspect the durable command receipt before attempting a separate correction.
5. Read the confirmation and switch **Show** to **Recorded charges** to inspect the immutable receipt, amount, recording actor and time. There is no receipt editing or automatic refund action. Incorrect recorded charges require operator investigation while preserving the original accounting history.

Only this attempt's monetary hold is released. Recorded runtime and attempts remain charged, other unknown holds remain, and a real overage is recorded even when it exceeds the configured admission allowance. Recording a receipt may permit already-ready provider work to run if all other policy checks pass. It does not authorize a delivery decision. Coform does not delete provider invoices or remote billing data.

The browser reads `GET /api/engagements/:id/budget/reconciliation?state=unresolved&page=0` (`reported` selects recorded charges), then posts `{expectedRevision,reservationId,observedMinor,receiptRef}` to `POST /api/engagements/:id/budget/provider-receipts` with its same-origin cookie and an `Idempotency-Key`. Both reads and writes require a current human administrator. Writes reauthorize the exact original execution context before returning even an already-recorded command receipt. The read returns 20 authorized attempts per page, with an inspection bound of 1,000 matching shared reservations, 20 MB of reservation records and ten seconds of authorization work; exceeding the bound returns an explicit unavailable state, not partial totals.

## Provider usage and verification

A missing provider follows a bounded preflight path: it records the blocker, releases its undispatched reservation, and consumes no model attempt. Paid dispatch additionally needs a positive explicit `limitMinor` on the persisted account, a positive `providerReservationMinor`, and configured provider credentials/model. Configuring credentials alone is insufficient.

The current model adapter reports token counts when available and provider monetary cost as unknown. An unknown charge retains its monetary hold and prevents further provider dispatch until an attributed receipt settles it. Local delivery can still use its own runtime/attempt allowance because it has no model-provider charge; its infrastructure cost remains unmeasured. Delayed provider receipts or overages mean this is an admission policy, not an exact final-bill guarantee.

The [reservation decision](adr/0003-execution-reservations.md) defines the accounting transitions and failure cases. The [implementation status](implementation-status.md) records actual verification. Native subscription billing and complete provider billing conformance remain separate work. Delegation caps and scheduling preserve the same charged leaf reservations; they do not duplicate provider charges or turn missing billing into zero.
