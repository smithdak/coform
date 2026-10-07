# Register delivery for a fresh private team

This is the delivery handoff after [first provider registration](provider-engineering.md).
It uses the actual team, repository, runtime, candidate journal and active
installation generation. It makes no provider calls and creates no work,
requirements acceptance, human review, Git integration or release authorization.

The initial profile is a vanilla JavaScript issue tracker, built without network
access and checked through the protected `browser-application-verifier@1`
desktop/mobile/keyboard scenarios. Delivery promotes the exact verified static
artifact into private local staging. This procedure supports **first delivery
registration on the original `linux-compose-private-team@1` inventory**.
Updating existing delivery registrations or selecting a restored successor
inventory requires a separate reviewed configuration procedure; this command
refuses them instead of replacing their authority.

## Check the prerequisites

Finish OIDC onboarding and create the agent in **Settings → Agents & execution**.
Install the reviewed engineering configuration and host worker using the provider
guide, then generate a fresh [effective recovery inventory](recovery-inventory.md)
that includes the actual engineering Node PID, private worker/key environment
files, API overlay and worker JSON. The tool checks the effective API configuration
and observed worker, not a manually copied registration template.

Use the separate host Git checkout at the exact source release selected in that
inventory, with frozen dependencies installed. Run the commands from that exact
`sourceCheckoutDirectory`; its current HEAD must equal `sourceRevision`. The
immutable release package's `source/` directory is packaging evidence, not a
workspace for installing dependencies or running these setup commands. The
operator's image/source correspondence remains part of inventory review.

Before engineering registration, the application repository must have a reviewed
`build.mjs` compatible with the offline build boundary and the protected issue
tracker scenario contract. [The representative source](../examples/issue-tracker)
contains `build.mjs`, `src/index.html`, `src/client.js`, and `src/site.css`. Its
builder reads `COFORM_OUTPUT_DIR` and copies only the static application files.
An operator can use those reviewed files in the chosen repository; setup never
copies or commits them. Keep `build.mjs` outside the provider's allowed edit paths.
For a first useful task, define the real requested application improvement and
its business conditions with the team; loading this example is not acceptance.

This registration does not certify the engineering provider. Existing engineering
conformance, monetary/runtime limits and human execution decisions remain
separate admission requirements. No account probe is run by these commands.

The repository must still have the exact registered base at its configured direct
branch ref. Both worker revisions, full scope and base commit must match. The
inspection uses the engineering worker's existing physical Git effect lock and
candidate journal; the delivery request cannot substitute either. Changed heads
or configurations require a fresh review. Existing candidates and journals are
preserved.

Create two new, empty, operator-owned mode-0700 directories for delivery state and
staging. Keep them outside all existing captured roots, repositories, lifecycle
control and the source checkout, and separate from each other and configuration
review/output directories. Do not point them at a previous installation's state.
The plan pins their device/inode identities and rechecks emptiness at publication.

## Prepare and review exact registration

In the signed-in administrator browser, inspect `/api/session` and
`/api/engagements/ACTUAL_ENGAGEMENT_ID/agent-configuration`. Copy the complete
scope, the administrator and agent IDs, and the already registered repository
and enabled runtime IDs. The command independently fetches these authorized
views and pins the current memberships. An agent must share an authorized
channel with the administrator.

Save the request below in a mode-0600 file under a private mode-0700 operator
directory. Substitute every `ACTUAL_*` value. Environment and worker IDs identify
this new registration; choose explicit unique values. The technical service
verifier ID is generated from the random setup operation, rather than borrowed
from a person or agent.

```json
{
  "version": 1,
  "apiOrigin": "https://coform.example.com",
  "previewOrigin": "https://preview.example.com",
  "recoveryInventoryFile": "/private/operator/inventory-with-engineering/recovery.json",
  "scope": {
    "organizationId": "ACTUAL_ORGANIZATION_ID",
    "workspaceId": "ACTUAL_WORKSPACE_ID",
    "clientId": "ACTUAL_CLIENT_ID",
    "clientSpaceId": "ACTUAL_CLIENT_SPACE_ID",
    "engagementId": "ACTUAL_ENGAGEMENT_ID"
  },
  "ownerId": "ACTUAL_HUMAN_ID",
  "agentId": "ACTUAL_AGENT_ID",
  "repositoryId": "ACTUAL_REGISTERED_REPOSITORY_ID",
  "runtimeId": "ACTUAL_REGISTERED_RUNTIME_ID",
  "environment": {
    "id": "environment-first-application-staging",
    "name": "Private application staging",
    "rootPath": "/private/team-staging-new"
  },
  "worker": {
    "id": "delivery-first-application",
    "dataRoot": "/private/team-delivery-new",
    "previewPort": 3004
  },
  "profile": "protected-issue-tracker@1"
}
```

Use a separate private session file containing the current browser's single
`coform_session=VALUE` cookie line. Never put the cookie in command arguments,
source control, reports or a worker environment. It is sent only to the selected
product origin, with redirects refused. No seed token or session shortcut is used.

```bash
node --import tsx scripts/delivery-setup/cli.ts prepare \
  --request /private/operator/delivery-request.json \
  --session-file /private/operator/session.cookie \
  --directory /private/operator/delivery-review-001
```

Review all three private files:

| File | Review |
| --- | --- |
| `plan.json` | Full scope, current administrator/agent memberships, exact runtime/repository, inspected API identity and lifecycle generation, engineering journal and physical identities, source fingerprint, expiry and plan digest |
| `review-api.json` | Existing repository revision/base, one new environment, generated service verifier and all protected scenarios |
| `review-worker.json` | Existing Git root/ref/effect lock and candidate journal, new state/staging roots, pinned build/browser images, isolated preview listener |

The five technical requirement versions are `issue-lifecycle@1`,
`issue-mobile-search@1`, `issue-keyboard@1`, `contained-browser-requests@1`, and
`browser-runtime-errors@1`. The scenarios observe actual JavaScript behavior,
including persistence, filtering, mobile search, keyboard focus, accessibility
and overflow. These technical checks do not accept the team's business conditions.

The plan expires after 24 hours. Current configuration, container identity,
membership, scope, source, Git or physical-directory changes require fresh
preparation. Any existing delivery binding, service credential or observed worker
anywhere in the installation causes refusal, including other engagements. Do not
remove prior configuration to bypass that check.

## Publish installation files without installing them

After reviewing the exact plan digest:

```bash
node --import tsx scripts/delivery-setup/cli.ts publish \
  --directory /private/operator/delivery-review-001 \
  --session-file /private/operator/session.cookie \
  --accept-plan ACTUAL_REVIEWED_PLAN_SHA256 \
  --output /private/operator/delivery-registration-001
```

Publication repeats all current authority and physical checks, then creates a
new private output directory. It writes `api.json`, `worker.json`, the reviewed
plan, `publication.json`, and these installation files:

- `api.env` contains only `COFORM_DELIVERY_BINDINGS` and a fresh dedicated
  `COFORM_DELIVERY_SERVICE_TOKEN`.
- `delivery.compose.json` adds that environment file to **API only**. Existing
  engineering, OIDC, source connector and lifecycle settings remain supplied by
  their existing overlays.
- `worker.env` contains only the delivery credential/configuration, production
  mode, exact inspected loopback API URL and existing lifecycle binding/control
  paths. It contains no provider key, database password or human session.

The generated environment uses literal single-quoted values supported by both
Compose dotenv and the minimal host shell. Single quotes and newlines in emitted
values are refused rather than switched to shell-expanding syntax. Preserve the
whole output as private configuration. `publication.json` records digests and
`installed:false`; it is not proof of service health or delivery acceptance.

## Explicit operator installation and verification

Render the existing Compose project plus all reviewed immutable-image, storage,
source and provider overlays and the new delivery overlay. Capture `compose
config` privately and review that only the intended API delivery environment
was added. Follow the existing maintenance procedure to recreate only the API;
the setup CLI never recreates services. Do not use fixture setup/launch commands.

Cache the exact build and browser images on the operator's Docker host before
starting delivery. Review the pull/network operation under the installation's
normal policy; builds and browser execution themselves are offline:

```bash
docker pull node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e
docker pull mcr.microsoft.com/playwright@sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7
```

From the same exact host source checkout, start the worker with only its declared
environment, using the operator's existing process supervision:

```bash
env -i PATH="$PATH" bash -c \
  'set -a; . "$1"; set +a; exec node --import tsx apps/delivery-worker/src/server.ts' \
  coform-delivery /private/operator/delivery-registration-001/worker.env
```

Check the `delivery.supervisor.ready` observation and confirm the scoped
repository/environment through `/api/engagements/ACTUAL_ENGAGEMENT_ID/delivery`
in the authenticated browser. The backend preview listens only on
`127.0.0.2:3004` (or the selected port). Setup does not reserve that port or claim
a health check; an occupied port fails worker startup.

For a remote private team, explicitly review an HTTPS `previewOrigin` with a
**different hostname** from the product. A different port on the product hostname
is refused because cookies are shared across ports. The API issues preview links
for this origin while the worker stays loopback-only. HTTP `127.0.0.2` is accepted
only when the product itself uses loopback HTTP for a local rehearsal. Configure
the dedicated preview TLS proxy separately; setup does not deploy it.

Use the dedicated [Nginx preview template](../deploy/nginx.private-preview.conf)
on the same host as the delivery worker. Substitute the reviewed hostname,
certificate paths and backend port. The template forces the backend Host to
`127.0.0.2:3004`, forwards only the preview cookie, adds `Secure`, disables request
and error logging of ticket URLs, and disables caching. Keep the same private-team
network perimeter and valid TLS issuance/renewal controls as the main application.
Do not serve this content beneath the product hostname.

Disable ticket-bearing URL logging in any upstream load balancer or perimeter
proxy as well. Preserve the worker's `Cache-Control: no-store`, CSP,
`Referrer-Policy: no-referrer`, separate-origin policy and host-only HttpOnly
preview cookie. Do not rewrite cookie domain/path or strip the per-asset
authorization checks. The cookie must gain `Secure` through the TLS proxy.
Unauthorized, expired and revoked tickets continue to fail on every asset read.
This provides private staging review, not an authorization to publish a public
website or deploy outside the selected host.

**Evidence boundary:** the setup rehearsal below validates the configured HTTPS
origin and refuses same-host/insecure origins. The separate
[HTTPS delivery rehearsal](private-delivery-proxy.md) verifies desktop/mobile
preview traffic through this template, exact staged bytes and revocation.
Actual DNS and trusted certificate issuance remain operator acceptance evidence.

Generate a new effective recovery inventory with both actual engineering and
delivery Node PIDs, their explicit environment/configuration files and the new
API overlay. Retain the delivery state, staging, shared engineering journal,
Git repository/effect lock and all private configuration. Keep the external
lifecycle authority separate. Back up that complete inventory before relying on
the new deployment path. Delete the temporary session file and sign out.

## Use the ordinary reviewed workflow

1. The team writes and accepts real requirements and business conditions. Select
   authorized source artifacts, the agent and the current engineering runtime.
   Review the execution limits and explicitly start useful work.
2. Inspect the candidate/checkpoint, then request its independent build against
   the registered environment. Check the protected browser results and the exact
   source/artifact digests. A failing scenario requires a new reviewed candidate.
3. A human reviews the result and makes the explicit development-integration
   decision. The worker uses the shared Git lock and branch compare-and-swap;
   a conflicting head stays a conflict and requires reviewed rework.
4. A human separately authorizes the exact integrated artifact for the selected
   staging environment and previous-release pointer. Inspect the confirmed
   receipt and authorized preview. Release health, recovery and stakeholder
   acceptance remain explicit subsequent evidence.

Registration and provider capability conformance do not perform these decisions.
No setup file can replace the current requirements, design reviews, actor
permissions, execution budgets or delivery authority checks.

## Reproduce the no-account setup rehearsal

```bash
COFORM_DELIVERY_SETUP_TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/DISPOSABLE_DB \
  node --import tsx --test scripts/delivery-setup/delivery-setup.test.ts
pnpm exec tsc -p scripts/tsconfig.delivery-setup.json --noEmit
```

The test bootstraps a new team through signed synthetic OIDC against an isolated
PostgreSQL schema, creates its agent through the product API and registers an
explicit fixture engineering runtime. It uses temporary Git/lifecycle/storage,
injected container observations and an observed synthetic idle host process.
It successfully publishes matching configuration, initializes the real API with
it and authenticates the worker queue. It verifies authority, identity, scope,
Git, storage, source, existing-registration and lifecycle refusal paths.

The rehearsal makes no live account calls, changes no installed resources and
creates no work, acceptance, budget reservations, Git integration or staging
release. It does not run a delivery build; actual offline build/browser/effect
checks are documented separately in [the delivery failure matrix](failure-matrix.md).
Live provider useful work and an independent operator's real engagement and
recovery acceptance remain separate release gates.

The [October 7, 2026 measured setup rehearsal](../artifacts/delivery-setup-verification.json)
passed all 8 checks in 9.6 seconds with strict TypeScript validation and unchanged
source fingerprints. It records the successful emitted configuration digests,
cleanup and exact synthetic boundaries. It is not installed-service or TLS
preview browser acceptance.
