# Installation activation after an older backup

The supported target is a stopped, source-available Linux installation with
PostgreSQL 18, private filesystem stores, and the persisted SQLite Temporal
profile in `deploy/compose.yaml`. Recovery requires the original external
installation control directory and exact physical identities. Hard-loss recovery
without that authority and successive restore generations are not certified by
the present rehearsals.

**Status:** the complete source-available activation coordinator is implemented
with a real disposable PostgreSQL/Temporal rehearsal, including interruptions
at every irreversible phase. It retains current security and accounting, rotates
service authority, and verifies the replacement before publishing its active
generation. This is isolated integration evidence. Full Linux process inspection,
real OIDC sign-in, installed service startup and an independent operator engagement
remain required installation acceptance. No installed Coform service or state was
used in the rehearsal.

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
and immutable imported-source, source-binding and delegation revocations are carried forward
within restored scopes. Missing historical authorities are revoked, disabled,
or archived. Scope changes, conflicting identity ownership, or changed historical
revocations require resolution before activation. Login identities become exactly
the current source projection; their original creation times are preserved. The
private archive retains historical identity provenance, including deleted identities.
Sessions and pending login transactions are cleared, pending invitations are
revoked, and accepted invitation provenance remains in the restored database.

All current accounting is retained, including reservations for work created after
the backup. Currency, accounting origin, reservation identity, original cost and
dispatched worker/deadline and parent-allocation lineage cannot change. Immutable
delegation proposals, decisions, mandates, allocations and child invocation links
are preserved with current accounting; no parent cap creates a second money hold.
Restored delegation-parent pointers are removed, so old mandates cannot admit
children without a new human decision. Aggregate money, runtime, generation,
concurrency and unknown-usage counters must agree with all current reservations.
Undispatched reservations can be released. Dispatched reservations become uncertain
and retain unknown monetary holds and their original fixed deadlines. No provider
receipt or immutable execution intent is rewritten.

Ready work is blocked, running or queued work is stopped, grants are revoked,
dispatched effect attempts remain uncertain, and pending dispatcher work is
cleared. Newly allocated outbox sequences are greater than both histories, so an
old dispatch identity cannot be reused. The transaction records an immutable
operation receipt and exact post-transaction state digest. Dispatcher preparation
checks that digest and saves its own post-state digest atomically. A changed
replacement database before activation is refused, including after a crash between
a database commit and a filesystem receipt. A retry checks the source again;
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

## Operator activation command

Prepare a fresh empty PostgreSQL database named `coform_restore_<unique suffix>`
on the explicit loopback PostgreSQL 18 server. The name must differ from the
source. Supply its password through the private environment variable declared in
the capture configuration, never a command-line argument. Stage the trusted archive
with `pnpm recovery stage` as described in [local recovery](local-recovery.md).
Use a separate private directory outside installed stores and application checkouts.

Keep **all** original API, realtime, runner, workflow, harness, engineering and
delivery workers, Temporal, developer watchers, editors and externally supervised
jobs stopped. Every actual service container must be listed in `stoppedContainers`.
PostgreSQL remains running without other source or replacement client sessions.
The tool verifies stopped containers, PostgreSQL connections and Linux `/proc`
visibility, including files and working directories. Uninspectable processes are
a refusal. Operator attestation still binds the exact topology; a cooperative
lifecycle guard cannot revoke a provider invocation already dispatched elsewhere.

The recovery process must both own its private configuration/application/control
files **and** have sufficient visibility to inspect every Linux process. A normal
unprivileged account on a shared Linux host often cannot inspect root or other-user
processes; this remains a refusal. Simply using `sudo` on another user's private
installation also fails the ownership checks. A host operator must establish and
rehearse the same-ownership/full-visibility execution profile; this tool grants no
capabilities, changes no installed ownership and excludes no launcher PIDs.
The isolated namespace process test below does not certify that host privilege setup.

Launch planning and application directly from a separate operator working directory.
Use the reviewed Node executable and absolute loader/CLI paths. Change the original
shell's directory first, so its own cwd is outside every source/replacement store
and release directory; do not leave a shell, `pnpm`, editor or wrapper process
waiting with its cwd in the source checkout. Do not wrap this in a subshell whose
parent remains in the source. For example, with Node installed at `/usr/bin/node`:

```sh
cd /srv/coform-recovery/operator
```

The initial activation profile requires Temporal to have its own exact captured
root with only the `temporal` component. It preserves the complete pristine tree
before startup, then checks every non-Temporal byte on retries. Only the exact owned
Temporal container can establish that its SQLite files may legitimately change.
API/runner/artifact/configuration paths cannot point inside that mutable root.

Prepare a private JSON request with this shape (use actual absolute operator paths
and declared per-service configuration selections):

```json
{
  "version": 1,
  "archive": "/srv/coform-recovery/archive",
  "checksum": "<separately retained 64-character archive checksum>",
  "staged": "/srv/coform-recovery/replacement",
  "targetDatabase": "coform_restore_reviewed_20261007",
  "postgresContainer": "<actual PostgreSQL client container identity>",
  "sourceApplicationDirectory": "/srv/coform-release",
  "sourceWebDistDirectory": "/srv/coform-release/apps/web/dist",
  "applicationDirectory": "/srv/coform-release",
  "webDistDirectory": "/srv/coform-release/apps/web/dist",
  "temporalAddress": "127.0.0.1:27233",
  "endpoints": {
    "api": "http://127.0.0.1:23101",
    "runner": "http://127.0.0.1:23103",
    "realtime": "http://127.0.0.1:23102"
  },
  "environmentFiles": {
    "api": ["/srv/coform-recovery/inventory/api.env"],
    "runner": ["/srv/coform-recovery/inventory/runner.env"],
    "workflow": ["/srv/coform-recovery/inventory/workflow.env"],
    "realtime": ["/srv/coform-recovery/inventory/realtime.env"]
  },
  "timeoutMs": 180000,
  "maxDatabaseEntries": 10000,
  "maxDatabaseBytes": 8000000
}
```

Select the current per-service environment snapshots produced by
[effective inventory](recovery-inventory.md), as shown above. They resolve actual
container defaults such as the API artifact directory and runner journal path to
explicit host paths. Do not substitute the shared setup `.env`: it omits those
effective paths and contains settings intended for different services. The current
inspection must pass after any explicit refresh; never hand-edit snapshots.

Omit `postgresContainer` only when matching local PostgreSQL 18 client tools are
installed. Include each installed optional worker's `environmentFiles` selection;
include a distinct `endpoints.harness` for an installed empty native harness.
The exact public web origin/OIDC callback remains the current one, normally served
by the operator's existing loopback reverse proxy. Changing that callback or exposing
new network bindings requires separate deployment authorization.

The stopped source, selected backup and replacement **must use the same supported
application release**. Actual tracked file bytes and executable modes are compared
against HEAD, including files hidden by Git index flags. Extra files in executable
source trees are refused. The plan pins source/web inventories, the tracked lockfile,
and the resolved Node executable's identity and bytes. Installed `node_modules`
bytes are **not attested**: use a clean, reviewed `pnpm install --frozen-lockfile`
release installation before planning. In a container installation, create that
separate clean host checkout at the exact reviewed commit, install its frozen
dependencies and build its web application before the stopped-source procedure.
Keep the immutable release package’s `source/` unchanged: it is correspondence
evidence, not a host runtime with installed dependencies or web assets. The example
`/srv/coform-release` names this separate prepared host checkout. Retain the
verified image receipt to establish that the pinned source image
was built from this exact release; selecting a host checkout alone does not
attest the image filesystem. Upgrade separately after recovery; matching
SQL schema numbers do not make an older binary safe for newer authority contracts.

```sh
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/activation-cli.ts plan --request /srv/coform-recovery/request.json --quiesced
```

This restores only the precreated empty replacement database, clears login state,
compiles fresh credentials once and writes `ACTIVATION-PLAN.json` privately. Git and
staging targets get a read-only physical preflight and private cutover plan. No
source is retired and no replacement service is active yet. The public output
contains the review location, checksum and counts only. Privately review current
membership/OIDC administrators, source restrictions, current credentials, the
lost-work/operation inventory, retained monetary uncertainty, exact paths and
release identity. Approval binds **the entire plan**, not just its database subplan.

```sh
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/activation-cli.ts apply --staged /srv/coform-recovery/replacement --accept <planDigest> --quiesced
```

Apply verifies the accepted plan, original external control authority, unchanged
source state and pristine restored bytes, then permanently retires the source.
It publishes exact Git/staging fences and bindings where installed, reconciles the
replacement database, establishes a new dispatcher above both histories, publishes
private per-service configuration and starts only the owned restored Temporal server.
It verifies an unused generation namespace and the complete final evidence before
writing `ACTIVATION-VERIFIED.json` and activating the successor. Original intents,
source configurations and historical workflow runs are never rewritten or replayed.

After success, choose the startup procedure for the reviewed installation profile.
For the supported private-team **Compose installation**, use the
[reviewed container launcher](container-recovery-launch.md) for the four core roles:
API, runner, realtime and workflow. Start and verify API first, then the other
roles, retaining each exact launch directory and readiness receipt. These records
are required by the [successor inventory](recovery-successor-inventory.md) and
second-backup procedure. Do not first run the four host commands below: a host
process occupying the same endpoint or writable store correctly prevents the
container launcher from starting that role.

Installed optional engineering and delivery supervisors remain host processes.
Under their normal service manager, launch only roles present in the accepted plan:

```sh
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/activation-cli.ts service --staged /srv/coform-recovery/replacement --service engineering
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/activation-cli.ts service --staged /srv/coform-recovery/replacement --service delivery
```

For a **separately reviewed host-process installation**, the corresponding core
commands are below. This branch does not produce the container launch records
required by the supported successor-container inventory:

```sh
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/activation-cli.ts service --staged /srv/coform-recovery/replacement --service api
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/activation-cli.ts service --staged /srv/coform-recovery/replacement --service runner
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/activation-cli.ts service --staged /srv/coform-recovery/replacement --service realtime
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/activation-cli.ts service --staged /srv/coform-recovery/replacement --service workflow
```

Use the same host command with `harness` only when present in the accepted plan.
Each host command stays in the foreground and runs the exact
reviewed entrypoint with its private environment; it does not source the old `.env`
or inherit ambient credentials. It rechecks active authority, release/runtime bytes
and all published configuration first. The service itself performs its production
lifecycle startup/continuous guards. Perform human OIDC sign-in, membership/source
access checks, a fresh reviewed work decision and expected private reverse-proxy
checks before admitting the team. Old service tokens and old sessions must fail.

## Interrupted activation and abort

Before final activation, failure or cancellation after retirement leaves the old
installation permanently fenced and the replacement inactive. The command stops
only its exact owned Temporal server on failure, with a separate 15-second cleanup
bound; persistent data and the private plan remain. A forced process kill can leave
that owned server running while all replacement application services remain fenced.
Resume the **same** command and digest. Immutable receipts and concrete identities
allow retry without repeated provider work or regenerated credentials. Do not remove
fences, rewrite the plan, replace physical roots or invent another successor.

A crash after `pg_restore` commits but before `DATABASE-RESTORED.json` is published
is deliberately not adopted. The original generation is still active and untouched;
keep writers stopped, retain that abandoned target privately for investigation,
create a different empty `coform_restore_*` target and prepare a new request before
an activation plan exists. Never empty or overwrite the failed target merely to
make a retry pass. If `ACTIVATION-PLAN.json` already exists, its request is immutable:
use a separate new quarantine only before retirement, or resume its exact plan.

After successful activation, a repeated apply is a status check bound to the exact
final receipt; it does not demand that legitimate new work remain unused. Any later
recovery needs a separately certified successive-generation procedure. Hard loss of
the original source/control authority, nonempty native sessions/profiles, remote
Docker/Temporal, and changed worker physical bindings remain explicit limitations.

## Reproducible isolated evidence

These commands use only disposable fixtures. Set the PostgreSQL variable privately
to an explicitly isolated loopback PostgreSQL 18 server; the test creates and drops
unique databases. It never points at installed Coform data.

```sh
node --import tsx --test scripts/recovery/activation-state.test.ts
node --import tsx --test scripts/recovery/authorize-targets.test.ts
node --import tsx --test scripts/recovery/activation-configuration.test.ts
COFORM_TEMPORAL_RECOVERY_TEST=1 node --import tsx --test scripts/recovery/activation-temporal.test.ts
COFORM_TEMPORAL_RECOVERY_TEST=1 pnpm test:recovery
pnpm exec tsc -p scripts/tsconfig.recovery.json --noEmit
```

The complete suite requires private `COFORM_RECOVERY_TEST_CONTAINER`,
`COFORM_RECOVERY_TEST_PASSWORD` and `COFORM_ACTIVATION_TEST_DATABASE_URL` bindings
to the same disposable PostgreSQL 18 fixture. The database test requires
`COFORM_ACTIVATION_TEST_DATABASE_URL`; without it the
actual PostgreSQL case is skipped. Its fixture covers post-backup permission and
identity revocation, source revocations, unknown cost holds, corrupted accounting,
transaction interruption and retry, changed collaborative state, cancelled or
oversized inspection, and source immutability. The Temporal test uses the cached
pinned Compose image, stops a private server before copying its SQLite files,
verifies the original workflow run on the replacement, and rejects a conflicting
or already used new namespace. Temporary containers and data are removed afterward.

The combined `scripts/recovery/activation.test.ts` uses unique owned database and
Temporal fixtures. It injects only the Linux foreign-process inspection boundary
because shared CI hosts cannot inspect every unrelated user's process. PostgreSQL
quiescence, custom dump/restore, authority reconciliation, Temporal SQLite retention,
container bindings, API startup/authentication and all irreversible phase interruptions
are real checks. It does not certify installed `/proc` visibility, external OIDC or
provider accounts, or a human operator's acceptance. It never invokes a provider.

`process-launch.test.ts` separately runs the production Linux process inspector
inside a disposable same-UID PID namespace, without callbacks or PID exclusions.
A direct absolute Node launch from an outside operator cwd passes; keeping a parent
in the source cwd is refused. The container has no network, read-only source mounts
and a bounded temporary cache filesystem. This is real `/proc` launch-mechanics
evidence, separate from the combined test's explicitly injected host visibility.
