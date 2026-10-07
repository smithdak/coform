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
| Installation | One Linux host, PostgreSQL, the pinned single-host Temporal profile and private installation authority |
| Human identity | One configured OIDC issuer, verified email, invitation-only membership, HTTPS outside loopback |
| Source integration | GitHub, exact Markdown path/commit imports, current scoped source authorization |
| Coding | One operator-configured OpenAI engineering runtime through the protected file broker; live account conformance and spending approval required |
| Application | Dependency-free offline Node build of a static browser application; the representative issue tracker uses browser-local persistence |
| Verification | Independent protected Chromium scenarios and exact output digests, plus attributed human evidence |
| Delivery | Explicit human development integration and a separate private staging promotion |
| Recovery | Original source/control authority remains available; immutable archive, current permissions/accounting, physical target checks and successor generation |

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
  identities and private configuration locations. Keep secrets out of the report.
- Identity issuer, GitHub repository identity and exact permitted source revision,
  provider/runtime/model/conformance identity, evaluation allowance and actual
  spending authorization.
- Named operator and reviewer, their responsibilities, date, and the person who
  will make required delivery/customer decisions. A development agent's fixture
  result does not substitute for independent operator acceptance.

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
   [private team onboarding](team-onboarding.md).
2. Sign in through the real issuer as the configured first owner. Create the
   workspace, client and engagement. Record their generated identifiers. Confirm
   that local seed-token login is unavailable and no sample human membership was
   created.
3. Invite a second person with scoped channel access. Accept in another browser
   session, contribute to shared work, and revoke that access while the session
   remains open. Verify current access denial, including streams and documents.
4. Create an engagement agent and verify its visible responsibility and channels.
   Connect only the approved provider/runtime and repository registrations using
   the actual new engagement identifiers. Agent membership alone must not start
   execution or supply a paid allowance.
5. Exercise desktop and mobile sign-in, navigation, keyboard focus, forms, errors
   and reconnect behavior. Retain screenshots and accessibility results against
   this exact application build.

Live OIDC/TLS deployment remains external evidence to collect. The automated
onboarding suite uses signed synthetic identities and a disposable workspace.
The [HTTPS transport rehearsal](private-proxy-verification.md) additionally checks
the documented Nginx proxy, Secure cookies, SSE, WSS and open-session revocation
on desktop/mobile. Its self-signed loopback certificate does not certify the
operator's issuer, trusted certificate, DNS or network perimeter.

## Complete a representative engagement

1. Import an authorized [GitHub Markdown source](github-sources.md) at an exact
   commit. Verify that another member outside its audience cannot retrieve it.
   Capture the request and its measurable acceptance conditions; accept an exact
   condition version as a separate human decision.
2. Before agent-assisted discovery, complete [document-provider registration](document-provider.md) for the generated engagement and selected agents. Review installation separately, then explicitly set the engagement allowance and any shared-participation policy. Create discovery, strategy and architecture work using the
   [discipline profiles](discipline-deliverables.md). Review exact citations,
   distinguish observations from assumptions/proposals, and have another eligible
   person record the profile's evidence. Preserve any accepted handoff versions.
3. Create at least two [interactive design alternatives](design-review.md),
   compare their behavior with another person, and accept the selected immutable
   version. Bind implementation work to that accepted design and conditions.
4. Complete the separately authorized live provider conformance for the exact
   runtime/model/limits before admitting provider engineering. Record actual
   provider session and usage evidence. Fixture or injected SDK results cannot
   supply the live conformance record. Follow
   [first provider registration](provider-engineering.md)
   and the [browser application profile](browser-application-profile.md). Then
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
9. In **Settings → Agents & execution → Provider receipts**, review the original authorized work and record its actual provider receipt using the [receipt workflow](execution-limits.md). Keep missing
   amounts unknown and their holds reserved. Record attempts, rework and operator
   effort separately from fixed charged runtime allowances.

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
| Cancellation during provider work | Stop reaches the execution; no repeated invocation; uncertain cost stays held |
| Lost response or worker interruption | Observe the original attempt; no blind execution, Git integration or release replay |
| Revoked membership/source access | Subsequent reads, shared updates, tools and publication lose authority |
| Conflicting development branch | Conflict evidence names the actual source state; reviewed rework preserves history |
| Failed or interrupted schema upgrade | Pending DDL and migration versions roll back together; exact retry preserves records |
| Failed application candidate startup | Exact image and checkpoint retained; changed original state refuses old-release recovery; unchanged-state proof still requires fenced successor activation |
| Backup and restored installation | Current revocations/identity/accounting survive older data; old generation stays retired; new dispatcher cannot replay archived ready events |
| Interrupted activation | Resume the same immutable plan and phase receipts; no fresh tokens or successor are invented on retry |
| Missing original control/intent | Recovery remains blocked and original data is preserved |

Use [schema upgrades](supported-upgrade.md), [application upgrades](application-upgrade.md), [coordinated backup](local-recovery.md)
and [recovery activation](recovery-activation.md) for the actual supported commands
and their current implementation limits. The [delivery failure matrix](failure-matrix.md)
maps each failure group to its executable checks, including lost Git/staging
settlement and public authority revocation after dispatch. The complete same-release activation
plan and interruption checks pass against isolated PostgreSQL and Temporal.
Full installed-service recovery, application upgrade/rollback, source-image
correspondence and independent operator acceptance still require evidence.
[Effective inventory capture](recovery-inventory.md) is implemented for the supported
Compose core and optional observed host supervisors. Its current-authority proof
must validate before capture and activation. The checkout's `.env` can be captured as an explicit
private configuration file root, without traversing `node_modules` or sibling
symlinks. Keep each effective service configuration and actual Compose mapping
explicit in the private recovery inventory.

For activated core containers, use the [reviewed image launcher](container-recovery-launch.md)
and the distinct [successor inventory](recovery-successor-inventory.md). Record a
second verified archive from the restored installation. All installed optional
engineering/delivery supervisors must also be observed; an API-only health check
does not establish repeatable recovery. Routine service restart has a separate
reviewed continuation contract and remains an open implementation slice.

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
[retention and decommissioning](retention-and-decommission.md). Rehearse with
disposable targets, confirm the retained archive and delivered outputs survive,
and record interrupted retry results. No retained copy expires automatically.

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

The PostgreSQL URL must identify disposable verification state. Docker-dependent
recovery and protected-browser tests require the explicit fixture flags and cached
images documented in their guides; the HTTPS check also requires its pinned
Nginx image. A skipped test is not release evidence.
Run the [declared load profile](performance.md) on the candidate and record the
host, dataset, concurrency, operation latency/error limits and budget behavior.
The [declared scheduling workload](scheduling-performance.md) separately exercises
PostgreSQL/Temporal, multiple coordinators/runners, fairness, shared budget caps
and interrupted execution. Its model responses and billing are synthetic. These
local workloads do not establish live-provider reconciliation or production
deployment capacity.

Use the [pending acceptance record](release-acceptance-record.example.json) as a
private worksheet; its empty fields and pending decisions grant no authority.
The final operator record should map each of R1–R7 in the release backlog to its
reproducible evidence and explicit acceptance. Mark a criterion passed only after
all of its required evidence exists. Retain failed attempts and limitations; do
not turn a partial rehearsal or synthetic provider result into a release approval.
