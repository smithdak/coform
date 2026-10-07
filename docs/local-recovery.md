# Offline recovery archives and isolated restore rehearsals

Coform can capture a bounded, private archive of a **quiesced Linux/PostgreSQL 18 installation**, verify every captured file, and stage its contents into a fresh quarantine directory. A separate command restores the database into an empty disposable database for rehearsal. These commands never stop services, overwrite installed files, change repository refs, replay operations, or activate a restored installation.

This is an initial recovery boundary, **not live coordinated snapshot or production restore certification**. The operator must stop every writer before capture. Read-only preflight catches observable violations; it cannot prove that an unlisted service will not restart. Fresh copies initially remain blocked by the original Git identities. The optional offline target-cutover procedure below explicitly retires the original targets and authorizes historical observation at verified restored identities. Complete same-release installation plan/apply/service commands are documented in [recovery activation](recovery-activation.md). Installed-service/operator acceptance remains a separate gate.

## What is preserved

| State | Capture source |
| --- | --- |
| Business entities, immutable references, command receipts, execution reservations, operation journals | Entire application PostgreSQL database using `pg_dump --format=custom` |
| Collaborative document/Yjs updates and metadata, outbox sequence and dispatcher progress | Same database dump; realtime is stopped before capture |
| Identities, invitations and authentication history | Same database dump; restore clears `sessions` and `login_transactions`, preserves identities/invitation records, and revokes pending invitations |
| Immutable artifact blobs | Explicit artifact root, including every regular file |
| Temporal histories and pending activity state | Stopped local Temporal development server's whole persisted home, including `temporal.db`, WAL and sidecars if present |
| Document runner journals | Explicit runner root |
| Harness sessions, provider profiles and pending intents | Harness directory plus every configured project repository |
| Engineering broker state, candidate intents and effect locks | Worker `dataRoot`, `candidateJournalRoot` and configured effect-lock files |
| Delivery snapshots, promotion/integration journals and staging pointers/releases | Delivery worker root and every registered staging environment root |
| Git objects, refs, source files and operator bindings | Whole self-contained repository roots and exact private worker/configuration files |

The manifest records the installed source revision, original paths, container mount mappings, component declarations, PostgreSQL identity, Temporal target/namespace, original permission bits, file lengths and SHA-256 digests. Nothing under a declared root is silently filtered. Archives contain private documents, account credentials, service tokens and connection configuration. They are **not encrypted**; store them on operator-controlled encrypted media, never in `artifacts/`, Git, a public web directory or an issue attachment. The small success receipt contains only an archive ID, checksum and counts.

## Supported stopped topology

For the repository's Compose profile, stop `api`, `realtime`, `runner`, `workflow-worker` and `temporal`; stop any delivery/engineering containers if added by an operator. Leave **only PostgreSQL** running for the read-only dump. Separately stop host harness, engineering and delivery supervisors, native provider child processes, previews, repository editors, scheduled jobs and any other programs touching captured roots. Do not run `compose down -v` or remove volumes. This guide does not authorize a stop or restore against a running installation.

The `stoppedContainers` inventory names the actual existing container identities, including all stopped services. An empty list is only appropriate for an entirely host-process deployment. Preflight refuses missing/active containers, other PostgreSQL client sessions, files/cwd held under captured roots, or insufficient `/proc` inspection permissions. Run as the designated offline recovery operator with enough visibility to inspect **all** Linux processes; membership of the Docker group alone does not establish that visibility. There is no CLI switch to bypass process inspection.

Use the existing installation's PostgreSQL maintenance owner (this initial local profile requires its PostgreSQL superuser). Only PostgreSQL 18 on loopback is supported. PostgreSQL remains writable in principle: keep service credentials and network access controlled throughout the maintenance window. A database or process that starts and stops between preflight observations can escape observation. The preflight is additional evidence, not a lock or automatic quiescence guarantee.

## Define an exact inventory

For the supported private-team Compose profile, first use the [effective inventory generator](recovery-inventory.md). It observes each explicitly selected service in its own mount namespace and retains current private authority checks through capture and activation. The manual format below remains available for separately reviewed host profiles. Create a mode-0700 operator directory outside every captured root. Inventory **host-visible canonical paths**, resolving Docker volume locations from the actual installation. Keep the recovery configuration itself in a captured private configuration root. The following minimal example is for a host-process deployment without harness, engineering or delivery. Replace every path and identity with actual values; missing roots are an error, not a request to create empty replacements.

```json
{
  "version": 1,
  "installationId": "my-private-installation",
  "database": {
    "host": "127.0.0.1", "port": 5432, "name": "coform", "user": "coform",
    "passwordEnvironment": "COFORM_BACKUP_PASSWORD"
  },
  "roots": [
    {"id":"artifacts","path":"/srv/coform/artifacts","components":["artifacts"]},
    {"id":"runner","path":"/srv/coform/runner","components":["runner"]},
    {"id":"temporal","path":"/srv/coform/temporal","components":["temporal"]},
    {"id":"configuration","path":"/srv/coform/configuration","components":["configuration"]}
  ],
  "mounts": [],
  "temporal": {
    "directory":"/srv/coform/temporal", "address":"127.0.0.1:7233",
    "namespace":"default", "databaseFile":"temporal.db"
  },
  "absent": [
    {"component":"harness","reason":"not-installed"},
    {"component":"engineering","reason":"not-installed"},
    {"component":"delivery","reason":"not-installed"},
    {"component":"repositories","reason":"not-installed"}
  ],
  "configuration": {
    "environment":["/srv/coform/configuration/effective.env"],
    "harness":[], "engineering":[], "delivery":[]
  },
  "stoppedContainers": [],
  "limits": {"maxBytes":10737418240,"maxEntries":100000,"timeoutMs":600000}
}
```

The captured effective environment must explicitly identify `DATABASE_URL`, `COFORM_ARTIFACT_DIR`, `COFORM_RUNNER_DATA_DIR`, `TEMPORAL_ADDRESS` and `TEMPORAL_NAMESPACE`. Record the settings actually used by the services; their working-directory defaults and Compose overrides must be resolved before capture. The recovery tool does not load this file into running services. Include each relevant private environment file in `configuration.environment`; later files supply effective shared values, but installed component declarations in earlier files are still checked.

A root whose components are exactly `["configuration"]` may identify one private
regular file. For example, include
`{"id":"checkout-env","path":"/srv/coform-checkout/.env","components":["configuration"]}`
and list that same path in `configuration.environment`. This captures the
installer's exact `.env` without traversing sibling checkout files or
`node_modules`. The standalone file must be owned by the operator and have no
group/other permissions. Other data roots and runtime mounts remain directories;
all link and mutation checks still apply. The archived and staged file is
`roots/checkout-env`, and the recovery compiler reads its current source counterpart
separately so an old credential or permission configuration cannot replace current
authority. Explicit effective service settings and their actual Compose mappings
are still required; this support does not auto-discover the installation inventory.

For the [private-team installation lifecycle](installation-lifecycle.md), also set
`lifecycle` in the recovery configuration to
`{"bindingFile":"/srv/coform-control/binding.json","binding":<exact binding-file JSON>}`.
The captured environment must identify the same `COFORM_INSTALLATION_BINDING`.
The control directory and binding file stay outside every captured root: the
manifest retains their exact identity while capture verifies the active generation
before and after the snapshot. The original fencing authority is never restored
from backup. Private-team, production, and OIDC environments without this explicit
binding are refused. The example above describes only the legacy development
inventory until that lifecycle field is supplied.

For container paths, add explicit mappings such as `{"runtimePath":"/app/data","hostPath":"/var/lib/docker/volumes/coform_artifact-data/_data"}`. Roots still use host paths. If two services mount different volumes at the same runtime path, use separately resolved host paths in the effective recovery environment; ambiguous mappings are refused. The temporal directory itself is a host path. The operator remains responsible for confirming mount ownership and target identity from Compose/Docker before attesting quiescence.

For installed harness/engineering/delivery components, remove the corresponding `absent` entries; declare their roots and exact private JSON files in the corresponding `configuration` array. Label roots with every component they contain. Nested configured paths can share a root; declared capture roots themselves cannot overlap. The tool parses actual worker configurations and checks every referenced durable path, repository and staging root. Inline API engineering metadata and delivery bindings must match archived worker repository/environment identities and revisions. Inline harness/delivery **worker** configuration is refused. An installed component cannot be marked absent to omit its state. Unknown durable-path environment variables fail closed until the recovery profile is extended.

Symlinks, hard links, sockets/devices, external Git worktrees (`.git` indirection), alternate object stores, noncanonical paths and missing configured state are refused. Current provider profile caches or arbitrary application repositories may contain such files; those installations need a separately designed recovery profile. Do not delete private state or replace missing roots merely to make preflight pass. The full inventory and the credential-bearing files belong in the private archive, not a public verification report.

## Capture and verify

Supply the database password privately through the named environment variable. Avoid putting it in command-line arguments or shell history. Keep the archive parent mode 0700 and owned by the recovery operator. Invoke from the exact installed source checkout:

```bash
node --import tsx scripts/recovery/cli.ts preflight --config /srv/coform/configuration/recovery.json
node --import tsx scripts/recovery/cli.ts capture --config /srv/coform/configuration/recovery.json --destination /srv/private-backups/backup-001 --revision <installed-git-commit> --quiesced
node --import tsx scripts/recovery/cli.ts verify --archive /srv/private-backups/backup-001 --checksum <returned-manifest-sha256>
```

Use native `psql`, `pg_dump` and `pg_restore`, or add `--postgres-container <actual-postgres-container>` to `preflight`/`capture`. Container mode verifies that its published port matches the declared loopback endpoint and uses the clients already installed in that PostgreSQL container. It streams the dump directly to a private host file without installing tools or copying credentials into the container filesystem.

Retain the returned manifest checksum **separately** from the archive. It protects against altered payloads/manifests only when the retained checksum is trusted; it is not a signature. Capture reads all source files before copying, while copying, and after the dump. Different inventories reject the archive and remove its temporary directory. Files and directories are synced before publishing the final archive name. Files stream in bounded chunks; configured byte/entry/time limits reject oversized captures. No archive is published after a failed validation.

## Rehearse without activating

Restore files only into a new directory under a private parent:

```bash
node --import tsx scripts/recovery/cli.ts stage --archive /srv/private-backups/backup-001 --checksum <trusted-manifest-sha256> --destination /srv/private-rehearsals/restore-001
```

`stage` validates the archive, rejects existing destinations, source/archive overlaps and unsafe parents, copies all files, verifies their digests again, syncs nested directories, and writes `RESTORE-NOT-ACTIVATED.json`. It preserves original bindings in that record and does not rewrite historical configuration. Quarantine files remain owner-only, retaining executable bits where required; original modes remain recorded in the manifest.

An operator can create a **fresh disposable** database named `coform_restore_<8-to-48-character-unique-suffix>` on the isolated rehearsal PostgreSQL service, with no services connected. Then run:

```bash
node --import tsx scripts/recovery/cli.ts rehearse-postgres --archive /srv/private-backups/backup-001 --checksum <trusted-manifest-sha256> --target-database coform_restore_0123456789abcdef --postgres-container <rehearsal-postgres-container>
```

The rehearsal refuses an existing nonempty/connected target or a name matching the source. It uses transactional `pg_restore --exit-on-error`, then clears restored sessions and unfinished login transactions. It retains identities and invitation provenance, and revokes every still-pending invitation so a backup cannot resurrect an old invitation link. Accepted invitations remain accepted. The archive itself still contains its original private authentication state. The success receipt counts restored relations; it does **not** prove application recovery. Do not attach the application or external workers to this database. Dispose of the rehearsal database and files through the operator's normal controlled cleanup.

## Authorize an offline local target cutover

`authorize-targets` is an **explicit operator cutover action**. It permanently retires the original Git/staging targets for this runtime and writes private authority for their verified restored counterparts. It does not start services or grant new publication/release authority. Use it only when the original installation remains available, the source runtime includes the retirement checks in this release, every writer remains stopped, and the original and staged trees still exactly match the archive. Do not use it merely to inspect a backup.

```bash
node --import tsx scripts/recovery/cli.ts authorize-targets --archive /srv/private-backups/backup-001 --checksum <trusted-manifest-sha256> --destination /srv/private-rehearsals/restore-001 --quiesced --postgres-container <source-postgres-container>
```

The command creates an immutable `CUTOVER-PLAN.json` binding the trusted archive digest, exact original and restored physical identities, repository/environment scopes and revisions, original operation fingerprints, and private source-retirement evidence. It verifies every source/restored file and rejects extra state. It then acquires the original Git effect locks and staging locks in deterministic order, verifies the snapshot again, durably retires the sources, and publishes the restored authority. Losing a held lock prevents committing the cutover. Each restored authority also requires the final immutable group-commit record; partial authority files cannot activate individual targets. A shared physical Git root cannot have conflicting registrations; staging environments need distinct physical roots.

Immutable recovery records publish fully synced temporary bytes with an atomic operation that refuses to replace an existing decision. A process crash before publication leaves no partial final record. A crash between publication and temporary-name cleanup can be resumed using the same immutable plan. Reserved publication temporaries are recovered without accepting changed final decisions.

Old Git commands check retirement both before dispatch and inside their inherited kernel lock, so queued subprocesses cannot slip past retirement. Old staging operations check retirement under their normal environment lock. Restored workers require the exact new identities, the exact unchanged original intent, and the original source-retirement evidence. Removing or altering that evidence blocks the restored target. Historical confirmed receipts remain usable; uncertain operations can be observed without publishing a commit or swapping a staging pointer again. An independently authorized new operation uses the new physical identities normally. Original operation payloads and fingerprints are never rewritten.

The command writes ready-to-load private worker configurations in `restored-configuration/` plus `RESTORED-WORKER-CONFIGURATIONS.json` and `DATA-TARGETS-AUTHORIZED.json`. They relocate engineering/delivery roots to the staged tree while retaining original IDs, scope and configuration revisions. Keep those files and the source-retirement records under exclusive operator control. Do not move the staged directories afterward: their physical paths and inodes are part of the authority.

If interrupted, **leave all services stopped** and rerun the same command with the same archive, checksum and staged destination. It resumes the immutable plan, including an interruption after original retirement but before restored authorization. A changed snapshot or conflicting authority is a blocker. Do not delete retirement markers, invent empty journals or change intent fingerprints to retry. If the original source is unavailable, if a needed durable intent is absent from the archived journals, or if this is a second-generation restoration of already relocated historical intents, this initial cutover refuses authorization and needs the follow-on recovery design.

These filesystem guards fence Git/staging effects only. The standalone target command leaves `installationActivation: pending`; it does not authorize a service start. The complete [installation activation procedure](recovery-activation.md) now provides immutable `plan`, explicitly accepted `apply`, and guarded `service` commands. It restores PostgreSQL into a fresh target, invalidates login/pending-invitation authority, reconciles current permissions/accounting, permanently retires the original generation, rotates service credentials, retains Temporal histories while selecting a new namespace/dispatcher generation, authorizes exact restored physical targets and starts only the accepted successor service generation. Interrupted application resumes the same accepted plan; original retirement is permanent.

Keep `COFORM_SESSION_TOKENS` unset for OIDC installations. Review restored memberships and the exact immutable plan before acceptance. Dispatched calls retain uncertainty and monetary holds; activation cannot authorize their replay. This initial flow requires the original source and same clean application release, full Linux process visibility, and supported private-team configuration. Retained native harness session/creation state is refused until physical migration exists. It is not hard-loss or independent installed-operator certification.

## Evidence and remaining gates

The full `pnpm test:recovery` suite also includes installation activation, actual PostgreSQL/Temporal boundaries, process launch, current inspection and interruption tests. Run `node --import tsx scripts/recovery/archive.test.ts`, `node --import tsx scripts/recovery/postgres.test.ts` and `node --import tsx scripts/recovery/authorize-targets.test.ts`. The archive tests verify private round trips, preservation of uncertain intents, changed-source detection, missing bindings, unrecognized paths, links, traversal, extra/corrupt data, private permissions and refusal to overwrite installed state. The Linux test exercises a real process holding a source file. Cutover tests create actual Git commits and filesystem releases, capture/stage fresh copies, and verify confirmed/pre-effect/post-effect recovery, retired-source rejection including an already queued Git subprocess, missing/altered authority rejection including legacy staging records, unchanged original intents, new authorized work, lock-holder loss, concurrent immutable publication, resumable interruption after retirement, and actual `SIGKILL` at three record-publication boundaries. They inject quiescence and use protocol fixtures for database/build evidence; they do not certify installed services or model execution.

To run the actual PostgreSQL boundary test, provide `COFORM_RECOVERY_TEST_CONTAINER` naming a disposable PostgreSQL 18 container with a published loopback port and `COFORM_RECOVERY_TEST_PASSWORD` privately, then run the PostgreSQL test above. It creates unique databases, applies the repository's actual migrations, seeds collaboration/outbox/dispatcher/unknown-effect/identity records, captures a custom dump, restores it, compares original/restored records, verifies sequence continuation and session invalidation, and drops its fixture databases. **The PostgreSQL integration test injects process inspection** because a Docker-capable account may lack access to foreign `/proc` entries. The separate process test covers detection, while the production CLI retains fail-closed inspection. This proves the database and archive boundaries, not a complete installed maintenance-window rehearsal.

Still open: independent installed-service/operator activation acceptance; hard-loss and repeated-generation restore authority; a supported production Temporal persistence profile; installed end-to-end backup/restore and application upgrade/rollback with full process visibility; additional effective-inventory profiles; measured recovery time/point objectives; remote encrypted backup retention/deletion; and independent operator acceptance. PostgreSQL authority/accounting reconciliation, retained Temporal histories with a fresh dispatch generation, private successor credentials and interrupted schema migrations are covered by immutable plan/apply evidence in [recovery activation](recovery-activation.md) and [schema upgrades](supported-upgrade.md). Native session/account physical migration remains unsupported. Never edit `rootIdentity`, Git-directory identity or intent fingerprints to make old uncertain operations appear valid in a fresh filesystem. An unknown effect must remain unknown until the original target and authority can be proven.
