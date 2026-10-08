# Back up a recovered container installation

The explicit `linux-recovery-containers@1` inventory profile observes the four
core containers started through the [reviewed recovery launcher](container-recovery-launch.md).
It keeps the ordinary `linux-compose-private-team@1` bridge-network checks
unchanged. It neither discovers nor starts services. Use it only after recovery
activation and readiness verification have completed for API, runner, realtime
and workflow, with the recovered Temporal server and PostgreSQL database intact.

This profile requires the supported Linux UID/GID 1000 installation, the exact
verified release image, private host bind roots, the existing external lifecycle
authority, and readable process evidence for every configured host worker. It
does not support native harness state or an API-only recovery. An installed
engineering or delivery worker cannot be omitted to obtain a successful check.

## Initialize the Temporal operator journal

Do this while the recovered Temporal server is still on its original activated
execution and optional host supervisors are still available for observation.
The supported operator commands control only the exact Temporal container in
`ACTIVATION-VERIFIED.json`. They never create another container or namespace,
start a worker, invoke a workflow, or reconcile a provider charge.

Create `/srv/private-operator/temporal-initialize.json` privately (mode 0600):

```json
{
  "version": 1,
  "staged": "/srv/private-recovery/restored-001",
  "directory": "/srv/private-operator/temporal-journal-001",
  "reviewer": "named installation operator"
}
```

```bash
pnpm recovery:temporal initialize --request /srv/private-operator/temporal-initialize.json
pnpm recovery:temporal status --directory /srv/private-operator/temporal-journal-001
```

Initialization records the original running execution and its existing namespace;
it performs no Docker effect. Its private journal directory must be outside the
checkout, restored stores and external lifecycle root. The complete supported
Docker Config/HostConfig, pinned image, exact container ID, SQLite inode and
private directory identity are checked. Custom runtime policy is refused, not
adopted from an arbitrary live container. A server manually restarted after
activation cannot be retroactively adopted. Retain this one selected journal for
the generation; do not create replacements when an operation is unresolved.

The first inventory below captures the selected journal and actual optional
worker processes. If adopting these controls after an older inventory already
exists, choose a new inventory directory and observe every configured optional
supervisor while it is still running. Adding the journal changes capture topology;
a refresh cannot invent a prior observation of a stopped process.

## Select the reviewed launch records

Create a private selection file in an operator-owned mode-0700 directory outside
the checkout, restored stores, launch directories and lifecycle control root.
Choose a new child directory for the generated inventory. Each launch directory
must be the exact directory containing that service's reviewed plan, selected
container ID and successful readiness receipt.

```json
{
  "version": 1,
  "profile": "linux-recovery-containers@1",
  "staged": "/srv/private-recovery/restored-001",
  "directory": "/srv/private-operator/successor-inventory-001",
  "launchDirectories": {
    "api": "/srv/private-operator/launch-api-001",
    "runner": "/srv/private-operator/launch-runner-001",
    "realtime": "/srv/private-operator/launch-realtime-001",
    "workflow": "/srv/private-operator/launch-workflow-001"
  },
  "postgresContainer": "coform-postgres-1",
  "hostSupervisors": [],
  "databasePasswordEnvironment": "COFORM_BACKUP_PASSWORD",
  "limits": {"maxBytes":10737418240,"maxEntries":100000,"timeoutMs":600000}
}
```

The PostgreSQL container is selected explicitly. Its loopback transport, effective
credentials, mount and PGDATA must match the activated database. The database's
cluster identifier, OID, name and schema version are checked against activation;
an identically named replacement is refused. Docker-managed PostgreSQL volume
bytes remain excluded because capture uses a logical dump.

The selected PostgreSQL container must also retain the exact ID, image and
effective configuration observed in the source inventory accepted by activation.
Keep that original private `container-postgres.json` unchanged and available for
generation and refresh; its bytes are checked against the immutable activation
plan. Reusing the same database volume in another container does not satisfy this
profile and requires a separately reviewed replacement procedure.

If engineering or delivery is configured, include each actual Node process:

```json
{
  "service": "engineering",
  "pid": 12345,
  "checkoutDirectory": "/srv/coform-host-runtime",
  "environmentFiles": [
    "/srv/private-recovery/restored-001/activation-configuration/engineering.environment.json"
  ]
}
```

Use the exact host checkout pinned in the activation plan, and exactly one
compiled environment JSON file for that role. The delivery entry uses
`delivery.environment.json`. These are JSON objects, not shell environment files;
do not source them. The inspector compares the actual process environment with
both the private file and immutable activation plan. It also pins the boot ID,
start time, executable identity and digest, cwd and command. A stopped worker
requires a retained prior observation with unchanged source authority; files
alone cannot establish which credentials an unobserved process used.

## Observe, stop, capture

```bash
pnpm recovery:inventory generate --selection /srv/private-operator/successor-selection.json
pnpm recovery:inventory check --config /srv/private-operator/successor-inventory-001/recovery.json
```

Review the private generated configuration and manifest. The inventory retains
current compiled service settings, exact launch records, activation metadata,
all restored component stores and the dedicated Temporal root. Old archived
configuration remains historical retained data; only current compiled files and
observed service authority select the next recovery credentials. Source code,
`node_modules` and the external lifecycle control root remain outside capture.
These files contain credentials and must remain private.

For optional workers, the inventory also retains the known
`restored-configuration/` directory and its target-cutover receipts. The recorded
source paths, role-specific files and remapped configuration must match the
immutable compiled worker bindings and the target receipt linked by activation
verification. Missing files, extra partial publications or changed bindings are
refused. These retained cutover records do not supply new service credentials.

Stop each core service with the reviewed launcher and stop optional host workers
under their normal supervisor procedure. Leave PostgreSQL running. Create a
private stop request using the same `version`, `staged`, `directory` and `reviewer`
fields as initialization, plus `"action": "stop"`:

```bash
pnpm recovery:temporal plan --request /srv/private-operator/temporal-stop.json
```

Read the exact private `TEMPORAL-0001-PLAN.json` in the selected journal (the
sequence increases for later operations), verify its action and original
execution, and accept the returned plan digest:

```bash
pnpm recovery:temporal apply --directory /srv/private-operator/temporal-journal-001 --accept <reviewed-stop-plan-digest> --quiesced
pnpm recovery:temporal status --directory /srv/private-operator/temporal-journal-001
```

Proceed only when status confirms `exited`. Core selection/launch locks serialize
the operation with supported service starts, and Linux process inspection checks
host writers. `--quiesced` is the operator's additional stopped-writer attestation,
not a substitute for those checks. Complete a fresh explicit inventory refresh
before running the normal preflight and capture commands:

```bash
pnpm recovery:inventory refresh --selection /srv/private-operator/successor-selection.json
pnpm recovery:inventory check --config /srv/private-operator/successor-inventory-001/recovery.json --stopped
node --import tsx scripts/recovery/cli.ts preflight --config /srv/private-operator/successor-inventory-001/recovery.json --postgres-container coform-postgres-1
node --import tsx scripts/recovery/cli.ts capture --config /srv/private-operator/successor-inventory-001/recovery.json --destination /srv/private-backups/successor-backup-001 --revision <exact-reviewed-source-revision> --quiesced --postgres-container coform-postgres-1
node --import tsx scripts/recovery/cli.ts verify --archive /srv/private-backups/successor-backup-001 --checksum <manifest-sha256-returned-by-capture>
```

Supply the database password through the private environment variable named in
the selection, as for ordinary recovery. `--stopped` checks selected writers; the
full preflight still checks PostgreSQL clients and open source files. It does not
fence an unlisted writer or authorize a restart. An unrecorded `docker start`
changes the pinned execution and is refused. No command here changes provider
holds, grant decisions, dispatcher cursors, worker attempts or namespace history.

Refresh publishes a durable pending marker before changing snapshots and publishes
the manifest last. Interruption blocks validation and capture until another
complete explicit refresh succeeds. Keep the marker and resolve the underlying
cause; do not edit snapshots individually. Changed topology requires a new
reviewed inventory directory. Generation and refresh require an active generation;
read-only source validation also works after retirement so an interrupted recovery
can recheck its original evidence without reactivating old credentials.
Immediately before publication, the generator rechecks every selected source
file and generated snapshot and confirms that its generation is still active.
Selected source records are bounded by the smaller of `maxEntries` and 20,000,
with a 100 MB aggregate inspection bound and a 20 MB manifest bound. A reviewed
core-service restart keeps its original records and every execution epoch;
the inventory also retains each exact, hash-linked pre-start guard. An unfinished
or unverified epoch blocks current inventory.

## Reopen after a verified backup

Keep every worker stopped. Write a new private request with the same staged and
journal paths, `"action": "reopen"`, and the reviewing operator. Review its new
plan digest before applying:

```bash
pnpm recovery:temporal plan --request /srv/private-operator/temporal-reopen.json
pnpm recovery:temporal apply --directory /srv/private-operator/temporal-journal-001 --accept <reviewed-reopen-plan-digest> --quiesced
pnpm recovery:temporal status --directory /srv/private-operator/temporal-journal-001
```

Reopen requires the current active generation and exact last stopped execution.
It starts that same container once, verifies the same namespace ID, description,
generation markers and retention, and records readiness. Existing running and
closed workflow histories are allowed; they are not reset, recreated or required
to be empty. Temporal may naturally advance server-side timers after reopening;
workers remain stopped until explicitly restarted through their own supported
reviewed procedure. This operation never grants permission to replay uncertain
provider work. A retired generation can still be safely stopped or inspected,
but cannot reopen.

After Temporal reports `running`, follow the core and optional worker restart
procedures in [container recovery launch](container-recovery-launch.md). A pending
or stopped Temporal journal blocks supported new service starts. Refresh the
complete inventory after the new execution receipts and actual host observations
are ready. An older inventory never silently adopts new Temporal operation files.

Each journal supports at most 64 explicitly reviewed operations and is append-only.
Retain the plan, intent, observation, completion receipt and any no-effect closure.
An unresolved operation blocks current inventory and another plan. Commands default
to a 120-second bound (`--timeout-ms` accepts 1,000–300,000); interruption does not
imply that Docker rejected an already accepted effect.

If the command loses a response, first inspect status, then observe the same
accepted plan:

```bash
pnpm recovery:temporal observe --directory /srv/private-operator/temporal-journal-001 --accept <same-plan-digest> --quiesced
```

Observation never issues another stop/start. A lost start is accepted only when
Docker still retains the exact pre-start global event cursor and one corresponding
start. Missing or extra lifecycle events leave the result uncertain; do not erase
receipts or manually restart. A durably published observation can finish its
receipt after event history expires, provided the exact execution is unchanged.

For a plan never accepted, or an accepted reopen proven to have made **zero**
starts with unchanged stopped state and complete retained event history, explicitly
close it without performing an effect:

```bash
pnpm recovery:temporal resolve-no-effect --directory /srv/private-operator/temporal-journal-001 --accept <same-plan-digest> --quiesced
```

A later attempt needs a new reviewed plan chained to that retained closure. An
uncertain accepted stop cannot be declared unperformed while still running; it
must be observed stopped. Missing event proof, changed identities or incomplete
private publications require investigation and remain blocked. These controls
make no promise to reconstruct lost daemon history or delete prior decisions.

## Verification limits

The recorded [installed all-role rehearsal](../artifacts/installed-core-restart-verification.json)
passed 1/1 with zero skips in 1,424.667 seconds. Its
[independent agent audit](../artifacts/installed-core-restart-independent-audit.json)
verified all 558 measured source files against exact committed revision
`a60eeb`, before/after stability, and owned fixture cleanup. That checkpoint used
the original `35b` and candidate `75` image receipts recorded in the report;
it includes all core roles, optional supervisors, browser reconnect, restart
receipts and a second verified/staged archive. Use the report's full immutable
image IDs, not those shorthand labels, for reproduction.

That earlier checkpoint predates these Temporal operator controls and does not
certify later source changes. The separate [Temporal operator rehearsal](../artifacts/temporal-operator-verification.json)
passed 8/8 tests with zero skips in 68.505 seconds; all 432 measured source files
remained unchanged. It exercised genuine PostgreSQL/Temporal activation, original
execution initialization, nonempty running/closed histories, exact host-policy
refusal, zero-effect closure, response-loss observation and retirement/replacement
refusal. Three owned container IDs, two database OIDs and temporary files were
independently confirmed removed. This focused fixture uses a tiny committed
synthetic application, synthetic actor/OIDC configuration and no execution workers
or workflow activities; it does not certify a released-image engagement.
Foreign-process inspection remains fixture-injected;
production `/proc` visibility and an independent human operator's engagement and
recovery acceptance are still required. No inventory check constitutes human
delivery approval, a provider spending decision, or permission to delete data.

The optional-service rehearsal is selected explicitly, with two existing verified
release packages and an available package store:

```bash
COFORM_UPGRADE_CURRENT_PACKAGE=/private/releases/original \
COFORM_UPGRADE_CANDIDATE_PACKAGE=/private/releases/candidate \
COFORM_OPTIONAL_RECOVERY_WORKERS=1 \
COFORM_CONTAINER_RESTART_TEST=1 \
COFORM_OPTIONAL_RECOVERY_PNPM_STORE=/private/operator/pnpm-store \
node --import tsx scripts/release/upgrade-successor.test.ts
```

It creates an isolated clean host checkout, installs the exact frozen dependencies
with normal registry metadata and supply-chain checks, and runs the actual
engineering and delivery service entrypoints. Its provider runtime is disabled,
its provider credential is synthetic, and both queues must remain empty. All
containers, target Git/staging stores and recovery archives belong to the
disposable fixture. Foreign-host process inspection is injected; successful
fixture results do not establish a production operator's `/proc` visibility.
The restart flag additionally exercises a lost initial start response, two
reviewed API restart epochs and a realtime restart before the next inventory.
Execution-worker restart protocols remain separate from this API/realtime check.

Host-observed configuration files share the same actual read-byte and record-count limits as container execution receipts. Generation and retained-manifest validation both honor a lower selected `maxEntries` or `maxBytes`; the absolute authority ceiling is 20,000 records and 100 MB, with a 20 MB manifest bound. Repeated reads are counted conservatively and cannot change digest during one observation.
