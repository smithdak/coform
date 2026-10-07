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
