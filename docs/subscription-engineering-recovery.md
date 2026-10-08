# Re-register engineering after subscription recovery

This procedure prepares an additive engineering certificate before a restored
installation's activation plan is compiled. It requires the source installation
and database to remain available with writers stopped. It does not restore tokens,
modify historical conformance, install an environment overlay, start a worker, or
renew an old execution. The source-unavailable case remains outside this profile.

Complete the reviewed subscription recovery prelude first: capture registration
metadata, permanently retire the source credential authority, and restore a
disconnected registration on the exact target credential host. Retain its accepted
plan digest and retirement/restoration receipts. Keep the staged filesystem
pristine and all source writers stopped. The current administrator identity,
scoped agent, shared channel and complete source database snapshot will be checked
again during certificate preparation, probing and publication.

The same human owner then completes fresh sign-in on that target host and uses
[prepare-worker](subscription-setup.md#prepare-the-runner-without-starting-it) in a
new private directory with the `engineering` purpose. Select the same connection
identity and exact model as the captured engineering runtime. The new connection
revision must advance the captured authority. Preparation may narrow the agent or
scope selection, but cannot broaden the original engineering binding. A catalog
read is not an inference probe or evidence of remaining plan allowance.

Use a separate reviewed operator tooling checkout with frozen dependencies,
outside the source application/build, captured roots, staged replacement,
credential stores and lifecycle control. Keep its source unchanged throughout
preparation, protocol verification, probing and publication: the commands hash
their working tree and run the fixed suites from it. Keep the original
`sourceApplicationDirectory` and `sourceWebDistDirectory` in the accepted recovery
plan; the tooling copy does not replace their authority. Do not install tooling
dependencies into an immutable release package.

Change the original operator shell to that tooling checkout before running the
commands below. A shell or `pnpm` parent left inside the stopped source or target
trees causes the process preflight to refuse; a subshell does not relocate its
parent. Run as the owner of the private recovery, credential and configuration
files with the [required Linux process visibility](recovery-activation.md#operator-activation-command).
A separate mode-0600 password file supplies the stopped source database credential;
the password is read into memory and never included in the certificate or output.

```sh
cd /absolute/reviewed-operator-tooling
```

## Prepare exact recovered authority

Save a mode-0600 JSON request with the actual generated IDs and declared source
environment paths. The environment files must already belong to the captured
recovery inventory. Choose a fresh runtime ID; do not reuse the old one.

```json
{
  "version": 1,
  "recovery": {
    "directory": "/private/operator/subscription-recovery-001",
    "acceptedPlanDigest": "ACTUAL_ACCEPTED_RECOVERY_PLAN_SHA256"
  },
  "scope": {
    "organizationId": "ACTUAL_ORGANIZATION_ID",
    "workspaceId": "ACTUAL_WORKSPACE_ID",
    "clientId": "ACTUAL_CLIENT_ID",
    "clientSpaceId": "ACTUAL_CLIENT_SPACE_ID",
    "engagementId": "ACTUAL_ENGAGEMENT_ID"
  },
  "ownerId": "ACTUAL_HUMAN_ID",
  "agentId": "ACTUAL_AGENT_ID",
  "repositoryId": "EXISTING_REPOSITORY_ID",
  "previousRuntimeId": "EXISTING_SUBSCRIPTION_RUNTIME_ID",
  "runtimeId": "NEW_RECOVERED_RUNTIME_ID",
  "environmentFiles": {
    "api": ["/private/source-configuration/api.env"],
    "engineering": ["/private/source-configuration/engineering.env"]
  },
  "preparedSubscriptionDirectory": "/private/target-subscription/setup/engineering-selection",
  "conformanceAllowance": {
    "attempts": 1,
    "deadlineSeconds": 60,
    "acknowledgement": "consume-selected-chatgpt-plan-allowance"
  }
}
```

```sh
pnpm provider:setup subscription-recovery-prepare \
  --request /private/operator/recovered-engineering-request.json \
  --database-password-file /private/operator/source-database.password \
  --directory /private/operator/recovered-engineering-review-001

pnpm provider:setup subscription-recovery-protocol \
  --directory /private/operator/recovered-engineering-review-001
```

The new review directory must be separate from the source roots, staged restore,
credential stores, lifecycle control and prepared worker declaration. Preparation
reads current stopped-source authority rather than accepting an old browser
session or exported membership list. It pins the source and restored repository,
`.git` directory and effect lock identities, captured configuration and pristine
inventory. It does not run Git inside an unactivated restore or approve a new base
commit. Ordinary Git authority and reviewed base-adoption checks still apply.

The first profile accepts one repository binding for the selected previous
runtime. A runtime reused across multiple repositories requires a separate
reviewed extension; it is refused rather than disabling other bindings implicitly.
Unrelated runtime registrations and evidence remain unchanged.

## Review one separate quota-consuming probe

The fixed protocol suites make no live account calls. After reviewing their
private reports, the exact plan, fresh connection and allowance acknowledgment,
the owner may authorize the account probe:

```sh
pnpm provider:setup subscription-recovery-account \
  --directory /private/operator/recovered-engineering-review-001 \
  --database-password-file /private/operator/source-database.password \
  --accept-plan ACTUAL_REVIEWED_ENGINEERING_PLAN_SHA256 \
  --allow-subscription-conformance
```

Only one prescribed memory file is exposed. The probe rechecks the current model
catalog, requires a namespaced read and exact edit, and accepts only completed
Responses streams. No repository bytes or client requirements are submitted.
Its one-attempt allowance, 30–120 second deadline, configured tool-step limit and
request/response byte bounds are explicit. Remaining subscription allowance and
monetary price remain unreported; observed token counts do not imply free usage or
an exact output-token cap.

An exclusive durable `ACCOUNT-INTENT.json` precedes credential checkout and every
network request. Request markers and exact provider response IDs retain completed
or unknown outcomes. Interrupted, partial, timed-out or lost-result attempts never
redispatch. Preserve those files and inspect account usage before reviewing a new
plan; deleting the intent is not a recovery action. API-key authorization cannot
enable this probe. Injected account or recovery-context evidence cannot publish a
real certificate.

## Publish metadata for the activation review

```sh
pnpm provider:setup subscription-recovery-publish \
  --directory /private/operator/recovered-engineering-review-001 \
  --database-password-file /private/operator/source-database.password \
  --accept-plan ACTUAL_REVIEWED_ENGINEERING_PLAN_SHA256 \
  --accept-account ACTUAL_REVIEWED_ACCOUNT_REPORT_SHA256
```

Publication rechecks current membership, source snapshot, physical recovery
lineage, fresh account and prepared file hashes. It writes immutable
`recovery-engineering-certificate.json` and
`recovery-engineering-attribution.json` in the same private review directory.
An interrupted publication can retry only the exact retained bytes. Protocol
attribution remains distinct from the account's memory-file observation; this is
not a live cancellation, business-condition acceptance or delivery rehearsal.

The final activation compiler must consume the certificate and its exact accepted
digest **before** publishing the immutable activation plan. At that boundary it
rechecks the still-pristine recovery context and source snapshot. The compiler
then remaps the exact reviewed configuration into the successor installation;
later activation phases use their retained lineage and current-account checks,
not a fresh pristine-filesystem assertion after those files have changed.

The transformation disables the selected old runtime for new admissions, appends
a fresh runtime and its fresh account-bound conformance, and replaces only that
worker binding. It preserves old evidence, other configurations, repository/base
authority, jobs, dispatch intents, consumed runtime and unknown usage. It creates
no ordinary subscription consent. After explicit installation activation and
reopening, the owner must grant new product consent before new work can start.
Historical attempts cannot resume with the fresh connection. Conformance expires
after seven days; preparation and protocol evidence must be current within 24
hours when publishing and first consuming the certificate. Later recovery phases
and restarts validate the entire certificate already pinned by the accepted
activation plan, its original prepared declaration, all retained protocol/account
records, and the current exact target account reference. They do not renew those
records or require the old source checkout and pristine quarantine to remain
unchanged. Expired conformance still blocks new engineering admission.

Keep both the private certificate directory and prepared engineering directory
with the successor inventory. The reader returns an explicit list of at most 56
proof/preparation files; its fixed per-file bounds total less than 40 MB. It checks
the operation deadline and cancellation between bounded local reads, and passes
the remaining deadline to credential-store observation. The database snapshot
byte limit is separate. The recovery coordinator additionally verifies the target
host, registration/retirement lineage, installation lifecycle and source snapshot;
a certificate reader alone cannot authorize a recovered installation.

## Reproduce without an account

```sh
COFORM_SUBSCRIPTION_RECOVERY_ENGINEERING_TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/DISPOSABLE_DB \
  node --import tsx scripts/provider-setup/subscription-recovery.test.ts
node --import tsx scripts/provider-setup/subscription-recovery-current.test.ts
pnpm exec tsc --noEmit -p scripts/tsconfig.provider-setup.json
```

This rehearsal creates an OID-pinned disposable PostgreSQL database with fresh
signed synthetic OIDC onboarding. It rereads real identities, memberships,
channels and complete activation snapshots. Prelude/archive/lifecycle authority
and account transport are explicitly injected, so its successful memory-file
result cannot certify a live account or authorize an installed recovery. Separate
tests validate the additive output with the real configuration, domain and API
schemas and exercise before-dispatch, partial-stream and lost-result nonreplay.

The [recorded certificate rehearsal](../artifacts/subscription-recovery-engineering-verification.json)
passed 7 checks and 226 protocol tests across 10 suites in 107.0 seconds, with
unchanged measured source. This is certificate-boundary evidence. Installed
preactivation compilation, subsequent engineering execution and the cost of
repeated full archive checks within the account probe's deadline require their
separate integration rehearsal before live use.

The separate retained-proof regression passed nine checks using locally constructed
synthetic evidence and a real private synthetic-auth store. It covers historical
expiry, exact evidence/preparation binding, disconnect/reconnect refusal and zero
network calls. This tests validation of already accepted records; it does not
exercise publication or establish actual account conformance.

## Installed recovery rehearsal

The [installed engineering recovery record](../artifacts/subscription-engineering-installation-recovery-verification.json)
passes all 26 phases in 890.161 seconds. It starts an actual source engineering
host and protected Git repository, captures and retires source authority,
activates four clean core services, requires fresh consent, and executes three
synthetic Responses through the real restored worker and file broker to produce
a candidate. The base and protected builder stay unchanged. Clean host
restoration, complete successor inventory and a second verified/staged archive
also pass.

The independent audit verifies 765 unchanged source byte/mode records, including
26 explicit operator overlays over `ffb0492`, and 222 exact-image runtime sources.
It checks receipt/certificate lineage, candidate authority and exact cleanup.
Both earlier fixture setup failures remain recorded. Later authentication and
decommission changes have separate evidence; this is not a full current-image
release acceptance record.

Run from a separate frozen tooling checkout with a matching verified release
package and a populated offline pnpm store. The harness creates disposable
PostgreSQL/Temporal/core containers and host workers, then checks exact cleanup.
Its outer deadline is 30 minutes; individual operation limits stay fixed.

```sh
COFORM_TEST_SUBSCRIPTION_ENGINEERING_RECOVERY=1 \
COFORM_SUBSCRIPTION_INSTALLATION_PACKAGE=/PRIVATE/VERIFIED_RELEASE \
COFORM_SUBSCRIPTION_ENGINEERING_PNPM_STORE=/PRIVATE/PNPM_STORE \
COFORM_SUBSCRIPTION_ENGINEERING_RECOVERY_REPORT=/PRIVATE/engineering-recovery.json \
  pnpm test:subscription-engineering-recovery
```

Account/catalog/Responses, human commands and retained conformance shapes are
synthetic. Foreign process visibility is injected; actual container, database,
credential, lifecycle and immutable activation checks run normally. No account
probe or certificate publication occurs. Monetary usage remains unknown, and
this rehearsal does not perform candidate build verification, delivery or human
acceptance. Those retain their separate release evidence and decisions.
