# Reviewed application upgrade

This command implements a stopped-source checkpoint and separate maintenance API
rehearsal for an exact reviewed schema-4-to-schema-4 release pair. It does not
perform a rolling upgrade or replace installed services. A verified candidate,
an operator promotion decision, and an actually reopened installation are three
different states. Complete installed promotion and independent operator
acceptance remain separate release evidence.

Use the stock pinned PostgreSQL 18, private Linux filesystem and single Compose
project profile. Both releases must have independently verified
[release packages](release-packaging.md). All four installed core services must
use the recorded original immutable image. The selected releases must retain the
same four migration files byte-for-byte. A human must review entity and service
configuration compatibility; the schema number alone does not establish it.

The current [recovery inventory](recovery-inventory.md) must identify every core
service, installed host supervisor, durable store and original lifecycle binding.
Keep the original containers and configuration intact throughout the rehearsal.
Host supervisors additionally require the reviewed original checkout and web
build. Upgrade tooling does not rebuild or replace those host supervisors.

The operator must own the private configuration, evidence and application paths
and have sufficient Linux `/proc` visibility to inspect all processes. Run from
an operator directory outside captured data and application roots, with no parent
shell or package-manager process holding those paths. Normal non-root host
visibility is not assumed, and the production CLI has no visibility bypass.
Use the same exact local Docker engine and PostgreSQL client transport throughout.

## Prepare the review

Create an operator-owned mode-0600 request outside captured stores. The new
evidence directory must not exist. Supply the database URL through the named
private process environment variable; do not put credentials in command arguments
or public logs.

```json
{
  "version": 1,
  "directory": "/private/operator/upgrade-review",
  "currentPackage": "/private/releases/original",
  "candidatePackage": "/private/releases/candidate",
  "recoveryConfiguration": "/private/inventory/recovery.json",
  "candidateApiPort": 43101,
  "databaseUrlEnvironment": "COFORM_UPGRADE_DATABASE",
  "compatibility": {
    "currentRevision": "EXACT_ORIGINAL_COMMIT",
    "candidateRevision": "EXACT_CANDIDATE_COMMIT",
    "reviewer": "operator identity",
    "rationale": "Record the specific entity, execution and configuration compatibility review for this release pair.",
    "decision": "reviewed-forward-only",
    "entities": "preserve-authority-accounting-and-recorded-operations",
    "configuration": "preserve-service-authority-and-physical-bindings"
  }
}
```

Use full hexadecimal commit IDs. Add `sourceWebDistDirectory` when host
engineering/delivery supervisors are installed. Select a free candidate port
different from the original API's loopback port. The private request and resulting
plan contain authority and paths and must not become public evidence.

From the independent operator directory, invoke the trusted tooling directly:

```sh
upgrade() {
  /absolute/node --import /absolute/tooling/node_modules/tsx/dist/loader.mjs \
    /absolute/tooling/scripts/release/upgrade-cli.ts "$@"
}
upgrade plan --request /private/operator/upgrade-request.json
```

Record the tooling revision/runtime and retain the returned plan digest separately.
Review `UPGRADE-PLAN.json`. This first step reads the live installation and makes
no service or database changes. Every command accepts `--timeout-seconds 1..3600`
(default 300) and cancellation. A timeout does not authorize repeating startup.

## Stop, checkpoint and rehearse

1. Close the team maintenance window and stop **all** API, realtime, runner,
   workflow, harness, engineering and delivery writers, plus persisted Temporal.
   Keep PostgreSQL available for the bounded owner connection. Prevent supervisors
   or operators from restarting writers during the window. Retain original
   container identities; do not use Compose `down` or recreate them.
2. Accept the exact plan and create the complete pre-start checkpoint:

   ```sh
   upgrade checkpoint --directory /private/operator/upgrade-review \
     --accept-digest PLAN_DIGEST --quiesced \
     --postgres-container EXACT_ORIGINAL_POSTGRES_CONTAINER
   ```

   The command verifies stopped services, process visibility and absence of other
   database clients. It creates `original-release-archive`, verifies the dump and
   complete filesystem inventory, and compares logical database snapshots and
   trusted PostgreSQL schema fingerprints before/after capture. Only then is
   `CHECKPOINT.json` published. Retain its digest and archive checksum separately.
   An interrupted unreceipted archive is not adopted; preserve it and prepare a
   fresh review directory after resolving the interruption.
3. Review the checkpoint, then explicitly start its separate candidate:

   ```sh
   upgrade start --directory /private/operator/upgrade-review \
     --accept-digest CHECKPOINT_DIGEST \
     --postgres-container EXACT_ORIGINAL_POSTGRES_CONTAINER
   upgrade status --directory /private/operator/upgrade-review
   ```

   The command records its immutable start intent before Docker creation. That
   publication conservatively closes ordinary rollback. The candidate uses the
   verified new image, original authority and exact data mounts, a read-only
   image filesystem, bounded private temporary storage and a separate loopback
   port. It runs only the API with `COFORM_INSTALLATION_MAINTENANCE=true`.
   Original services remain selected and stopped. No provider, runner, dispatcher
   or delivery worker is started as a health check.
4. Once its health endpoint is available, finish verification:

   ```sh
   upgrade verify --directory /private/operator/upgrade-review \
     --postgres-container EXACT_ORIGINAL_POSTGRES_CONTAINER
   ```

   This verifies maintenance health (`ready:false`) and closed sign-in, business
   and streaming routes, durably records that observation, **stops the candidate**,
   and compares all retained data. Forward verification permits only differences
   in the `entities.updated_at` column. Every entity body/index, other relational
   row, sequence, schema property, permission, execution hold, operation receipt
   and captured file must remain unchanged. This permission is never used for
   original-release restore eligibility. A crash after stopping can resume from
   the exact candidate-bound health receipt without restarting the candidate.

`CANDIDATE-VERIFIED.json` is evidence about this release pair and stopped state.
Unknown cost/operation records are retained, never converted into successful or
unexecuted work. Review domain and user journeys separately before reopening.

## Explicit promotion and reopening

```sh
upgrade approve-promotion --directory /private/operator/upgrade-review \
  --accept-digest VERIFICATION_DIGEST --reviewer 'operator identity' \
  --postgres-container EXACT_ORIGINAL_POSTGRES_CONTAINER
```

The command rechecks the verified image and stopped state, publishes
`PROMOTION-APPROVED.json`, and generates two private Compose JSON overrides. It
does not execute Compose. The approval permanently closes the narrow pre-opening
restore bridge, even if the later operator procedure is interrupted.

Use the exact existing project, environment files and Compose overlays. Append
`promotion-maintenance.compose.json`, render `compose config` privately, and
confirm that core image IDs match the receipt and existing authority/physical
bindings are retained. Then explicitly replace **only** the API using
`up -d --no-deps --no-build --pull never api`. Keep all workers and realtime
stopped. The promoted API remains in maintenance even on an active generation.

After verifying its maintenance health and current data, record a separate human
decision before **replacing the appended maintenance override** with
`reopen-api.compose.json` and explicitly replacing only the API again. Keep the
original base/environment/source overlays; do not include both generated upgrade
overrides. The reopen override does not set the maintenance variable, restoring
the original ordinary inventory profile. Check sign-in, current revocations, documents/artifacts, budgets,
history and recorded delivery outcomes. Only after those checks may the operator
start the reviewed new runner, realtime, Temporal/workflow and any separately
upgraded host supervisors. Startup does not authorize a new delivery decision or
manual replay of an uncertain invocation. Record actual service identities and
refresh the ordinary recovery inventory at the new source revision after the
maintenance setting is removed entirely from the effective API environment.

These manual replacement/reopening steps require their own recorded execution
and acceptance evidence. Generating the overrides does not demonstrate that an
installed upgrade was completed.

## Failure and the narrow original-release bridge

Preserve all records and keep traffic/workers closed. Use `upgrade stop` to stop
only the exact recorded candidate. Repeating `start` is refused. A candidate
replaced at the same name is refused once its Docker ID has been recorded.

```sh
upgrade stop --directory /private/operator/upgrade-review
upgrade restore-proof --directory /private/operator/upgrade-review \
  --postgres-container EXACT_ORIGINAL_POSTGRES_CONTAINER
```

`restore-proof` succeeds only before promotion approval, with original containers,
configuration and lifecycle still intact, and **every** complete database value
(including timestamps), schema fingerprint and captured byte unchanged from the
pre-start checkpoint. A successful API startup commonly rewrites service metadata
timestamps and therefore fails this stricter proof. That case requires forward
repair or a separately implemented compatibility path. Do not restart an old
image against candidate-mutated data, even when its SQL version remains 4.

When the proof succeeds, retain `ORIGINAL-RELEASE-RESTORE.json`, the original
archive and original release package. Use the existing fenced
[restore activation](recovery-activation.md) workflow with that original release
for archive, stopped source and replacement. It must still create a distinct
target, reconcile current authority/accounting, retire the original generation,
and activate a successor. This command does not waive any of those checks,
rewrite original effects, restart the old generation, or activate restored data.

The archive's PostgreSQL dump omits SQL ownership/ACL restoration. Accordingly,
the tool actively refuses custom SQL grants/owners, RLS, policies, extensions,
types and additional schemas rather than silently discarding that authority.
The supported guarantee is application authority on the stock profile; roles and
cluster administration remain outside this archive. Capture-owned reads honor
the overall deadline; database adapters are constructed with the same limits.

## Reproduce the isolated evidence

```sh
COFORM_UPGRADE_CURRENT_PACKAGE=/private/verified-original \
COFORM_UPGRADE_CANDIDATE_PACKAGE=/private/verified-candidate \
  node --import tsx --test scripts/release/upgrade.test.ts
```

This opt-in fixture requires the supported UID/GID 1000 mapping, local Docker and
the cached pinned PostgreSQL/Temporal images. It creates and removes its own
Compose project, database and filesystem roots. The APIs use actual old/new
verified images and PostgreSQL/Temporal storage. Other workers remain created and
stopped; no provider account is contacted. Foreign-host `/proc` inspection is an
explicit fixture injection, not host privilege certification.

The failed-start case holds PostgreSQL's migration lock after the final production
preflight, interrupts the candidate before initialization, proves complete state
unchanged, stages the archive and restores PostgreSQL into a distinct database.
Opaque historical unknown-cost/revocation/operation samples prove unchanged row
preservation; budget-domain correctness has separate activation tests. This
fixture proves archive restoration and bridge eligibility. The separate
[core successor rehearsal](../artifacts/container-successor-verification.json)
now starts the exact original image through normal successor activation, verifies
all four recovered core services and preserved real budget/authority state, then
captures, verifies and stages another complete stopped-service backup. Follow the
[reviewed container launch procedure](./container-recovery-launch.md) for that
supported topology. These disposable fixtures do not reopen an installed team or
establish independent operator acceptance.

The additional [promotion and reopening rehearsal](upgrade-promotion-verification.md)
applies the reviewed overrides to the disposable original Compose project,
starts all four services on the candidate image, checks complete state and
service-authority preservation, then verifies another archive. Enable it with
`COFORM_UPGRADE_PROMOTION_TEST=1`; it retains the separate operator-acceptance gate.
