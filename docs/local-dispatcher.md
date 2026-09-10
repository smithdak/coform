# Local durable dispatcher configuration

The durable dispatcher is currently under implementation and verification. The running private image remains the completed dependency-plan milestone until a separate installation check passes.

Run `pnpm setup:local` for new source checkouts and before upgrading an existing local installation. It preserves existing credentials and settings, adding a stable local dispatcher identity only when neither dispatcher setting exists. Later setup runs retain that exact identity. Partial, malformed or mismatched configuration fails without replacing it.

The API reads `COFORM_DISPATCHER_BINDINGS`, a strict JSON array of at most 32 unique bindings. The workflow worker uses the same array and selects one entry through `COFORM_DISPATCHER_CONSUMER_ID`. `TEMPORAL_NAMESPACE` must explicitly match that entry. An API without configured bindings registers no consumers; the workflow worker requires its explicit configuration before connecting to Temporal. Compose passes the shared settings to both services through `.env`.

Each binding contains `schemaVersion: 1`, stable `consumerId`, `installationId` and `logicalTemporalTargetId`, the actual namespace, and these fixed first-profile values: `taskQueue: coform-delivery-v1`, `workflowType: prepareDeliverable`, `workflowIdentityVersion: prepare-v1`, `profileVersion: document-ready-v1`.

Local setup creates installation and logical target IDs once for the retained local stores. Preserve `.env`, PostgreSQL data and Temporal data together. Do not regenerate those IDs after a restart or point an existing consumer at a different logical Temporal target. External targets need explicit operator-supplied identities; local setup does not guess them from an address. This profile has no consumer reset or target-migration command.

When installing the completed implementation, stop older workflow workers before replacing the API and worker together. All outbox writers must use the transaction-held publication lock before persistent consumption is enabled. Fresh configured consumers scan retained history from zero once, preserving pending work atomically. Upgrading does not delete history, reset allowance counters or replace effect journals.

Internal dispatcher state and bookkeeping routes require the workflow service credential. A browser session cannot use them. Pending work can remain Ready while admission is denied; the queue will reconsider it after its persisted delay without needing another Ready event. Changing current authorization or allowance must still use the existing applicable controls.
