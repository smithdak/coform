# Register the first provider for a fresh private team

This procedure prepares a first OpenAI engineering registration for the team
created through [OIDC onboarding](team-onboarding.md). It uses the team's actual
generated identities and the installation's observed recovery inventory. It does
not use `setup:local`, Northstar, seed tokens, or the deterministic fixture.

The preparation and protocol stages make no provider calls. **The account stage
must remain unrun until the operator has selected the account, exact model,
separate conformance allowance and account spending controls.** No model or price
is selected by default. The example amounts below are placeholders for an
explicit decision, not permission to spend.

Run from the reviewed source release, with its locked dependencies installed,
Node, pnpm, Git, Linux `flock`, and local Docker inspection available. The CLI is:

```bash
node --import tsx scripts/provider-setup/cli.ts ACTION OPTIONS
```

Use a separate host Git checkout at the exact reviewed release commit, with
`pnpm install --frozen-lockfile` completed. Set the inventory selection's
`sourceCheckoutDirectory` to that checkout and `sourceRevision` to its full
`git rev-parse HEAD`. The CLI verifies both its current working directory and
HEAD against that observation. A release package's immutable `source/` directory
is preserved packaging evidence; it is not an ordinary Git/dependency workspace
for these commands. Do not install dependencies into or edit the retained
release package. Review the image/source correspondence when generating the
inventory, and start the host engineering supervisor from the same exact checkout.

## Observe the team and installation

1. Sign in as the installation administrator, finish onboarding, and create an
   engineering agent in **Settings → Agents & execution**. Give it an appropriate
   channel shared with the administrator. Do not start any work yet.
2. In that authenticated browser, inspect `/api/session` and
   `/api/engagements/ACTUAL_ENGAGEMENT_ID/agent-configuration`. Copy the complete
   `scope`, your human `actor.id`, and the selected agent's `actor.id` into the
   request below. The CLI independently reads these same authorized endpoints at
   preparation, before each probe request/tool, and at publication. It pins both
   current membership records, including revisions and channel IDs.
3. Generate or refresh the [effective recovery inventory](recovery-inventory.md)
   for the exact six private-team containers. This can run while services are
   active. Keep its private `recovery.json` path. Preparation and publication
   re-inspect the actual container IDs, images, effective environment, mounts and
   selected source files; an old copied environment export is insufficient.
4. Select the operator-owned Git repository, exact branch ref and full current
   commit. The bounded profile accepts at most 256 regular UTF-8 files totaling
   5 MB. Define exact allowed file paths and protected paths. State roots and the
   repository effect lock must be private paths outside the repository. The tool
   inspects committed bytes without checkout, filters, hooks or branch writes.

For the initial application profile, review the
[representative issue tracker](../examples/issue-tracker) and the
[delivery prerequisites](provider-delivery.md#check-the-prerequisites) **before
preparing this registration or authorizing its account probe**. The repository's
committed `build.mjs` must copy `src/index.html`, `src/client.js` and `src/site.css`
into `COFORM_OUTPUT_DIR`. Allow the provider to edit those source files and protect
the builder, as shown below. Setup does not copy or commit the example. A runtime
registered for different paths cannot modify these build inputs; correcting an
installed registration requires a separate reviewed configuration merge.

This tool is deliberately limited to **first engineering registration**. It
refuses an inspected API that already has engineering configuration or a service
credential, including registrations in another engagement. Updating existing
registrations needs a separate reviewed configuration merge; do not remove their
environment settings to make this procedure pass.

Create a private mode-0700 review parent outside repositories, lifecycle control
and captured data roots. Save request JSON and the browser's current session in
mode-0600 files owned by the operator. The session file contains exactly one line
`coform_session=VALUE`, obtained from the signed-in browser's cookie storage. It
is an ordinary short-lived authenticated session, not a bootstrap credential.
Do not place it in shell arguments, source control, logs or shared artifacts.
The CLI sends it only to the exact selected product origin, rejects redirects,
and never writes it into a plan. Delete the session file and sign out after use.

## Prepare a disabled registration

The `worker.installationId` below is the **UUID in the current lifecycle binding**,
not the human-readable inventory label. Its exact generation and control path
are read and checked from the inventory. Substitute every `ACTUAL_*` value:

```json
{
  "version": 1,
  "apiOrigin": "https://coform.example.com",
  "recoveryInventoryFile": "/private/operator/inventory-001/recovery.json",
  "scope": {
    "organizationId": "ACTUAL_ORGANIZATION_ID",
    "workspaceId": "ACTUAL_WORKSPACE_ID",
    "clientId": "ACTUAL_CLIENT_ID",
    "clientSpaceId": "ACTUAL_CLIENT_SPACE_ID",
    "engagementId": "ACTUAL_ENGAGEMENT_ID"
  },
  "ownerId": "ACTUAL_HUMAN_ID",
  "agentId": "ACTUAL_AGENT_ID",
  "repository": {
    "id": "repository-first-application",
    "name": "First application",
    "rootPath": "/private/team-repository",
    "ref": "refs/heads/main",
    "baseCommit": "ACTUAL_FULL_COMMIT_ID",
    "effectLockPath": "/private/team-engineering/locks/repository.lock",
    "pathPolicy": {
      "version": "application-files@1",
      "allowedPaths": ["src/index.html", "src/client.js", "src/site.css"],
      "protectedPaths": ["build.mjs", "verification"]
    }
  },
  "runtimeId": "runtime-first-openai",
  "provider": {
    "provider": "openai",
    "model": "ACTUAL_APPROVED_MODEL_ID",
    "maxSteps": 4,
    "maxOutputTokens": 1024,
    "reservationMinor": 50
  },
  "worker": {
    "installationId": "ACTUAL_LIFECYCLE_INSTALLATION_UUID",
    "dataRoot": "/private/team-engineering/worker",
    "candidateJournalRoot": "/private/team-engineering/candidate-journal",
    "committer": {
      "committerName": "Team engineering supervisor",
      "committerEmail": "engineering@example.com"
    }
  },
  "conformanceAllowance": {
    "currency": "USD",
    "reservedMinor": 100,
    "accountLimitAcknowledgement": "separately-authorized-provider-account-limit-required",
    "deadlineSeconds": 120
  }
}
```

```bash
node --import tsx scripts/provider-setup/cli.ts prepare \
  --request /private/operator/provider-request.json \
  --session-file /private/operator/session.cookie \
  --directory /private/operator/provider-review-001

node --import tsx scripts/provider-setup/cli.ts protocol \
  --directory /private/operator/provider-review-001
```

`prepare` writes a new immutable `plan.json`, `pending-api.json` with
`enabled:false` and no conformance, and matching `pending-worker.json`. Nothing
is installed or started. Review the full scope, memberships, physical repository
identity, base, paths, model, bounds, active lifecycle and plan digest.

`protocol` runs the seven explicit domain, broker, Git, SDK and worker suites
from their owning package directories, avoiding retained-worktree discovery.
Bounded private reports identify the tests and exact source fingerprint. This
evidence is labelled `injected-protocol-only`; it cannot enable the runtime.
Plans/protocol evidence expire after 24 hours, and source changes require fresh
preparation and protocol verification.

## Separately authorize one account capability probe

After account/model/allowance approval, supply a dedicated account key through
the operator's private environment as `COFORM_PROVIDER_CONFORMANCE_OPENAI_API_KEY`.
Do not pass it in the CLI arguments. Then, and only then:

```bash
node --import tsx scripts/provider-setup/cli.ts account \
  --directory /private/operator/provider-review-001 \
  --session-file /private/operator/session.cookie \
  --accept-plan ACTUAL_REVIEWED_PLAN_SHA256 \
  --allow-paid-provider-conformance
```

The probe uses the installed AI SDK and OpenAI adapter. It sends only a synthetic
memory-only file task plus opaque team IDs, never repository bodies or accepted
client requirements. The model must read the file's exact digest, replace it
with the prescribed bounded content, and finish. No business acceptance,
ordinary execution grant, candidate, Git change, build or delivery is created.

Only POST requests to `https://api.openai.com/v1/responses` are allowed, with
manual redirect refusal, no retries, at most `maxSteps` requests, 64 KiB request
bodies, 1 MB response bodies, the exact output-token limit and a 30–120 second
deadline. These are request bounds and an external accounting reservation,
**not a provider-enforced monetary cap**. Confirm account spending controls
separately before authorizing the command.

Before the first request, `ACCOUNT-INTENT.json` permanently consumes this probe
identity. A timeout, crash, lost result, cancellation or failed response retains
the full separate allowance as **unknown cost**. The command cannot dispatch
again in that directory, even after a pre-request interruption. Preserve the
intent, reconcile with the account operator, and obtain separate authorization
before preparing another attempt. Removing the marker is not recovery.

Successful private `account-report.json` retains actual bounded `resp_` response
IDs separately from the locally assigned probe ID, reported token usage and
`costMinor:null`. Each request also has an immutable private request marker and
an `X-Client-Request-Id` derived from the probe ID, with a separate observed
response marker when a response arrives. Retain these for interruption/billing
investigation; a missing response marker leaves cost unknown. OpenAI's API identifies individual Responses and reports token
usage; these fields are not an invoice or proof that a local abort stopped remote
charging. See the [Responses reference](https://developers.openai.com/api/reference/typescript/resources/responses)
and [request debugging guidance](https://developers.openai.com/api/reference/overview).
The tool does not retrieve, delete or cancel stored responses.

## Review billing and publish configuration

Obtain the actual account billing receipt, retain it privately, and record its
SHA-256 plus the observed cost in a mode-0600 settlement file. Never derive the
price from token counts or substitute zero for unavailable billing:

```json
{
  "version": 1,
  "accountReportDigest": "ACTUAL_ACCOUNT_REPORT_SHA256",
  "currency": "USD",
  "costMinor": 1,
  "providerReceiptSha256": "ACTUAL_BILLING_RECEIPT_SHA256",
  "reviewedBy": "ACTUAL_HUMAN_ID"
}
```

The amount above is illustrative. Publication refuses an unreviewed, mismatched
or over-allowance receipt. Billing remains an explicit operator attestation: the
tool checks the supplied receipt reference and amount; it does not query the
provider's billing system. It also refuses injected account/topology evidence,
missing intent/report, changed model/scope/source, changed memberships, changed
repository head/identity and changed installation authority.

```bash
node --import tsx scripts/provider-setup/cli.ts publish \
  --directory /private/operator/provider-review-001 \
  --session-file /private/operator/session.cookie \
  --accept-plan ACTUAL_REVIEWED_PLAN_SHA256 \
  --accept-account ACTUAL_REVIEWED_ACCOUNT_REPORT_SHA256 \
  --settlement-file /private/operator/provider-settlement.json \
  --output /private/operator/provider-registration-001
```

This creates new private API/worker JSON, separate service-credential environment
files, an API-only `provider.compose.json`, and exact conformance/evidence records
for the chosen scope/runtime/model. It never edits installed configuration.
Conformance expires seven days after the account observation. Its explicit
`verification-attribution.json` separates observations:

| Check | Protocol evidence | Account evidence |
| --- | --- | --- |
| Denial before effect | Actual broker/domain denials and SDK authorization checks | Current owner/agent authorization around synthetic work |
| Filesystem | Protected broker paths and exact read-before-edit | Only one memory-only file; no live filesystem probe |
| Network | File-only tools, no shell/network tool | Fixed bounded Responses transport |
| Cancellation | Injected cancellation and interrupted broker/worker tests | No live cancellation rehearsal |
| Recovery | Durable broker/worker checkpoint and ambiguity tests | No live session resume; standalone intent cannot redispatch |
| Usage | Holds, settlement and unknown-cost tests | Actual token report plus separately reviewed billing receipt |

The six combined capability checks do not mean every failure was induced against
the live account. Preserve the protocol reports, account IDs, attribution and
billing receipt together. None of them is stakeholder acceptance.

## Install only after reviewing the generated files

Use the exact existing Compose project and immutable image/storage/source
overlays. Append the generated API-only overlay, render `compose config`
privately, and verify that all prior image, lifecycle, OIDC, storage and source
settings remain intact. Explicitly recreate only the API under the normal
operator maintenance procedure. An existing registration discovered at any
stage requires a reviewed merge, not replacement with this first-registration
configuration.

Keep the provider credential in a distinct private host file containing only
`COFORM_ENGINEERING_OPENAI_API_KEY`; do not add it to API/Compose configuration.
The generated `worker.env` contains the exact inspected loopback API endpoint and
active lifecycle binding/control paths. From the reviewed source checkout, start
the host worker with only its declared environment:

```bash
env -i PATH="$PATH" NODE_ENV=production bash -c \
  'set -a; . "$1"; . "$2"; set +a; exec node --import tsx apps/engineering-worker/src/server.ts' \
  coform-engineering /private/operator/provider-registration-001/worker.env \
  /private/operator/provider-key.env
```

Confirm the registered repository/runtime in **Settings → Agents & execution**.
Generate a **new** effective recovery inventory: select the actual engineering
Node PID, its exact worker/key environment files, and the generated API overlay,
API environment and worker JSON as applicable. Its worker state, journal,
repository, lock and configuration roots must be retained. Preserve the external
lifecycle authority; this procedure never creates a new generation or bypasses
retirement. Do not use fixture launchers that select `data/engineering` defaults.

## First ordinary engineering work

Set the engagement's monetary/runtime/attempt limits and review the selected
runtime's reservation. In the product, write and accept the real requirements
and business conditions, select the agent and authorized inputs, and make an
explicit engineering execution decision. Inspect the durable checkpoint and
private candidate after completion. Unknown provider cost still needs the
normal [budget reconciliation](execution-limits.md) procedure.

This tool registers engineering only. Continue with the [fresh-team delivery
registration procedure](provider-delivery.md) to prepare the protected browser
profile and private staging environment from the actual installed engineering
repository and journal. Account conformance does not complete independent build
checks, human integration or human release decisions. Real-account useful delivery
and an independent operator's acceptance remain separate release gates.

## Reproduce the no-account setup rehearsal

```bash
COFORM_PROVIDER_SETUP_TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/DISPOSABLE_DB \
  node --import tsx --test scripts/provider-setup/provider-setup.test.ts
pnpm exec tsc -p scripts/tsconfig.provider-setup.json --noEmit
```

The rehearsal creates a unique PostgreSQL schema, uses signed synthetic OIDC to
bootstrap a fresh team, creates its agent through the product API, and uses
temporary Git/lifecycle/inventory fixtures. Container inspection and model
transport are injected; no installed data, live tenant or paid account is used.
It verifies disabled preparation, actual package-scoped protocol execution,
current authority and scope checks, interruption before/after dispatch with no
retry, and refusal to publish injected or changed evidence. Disposable resources
are cleaned after the run. Live account conformance is intentionally unrun.

The [2026-10-07 measured rehearsal](../artifacts/provider-setup-verification.json)
passed all 6 setup checks and 159 protocol tests across 7 suites in 84.4 seconds.
It records the exact unchanged source fingerprint and the injected boundaries;
it is not live account certification.
