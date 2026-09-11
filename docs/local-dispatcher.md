# Local durable dispatcher configuration

[Documentation](README.md) · [Current status](implementation-status.md)

Configure a stable dispatcher identity so consumer progress and pending work survive API and worker restarts. [ADR 0010](adr/0010-durable-dispatcher-progress.md) explains the scheduling boundary.

## Configure a stable consumer

Run `pnpm setup:local` for new source checkouts and before upgrading an existing local installation. It preserves existing credentials and settings, adding a stable local dispatcher identity only when neither dispatcher setting exists. Later setup runs retain that exact identity. Partial, malformed or mismatched configuration fails without replacing it.

The API reads `COFORM_DISPATCHER_BINDINGS`, a strict JSON array of at most 32 unique bindings. The workflow worker uses the same array and selects one entry through `COFORM_DISPATCHER_CONSUMER_ID`. `TEMPORAL_NAMESPACE` must explicitly match that entry. An API without configured bindings registers no consumers; the workflow worker requires its explicit configuration before connecting to Temporal. Compose passes the shared settings to both services through `.env`.

### Binding fields

Each binding contains `schemaVersion: 1`, stable `consumerId`, `installationId` and `logicalTemporalTargetId`, the actual namespace, and these fixed first-profile values: `taskQueue: coform-delivery-v1`, `workflowType: prepareDeliverable`, `workflowIdentityVersion: prepare-v1`, `profileVersion: document-ready-v1`.

### Preserve identities across restarts

Local setup creates installation and logical target IDs once for the retained local stores. Preserve `.env`, PostgreSQL data and Temporal data together. Do not regenerate those IDs after a restart or point an existing consumer at a different logical Temporal target. External targets need explicit operator-supplied identities; local setup does not guess them from an address. This profile has no consumer reset or target-migration command.

### Upgrade the API and worker together

When upgrading an older installation, stop its workflow workers before replacing the API and worker together. All outbox writers must use the transaction-held publication lock before persistent consumption is enabled. Fresh configured consumers scan retained history from zero once, preserving pending work atomically. Upgrading does not delete history, reset allowance counters or replace effect journals.

### Authority and pending work

Internal dispatcher state and bookkeeping routes require the workflow service credential. A browser session cannot use them. Pending work can remain Ready while admission is denied; the queue will reconsider it after its persisted delay without needing another Ready event. Changing current authorization or allowance must still use the existing applicable controls.

## Recorded installation behavior

<details>
<summary><strong>Recorded milestone evidence</strong></summary>

The durable dispatcher is installed and ADR 0010 is closed. Its [installation record](../artifacts/dispatcher-installation-verification.json) binds image `sha256:0270c7e4243ae3ffde54a4d3d933462d4507e10d8d5c84c04aff7277a5603b44` to 665 source checks, strict checks/builds across 15 packages, 183 PostgreSQL cases, the 136-case engineering boundary proof, three isolated recovery stories and all 49 browser/service scenarios in 366.482212 seconds. The [preceding ADR 0009 installation](../artifacts/dependency-installation-verification.json) remains historical evidence.

</details>

The installed API restart retained the exact consumer at cursor `732`; after browser activity, worker restart retained cursor `778` with no pending work. The original accepted business records, operations, runtime registrations and allowance history remained intact. The final evaluation account was revision 163 with 3,900/4,500 charged runtime seconds and 28/30 attempts, zero active/reserved allowance and no unknown-money holds. Policy was unchanged: configured browser operations added 270 seconds and two attempts, while missing-provider and isolated recovery paths charged nothing. These counters are charged allowances, not measured execution time or infrastructure cost.

## Reproduce recovery verification

With `.env` configured and local PostgreSQL and Temporal healthy, run:

```sh
pnpm verify:dispatcher
```

This runs the adopted budget-restart, accepted-start ambiguity and queued-authority scripts serially. Each creates its own PostgreSQL schema, Temporal namespace, explicit consumer binding, HTTP listener and worker processes, then records cleanup. The scripts create synthetic human sources and conditions through the public API; the authority fixture alone removes a source-channel membership under its engagement lock. Workers receive no provider credentials. The retained installation's data, consumer and allowance policy are not modified.

The command writes [dispatcher-recovery-verification.json](../artifacts/dispatcher-recovery-verification.json) only after all three fresh child records pass, including cleanup. Individual records and sanitized failure logs use their corresponding `dispatcher-budget-restart`, `dispatcher-ambiguity` and `dispatcher-authority` artifact names. Later runs replace those current proof records; the first draft runs remain under [dispatcher-initial-recovery](../artifacts/dispatcher-initial-recovery/). Do not run this command concurrently with other API/PostgreSQL integration verification. These isolated proofs remain separate from the installed image and browser evidence linked above.
