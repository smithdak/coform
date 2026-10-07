# Installation generations

The private-team Linux profile binds the API, realtime service, document runner,
native harness, engineering supervisor, delivery supervisor, and Temporal worker
to one installation generation. The operator controls a separate private
filesystem directory. **This directory must be outside every backup root.** It
is a fencing authority, not application data to copy back from an archive.

Initial setup, runtime guards and the reviewed [restore activation command](recovery-activation.md) are implemented. Activation requires its complete immutable plan, current authority checks and successor-generation verification; a data-target cutover alone does not authorize starting a replacement installation. Independent host/operator acceptance remains separate evidence.

## Fresh installation

`pnpm setup:team` provisions and retains this authority for a fresh private team
using [OIDC setup](team-onboarding.md). `pnpm setup:local` does so for the separate
seeded development profile. The default location is `~/.local/state/coform/<checkout-path-hash>/control`,
outside the checkout and application data. For private-team setup, use
`pnpm setup:team --config /private/team.json --control-directory /private/control-parent/team`
to select another canonical absolute location. The seeded `setup:local` command
instead accepts `COFORM_INSTALLATION_CONTROL_DIRECTORY` in its environment. Existing credentials, dispatcher identity, and
configured lifecycle identities are preserved on repeat setup. Repeating private
team setup validates the retained binding; it never revives a retired generation.

Compose mounts the control directory read-only at the same absolute path in the
API, realtime, runner, and workflow containers. It refuses to create a missing
host path. Host supervisor launchers read only the three lifecycle settings from
the shared environment alongside their separate worker credentials. The standard
image runs as UID 1000; the lifecycle operator and host supervisors must use that
same UID when sharing the standard container profile.

Use the same Linux account and canonical filesystem namespace for the services
and the lifecycle operator. The control directory must not already exist. Its
parent must exist; mount the directory at the **same absolute path** in every
service namespace. Symlinks, a copied control directory, publicly readable
records, and different physical identities fail closed. The installed profile
does not support independent copies of this authority in different containers.

```sh
pnpm exec tsx scripts/recovery/installation-cli.ts bootstrap \
  --new-installation \
  --control-directory /srv/coform-control \
  --timeout-ms 10000 \
  --poll-ms 250 \
  --shutdown-timeout-ms 5000
```

Keep the resulting binding file private. Set these values in **every service's**
private environment, including workers launched separately from the API:

```dotenv
COFORM_INSTALLATION_PROFILE=private-team
COFORM_INSTALLATION_BINDING=/srv/coform-control/binding.json
```

The binding records the installation UUID, generation UUID, exact control path,
device/inode identity, polling interval, and shutdown deadline. It contains no
service credentials. Every referenced record and directory must be owned by the
service account with no group or other access. The bootstrap command never
modifies application databases, provider accounts, Temporal, or installed data.
It has an overall deadline and honors cancellation between filesystem steps.
An interrupted bootstrap can leave an incomplete new control directory. It does
not overwrite that directory on retry: inspect the records and use a fresh path
only while the installation has never served work. Never bootstrap a replacement
for an installation being restored.

`NODE_ENV=production` requires a binding. An API configured for OIDC also requires
one. An explicit private-team profile cannot fall back to development mode.
Existing hermetic `createApp` tests and local development without these production
settings retain their unguarded setup; they are not the supported private-team
deployment profile.

## Runtime behavior

Request handlers check the current generation. Event streams recheck immediately
before each content/change/keepalive publication. Realtime checks authorizations,
document publication, connection receipts, and awareness handling. Runner API
calls and provider methods, worker authority clients, harness commands and native
turn authority, and workflow dispatch calls also recheck the generation.

Each process watches the authority at the configured interval. Retirement,
missing or malformed control records, changed ownership/mode, and changed physical
identity stop the process: active execution signals are aborted, servers close,
and the process exits after the configured shutdown deadline if graceful cleanup
does not finish. Existing durable attempt markers, grants, spending reservations,
Git intents, and delivery decisions are preserved. A missing local provider
result never becomes permission to dispatch that attempt again.

Checks are cooperative, not an atomic transaction across PostgreSQL, providers,
and filesystems. A request already in progress can finish before it observes
retirement. An external provider may continue work after cancellation. Therefore
the offline recovery preflight must still prove that old local processes,
connections, and configured containers are stopped before activation. A Git
retirement marker alone cannot establish this. Unknown provider cost holds remain
unknown until independently reconciled.

## Recovery state machine

The library stores immutable generation, retirement, successor, and activation
records. Publication writes and fsyncs a private temporary, atomically links the
complete record without replacing a concurrent winner, then fsyncs the directory.
An exact operator retry can finish a publication interrupted after linking. A
partial temporary is never an authoritative record; foreign hard links are refused.

1. Verify the trusted archive and staged data, and persist the operator's exact
   recovery plan while services remain offline.
2. Retire the old generation permanently. One retired generation can select only
   one successor. Interrupted retirement never authorizes the old generation again.
3. Prepare the replacement generation in the **original** control directory.
   Original Git/staging intents remain immutable; their verified target cutover
   authority is a separate requirement.
4. Revoke restored sessions, login transactions, and pending invitations. Rotate
   all service credentials, update the private harness configuration, and bind
   every replacement service to the new generation.
5. Fence restored queued/running agent work and Temporal dispatch so replay cannot
   repeat an uncertain provider invocation. Preserve immutable attempts and
   unknown monetary reservations rather than treating cancellation as zero cost.
6. Review restored authority against the stopped source: memberships, channel
   permissions, source bindings/revocations, and agent consent may have changed
   after the backup. Conservatively reconcile revocations or obtain explicit
   operator reconfirmation of the exact restored authority set. Retaining a
   historical membership does not make it current authorization.
7. Verify the exact replacement PostgreSQL, artifacts, collaboration state,
   Temporal namespace/storage, worker configurations, physical effects, and
   credentials. Persist the complete verification and operator acceptance receipt.
8. Activate the successor only after all gates pass. Failure after retirement keeps
   the old generation fenced and the replacement unavailable. Resume the same
   immutable plan; do not remove retirement records to recover availability.

Only the API may start in a prepared generation with the explicit setting
`COFORM_INSTALLATION_MAINTENANCE=true`. Only `GET /api/health` is available and
reports `maintenance: true`, `ready: false`; every other request returns 503
before authentication or business handlers. This gate remains closed even after
the generation becomes active. Reopening requires an explicit restart with the
setting absent or exactly `false`; misspelled boolean values refuse startup.
Workers require an active generation at startup and stay stopped during upgrade
checks. Maintenance startup can initialize database schema and service metadata.
Restore preparation uses only the verified isolated replacement database. An
active-source maintenance candidate additionally requires the separate reviewed
upgrade plan, stopped writers and pre-start checkpoint; the flag alone does not
authorize operating on installed state.

The runtime library supports bounded lineage validation across generations, but
end-to-end repeated restore generations and hard-loss recovery are not certified.
The current lineage limit is 64 generations including the initial installation;
operators must extend and verify the protocol before preparing a 65th generation.
Missing old control authority needs a separate operator fencing procedure; making
a new control directory is not evidence that the old installation is retired.

## Evidence and remaining release work

`pnpm --filter @coform/installation test` verifies retirement, competing successors,
copied and altered records, publication retry, per-invocation refusal, and bounded
shutdown of an actual child process. The API installation tests use real temporary
PostgreSQL schemas when `TEST_DATABASE_URL` is set, including a stream retired
during an awaited authorization read. Normal worker regression suites exercise
their existing durable cancellation and no-repeat behavior.

These checks prove the lifecycle boundary. Current security/accounting
reconciliation, generation-specific dispatch and actual PostgreSQL/Temporal
replacement preparation have separate evidence in [recovery activation](recovery-activation.md).
The offline activation command and configuration publication have isolated
PostgreSQL/Temporal evidence described there. A complete host/operator acceptance
and the remaining interruption cases are separate release requirements. No
installed service or application data was restored by these tests. The
[schema upgrade rehearsal](supported-upgrade.md) covers transaction rollback and
interrupted migration startup separately from restored-generation activation.

After upgrading an existing configuration, restart every old service with the
new binding before relying on lifecycle fencing. Editing environment files does
not retroactively guard already-running processes. Setup never stops or restarts
services. The recovery preflight still requires the complete stopped-service
topology and refuses observable active writers.
