# Private-team release rehearsal

Coform's seven-milestone release program is in progress. This guide brings the
operator and engagement walkthrough together. The current evidence and open gates
are recorded in [implementation status](implementation-status.md) and the
[release backlog](release-program.json). A passing test run establishes its named
checks; release acceptance requires the complete engagement and recovery record
below.

## Initial supported profile

| Area | Initial boundary |
| --- | --- |
| Installation | One Linux/amd64 host, local Docker Engine, stock PostgreSQL 18/schema 4, the pinned single-host Temporal profile and private installation authority; the fresh bind-store profile requires UID/GID 1000:1000 |
| Human identity | One configured OIDC issuer, verified email, invitation-only membership, HTTPS outside loopback |
| Source integration | GitHub, exact Markdown path/commit imports, current scoped source authorization |
| Coding | One owner-authorized ChatGPT-plan connection through Coform's SIWC integration and protected file broker; live account conformance and explicit quota-use consent required |
| Application | Dependency-free offline Node build of a static browser application; the representative issue tracker uses browser-local persistence |
| Verification | Independent protected Chromium scenarios and exact output digests, plus attributed human evidence |
| Delivery | Explicit human development integration and a separate private staging promotion |
| Recovery | Original source/control authority remains available; same-release replacement, immutable archive, current permissions/accounting, physical target checks and successor generation; a second archive is not certification of second-generation activation |

Additional coding providers, Azure DevOps, Windows, CMS certification, external
hosting and backend application profiles remain extensions. Native account
sessions retain their existing private boundaries; they do not establish
protected provider conformance. Recovery currently refuses retained native
session/worktree/account state until it has a dedicated physical migration.

## Prepare the operator record

Use a clean, separately authorized evaluation installation. Record:

- Exact Git commit, clean/dirty status, lockfile digest, built application identity
  and cached image digests; retain the corresponding CI URL.
- Host/Node/pnpm/PostgreSQL versions, declared profile, installation/generation
  identities and private configuration locations. Verify matching ownership and
  complete Linux process visibility before scheduling recovery; the production
  tools refuse unreadable `/proc` state. Keep secrets out of the report.
- Identity issuer, GitHub repository identity and exact permitted source revision,
  provider/runtime/model/conformance identity, local execution allowance and
  explicit authorization to consume the selected ChatGPT plan. Record observed
  usage without inventing a monetary price or remaining plan quota.
- Named operator and reviewer, their responsibilities, date, and the person who
  will make required delivery and stakeholder acceptance decisions. A development
  agent's fixture result does not substitute for independent operator acceptance.

For each step retain the actual result, record IDs/revisions/digests, command or
browser procedure, redacted evidence location, and any deviation or failure.
Record unresolved limits alongside the result. Do not put provider keys, cookies,
invitation links, database passwords, private source bodies or account tokens in
published artifacts.

## Install and create a team

1. Prepare the exact commit with [release packaging](release-packaging.md), retain
   its source/image receipts, and review the generated immutable Compose selection.
   Follow [private storage setup](private-team-storage.md) from fresh private
   directories and empty PostgreSQL/Temporal state. Supply the explicit
   `--data-directory` and `--control-directory` options, and retain the generated
   storage overlay in every Compose invocation after the verified image overlay.
   Existing named-volume installations require a separate reviewed migration.
   Configure the approved HTTPS endpoint and exact OIDC callback using
   [private team onboarding](team-onboarding.md). Keep the release package's
   `source/` unchanged. Prepare a separate clean host checkout at the same commit,
   with frozen dependencies and built web assets, for provider and recovery tools.
   Keep setup credentials, storage and lifecycle control in their separately
   owned private directories, outside both checkouts.
2. Sign in through the real issuer as the configured first owner. Create the
   workspace, client and engagement. Record their generated identifiers. Confirm
   that local seed-token login is unavailable and no sample human membership was
   created.
3. Invite a second person with scoped channel access. Accept in another browser
   session, contribute to shared work, and revoke that access while the session
   remains open. Verify current access denial, including streams and documents.
4. Create an engagement agent and verify its visible responsibility and channels.
   Retain the complete generated scope and human/agent IDs for the registration
   procedures below. Agent membership alone must not start execution or supply
   a paid allowance.
5. Exercise desktop and mobile sign-in, navigation, keyboard focus, forms, errors
   and reconnect behavior. Retain screenshots and accessibility results against
   this exact application build.
6. Generate and review the [effective recovery inventory](recovery-inventory.md)
   while the six exact core containers are observable. Bind its source revision
   and `sourceCheckoutDirectory` to the separate host checkout. Retain each
   actual service environment and selected operator configuration; the shared
   setup `.env` is not a substitute for these effective snapshots. Registration
   tools require this current inventory. After installing new provider/source
   files or host supervisors, generate a new inventory directory for the changed
   topology and include every configured worker's actual Node PID and private
   environment files. A stopped, previously unobserved worker cannot be inferred
   from files alone.

For this verified-image/bind-store installation, use the exact project,
environment and ordered Compose overlays for rendering, startup and maintenance.
Do not use the abbreviated `pnpm private:up`, development setup, seed-token
helpers or `--build`: those select a different installation procedure.

Live OIDC/TLS deployment remains external evidence to collect. The automated
onboarding suite uses signed synthetic identities and a disposable workspace.
The [HTTPS transport rehearsal](private-proxy-verification.md) additionally checks
the documented Nginx proxy, Secure cookies, SSE, WSS and open-session revocation
on desktop/mobile. Its self-signed loopback certificate does not certify the
operator's issuer, trusted certificate, DNS or network perimeter.

## Complete a representative engagement

1. Configure the API-only [GitHub source integration](github-sources.md), import
   an authorized Markdown source at an exact commit, and verify that another
   member outside its audience cannot retrieve it. Write the team's requirements
   in a shared document, save and accept its exact version, then publish and
   separately accept an observable business-condition definition from that
   accepted document. Definition acceptance does not accept an implementation.
   Keep the original source available to the owner, assigned agent and intended
   reviewers.
2. Before agent-assisted discovery, complete [subscription setup](subscription-setup.md)
   with the owner's actual ChatGPT sign-in and returned model catalog. Prepare
   and review the runner declaration for the generated scope, selected agents and
   document/suggestion/participation purposes. Install its exact credential bind
   only on the runner, regenerate the current inventory, then import the
   nonsecret owner receipt through Coform. Grant explicit, expiring consent for
   each selected purpose/model and set local runtime, attempt and concurrency
   limits. The engagement allowance applies independently; subscription execution
   requires no API key, positive API monetary allowance or billing receipt.
   Enable a channel's shared-participation policy only if replies are intended;
   a human mention or assignment can then consume the authorized plan allowance.
   Create discovery, strategy, architecture and
   delivery-plan work using the [discipline profiles](discipline-deliverables.md).
   Review exact citations,
   distinguish observations from assumptions/proposals, and have another eligible
   person record the profile's evidence. Preserve any accepted handoff versions.
3. Create at least two [interactive design alternatives](design-review.md),
   compare their behavior with another person, and accept the selected immutable
   version. Bind implementation work to that accepted design and conditions.
4. Follow [first subscription engineering registration](subscription-engineering.md):
   prepare a separate engineering-purpose declaration, disabled registration and
   protocol evidence first. Obtain the separate account/model/conformance
   quota-use decision before the bounded live account probe. Review its actual
   response provenance and observed usage before publishing and installing that
   exact registration; no API billing settlement is required. Keep the runner's
   other declared purposes when installing the engineering API configuration.
   Grant explicit engineering consent only after the configured runner can
   observe the exact owner connection. Fixture or injected Responses cannot
   supply the live account record. Its seven-day conformance
   lifetime is a separate limit; the account probe alone does not establish live
   cancellation, resumed sessions or useful application delivery. Review the
   [browser application profile](browser-application-profile.md) and its protected
   builder/file paths before choosing the repository registration. Then
   prepare [first delivery registration](provider-delivery.md) from that installed
   engineering worker and its exact candidate journal. Review the separate
   [HTTPS staging origin](private-delivery-proxy.md) before remote teammates open
   previews; the worker's loopback listener is not a remote browser URL.
5. Explicitly start bounded engineering. Inspect the immutable context, provider
   attempt, retained checkpoint and Git candidate. Verify useful source changes
   against the selected conditions. Run independent build and protected browser
   checks against the exact candidate/output bytes.
6. Have a human review and authorize development integration. Exercise the
   [integration queue](integration-queue.md) with a competing candidate, inspect
   retained conflict evidence, and review rework. Adopt a new base only from a
   confirmed integration. Starting replacement work is a separate decision.
7. Authorize private staging separately. Open the exact protected preview and
   exercise the representative application's required interactions and persistence
   on desktop/mobile. Retain the release receipt, verified output digest and
   human review evidence.
8. Record the final human acceptance or rejection against the exact conditions,
   evidence and deliverable. Identify who represented the customer; current
   internal human acceptance roles alone do not certify customer identity or
   business impact. Guest access currently supports scoped client conversations;
   a guest cannot accept an internal deliverable.
9. Review each attempt's recorded outcome and token coverage. Subscription
   monetary usage and remaining plan allowance stay unreported; never enter a
   zero-dollar API receipt to clear them or infer money from token counts.
   Interrupted work retains its original deadline and uncertain outcome; fresh
   sign-in or consent cannot replay it. Use [engagement reporting](engagement-reporting.md)
   to record attempts, rework and explicit self-reported operator effort separately
   from fixed charged runtime allowances. The [provider receipt workflow](execution-limits.md)
   applies only to separately configured metered API attempts; it is not a
   prerequisite or reconciliation mechanism for this subscription profile.

The live provider account/run, representative human engagement and stakeholder
acceptance remain open release gates. Existing automatic tests establish the
protocol, permissions, filesystem/Git and protected application checks within
their documented fixture scope.

The [live GitHub read check](github-live-verification.md) has separately passed
against one pinned document in the actual private repository. It establishes
current source access and import behavior using the existing account; it does
not establish least-privilege provisioning or a real coding-provider invocation.

## Exercise failure and recovery

Use independently named disposable targets for destructive rehearsals. Retain
the exact original operation authority and receipts throughout.

| Rehearsal | Required observation |
| --- | --- |
| Cancellation during provider work | Stop reaches the execution; no repeated invocation; original subscription deadline/allowance and unmeasured money remain; metered API uncertainty retains its monetary hold |
| Lost response or worker interruption | Observe the original attempt; no blind execution, Git integration or release replay |
| Revoked membership/source access | Subsequent reads, shared updates, tools and publication lose authority |
| Conflicting development branch | Conflict evidence names the actual source state; reviewed rework preserves history |
| Failed or interrupted schema upgrade | Pending DDL and migration versions roll back together; exact retry preserves records |
| Failed application candidate startup | Exact image and checkpoint retained; the original-release bridge requires unchanged complete state before promotion approval, then fenced same-release successor activation; changed state needs forward repair |
| Backup and restored installation | Current revocations/identity/accounting survive older data; old generation stays retired; new dispatcher cannot replay archived ready events |
| Interrupted activation | Resume the same immutable plan and phase receipts; no fresh tokens or successor are invented on retry |
| Missing original control/intent | Recovery remains blocked and original data is preserved |

Use [schema upgrades](supported-upgrade.md), [application upgrades](application-upgrade.md), [coordinated backup](local-recovery.md)
and [recovery activation](recovery-activation.md) for the actual supported commands
and their current implementation limits. The schema-4 application upgrade is a
reviewed exact release pair, not a rolling upgrade or general downgrade. Its
promotion command emits overrides without executing Compose. Reopen by replacing
the maintenance override with the ordinary reopening override, never appending
both; keep workers stopped until the promoted API and current data pass review.
The [delivery failure matrix](failure-matrix.md)
maps each failure group to its executable checks, including lost Git/staging
settlement and public authority revocation after dispatch.

Keep these existing evidence scopes distinct:

| Implemented and rehearsed | Boundary still requiring acceptance |
| --- | --- |
| [Release source/image verification](release-packaging.md) pins Git source, Node bytes, built web inventory and actual immutable image | Operator review of the selected release and dependency trust; no claim that every dependency or OS byte was independently certified |
| [Promotion and reopening](upgrade-promotion-verification.md) replaces the maintenance API, reopens it, starts all four core roles and captures a new archive for its recorded exact release pair | No optional host workers, live issuer/provider or real operator decision in that fixture; not every future release pair is compatible |
| [Current-image successor rehearsal](container-recovery-launch.md#current-runtime-installed-rehearsal) retires the source, launches and restarts all four core roles, verifies editor reconnect and optional engineering/delivery supervisors, captures a second archive, and reopens the same Temporal container through reviewed controls | The complete 1551.058-second cycle uses exact `b8ac29e` tooling/original image and the documentation-only `1c5adf2` candidate. Later stock-Docker compatibility handling has separate actual CI evidence. Staging the next archive does not activate another generation; no live-provider or independent installed acceptance |
| [Worker interruption checks](worker-restart-authority.md) preserve attempts, deadlines, permissions and unknown charges with synthetic transport | Live cancellation/billing and the operator's complete installed engagement remain unaccepted |

[Effective inventory capture](recovery-inventory.md) is implemented for the supported
Compose core and optional observed host supervisors. Its current-authority proof
must validate before capture and activation. Each retained `.env` or operator
configuration file can be a standalone capture root without traversing its parent
directory, `node_modules` or sibling symlinks. Keep each effective service
configuration and actual Compose mapping explicit in the private recovery inventory.

For the same-release recovery rehearsal, follow this order:

1. Observe all current services before stopping them. Stop all writers and
   Temporal while retaining their exact objects; leave PostgreSQL running.
   Validate current inventory and complete database/process quiescence checks.
   Capture, verify and separately retain the archive checksum. `--quiesced` is
   the operator's assertion, not a command that stops services.
2. Stage into a new private destination and prepare a distinct empty
   `coform_restore_*` database. Use current per-service environment snapshots,
   the exact same-release host checkout/web assets and the original external
   lifecycle authority in the activation request. For subscription state, first
   complete the [reviewed registration-only prelude](subscription-recovery.md):
   permanently retire/redact the source credentials, restore a disconnected
   registration, obtain fresh owner sign-in, and prepare the actual new reference.
   Include that accepted prelude and fresh runner preparation in the activation
   request. Engineering additionally needs its fresh conformance certificate
   before plan compilation. The [installed engineering rehearsal](../artifacts/subscription-engineering-installation-recovery-verification.json) passes with synthetic conformance; actual account probing/publication remains required.
   Review the complete immutable
   plan, including lost work and retained monetary uncertainty, before `apply`.
   Full activation owns the coordinated target cutover; do not run the standalone
   `authorize-targets` operation first as an extra preparatory step.
3. After activation succeeds, use the [reviewed image launcher](container-recovery-launch.md)
   for the four core roles, API first. Use the activation `service` command only
   for configured host engineering/delivery supervisors in this Compose profile;
   do not launch duplicate host API/runner/realtime/workflow processes. Check new
   OIDC sign-in and current access, and verify old sessions/service tokens fail.
   Restored subscription consent is explicitly disabled. Register the fresh
   observed account receipt and grant new consent for new work; retain historical
   admissions and interrupted usage without replaying them.
4. [Initialize the private Temporal operator journal](recovery-successor-inventory.md#initialize-the-temporal-operator-journal)
   while every configured optional supervisor is still observable. Then generate
   the distinct [successor inventory](recovery-successor-inventory.md) with all
   four verified launch directories, original exact PostgreSQL object, recovered
   Temporal, its selected journal and every configured host supervisor. Stop all
   core and optional writers, review and apply the Temporal stop plan, and confirm
   its exact container is exited. Explicitly refresh the stopped inventory before
   capturing, verifying and staging the next archive. Review and apply a separate
   Temporal reopen plan, then refresh the inventory again before resuming core
   services. An API-only health check cannot establish repeatable recovery.

Routine recovered-core restart is implemented through reviewed `restart-plan`,
`restart`, `verify`, and observation-only `observe-start` commands. Preserve the
exact container/image/configuration and epoch receipts. A missing Docker event
cursor cannot be replaced by guessing from health or manually restarting the
container. Serialize history-destructive verification workloads away from restart
critical windows on the same daemon. The [all-role installed rehearsal](../artifacts/installed-core-restart-verification.json)
passed in 1424.667 seconds with an [independent source and cleanup audit](../artifacts/installed-core-restart-independent-audit.json).

The [recovered Temporal operator procedure](recovery-successor-inventory.md#initialize-the-temporal-operator-journal)
now supplies `recovery:temporal initialize`, reviewed stop/reopen plans, exact-effect
observation and explicit no-effect closure. Initialize its private journal while
all optional supervisors are still observable, before generating the first
successor inventory. Stop every core and optional writer before controlling
Temporal; refresh the existing inventory after each completed operation. Pending
operations block inventory and service startup. Completed activation `apply`
remains a status check and cannot substitute for this reviewed reopen command.

The [focused mechanism rehearsal](../artifacts/temporal-operator-verification.json)
passes eight TAP results with actual PostgreSQL/Temporal, unchanged workflow
histories and exact cleanup. It uses a synthetic application and injected foreign
process visibility. The [full installed-image cycle](../artifacts/installed-temporal-cycle-verification.json)
also passes this operator sequence, all core restarts, realtime reconnect and the
second archive in 1551.058 seconds, with 574 unchanged committed source files.
Its post-reopen checks preserve workflow history, accounting and current access.
The exact source/image and foreign-process-visibility limitations remain in the
report; independent operator acceptance is still required.

The [production-worker interruption checks](worker-restart-verification.md) and
[authority/deadline extension](worker-restart-authority.md) retain 12 actual-process
cases. They verify existing attempt, result, revocation and budget behavior with
synthetic model transport. These reports do not authorize installed worker replay
or supply live-provider cancellation and billing acceptance.

Download a [readable engagement export](engagement-export.md) as an authorized
member, verify its digest and contents, and repeat after a permission change.
The complete download must reflect current permissions or fail. This JSON copy
does not restore an installation or grant another person access to its contents.
For a separately reviewed whole-installation removal, follow
[retention and decommissioning](retention-and-decommission.md) only within its
supported profile. Subscription decommission now has a reviewed implementation
and [focused auth/PostgreSQL evidence](../artifacts/subscription-decommission-verification.json):
it retains token-free metadata, permanently redacts the exact local credential
store and preserves its distinct decommission tombstone. Keep the complete
subscription inventory descriptor; omitting it is not a supported shortcut.
The [installed decommission rehearsal](../artifacts/subscription-installed-decommission-verification.json)
passes on exact `c0062df`: interrupted retirement, five writer containers removed,
PostgreSQL server retained, selected database removed, archive restoration and permanent fences. Its
account and operator decisions are synthetic; actual team acceptance remains
separate. Rehearse disposable targets, confirm retained archives and delivered
outputs survive, and record interrupted retry results. No retained copy expires automatically.

## Verify the release candidate

The repository's standard checks are:

```sh
pnpm install --frozen-lockfile
pnpm check
TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/coform_test pnpm test:postgres
pnpm --filter @coform/web build
pnpm test:browser:ci
COFORM_ONBOARDING_TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/coform_test pnpm test:browser:onboarding
COFORM_ONBOARDING_TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/coform_test pnpm test:proxy-fixture
COFORM_ONBOARDING_TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/coform_test pnpm test:browser:proxy
```

Run these checks in the separate candidate tooling checkout, with Chromium and
the required Linux browser dependencies installed. Keep measured source files and
built web assets unchanged throughout each browser/load run. The PostgreSQL URL
must explicitly identify disposable verification state: without it,
`test:postgres` can fall back to the checkout's local installation environment.
Never run that fallback against a team installation. Docker-dependent
recovery and protected-browser tests require the explicit fixture flags and cached
images documented in their guides; the HTTPS check also requires its pinned
Nginx image. Configure free isolated fixture ports when other tests are running,
and retain owned-resource cleanup outcomes. `pnpm check` alone does not enable
every PostgreSQL/Docker fixture. A skipped test is not release evidence. Historical
[browser checkpoints](browser-release-checkpoint.md) identify their exact source
boundaries; later invitation/channel/citation changes need their own evidence and
the final integrated candidate run.

Run the [declared load profile](performance.md) on the candidate and record the
host, dataset, concurrency, operation latency/error limits and budget behavior.
The [declared scheduling workload](scheduling-performance.md) separately exercises
PostgreSQL/Temporal, multiple coordinators/runners, fairness, shared budget caps
and interrupted execution. The separate [subscription workload](subscription-scheduling.md)
checks independent-account overlap, shared-account serialization and interrupted
calls through the subscription runner with fixed attempt/runtime limits and
unmeasured money. Both use synthetic provider transport. These local workloads
do not establish live-provider reconciliation or production deployment capacity.

Use the [pending acceptance record](release-acceptance-record.example.json) as a
private worksheet; its empty fields and pending decisions grant no authority.
The final operator record should map each of R1–R7 in the release backlog to its
reproducible evidence and explicit acceptance. Mark a criterion passed only after
all of its required evidence exists. Retain failed attempts and limitations; do
not turn a partial rehearsal or synthetic provider result into a release approval.
