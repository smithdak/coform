# Retention and installation decommissioning

Coform provides [readable engagement exports](engagement-export.md), private operator archives, and a reviewed procedure for removing a whole installation's operational copies. There is no automatic retention period, backup expiry, per-engagement hard purge, secure physical erasure or remote-provider deletion.

The operator supplies a reason, a retention custodian, a future review date, and an explicit statement that no active hold prevents operational removal. The review date is a reminder for a separate human decision; no data expires on that date. If a retention or legal hold applies, keep the installation or its required records and resolve that choice before using this procedure. Coform does not determine a legal retention period.

The separately retained private archive preserves current application identities and access revocations, immutable approval/effect provenance, provider accounting, artifacts and original private configuration. Treat it as credential-bearing backup material. Its database dump uses `--no-owner --no-privileges`: restoration of custom PostgreSQL ownership, roles or SQL grants is outside the initial stock PostgreSQL 18/schema-4 profile. Preparation and apply therefore refuse custom SQL owners, grants, default privileges and row policies; only the supported owner and normalized stock permissions are accepted. Cluster roles and the server remain in place. The schema fingerprint detects changes after review but is a comparison hash, not retained executable backup SQL. Readable user exports are separate copies whose owners control their retention; revoking access cannot recall them.

## Supported removal

The initial profile is Linux, PostgreSQL 18, dedicated local Temporal state, the exact declared core stores, and classified optional engineering/delivery stores. It permanently retires the original installation generation, preserves permanent effect tombstones, quarantines the exact source database under an operation-specific name, removes exact stopped application/Temporal containers, and removes the declared operational roots and configuration files. It then drops the quarantined database. The PostgreSQL server/container, database role, Docker images and Docker volume metadata are not removed.

Fresh installations can meet the filesystem ownership boundary with the explicit
[private bind-store profile](private-team-storage.md) selected by
`setup:team --data-directory`. Ordinary root-owned Docker named-volume parents
for API, runner or Temporal do not meet that removal boundary. Existing named-volume
installations need a separate reviewed storage migration; neither setup nor disposal
changes their ownership, migrates them, or weakens the identity checks. PostgreSQL
may retain its ordinary named volume because only its exact application database
is removed through PostgreSQL, not its host volume files.

Registered Git repositories and deployed staging outputs remain in place. Their permanent effect tombstones and authority lock roots remain too. Each preserved root is listed in the plan and final receipt. Deleting delivered applications, repositories, external copies, provider records, identity-provider accounts, cluster roles, or retained archives requires a separate decision and procedure. The command does not revoke credentials at remote services.

Retained target roots and removable stores must be distinct. A root that contains both is refused. The private archive and plan directory must be outside all source roots and outside the external lifecycle control directory. Removal parents must be canonical, private and owned by the operator; linked files, special files and unsupported mount arrangements are refused. The operator needs complete Linux `/proc` visibility and a PostgreSQL maintenance owner. Run the command from outside every captured data root.

Unresolved provider charges, active/uncertain reservations, runnable jobs, unresolved Git/staging operations, pending runner/broker journals, unclassified entity kinds, extra database relations, unsupported journal layouts and retained native harness sessions prevent removal. The supported database has exact schema-4 migration history on stock PostgreSQL 18; custom extensions, functions, types, secondary schemas, extended statistics and extra sequences are refused. An expired allowance or stopped process is not proof of a settled effect. Reconcile through the normal product workflow first. This command never settles charges, deletes unknown holds or invents a successful outcome to proceed.

## Prepare and review

1. Produce and validate the [effective installation inventory](recovery-inventory.md), including all configured supervisors and their actual authority. Stop writers, including workflow/Temporal services and optional host supervisors. Keep PostgreSQL running. Refresh inspection evidence explicitly if the installation changed; partial refresh is refused.
2. Create a private JSON request matching `DisposalRequestSchema` in `scripts/recovery/disposal-plan.ts`. Use `version: 1`; embed the complete current parsed recovery inventory under `configuration`; set a new absolute `directory` for retention records; provide the exact installed `sourceRevision`, optional `postgresContainer` for local client tools, and explicit `maxDatabaseBytes`, `maxDatabaseEntries` and `timeoutMs` bounds. The retention object requires `reason`, `custodian`, `reviewAfter` (an ISO timestamp), `holds: "none-confirmed-by-operator"` and `archiveDisposition: "retain-until-separately-reviewed"`. Store the request mode 0600 in an operator-owned 0700 directory. Supply the database password through the environment variable named by the inventory, never in a command argument.
3. Run `pnpm recovery:disposal plan --request /private/request.json --quiesced`. Preparation only reads the source and writes a new private retention archive and immutable plan. It checks all source files and database state before and after the archive. It does not retire the source or remove data. If preparation is interrupted before the final plan, preserve that directory and prepare in a new directory; partial archives are not silently adopted.
4. Inspect `/private/retention/DISPOSAL-PLAN.json` privately. Review the source database cluster identifier and OID, every removable root, every preserved target, stopped container identities, archive digest, retained approval/accounting digests, and the retention choices. The plan pins every source file/directory identity and current configuration. Keep the plan digest separately. `pnpm recovery:disposal inspect --directory /private/retention` verifies the retained archive without applying deletion.

Preparation creates a fresh private archive rather than accepting an old backup as proof of current provenance. It does not certify the operator's Git-source/image attestation by itself; use the release packaging evidence and supported inventory separately. A complete archive is retained even if apply later refuses a changed source.

## Apply the exact decision

Only after reviewing the concrete plan, run:

```sh
pnpm recovery:disposal apply --directory /private/retention --accept <exact-plan-digest> --quiesced
```

Apply checks the retained archive, exact current configuration, source authority, accounting, classified journals, root identities, stopped container authority and absence of active writers again. The logical database checkpoint includes every row and timestamp, schema definitions, indexes, constraints, column storage settings, access controls, comments, security labels, sequence state and database/role settings. A complete PostgreSQL 18 schema dump fingerprint supplements these checks, using the same client transport and deterministic operation identity before/after archival and on apply. Any change requires a new review; it does not update the plan to match changed data. Administrative writers must remain stopped throughout preparation and apply; a repeatable-read transaction alone cannot freeze sequence allocation or concurrent administrative changes.

Before removing anything, apply records the operator's exact accepted plan, permanently retires the original generation and writes permanent nonsecret effect tombstones outside the removal targets. It removes only exact stopped container IDs, without force, image removal or implicit volume deletion. The shared PostgreSQL container cannot be a removal target.

The database is quarantined with its original PostgreSQL cluster identifier and database OID, and new connections are disabled before removal. A new database created at the old name or quarantine name cannot be adopted on retry. Each filesystem root moves to its own operation-specific quarantine with a durable intent. Removal checks original device/inode/creation-time identities and bytes, walks only known entries, and uses individual unlink/rmdir operations. Filesystems without creation-time identity are refused rather than treating a reused inode as the original file. It never recursively follows a replacement tree or silently removes unexpected new state.

Interruption leaves the source fenced. Keep services stopped and repeat the same apply command with the same digest. Permanent phase receipts distinguish work already completed from work still pending. Even after quarantine intent is recorded, every retry rechecks the complete planned database state until physical quarantine disables connections. If a path, container name or database was recreated, the old plan refuses to remove it; investigate the replacement separately. Do not delete receipts or tombstones to make retry pass. A completed retry reports the original operation's result and does not remove newly created unrelated state.

The final `DISPOSAL-COMPLETED.json` receipt identifies the plan, retained archive, preserved targets and the limit **operational copies removed; no secure erasure or deletion of retained/remote copies**. Original service credentials cannot start Coform under the retired lifecycle binding, including against an archived database copy. The archive still contains sensitive credentials and remains private. Restore or reinstallation must use a separate reviewed generation and current authority; it cannot unretire the old generation.

## Verification and limits

`node --import tsx --test scripts/recovery/disposal.test.ts` rehearses the procedure when `COFORM_ACTIVATION_TEST_DATABASE_URL` names a disposable loopback PostgreSQL server and `COFORM_RECOVERY_TEST_CONTAINER` identifies its local PostgreSQL client container. Tests create unique databases, private temporary roots and uniquely labeled disposable service containers; cleanup checks created database OIDs and exact container labels/IDs. They never remove the shared PostgreSQL server or its fixture database.

The tests exercise interrupted retirement, effect fencing, database quarantine intent and completion, container removal, partial file removal and final receipts; replacement database/path refusal; changed source authority and post-plan DDL; unsupported state and active holds; and restoration of retained approval/accounting from the archive. They also change the original database after a durable quarantine intent and prove retry refuses to remove that unarchived state. The core fixture's Temporal file is opaque test data, and foreign-process `/proc` visibility is injected. Separate recovery/installation rehearsals cover actual Temporal and real process visibility. This is not independent operator certification on an installed team deployment.

Per-engagement hard erasure remains deferred because accepted inputs, immutable evidence, accounting, delegation and shared artifacts have cross-engagement/source dependencies. The supported portability boundary is the permission-checked readable export. A later purge profile needs explicit dependency-aware retention rules and separate evidence; deleting individual JSON entity rows is not supported.
