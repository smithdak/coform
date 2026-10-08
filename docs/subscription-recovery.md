# Subscription recovery with a fresh owner sign-in

This extension restores **registration metadata only**. Rotating access, refresh,
ID-token, authorization and transfer files never enter the archive. Its current
implementation supports a stopped, available original installation and a newly
prepared runner declaration. Installed end-to-end verification is still pending;
the earlier recovery reports do not certify this extension. Subscription
engineering requires its separate fresh conformance certificate. Subscription
application upgrade and decommission remain refused.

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

After normal core container launch, import the fresh nonsecret account receipt
through the current owner's authenticated API and explicitly grant new consent.
No restored task or uncertain provider request is replayed. Generate a new
successor inventory; it captures current registration metadata and the reviewed
configuration/launch history while excluding the credential root. Stop every
writer and use the reviewed Temporal stop sequence before taking the next backup.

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
the successor inventory. Installed engineering recovery verification remains
pending; this integration is not covered by the runner-focused evidence below.

The initial profile does not support lost-source recovery, automatic login,
restoring bearer-token backups, or relaxing original account identity. Keep its
installed rehearsal outcome and any remaining engineering/upgrade limitations in
the release acceptance record.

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
fresh owner reference and narrowed runner compilation. They do not establish an
installed restore, clean successor startup or second backup; that rehearsal is
still pending. Engineering certificate integration, subscription upgrade/failure
recovery, decommission and real-account acceptance require separate evidence.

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
installed engineering recovery. Those remain separate acceptance steps.
