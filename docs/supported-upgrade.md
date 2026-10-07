# Supported schema upgrades

The initial Linux/PostgreSQL profile supports an offline, forward schema upgrade
from the repository's retained migrations 1, 2, or 3 to schema 4. Restarting schema
4 preserves the same records and migration timestamps. This is database upgrade
evidence; a complete installed application upgrade and independent operator
rehearsal remain release requirements.

The migration runner holds the existing PostgreSQL advisory transaction lock
before reading `schema_migrations`. It requires an uninterrupted prefix starting
at 1, applies only the pending SQL files, and commits all pending DDL and version
records in one transaction. A SQL error or interrupted process rolls them back
together. Concurrent service starts serialize through the same lock. Failed
startup closes the database connection pool or embedded database handle.

A database with a newer version, a missing intermediate version, or an invalid
version is refused before migration changes. Never delete or lower a migration
record to make an older binary start. This runner does not certify compatibility
of older binaries with newly written entity contracts, even when the SQL version
is unchanged. Applied SQL files are append-only release history; create a new
migration for a later schema change.

## Operator procedure

1. Record the exact current and proposed source revisions, dependency lockfile,
   image identities, PostgreSQL version, current schema versions, and private
   configuration locations. Review the release's entity and configuration changes
   as well as its SQL migrations. Retain the original installation binding,
   dispatcher consumer identities, provider authority, and execution ledgers.
2. Arrange an offline maintenance window. Stop every writer: API, realtime,
   runners, workflow dispatcher, native harness, engineering and delivery
   supervisors. Resolve or retain uncertain operations using the existing
   recovery procedure. Changing environment files does not stop old processes.
3. Create and verify a coordinated backup using [local recovery](local-recovery.md).
   Include PostgreSQL, artifacts, collaboration state, workflow storage and private
   worker journals/configurations; keep the external installation control
   authority outside the archive. Preserve the stopped source until the replacement
   or forward upgrade has been verified. A database-only dump is insufficient.
4. Rehearse the proposed release against disposable state before changing the
   installation. The automated command below tests historical schema upgrades,
   interruption and rollback without reading the installation's `.env` when an
   explicit test URL is supplied. Do not point it at the installed database.
5. For an authorized forward upgrade, install the exact reviewed release and
   frozen dependencies. Keep the same active installation generation and stable
   dispatcher identities. Allow only a controlled application startup to apply
   pending migrations. Keep the remaining services stopped until schema, current
   access, work/evidence, execution holds and retained operation receipts have been
   checked. No upgrade action authorizes starting or redelivering existing work.
6. If migration fails, keep services stopped. Preserve the error and inspect the
   unchanged version ledger. Correct the concrete cause and retry the same
   release; do not edit migration history or run later SQL statements manually.
   A successful migration is a forward change. Returning to archived state uses
   the fenced [restore activation procedure](recovery-activation.md), including
   current permission/accounting reconciliation and explicit operator acceptance.
   Do not restart an old release against the upgraded database or overwrite the
   live generation with a backup.
7. Before reopening the team, verify sign-in and revocation, existing artifacts
   and documents, work history, budgets/unknown holds, workflow dispatch, and
   retained Git/delivery receipts. Record the release identity, result and any
   recovery decision. Independent operator sign-off is still required for release.

The separate [application upgrade workflow](application-upgrade.md) binds verified
old/new images, a complete stopped-source checkpoint and maintenance candidate
evidence. [Restore activation](recovery-activation.md) is implemented and has
isolated PostgreSQL/Temporal evidence. Returning across an application release
boundary still requires the explicit compatibility proof described in the
application guide; independent installed operator acceptance remains pending.

## Reproduce the rehearsal

Use a disposable PostgreSQL database with permission to create temporary schemas
and inspect its own connections. Each case creates a uniquely named
`coform_upgrade_<uuid>` schema and removes only that schema. No installed database,
service, provider or account is contacted.

```sh
TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/coform_test \
  pnpm --filter @coform/persistence test
```

`pnpm test:postgres` runs the persistence rehearsal before the API regression suite
and is required by integration CI. The PostgreSQL cases are skipped in ordinary
tests without `TEST_DATABASE_URL`; one persistent PGlite case independently checks
the embedded development profile.

The tests preserve immutable artifact bodies/revisions, memberships, sessions,
OIDC identities/invitations, document updates, command receipts, outbox sequence,
dispatcher cursor/pending work and unknown operation/cost records. They cover
all retained starting versions, four concurrent startups, a failure after an
earlier pending migration has changed DDL, exact retry, future/corrupt history
rejection, and a real child process killed inside migration 3. The fixture pauses
that transaction using a private test trigger and cancels its known sleeping
backend after killing the client so PostgreSQL observes the disconnected client;
then it verifies rollback and a clean restart. This is a process-interruption
rehearsal, not a simulated power-loss or storage-corruption test. Historical
reservation and operation samples establish unchanged row preservation; current
budget-domain validation is covered by the separate activation/accounting tests.

These tests do not exercise an installed rolling upgrade, PostgreSQL major-version
upgrade, live identity/provider account, external deployment, or human acceptance.
Those remain separate release evidence.
