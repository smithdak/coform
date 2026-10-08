# Register subscription-backed engineering for a fresh team

This is the first engineering registration procedure for a human owner's ChatGPT
plan. It uses the actual generated team and agent IDs, the selected account's
current model catalog, a protected file broker, and the existing private-team
lifecycle. No API key or API billing settlement is required. ChatGPT plan usage
and remaining allowance are **unreported**, never assumed free or unlimited.

Preparation and protocol verification make no model calls. The separate account
probe consumes the selected plan's allowance only after explicit operator
acknowledgment. Account capability evidence does not accept requirements, grant
ordinary work consent, create a candidate, or approve delivery.

## Preserve the installation and choose the exact authority

Use the exact host Git checkout and frozen dependencies described in
[provider registration](provider-engineering.md#observe-the-team-and-installation).
That checkout must match the current effective recovery inventory's
`sourceCheckoutDirectory` and `sourceRevision`. Do not edit or install dependencies
inside an immutable release package. Run these commands as the owner of the
private setup files and credentials; packaged workers use UID 1000.

1. Complete [fresh OIDC onboarding](team-onboarding.md), create the engineering
   agent, and select a channel shared with its human administrator. Download the
   actual scope/owner/agent selection from subscription settings. Keep work
   stopped while configuring the first registration.
2. Follow [owner sign-in and model selection](subscription-setup.md#owner-sign-in-and-model-selection).
   Keep the nonsecret connection/catalog receipt. Select an exact returned model
   ID and prepare a declaration with the `engineering` purpose. The declaration
   can also include the other three purposes if those are deliberately selected;
   do not replace an existing runner declaration with a narrower overlay by
   accident. Preparation performs catalog reads but no inference.
3. Generate the [effective original private-team inventory](recovery-inventory.md).
   This first-registration helper currently accepts `linux-compose-private-team@1`
   and refuses existing engineering configuration or service credentials. An
   upgraded successor installation or existing engineering registration needs a
   separately reviewed configuration procedure.
4. Review the repository's exact branch, committed base, physical path and file
   policy. For the initial application profile, use the protected builder and
   source paths in [delivery prerequisites](provider-delivery.md#check-the-prerequisites).

**Ordering matters:** keep the inspected installation unchanged throughout this
preparation, probe and publication. Install the new API/engineering configuration
only afterward. A subscription runner may already be installed: the original
Compose inventory supports its exact private credential bind and captures only
registration metadata. Include its prepared files as described in
[subscription inventory](recovery-inventory.md#subscription-registration-capture),
and never remove or hide its configuration to bypass inspection. First registration
still refuses an existing engineering runtime; restored installations use the
separate recovery-certificate procedure.

Save a current browser session as a private mode-0600 file containing one
`coform_session=VALUE` line. It is sent only to the selected product origin and is
never written to a plan. Plans pin current administrator/agent memberships and
revisions through authenticated `/api/session` and agent configuration reads;
downloaded IDs alone are insufficient. Use new mode-0700 directories outside
repositories and retained data/control roots for every review/publication.

## Prepare and verify without inference

The request below deliberately leaves all actual IDs, model and paths explicit.
Copy `provider.connection` exactly from the prepared declaration. Its revision is
account authority, not the number of token refreshes.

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
  "runtimeId": "runtime-first-chatgpt-plan",
  "provider": {
    "provider": "openai",
    "authentication": "chatgpt-plan",
    "connection": {
      "id": "ACTUAL_CONNECTION_ID",
      "ownerId": "ACTUAL_HUMAN_ID",
      "revision": 1,
      "digest": "ACTUAL_64_CHARACTER_CONNECTION_DIGEST"
    },
    "model": "EXACT_CATALOG_MODEL_ID",
    "maxSteps": 4,
    "maxResponseBytes": 1000000
  },
  "preparedSubscriptionDirectory": "/private/coform-subscription/setup/engineering-selection",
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
    "attempts": 1,
    "deadlineSeconds": 60,
    "acknowledgement": "consume-selected-chatgpt-plan-allowance"
  }
}
```

```sh
pnpm provider:setup subscription-prepare \
  --request /private/operator/subscription-engineering-request.json \
  --session-file /private/operator/session.cookie \
  --directory /private/operator/subscription-engineering-review-001

pnpm provider:setup subscription-protocol \
  --directory /private/operator/subscription-engineering-review-001
```

Preparation observes the exact active installation, Git source, memberships,
prepared file hashes and current local account reference. It checks out no access
token and performs no account network request. The emitted `pending-api.json`
has `enabled:false` and no conformance; `pending-worker.json` cannot confer
execution authority by itself. No installed file changes.

Protocol verification runs ten explicit suites from their owning package
directories: the existing domain/broker/Git/worker checks plus subscription
transport, OAuth storage and worker binding. Reports and the complete setup source
fingerprint are retained privately. Changed source, stale plans, changed
membership/repository/configuration or changed account/declaration require a fresh
review. Plans and protocol evidence expire after 24 hours.

## Explicitly authorize one subscription capability probe

Review the disabled configuration, selected account/model and separate quota
allowance. This action is optional until the owner authorizes that usage. It does
not import or fall back to any API key.

```sh
pnpm provider:setup subscription-account \
  --directory /private/operator/subscription-engineering-review-001 \
  --session-file /private/operator/session.cookie \
  --accept-plan ACTUAL_REVIEWED_PLAN_SHA256 \
  --allow-subscription-conformance
```

The probe exposes one prescribed memory-only text file, never repository bytes or
client requirements. The selected model must read its digest, apply one exact
edit through namespaced broker tools, then complete. It requires current catalog
eligibility and completed Responses streams. The fixed transport admits one
catalog GET and at most `maxSteps` Responses POSTs with manual redirect refusal,
bounded request/response bytes, context and a 30–120 second deadline. It sends
`stream:true` and `store:false`. These are local execution bounds; subscription
inference does not offer this adapter an exact output-token cap or a reported
remaining-plan quota.

`ACCOUNT-INTENT.json` is durable before credential checkout or inference. Every
POST gets a durable request marker; observed actual `resp_` IDs and completion or
uncertainty are retained separately from the local probe ID. A crash, timeout,
partial stream or lost result cannot redispatch this intent, including an
interruption before its first request. Preserve it and check the account before
separately authorizing another plan; deleting the intent is not recovery. A local
abort does not prove remote generation stopped. Usage remains `costMinor:null`
and `planAllowance:"unreported"`; no monetary receipt or zero price is invented.

## Publish reviewed capability evidence

After the actual account probe succeeds, review its response IDs, observed tokens,
exact source/connection and protocol evidence:

```sh
pnpm provider:setup subscription-publish \
  --directory /private/operator/subscription-engineering-review-001 \
  --session-file /private/operator/session.cookie \
  --accept-plan ACTUAL_REVIEWED_PLAN_SHA256 \
  --accept-account ACTUAL_REVIEWED_ACCOUNT_REPORT_SHA256 \
  --output /private/operator/subscription-engineering-registration-001
```

Publication rechecks current authority and exact intent/request/response
provenance. Injected account or container evidence is refused. It creates new
private API/worker configuration, a service credential, an API-only Compose
overlay and attribution. It installs nothing. The API environment contains no
ChatGPT credential or credential-directory path. `worker.env` retains the exact
observed API endpoint and lifecycle; the separate prepared declaration is added
only by the subscription launcher. Capability conformance expires after seven
days. Attribution explicitly separates local cancellation/recovery/boundary tests
from the live memory-file task; it does not claim live interruption, a resumed
session or OS network confinement.

Review/render the original immutable image/storage/source overlays together with
the generated `subscription-engineering.compose.json` and the runner's selected
`compose.subscription.json`. Keep the runner's document/suggestion/participation
selection when using a separate engineering-only preparation: that preparation's
runner overlay would replace the runner's declared purposes. Under the normal
maintenance procedure, recreate only the intended API and, if its declaration
changed, runner. Keep credentials mounted only on that runner
and available to the deliberately selected host engineering process. Import the
owner receipt in settings once the runner observes it, then grant explicit
engineering consent with local runtime/attempt/concurrency limits. Preserve the
engagement's independent execution limits; consent does not replenish them.

Start the host supervisor from the exact reviewed checkout with the
[subscription engineering launcher](subscription-setup.md#prepare-the-runner-without-starting-it),
using the selected prepared directory and newly published `worker.env`. It must
validate that file's exact active lifecycle, without a checkout `.env` fallback.
The worker rechecks the full consent/connection/scope/model binding at admission,
dispatch and broker effects. Changed authority never renews old attempts.

Create and accept real requirements and business conditions in the product before
starting ordinary work. The private candidate, independently verified build,
integration and release each retain their existing reviews. The
[delivery setup guide](provider-delivery.md) describes the physical protected
profile. Its first-registration helper requires a current original-Compose
inventory with exactly one observed engineering supervisor and no existing
delivery binding. Include the subscription preparation and the same excluded
credential store in that inventory. Installed engineering recovery, live account
capability and independent human acceptance remain separate evidence.

## Reproduce the no-account setup rehearsal

```sh
COFORM_SUBSCRIPTION_SETUP_TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/DISPOSABLE_DB \
  node --import tsx scripts/provider-setup/subscription.test.ts
pnpm exec tsc --noEmit -p scripts/tsconfig.provider-setup.json
```

The rehearsal uses a unique PostgreSQL schema, signed synthetic OIDC onboarding,
an actual product-created agent, temporary Git/lifecycle state, injected container
inspection and synthetic completed/partial SSE. It validates real configuration,
domain and API shapes, exact current authority, unchanged source, no replay after
before/after-dispatch interruption, and refusal to publish synthetic account
evidence. No provider account, installed configuration or real allowance is used.

The [recorded setup rehearsal](../artifacts/subscription-engineering-setup-verification.json)
passed 7 setup checks and 226 protocol tests across 10 suites in 116.9 seconds.
It pins its measured source fingerprint and explicitly excludes the subsequent
auth lock-order cleanup; current CI executes the protocol against its own source.
The result is synthetic capability-path verification, not live account certification.

## Recover an existing engineering registration

Existing account-bound conformance cannot be rebound to a new sign-in by editing
its connection reference. Use the separate
[recovered engineering certificate procedure](subscription-engineering-recovery.md)
before compiling the reviewed activation plan. It preserves the previous
runtime's evidence and creates a new runtime identity. First-registration commands
above continue to refuse existing registrations.
