# Installation activation after an older backup

The supported target is a stopped, source-available Linux installation with
PostgreSQL 18, private filesystem stores, and the persisted SQLite Temporal
profile in `deploy/compose.yaml`. Recovery requires the original external
installation control directory and exact physical identities. Hard-loss recovery
without that authority and successive restore generations are not certified by
the present rehearsals.

**Status:** the database reconciliation, workflow namespace, and reviewed
filesystem progression substeps below are implemented and independently tested.
The operator command that joins them, rotates credentials, verifies every new
service binding, and activates the complete replacement is still being built.
Do not treat a substep receipt as permission to start an installation. Continue
to use [local recovery](local-recovery.md) for private capture, quarantine, and
isolated restore rehearsal.

## A private decision before any retirement

The final operator review must bind one immutable plan to:

- The separately retained archive checksum, staged restore identity, original
  lifecycle generation and proposed successor generation.
- The current source filesystem inventory and database physical identity,
  security authority, complete accounting, operation receipts, collaborative
  document updates, and dispatcher state.
- The replacement database physical identity and its verified archive restore.
- Explicitly listed work, operations, histories, and configuration changes made
  after the selected backup. Source bytes and original intents remain retained;
  lost work is never presented as successfully delivered or automatically replayed.
- The exact current OIDC, GitHub allowlist, provider, repository and environment
  configuration. An archived source allowlist cannot replace current revocations.
- New service credentials, replacement paths, dispatcher consumer, workflow
  namespace, container mounts, and the host paths visible to every service.

The plan and snapshots contain private team data and credentials. They belong
in an operator-owned directory with mode `0700` and regular files with mode
`0600`. Public release evidence may contain outcomes and checksums, never the
plan, database URL, identity list, artifact bytes, or credential values.

## Database reconciliation implemented

`scripts/recovery/activation-state.ts` builds a review plan using bounded,
read-only PostgreSQL transactions. It does not run migrations on the source.
The snapshot records the PostgreSQL system identifier, database OID and name,
schema version, entity bodies, identity provenance, relational table checksums,
and outbox sequence frontier. Unsupported versions, inconsistent entity indexes,
oversized inventories, changed state, and physical identity mismatches fail closed.

Each restored engagement needs a current source human administrator with an
identity. Current memberships, channels, participation policies, their actors,
and immutable imported-source and source-binding revocations are carried forward
within restored scopes. Missing historical authorities are revoked, disabled,
or archived. Scope changes, conflicting identity ownership, or changed historical
revocations require resolution before activation. Login identities become exactly
the current source projection; their original creation times are preserved. The
private archive retains historical identity provenance, including deleted identities.
Sessions and pending login transactions are cleared, pending invitations are
revoked, and accepted invitation provenance remains in the restored database.

All current accounting is retained, including reservations for work created after
the backup. Currency, accounting origin, reservation identity, original cost and
dispatched worker/deadline cannot change. Aggregate money, runtime, generation,
concurrency and unknown-usage counters must agree with all current reservations.
Undispatched reservations can be released. Dispatched reservations become uncertain
and retain unknown monetary holds and their original fixed deadlines. No provider
receipt or immutable execution intent is rewritten.

Ready work is blocked, running or queued work is stopped, grants are revoked,
dispatched effect attempts remain uncertain, and pending dispatcher work is
cleared. Newly allocated outbox sequences are greater than both histories, so an
old dispatch identity cannot be reused. The transaction records an immutable
operation receipt. A retry checks the source again and returns that receipt;
interrupted sequence allocations are never rolled back or reused.

This transaction is one stage. Its caller must independently verify the archive,
source lineage, stopped processes, configurations and replacement lifecycle. It
must not use the general application database constructor for source inspection,
because that constructor applies migrations.

`activation-database.ts` provides that migration-free operator connection. It
permits only explicit private loopback bindings, requires a distinct
`coform_restore_<suffix>` replacement database, sets source sessions read-only,
and bounds connections and queries. Cancellation closes an outstanding request
and rolls back its transaction; the overall deadline also closes the connection.

`activation-dispatcher.ts` then creates the generation's new consumer only after
the exact database reconciliation receipt exists. Its initial cursor is above
both histories and all reconciliation events. A conflicting existing consumer
cannot be adopted, and retries never rewind progress. The API's new allowlist
contains only this generation binding. The PostgreSQL rehearsal verifies that
archived ready events yield no dispatch, while a later explicit readiness decision
enters the new workflow generation normally.

## Source progression and physical targets implemented

The default `authorizeOfflineTargets` behavior still requires original source
bytes to equal the archive. A separate `SourceProgressionReview` input permits an
older backup only when a complete current inventory is pinned and the original
lifecycle has already been permanently retired under the same operation and
activation-plan digest. Retries require that exact decision.

The reviewed current source inventory must still match. Every restored file must
still equal the trusted archive. Source and replacement Git directories, roots,
effect locks and staging locations retain exact physical identity checks. The
existing kernel-lock fencing and immutable group commit apply. Original operation
intents remain unchanged; uncertain historical effects are inspected, never repeated.
This data-target substep does not activate API, Temporal or provider processes.

## Workflow namespace implemented

`scripts/recovery/activation-temporal.ts` retains the restored historical
namespace and creates `coform-recovery-<generation UUID>` for future work. The
new namespace is owned by the exact private plan and operation; another plan
cannot adopt it. Namespace cache propagation is retried only for `NOT_FOUND`,
within the same deadline. Existing workflows of any state or schedules block
activation. The operation never starts a worker, resets a historical workflow,
or invokes a provider.

The endpoint is restricted to loopback. Its caller must prove the endpoint is
the isolated server mounted on the verified restored Temporal directory. Namespace
ownership and empty visibility counts are observations, not a process fence;
the replacement workers remain stopped and unconfigured throughout preparation.
The pinned Temporal CLI `start-dev` server is the existing single-host profile,
not certification of a separately operated production Temporal cluster.

`activation-temporal-container.ts` binds the RPC endpoint to a new owned Docker
container. It verifies the pinned image identity, exact command, user, private
filesystem identity and mount, loopback port, plan labels, and one-CPU/512-MiB
limits. It never pulls images or adopts installed containers. Safe abort can stop
only this exact owned server; persistent files and the retired generation remain
intact. The real rehearsal also checks stop/restart without changing its physical
binding or losing the archived run.

Recovery commands explicitly use the local Linux Docker Unix socket at
`/var/run/docker.sock`; remote Docker contexts and rootless socket layouts are
outside this initial profile. Archive verification and source inventories share
the caller's overall deadline and cancellation signal, including each bounded
file read, instead of receiving a new independent timeout for every pass.

Before any of these mutations, `activation-inventory.ts` verifies every staged
byte, executable mode, private ownership and directory, the archive marker, and
the database dump against the separately pinned checksum. Post-mutation retries
must use the corresponding immutable phase receipts, since starting Temporal
legitimately changes its restored database files.

## Replacement configuration compiler implemented

`scripts/recovery/activation-configuration.ts` reads the stopped installation's
current private configuration files. The operator explicitly selects the files
for each service: API, runner, workflow, realtime, and each installed optional
worker. Conflicting or duplicate assignments are rejected. The API's inline
engineering metadata and the engineering worker's configuration-file path must
remain separate service selections. Ambient shell credentials are never a
fallback.

Compilation generates distinct service, harness, engineering and delivery
credentials once. The API and each corresponding worker receive matching
authority, while workers receive only the configuration they require. Current
OIDC settings, GitHub repository/revision/path/audience restrictions and their
selected credentials are retained. Archived source access restrictions never
replace current settings. Seed-token sign-in and maintenance authority
are refused. The outer activation plan must also prove that each restored
engagement has a usable current administrator for the selected OIDC issuer.

Declared mounts map durable paths into `staged/roots/<root-id>`. Engineering and
delivery physical configuration, metadata and revisions must still match the
archive. Changed bindings require a separate reviewed migration. Host endpoints
are explicit loopback origins. The web distribution is an explicit canonical
current build directory containing `index.html`; the outer plan pins the full
application and asset inventory separately. The dispatcher must be the exact
successor derived from the current workflow selection and new generation.

The compiler returns bounded, serializable service environments and JSON files
named `<service>.environment.json` and `<service>.configuration.json`, with a
digest covering the result. These are private plan contents, not shell scripts
or dotenv files. The coordinator writes them only under the new
`staged/activation-configuration/` directory and starts processes using the exact
environment records. Compilation itself writes nothing and starts no services
or providers. Retries reuse the immutable compiled plan instead of generating
another set of credentials. Reads obey the caller's deadline and cancellation
signal.

The initial recovery profile supports the API coding provider and an absent or
empty initialized native harness. Any retained native session, partial creation,
worktree or account-profile entry in either source or staged harness state is
refused. Native records contain source-absolute paths and saved provider account
state; changing the harness directory alone cannot safely migrate them. Their
bytes remain in the archive and source for a dedicated migration. They are never
cleared, rewritten or replayed to make activation pass.

## Remaining activation orchestration

1. Verify all private plan inputs and stopped-service/process/database checks,
   with one overall deadline and cancellation signal. No open source inspection
   connection may be mistaken for a foreign writer or left active during preflight.
2. Retire the original lifecycle permanently, then prepare its sole inactive
   successor. All old processes and externally supervised jobs must already be
   stopped; cooperative generation guards do not cancel a dispatched provider call.
3. Authorize physical data targets using the reviewed current source inventory.
   Reconcile the restored PostgreSQL database atomically. Preserve proof linking
   its pre-mutation state to the verified custom-format archive.
4. Start only an isolated restored Temporal server, prove its image, owned
   container identity, loopback port and exact bind mount, then create and inspect
   the fresh generation namespace. Retain old histories for inspection.
5. Publish private replacement configurations using current security/source
   allowlists, exact restored paths, a new dispatcher consumer at the preserved
   outbox frontier, and newly generated API/runner, harness, engineering and
   delivery service credentials. Never write over original configuration or
   installation bindings.
6. Recheck all evidence and publish the complete activation receipt before
   activating the successor. Then an operator can start services with the exact
   new configurations and perform human sign-in and reviewed-work acceptance.

After retirement, failure or cancellation leaves the old installation permanently
fenced and the replacement inactive. Resume the same immutable plan; do not remove
retirement records, invent new identities, or restart an old provider attempt.
The final command needs interruption rehearsals at every irreversible boundary,
followed by a real operator engagement and recovery walkthrough.

## Reproducible isolated evidence

These commands use only disposable fixtures. Set the PostgreSQL variable privately
to an explicitly isolated loopback PostgreSQL 18 server; the test creates and drops
unique databases. It never points at installed Coform data.

```sh
node --import tsx scripts/recovery/activation-state.test.ts
node --import tsx scripts/recovery/authorize-targets.test.ts
node --import tsx scripts/recovery/activation-configuration.test.ts
COFORM_TEMPORAL_RECOVERY_TEST=1 node --import tsx scripts/recovery/activation-temporal.test.ts
pnpm exec tsc -p scripts/tsconfig.recovery.json --noEmit
```

The database test requires `COFORM_ACTIVATION_TEST_DATABASE_URL`; without it the
actual PostgreSQL case is skipped. Its fixture covers post-backup permission and
identity revocation, source revocations, unknown cost holds, corrupted accounting,
transaction interruption and retry, changed collaborative state, cancelled or
oversized inspection, and source immutability. The Temporal test uses the cached
pinned Compose image, stops a private server before copying its SQLite files,
verifies the original workflow run on the replacement, and rejects a conflicting
or already used new namespace. Temporary containers and data are removed afterward.
