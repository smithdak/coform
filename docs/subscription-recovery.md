# Subscription recovery with a fresh owner sign-in

This extension restores **registration metadata only**. Rotating access, refresh,
ID-token, authorization and transfer files never enter the archive. Its current
implementation supports a stopped, available original installation and a newly
prepared runner declaration. The installed runner-only rehearsal below passed
with synthetic accounts and Responses, including a second clean archive.
Subscription engineering requires its separate fresh conformance certificate;
its [installed synthetic rehearsal](../artifacts/subscription-engineering-installation-recovery-verification.json)
now passes. Both [interrupted upgrade recovery](../artifacts/subscription-interrupted-upgrade-verification.json)
and [successful promotion](../artifacts/subscription-upgrade-promotion-verification.json)
pass for the runner profile, excluding optional host supervisors. The separate
[subscription decommission procedure](retention-and-decommission.md) has
[focused proof](../artifacts/subscription-decommission-verification.json) and a
[passing installed rehearsal](../artifacts/subscription-installed-decommission-verification.json). Decommission's permanent local
credential fence cannot be used as this recovery procedure's retirement receipt.
No fixture result certifies live account access or independent human acceptance.

Use the existing [archive and activation procedure](recovery-activation.md) for
private configuration, exact release checks, source process visibility, a fresh
empty replacement database and the original external lifecycle control directory.
The original source and its current PostgreSQL authority must remain available.
Do not copy an old credential store or delete an auth retirement record.

## Capture and propose registration retirement

Generate a current [subscription inventory](recovery-inventory.md#subscription-registration-capture)
while every optional supervisor can still be observed. Stop all application,
worker and Temporal writers, plus every CLI using the credential store. Refresh
the retained inspection, capture and verify an archive, then stage it into a
new quarantine. Credential storage remains outside every captured root.

Create a `0600` request in a private `0700` operator directory. All paths below
are explicit examples to replace with the inspected deployment's actual paths:

```json
{
  "version": 1,
  "archive": "/srv/coform-recovery/archive",
  "checksum": "EXACT_ARCHIVE_MANIFEST_SHA256",
  "staged": "/srv/coform-recovery/replacement",
  "directory": "/srv/coform-recovery/subscription-review",
  "targetCredentialDirectory": "/srv/coform-recovery/fresh-credentials",
  "sourceApplicationDirectory": "/srv/coform-release",
  "sourceWebDistDirectory": "/srv/coform-release/apps/web/dist",
  "postgresContainer": "EXACT_ORIGINAL_POSTGRES_CONTAINER",
  "timeoutMs": 120000,
  "maxDatabaseEntries": 10000,
  "maxDatabaseBytes": 8000000
}
```

The target credential directory must not exist. It and the review directory must
be separate from each other, the archive, quarantine, source roots, source
application/build and installation control. The database password comes only
from the explicit `passwordEnvironment` retained in the archive configuration.

Run from a private operator working directory outside all inspected source and
replacement application/data roots. Use the actual reviewed Node executable and
loader; a shell or `pnpm` parent left inside a source checkout correctly blocks
the stopped-process check. The operator still needs the documented Linux process
visibility and ownership profile; these commands do not bypass it.

```sh
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/subscription-recovery-cli.ts plan --request /srv/coform-recovery/subscription-request.json --quiesced
```

Read the private `SUBSCRIPTION-RECOVERY-PLAN.json`. It binds trusted archive and
pristine restored bytes, exact source release, original lifecycle, current
registration identities, source file inventory and current database authority and
accounting. Planning neither retires credentials nor starts a service.

## Apply exactly that plan

```sh
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/subscription-recovery-cli.ts apply --directory /srv/coform-recovery/subscription-review --accept EXACT_PLAN_DIGEST --quiesced
```

Acceptance permanently fences the original auth store and redacts credentials
under both current and legacy registration locks. This is local retirement;
remote account revocation is not claimed. It then creates a distinct host with
disconnected registrations and newer authority. The original installation
generation remains active until the separately reviewed installation activation,
but its services must stay stopped and its credentials cannot be used again.

A lost retirement or restoration response can resume only the same plan,
operation and target. Never rerun against another directory to evade a refusal.
Unknown partial auth writes require the identity-bound
[private quarantine procedure](subscription-setup.md#interruption-and-recovery-limits).
Once the target owner signs in, applying registration restoration again refuses
to overwrite that changed target. Use `inspect` to verify the completed prelude:

```sh
/usr/bin/node --import /srv/coform-release/node_modules/tsx/dist/loader.mjs /srv/coform-release/scripts/recovery/subscription-recovery-cli.ts inspect --directory /srv/coform-recovery/subscription-review --accept EXACT_PLAN_DIGEST
```

`inspect` is a pre-activation check. It requires the original generation active,
writers stopped and restored data pristine. It is not a service readiness check
after database/Temporal activation changes the quarantine.

## Sign in, prepare and review activation

Use [subscription setup](subscription-setup.md) `connect` with the same owner and
connection against `fresh-credentials`. Sign in as the retained account identity.
An identity-only grant is not ready for execution. Fetch its actual plan-enabled
catalog and run `prepare-worker` into a separate new private directory, selecting
only retained runner scopes, agents, models and purposes. Do not predict which
authority revision a login will produce.

Add this field to the ordinary private installation activation request:

```json
{
  "subscription": {
    "recovery": {
      "directory": "/srv/coform-recovery/subscription-review",
      "acceptedPlanDigest": "EXACT_PLAN_DIGEST"
    },
    "runnerPreparedDirectory": "/srv/coform-recovery/fresh-runner-selection"
  }
}
```

The activation proposal pins the actually observed ready connection, target
physical identity, registration lineage and prepared bytes. A disconnect,
reconnect, changed preparation or changed source authority invalidates it. The
runner receives the exact target credential mount; the API receives no credential
directory. Normal installation activation still retires the old generation,
reconciles current permissions/accounting, stops old work and grants, and creates
a fresh dispatcher namespace. Every retained current subscription consent becomes
an explicit disabled next revision, with immutable admissions/history preserved.

After [normal core container launch](container-recovery-launch.md), sign into
Coform again through the retained OIDC provider; archived browser sessions are
invalidated. Import the fresh nonsecret account receipt through the current
owner's authenticated API and explicitly grant new consent. No restored task or
uncertain provider request is replayed.

Initialize the [recovered Temporal journal](recovery-successor-inventory.md#initialize-the-temporal-operator-journal)
before the first successor inventory, while optional supervisors are still
observable. Generate that inventory with every selected core/optional service;
it captures current registration metadata and reviewed configuration/launch
history while excluding the credential root. Before the next backup, stop every
application/worker writer, apply the reviewed Temporal stop, explicitly refresh
the inventory, then capture, verify and stage. Do not use a stale pre-stop manifest
or an unreviewed `docker start` to reopen the recovered Temporal service.

## Engineering certificate before final activation

Engineering recovery additionally requires the separately reviewed
[fresh-account conformance procedure](subscription-engineering-recovery.md).
Complete it after fresh owner sign-in and before the ordinary activation plan is
published. It uses a separate engineering `prepare-worker` directory, the exact
retained repository/runtime binding, and an explicit allowance for the account
probe. It does not grant ordinary execution consent.

Add the accepted certificate to that same subscription request:

```json
{
  "subscription": {
    "recovery": {
      "directory": "/srv/coform-recovery/subscription-review",
      "acceptedPlanDigest": "EXACT_PLAN_DIGEST"
    },
    "runnerPreparedDirectory": "/srv/coform-recovery/fresh-runner-selection",
    "engineeringCertificate": {
      "directory": "/srv/coform-recovery/engineering-certificate",
      "acceptedCertificateDigest": "EXACT_CERTIFICATE_DIGEST"
    }
  }
}
```

The initial integration handles one selected subscription repository/runtime
replacement. It preserves the original runtime and conformance evidence,
disables that runtime for new admission, and adds a fresh runtime bound to the
actually observed account. Other subscription provider bindings must not remain
unconverted. Repository paths, policies, base authority, recorded jobs and
uncertain accounting are not rewritten by the certificate.

The compiler binds this additive metadata into the original immutable activation
plan before remapping physical paths. After activation, historical certificate
checks verify exact retained proof, preparation and current account identity;
they do not rerun the pristine-quarantine check or execute an account request.
Ordinary admission still enforces conformance expiry and new owner consent.
Launch the optional engineering worker with the normal activated host-service
command; do not edit the compiled environment or add an API overlay afterward.
Retain both the original physical cutover records and the fresh certificate for
the successor inventory. The separate [installed engineering recovery record](../artifacts/subscription-engineering-installation-recovery-verification.json)
passes all 26 phases in 890.161 seconds, including the actual host worker and
protected Git candidate after fresh synthetic consent. Account conformance is
shaped fixture evidence; live probing/publication and human acceptance remain open.

The initial profile does not support lost-source recovery, automatic login,
restoring bearer-token backups, or relaxing original account identity. Keep its
installed rehearsal outcome and any remaining engineering/upgrade limitations in
the release acceptance record.

## Installed runner recovery evidence

The [installed recovery record](../artifacts/subscription-installation-recovery-verification.json)
passed **1/1 with no skips or failures in 955.404 seconds**. Its 736 selected
sources were unchanged: 730 matched `7d7dc44313b0c2fd506eb745d86678b1d9d5fb17`
and six recorded fixture corrections differed. All 222 runtime files matched
the verified image. The record retains the three earlier failed attempts and an
independent agent source, receipt and exact-resource cleanup audit.

This disposable Linux/PostgreSQL 18 run exercised source retirement and token
redaction, a disconnected target, fresh synthetic sign-in, normal activation,
four clean core launch receipts, disabled old consent and immutable history,
fresh consent and one new artifact, preservation of an interrupted admission
without replay, a reviewed clean runner restart, and a second token-free archive.
The clean launcher and inventory checks ran before separately declared synthetic
Responses injection, which was removed before the second archive.

Account/OIDC/Responses and human-role commands were synthetic; foreign `/proc`
inspection was injected. Actual Docker authority, PostgreSQL clients, lifecycle
and credential checks ran in production code. This proves neither a live account
nor independent operator/stakeholder acceptance, installed engineering recovery,
subscription upgrade, or activation of a second recovered generation.

## Focused implementation evidence

The [runner recovery implementation record](../artifacts/subscription-runner-recovery-implementation.json)
records **31/31 focused tests, zero skips/failures, 13.245 seconds**, plus passing
recovery and release TypeScript checks. All 51 explicitly selected source files
stayed unchanged during the run. This was measured working-tree code relative to
`740cad6d3466288ec0189c290cd34782ca765829`; the record lists every difference
from that commit and each file's SHA-256. The selected set is not the complete
transitive dependency closure. The retained TAP SHA-256 is
`272532dd8de81e3074a22a48ab745ef282513273ed137a0838c787bab20eecd1`.

These tests use real private stores, locks, archive bytes and signed synthetic
OAuth, with explicit simulated application, database-snapshot and stopped-writer
observations in the prelude fixture. They establish the refusal and retry rules,
fresh owner reference and narrowed runner compilation. Those focused tests alone
do not establish installed restoration; the separate installed record above
provides that runner-only evidence. Engineering recovery, subscription upgrade,
decommission and real-account acceptance retain their separate limits.

The separate [engineering integration record](../artifacts/subscription-engineering-recovery-integration.json)
records **26/26 focused tests, zero skips/failures, 19.142 seconds**, with passing
recovery and release TypeScript checks. All 64 selected source files were unchanged
during the run, measured against `7d7dc44313b0c2fd506eb745d86678b1d9d5fb17` with
explicit working-tree differences. This selected set is not the complete import
closure. TAP SHA-256 is
`10a8656bfb177255f92b02554dc5ede262572142e02b0961f66c94d8f539d56c`.
The new compiler fixture constructs retained certificate/account/protocol record
shapes while exercising real private stores, signed synthetic sign-in and prepared
files. It verifies immutable compilation, later phase checks and historical target
preservation; it does not establish certificate publication, account capability or
installed engineering recovery. The installed record above supplies the separate
synthetic recovery proof; actual account capability and publication remain
acceptance steps.
