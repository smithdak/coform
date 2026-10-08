# Configure document specialists for a fresh private team

This first-registration procedure enables the bounded document, document
suggestion and shared-response runtimes for explicitly selected agents and
engagements. It uses the ordinary signed-in administrator and generated team
identities. Engineering configuration is separate; registering a coding provider
does not configure these document runtimes.

Preparation and publication make **no model calls**. The published declaration
means configuration is present; it does not certify a live account, establish
business acceptance, open an allowance, opt into participation or start work.
Select the account, exact model, currency, per-attempt reservation and provider
account spending controls before installing a credential or authorizing work.
No account/model/spending choice is made by the command.

The initial command supports first registration on the original
`linux-compose-private-team@1` effective inventory. Existing declarations or
legacy `OPENAI_API_KEY`/`OPENAI_MODEL` settings cause refusal. Updates, adding
engagements, switching models and first registration on a restored successor
require a separate reviewed configuration merge. Do not delete retained settings
to bypass these limits. Legacy installations retain their separate exact
API/runner key-and-model mode; mixing it with the new declaration is refused.

## Select current authority

Finish [OIDC onboarding](team-onboarding.md) and create the desired specialists
under **Settings → Agents & execution**, with appropriate channels shared with
the administrator. In the authenticated browser, inspect `/api/session` and
`/api/engagements/ACTUAL_ENGAGEMENT_ID/agent-configuration`. Copy your human ID,
the complete five-part scope and the selected agent IDs. The command independently
checks the current administrator and agent memberships, revisions and channels.

Every selected engagement must have a zero monetary allowance, no active
reservations, and no ready/running document work or queued/running shared reply.
The administrator-only `/api/engagements/ACTUAL_ENGAGEMENT_ID/document-provider-setup`
returns aggregate eligibility without exposing private task details. Keep work
idle during this setup. At most eight engagements and sixteen agents per
engagement may be declared; unlisted scopes and agents cannot dispatch through it.

Generate or refresh the [effective recovery inventory](recovery-inventory.md)
for the exact six containers. Run these commands from the separate host Git
checkout named by `sourceCheckoutDirectory`, at the exact `sourceRevision`, with
`pnpm install --frozen-lockfile` completed. The immutable release package is
packaging evidence; do not install dependencies into it. Preparation and
publication re-inspect the current container IDs, effective environments,
mounts, selected files and active installation generation.

Use separate mode-0700 operator directories outside source, data and lifecycle
control. Save the following in mode-0600 files, owned by the operator:

- A session file with exactly `coform_session=VALUE` from the signed-in browser.
  It goes only to the selected API origin, with redirects refused, and is never
  written to a plan. Delete it and sign out when finished.
- A credential file containing only the literal single-quoted assignment
  `COFORM_DOCUMENT_OPENAI_API_KEY='ACTUAL_SELECTED_KEY'` and an optional final
  newline. Provision it through the operator's private credential workflow.
  Do not place it in the shared setup `.env`, shell history or a source checkout.
- A request JSON replacing every `ACTUAL_*` value below. The example reservation
  is a placeholder for review, not an allowance or authorization to spend.

```json
{
  "version": 1,
  "apiOrigin": "https://coform.example.com",
  "recoveryInventoryFile": "/private/operator/inventory-001/recovery.json",
  "ownerId": "ACTUAL_HUMAN_ID",
  "bindings": [{
    "scope": {
      "organizationId": "ACTUAL_ORGANIZATION_ID",
      "workspaceId": "ACTUAL_WORKSPACE_ID",
      "clientId": "ACTUAL_CLIENT_ID",
      "clientSpaceId": "ACTUAL_CLIENT_SPACE_ID",
      "engagementId": "ACTUAL_ENGAGEMENT_ID"
    },
    "agentIds": ["ACTUAL_SPECIALIST_ID"]
  }],
  "provider": {
    "provider": "openai",
    "model": "ACTUAL_APPROVED_MODEL_ID",
    "reservationMinor": 50,
    "currency": "USD"
  },
  "credentialFile": "/private/operator/document-key.env"
}
```

## Prepare, review and publish

```sh
node --import tsx scripts/document-provider-setup/cli.ts prepare \
  --request /private/operator/document-request.json \
  --session-file /private/operator/session.cookie \
  --directory /private/operator/document-review-001
```

Review the private `plan.json`: exact scopes and memberships, model, reservation,
currency, current zero allowances, API/runner container identities, lifecycle
binding, credential-file digest, source fingerprint, expiry and plan digest.
The plan expires after 24 hours. Permission, allowance, installation, credential
or source changes require fresh preparation. No secret value appears in it.

```sh
node --import tsx scripts/document-provider-setup/cli.ts publish \
  --directory /private/operator/document-review-001 \
  --session-file /private/operator/session.cookie \
  --accept-plan ACTUAL_REVIEWED_PLAN_SHA256 \
  --output /private/operator/document-registration-001
```

Publication repeats the current checks and creates a new private directory. It
writes `configuration.json`, the plan, a publication receipt, `api.env`,
`runner.env` and `document-provider.compose.json`. The environment files contain
the same nonsecret `COFORM_DOCUMENT_PROVIDER_CONFIG`. The additive Compose
overlay gives that declaration to API and runner; **only runner receives the
separately retained credential file**. Workflow and realtime receive neither.
Existing engineering, source, delivery, OIDC and lifecycle settings remain in
their existing selected files. Publication does not install or start services.

## Install only after operator review, then decide execution

Append the generated overlay to the exact reviewed project/environment/ordered
files from [private team storage](private-team-storage.md), after any existing
source, engineering or delivery overlays. First render privately and validate:

```sh
export COFORM_RELEASE_ENV_FILE=/private/new-team/.env
docker --host unix:///var/run/docker.sock compose \
  --project-name ACTUAL_PROJECT --env-file /private/new-team/.env \
  -f /private/releases/selected-release/source/deploy/compose.yaml \
  -f /private/releases/selected-release/compose.release.yaml \
  -f /private/new-team/.coform-team-storage.yaml \
  -f /private/operator/document-registration-001/document-provider.compose.json \
  --profile app config --quiet
```

Include every previously selected overlay in its original order; the example
above is the fresh storage-only case. Inspect the full rendering privately:
runner alone must receive the key, API/runner declarations must match, immutable
images and lifecycle mounts must remain exact, and no legacy provider settings
may coexist. Do not publish the rendered configuration; it contains secrets.

After the explicit installation decision, stop the runner and workflow worker
with those same Compose inputs, recreate API and runner with
`up -d --no-build --pull never api runner`, verify their readiness, and restart
workflow only after reviewing the current queue and zero allowances. Preserve
existing journals. This first-registration guide does not authorize replay of an
uncertain old attempt. Do not use abbreviated commands that omit selected files.

Select the new actual container identities and retain the generated
plan/configuration/receipt/overlay/environment files and the private credential
file in `operatorConfigurationFiles`. These added configuration roots change the
recovery topology: choose a new private inventory `directory`, run inventory
`generate`, and review the resulting recovery configuration before selecting it
for backup. Keep the prior inventory for provenance; `refresh` deliberately
refuses a topology change. The generator captures separate effective API and
runner environments; recovery validates the declaration pair and carries the
credential only into the runner's successor environment. Keep all private files
outside the source checkout and in the backup's selected configuration.

Only then make separate product decisions:

1. In **Settings → Agents & execution**, set an explicit engagement monetary,
   runtime, generation and concurrency allowance that covers the reservation.
   A reservation is a safety hold, not a known provider price or a provider-side
   spending cap.
2. For document work, create the actual task, select its accepted conditions and
   exact source versions, assign a declared specialist and explicitly start it.
   A returned draft still requires independent review and human acceptance.
3. For shared replies, an administrator explicitly enables that agent's channel
   participation; a human mention or assignment then supplies the request.
   Configuration alone creates no participation policy or message.
4. Use the [provider receipt workflow](execution-limits.md) to reconcile unknown
   charges from independent provider evidence. Unknown is never recorded as zero;
   another chargeable dispatch in the engagement remains blocked until resolved.

Every new attempt stores its exact declaration identity/digest, model, full
scope, agent, currency and reservation. API admission, dispatch, renewal and
publication recheck that authority; runner independently checks it before its
journal and model invocation. A changed declaration cannot upgrade a legacy
attempt or renew an existing deadline. Cancellation and recovery retain consumed
generations and unknown money.

## Reproduce the bounded evidence

```sh
node --import tsx --test scripts/document-provider-setup/boundaries.test.ts
COFORM_DOCUMENT_PROVIDER_SETUP_TEST_DATABASE_URL=ACTUAL_DISPOSABLE_POSTGRES_URL \
  node --import tsx --test scripts/document-provider-setup/document-provider-setup.test.ts
```

The PostgreSQL test uses a unique schema, synthetic signed OIDC onboarding and
actual product APIs. It validates publication against the real runner parser,
then separately authorizes synthetic requirements, an allowance and a shared
policy. Real SDK/OpenAI adapter requests use an in-memory exact-destination
transport with synthetic credentials; no network request reaches a provider.
Two concurrent bounded invocations retain exact reservations and unknown charges.
The inventory's container observations are injected. This is protocol and setup
evidence, not live account conformance, an installed deployment, or independent
human acceptance. Those gates remain separate.

The [recorded PostgreSQL rehearsal](../artifacts/document-provider-setup-verification.json)
passed on 2026-10-07: all nine checks passed, with two synthetic requests, two
consumed generations, 100 minor units retained as unknown, unchanged measured
sources and successful cleanup. Its source fingerprint is
`0964cd54fb9f6ebb603df1f74d5d4691216aa10be5e1e742202b848b8d0401ca`;
report SHA-256 is
`9e57ddf5ea983884efc172a21c627f92934fa582d7c7be77687c9b304b63533b`.
Separate focused regressions passed: 45 document/shared/delegation API tests on
PostgreSQL, 52 runner tests, and 37 recovery archive/inventory/compiler tests.

## Rehearse installation with a verified image

The optional installation fixture requires Linux UID/GID 1000, local Docker,
the cached pinned PostgreSQL/Temporal images, and a previously verified private
release package. Run it from the exact checked-out tooling revision with frozen
dependencies. The fixture compares every core runtime source path and byte with
the image manifest before creating a disposable installation:

```sh
COFORM_TEST_DOCUMENT_PROVIDER_INSTALLATION=1 \
COFORM_DOCUMENT_PROVIDER_INSTALLATION_PACKAGE=/absolute/path/to/verified-release \
  node --import tsx --test scripts/verification/document-provider-installation.test.ts
```

This creates a UUID Compose project with private bind stores and the supported bridge
network, generates a fresh team and scoped agent, and exercises the actual
container API, effective Docker inventory, setup plan/publication, generated
overlay installation, readiness and refreshed inventory. The key is synthetic
and reaches only the runner. This bridge does not isolate outbound network
traffic. The monetary allowance remains zero; no work,
participation policy, reservation or provider invocation is created. Exact
container identities are retained before startup and after API/runner
recreation; cleanup refuses unknown or replaced resources.

Signed synthetic OIDC onboarding runs in-process against the fixture's installed
PostgreSQL. Subsequent authenticated configuration requests reach the actual
immutable API image over loopback HTTP. This does not prove the container's real
issuer/TLS handshake, a live provider account, HTTPS operation, worker execution,
or independent human acceptance. The fixture remains disabled without its
explicit opt-in; an enabled failure retains private coded diagnostics and fails
if resource cleanup cannot be confirmed.

The [recorded installation rehearsal](../artifacts/document-provider-installation-verification.json)
passed on 2026-10-08 UTC in 79.107 seconds from tooling commit
`991b2dbdcfc6afaafd1137fb451b84588d53137e`. All 194 core runtime files matched
the verified image built from `35b847ffb0237111f2b7ee18a692d08dc10208d9`.
The API and runner were recreated with the generated overlay; the new inventory
validated their actual identities, runner-only credential and exact declaration.
The allowance remained zero, no work or execution records were created, and
container, volume, network and private-file cleanup completed. Measured sources
remained unchanged with fingerprint
`49dfe26c728e9882ea18237128858b15a748d4b9a3d3f5fc66d795f027c34358`;
the report's SHA-256 is
`f198bd8408a4ba949300b035a788dc82c77df9f8877dd5ff0e6da3fead2c323d`.
The report's `imageReceiptDigest` is the SHA-256 of the complete receipt file;
the image verifier also validates the receipt's internal canonical digest.
