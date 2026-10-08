# Inspect the effective recovery inventory

`pnpm recovery:inventory` generates private recovery configuration from six
explicit local Compose containers and optional explicitly selected Linux host
engineering/delivery processes. It reads the installation; it never starts,
stops, edits or provisions installed services, credentials, data or repositories.
Generation can run while the services are active. Archive capture still requires
every writer to be stopped and the normal PostgreSQL/process preflight to pass.

The supported profile is `linux-compose-private-team@1`: this repository's six
core Compose services on their dedicated default project network, PostgreSQL 18
on one loopback port, the persisted Temporal development server, and the guarded
production Node host launchers for optional engineering/delivery. Private OIDC
configuration and an active external installation lifecycle binding are required.
Native harness installations, extra mounts, custom process overrides, missing
configured stores, remote storage and unknown durable settings are refused.
The generator never invents empty replacements for missing state.

## Select exact authorities

Create an operator-owned mode-0700 parent outside the source checkout, captured
stores and external lifecycle control directory. Save a mode-0600 selection file
there. `directory` must be a new child for initial generation. The six identities
are actual existing container names or IDs, not service-name discovery queries.
`sourceCheckoutDirectory` is the exact source release used by the installation.

```json
{
  "version": 1,
  "installationId": "my-private-installation",
  "project": "coform",
  "directory": "/srv/private-operator/inventory-001",
  "sourceCheckoutDirectory": "/srv/coform-release",
  "sourceRevision": "0123456789012345678901234567890123456789",
  "sourceReleaseAttestation": "operator-reviewed-image-correspondence",
  "containers": {
    "api": "coform-api-1", "runner": "coform-runner-1",
    "realtime": "coform-realtime-1", "workflow": "coform-workflow-worker-1",
    "postgres": "coform-postgres-1", "temporal": "coform-temporal-1"
  },
  "hostSupervisors": [],
  "operatorConfigurationFiles": [
    "/private/new-team/.env",
    "/private/new-team/.env.sources",
    "/private/new-team/compose.sources.yaml",
    "/private/new-team/.coform-team-storage.json",
    "/private/new-team/.coform-team-storage.yaml",
    "/private/new-team/.coform-team-storage.intent.json"
  ],
  "databasePasswordEnvironment": "COFORM_BACKUP_PASSWORD",
  "limits": {"maxBytes":10737418240,"maxEntries":100000,"timeoutMs":600000}
}
```

`operatorConfigurationFiles` is optional and accepts at most 20 exact private
files. Select only files that exist in your profile; omit GitHub or bind-storage
entries when they are not configured. Include the private OIDC setup input if it
remains retained outside these files. Each selected file becomes a standalone
configuration root without traversing its parent checkout. These bytes are
retention and change-detection evidence, not an alternative to the actual service
environment. Changing them invalidates inspection until an explicit refresh.

The source-release attestation is an explicit operator assertion. Inspection pins
the actual Docker image ID and container configuration; it does **not** certify
that image bytes were built from the selected Git revision. Retain and review the
separate release packaging evidence before making that assertion. Do not claim a
successful inventory check proves application startup or image/source equivalence.

When an optional host worker is configured by the API, add its actual **Node
service process PID**, not its shell/pnpm parent, and all exact private source
environment files. Both worker types use this shape:

```json
{
  "service": "engineering",
  "pid": 12345,
  "checkoutDirectory": "/srv/coform-release",
  "environmentFiles": [
    "/srv/coform-release/.env",
    "/srv/coform-release/data/engineering/worker.env"
  ]
}
```

Use `service: "delivery"` for the delivery process and its own environment file.
Each must run as the recovery operator, with readable `/proc` records. The actual
process environment, executable digest/inode, boot ID, start time, cwd and command
are observed. Every effective credential must match the explicitly selected source
files; ambient-only credentials are refused. Store a privately supplied provider
key in its selected worker environment file through normal operator configuration
before observing that process. Conflicting source assignments are refused, even
if a shell would otherwise choose one. The compiler does not adopt a reused PID.

The generator captures whole API and runner store mounts separately, even when
both containers use `/app/data`; it resolves each service's working-directory
defaults in its own mount namespace. It captures the whole dedicated Temporal
home and every configured worker data/journal root, effect-lock parent, repository,
and staging root. Private standalone source environment/JSON files are captured
without traversing the checkout or `node_modules`. The external lifecycle control
directory remains outside the archive. PostgreSQL is represented by its exact
loopback database binding and later logical dump, not a copied live data volume.

## Generate, stop writers, check, capture

```bash
pnpm recovery:inventory generate --selection /srv/private-operator/selection.json
pnpm recovery:inventory check --config /srv/private-operator/inventory-001/recovery.json
```

Review the private generated `recovery.json`, per-service `.env` files and
`inspection.json`. Raw container observations are also private files in that
directory. They contain credentials and must never be committed, attached to an
issue or placed in a web artifact directory. Successful CLI output contains only
an inspection ID and counts. All private files are owner-only; cancellation or a
failed command leaves an explicit incomplete-refresh marker.

Then stop the actual writers under the maintenance procedure in
[local recovery](local-recovery.md). Leave PostgreSQL running for the dump.
Normal container stop/start state changes do not invalidate its authority digest.

```bash
pnpm recovery:inventory check --config /srv/private-operator/inventory-001/recovery.json --stopped
node --import tsx scripts/recovery/cli.ts preflight --config /srv/private-operator/inventory-001/recovery.json --postgres-container coform-postgres-1
node --import tsx scripts/recovery/cli.ts capture --config /srv/private-operator/inventory-001/recovery.json --destination /srv/private-backups/backup-001 --revision <reviewed-source-revision> --quiesced --postgres-container coform-postgres-1
```

`--stopped` checks the selected writer containers and observed host processes. It
does not certify that no unlisted writer exists, prevent a service restart or
replace full process/PostgreSQL quiescence checks. Source image/configuration,
mount, selected source file or generated snapshot changes invalidate the current
inspection. Capture also requires its source revision to match the inspection's
reviewed release. Commands use only the local Docker socket, ignoring remote
Docker contexts and `DOCKER_HOST`.

## Refresh current authority explicitly

```bash
pnpm recovery:inventory refresh --selection /srv/private-operator/selection.json
```

`refresh` takes an exclusive lock, writes a durable pending marker, observes the
selected authority again, publishes private snapshots, rechecks sources, publishes
the manifest last and only then removes the pending marker. Any interrupted or
partially published refresh blocks capture and activation. Resolve the cause and
rerun explicit refresh; do not remove the marker or edit individual snapshots to
make a check pass. A changed capture topology needs a new inventory directory and
a reviewed recovery configuration.

A stopped host process can be refreshed only from its prior actual observation,
with the same selected PID/process evidence, unchanged source files and unchanged
retained host snapshot. Changing credentials or configuration while that process
is stopped cannot prove what it used: start the properly configured worker under
the normal authorized maintenance procedure, select its new actual PID, observe
it, then stop it again before capture. The inventory command never starts it.
Do not resurrect an old process just to satisfy a check after source retirement.

An archive references the stable private manifest **path**, not an old frozen
credential digest. Activation reads the current source manifest and current
snapshots, checks actual selected container authority and unchanged source files,
and pins those current files in the immutable activation plan. Legitimate
post-backup credential/scope changes can therefore be reviewed without treating
archived credentials as current authority. A subsequent refresh changes that
plan's file evidence and must be reviewed before a new plan can be accepted.
Replacement-root inspection deliberately excludes this original-source pointer.

## Evidence and limits

```bash
node --import tsx --test scripts/recovery/inventory.test.ts
COFORM_INVENTORY_COMPOSE_TEST=1 node --import tsx --test scripts/recovery/inventory-compose.test.ts
pnpm exec tsc --project scripts/tsconfig.recovery.json
```

The first suite exercises per-service stores, private snapshots, partial refresh,
current credential checks, actual owned Linux worker processes, stopped/reused
PID handling, both optional worker inventories and cancellation. The Compose
suite creates six uniquely named disposable containers from cached pinned Node,
PostgreSQL and Temporal images, checks actual inspection/mounts, replaces one
container and verifies stale-authority refusal followed by explicit refresh.
It removes only its fixture project. It does not start the application or call a
provider, and is not installed-service/operator acceptance. Native session
physical migration, hard-loss recovery, arbitrary Compose overlays and remote
storage remain outside this profile.

## Subscription registration capture

For a configured ChatGPT subscription, the generator accepts the runner's exact
`COFORM_SUBSCRIPTION_CONFIG` and `COFORM_SUBSCRIPTION_DATA_DIR` together, plus an
optional observed engineering worker using that same store. The runner must have
one writable bind whose source and destination both equal the private credential
directory. API, realtime, workflow, delivery, PostgreSQL and Temporal must not
receive these settings or an extra credential mount.

Keep the credential directory separate from every captured root, lifecycle
control directory and source checkout. Do not select credential files in
`operatorConfigurationFiles`. Select the nonsecret prepared declaration,
`PREPARED.json`, service environment files and Compose overlay instead. The
generator adds a private `subscription-registration.json` snapshot and an explicit
`subscription` descriptor to `recovery.json`. The snapshot retains registration
identity and authority references; it excludes access tokens, refresh tokens, ID
tokens, pending login state and email. The metadata still contains private account
identifiers and must remain in the private archive.

Token refresh within the same authority does not invalidate the snapshot. A
connection change, disconnect or reconnection does: perform a complete explicit
inventory refresh before capture. Archive capture rechecks current registration
metadata before and after the database dump. The Linux process preflight also
checks the excluded credential directory for live writers. Generation and capture
never retire the source or change its registrations.

This inventory supports metadata-only capture, checksum verification and
quarantine staging. Continue with the separate
[fresh-owner recovery procedure](subscription-recovery.md) for reviewed source
credential retirement, a tokenless target and fresh sign-in before activation.
Its installed runner-only rehearsal includes a second clean archive; account and
Responses transport are synthetic, and human acceptance is still pending.
The separate [engineering recovery](../artifacts/subscription-engineering-installation-recovery-verification.json)
and runner-only upgrade rehearsals pass within their recorded profiles;
upgrade excludes optional host supervisors. [Subscription decommission](retention-and-decommission.md)
now consumes this complete descriptor through a reviewed implementation with
[focused auth/PostgreSQL proof](../artifacts/subscription-decommission-verification.json);
the [installed rehearsal](../artifacts/subscription-installed-decommission-verification.json) also passes. The credential root stays excluded
from archives and removal targets, and its redacted decommission tombstone is
permanently retained. Staging an archive never restores a usable subscription. Do not copy old
rotating token files into a replacement or attempt an automatic refresh.
