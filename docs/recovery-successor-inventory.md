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

Stop each core service with the reviewed launcher, stop optional host workers
under their normal supervisor procedure, and stop the exact recovered Temporal
container using the activation procedure. Leave PostgreSQL running. Complete a
fresh explicit inventory refresh after stopping, then run the normal preflight
and capture commands:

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
fence an unlisted writer or authorize a restart. Read the recovery launcher's
current restart limitations before stopping an installation you intend to reopen.
An unrecorded `docker start` changes the pinned start timestamp and is refused.

Refresh publishes a durable pending marker before changing snapshots and publishes
the manifest last. Interruption blocks validation and capture until another
complete explicit refresh succeeds. Keep the marker and resolve the underlying
cause; do not edit snapshots individually. Changed topology requires a new
reviewed inventory directory. Generation and refresh require an active generation;
read-only source validation also works after retirement so an interrupted recovery
can recheck its original evidence without reactivating old credentials.

## Verification limits

The complete core-container recovery rehearsal includes a second verified archive
only when its recorded assertions explicitly report that result. Process-level
compiled-environment tests cover both optional worker roles, but do not by
themselves prove a complete optional-worker recovery and second backup. Those
positive engagement rehearsals and independent operator acceptance remain
separate evidence. No inventory check constitutes human delivery approval, a
provider spending decision, or permission to delete operational or retained data.
