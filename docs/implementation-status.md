# Implementation status

[Documentation](README.md) · [Architecture](README.md#architecture-and-implementation)

<details>
<summary><strong>On this page</strong></summary>

- [Current checkpoint](#current-checkpoint)
- [Architecture gate status](#architecture-gate-status)
- [Current operating limits](#current-operating-limits)
- [Implemented boundaries](#implemented-boundaries)
- [Review corrections retained in the implementation](#review-corrections-retained-in-the-implementation)
- [Earlier installation checkpoints](#earlier-installation-checkpoints)
- [Business acceptance verification](#business-acceptance-verification)
- [Closed engineering milestone verification](#closed-engineering-milestone-verification)
- [Historical verification retained](#historical-verification-retained)

</details>

Current capabilities, operating limits, and the evidence behind each checkpoint.

> [!NOTE]
> The architecture’s complete released-engagement and commercial-release gates remain unfinished. Historical test counts, image digests, and allowance observations below apply only to their recorded milestones.

## Current checkpoint

**7 October 2026 · Private-team release program in progress**

The active goal is a complete private-team engagement on Linux/PostgreSQL, GitHub, one real coding provider and one representative offline Node/static-browser application profile. The seven milestones and their release criteria are tracked in [the durable release backlog](release-program.json). No release criterion is declared complete from synthetic protocol tests alone.

The latest integrated checkpoint is [`5e04c29`: all five CI jobs passed](https://github.com/smithdak/coform/actions/runs/37708351908), including invitation recovery, channel-access fences and citation reading. Its frozen local verification also passes 61 browser cases and all 240 load requests. Recovered Temporal operator controls are the remaining implementation slice in progress; live-account, deployment and independent human acceptance remain open.

Completed implementation slices now include fresh OIDC workspace bootstrap and scoped invitations, a seed-free private-team installer, shared agent participation with fixed reservations, pinned GitHub Markdown ingestion with current source authorization, bounded provider engineering through the protected broker, interactive design alternatives and immutable comparison, protected browser application checks, and queued human Git integration decisions with real conflict evidence. Guest users receive a separate read-only client-channel view; formal guest deliverable sharing and acceptance are not enabled.

The [installation lifecycle](installation-lifecycle.md) permanently fences retired generations. [Recovery preparation](recovery-activation.md) carries current security revocations, identity and budget history into an older PostgreSQL restore, retains historical Temporal workflows under a fresh generation namespace, and authorizes exact restored filesystem targets. The complete same-release plan/apply/service workflow is implemented and rehearsed against isolated PostgreSQL and Temporal. Full installed-service activation, source-image correspondence and independent operator acceptance remain separate release gates.

| Evidence boundary | Current result |
| --- | --- |
| Integrated design/lifecycle checkpoint | [CI passed at `118d0e3`](https://github.com/smithdak/coform/actions/runs/37660826329) |
| Source, guest, queue, installer and recovery preparation | [Full CI passed at `88dbf27`](https://github.com/smithdak/coform/actions/runs/37667068850), including browser, PostgreSQL, fresh installer, actual Docker mount, protected application and recovery checks. |
| Concurrent HTTP history | 12 users, 1,000 messages, 200 tasks, 240 requests, zero errors; workspace snapshot p95 310 ms in the [recorded isolated workload](performance.md). This excludes provider execution and full scheduling certification. |
| Discipline delivery | Four profiles, source permissions, independent human rubrics and accepted prerequisite propagation at `d7f3784`; [full CI passed at `92428e0`](https://github.com/smithdak/coform/actions/runs/37668613519). Local checks covered 330 API, 180 domain, 209 UI cases and two desktop/mobile journeys. |
| Base adoption and reviewed rework | Human adoption of an exact confirmed integration, retained historical proofs, separate conflict rework and explicit new execution. [Full CI passed at `a1012ae`](https://github.com/smithdak/coform/actions/runs/37670066897), including PostgreSQL, real Git, worker and desktop/mobile checks. |
| Recovery service/configuration preparation | `d4b05e3` adds bounded PostgreSQL/Temporal/inventory/dispatcher adapters with 34 actual recovery checks. `7c3792d` adds the private successor configuration compiler with nine cases. `0914a2f` completes immutable same-release activation with 55 actual PostgreSQL/Temporal checks and a separate Docker/proc launch regression. Full installed operator certification remains open. |
| Schema upgrades | `7b7e711` preserves prior data, rejects future/corrupt history and rehearses failed/interrupted migrations. 18 persistence and 335 PostgreSQL API cases passed. Installed upgrade/rollback and operator acceptance remain open. |
| Unavailable source and unused admission | `e7b0005` permits retry only after the API proves that the exact queued attempt never dispatched. Unknown/lost responses remain quarantined; 65 PostgreSQL and 33 worker/transport checks passed. |
| Private configuration capture | `5f8f21a` captures an explicit private `.env` file without checkout dependency traversal. Capture, restore, source mutation/privacy and compiler checks passed; `b43e717` adds complete effective Compose/host inventory with current-source validation, interrupted-refresh refusal and actual launcher/container checks. |
| Reviewed delegation | `263b63b` and `b64b53b` add one-level human-reviewed specialist mandates, parent-linked budget caps, explicit child starts and takeover. 46 PostgreSQL regressions, 26 domain checks, UI and desktop/mobile privacy/accessibility checks pass; no live provider claim. |
| Outcomes and effort | [Authorized reporting](engagement-reporting.md) at `263b63b` separates reported usage from unknown amounts, exact human acceptance, rework and attributed effort history. 11 PostgreSQL API and two PostgreSQL browser cases pass, plus UI and PGlite checks. |
| PostgreSQL browser coverage | `84e1bc4` runs critical signed-identity journeys on an isolated PostgreSQL schema. All 12 initial local cases passed; new reporting and delegation add four PostgreSQL desktop/mobile cases. [All three CI jobs passed at `71679ed`](https://github.com/smithdak/coform/actions/runs/37676154000), including the repaired numeric-user Temporal startup. [All three CI jobs also passed at `46c24c7`](https://github.com/smithdak/coform/actions/runs/37678742247), covering the completed delegation/reporting/activation slices. |
| Fresh unused durable stores | `4c713a1` initializes service-owned private roots before readiness. Actual seed-free PostgreSQL API/runner startup verifies empty stores and retirement; 48 runner checks pass. Registered effect targets remain strict. |
| Everyday browser checkpoint | `6f16bb2` passes [51 distinct browser cases](browser-release-checkpoint.md), including 1,000-message/200-task history, 320-pixel reflow and retry recovery. Missing optional session configuration now has a clear neutral state. Later frontend additions need fresh release-candidate checks. |
| Concurrent scheduling | `ca6ccab` passes [21 declared checks](scheduling-performance.md) in 72.3 seconds with real PostgreSQL/Temporal and two runner processes. All 28 eligible children finish, parent/global caps hold, and both interruption paths avoid repeat invocation. Model responses/billing are synthetic; production capacity remains open. |
| Inventory and browser integration | [All three CI jobs passed at `4cd4f93`](https://github.com/smithdak/coform/actions/runs/37681924311), including strict checks, PostgreSQL/Docker/Temporal recovery and both browser suites. Scheduling and later additions require their next integrated checkpoint. |
| Scheduling integration checkpoint | [All three CI jobs passed at `cf0d0bf`](https://github.com/smithdak/coform/actions/runs/37683531389). The declared scheduling workload has separate local evidence; CI compiles its scripts. |
| Export, delivery and packaging checkpoint | [All four CI jobs passed at `0ce20ca`](https://github.com/smithdak/coform/actions/runs/37685667439): strict checks/builds, PostgreSQL/Docker/Temporal integration, both browser suites and exact committed image packaging. Later HTTPS, live GitHub and precision-fix slices have separate local evidence and await their next integrated checkpoint. |
| Readable engagement export | `028f5a0` adds [permission-checked JSON downloads](engagement-export.md). Nine API cases pass on PostgreSQL and PGlite, three UI cases and two PostgreSQL browser journeys pass. Mid-request authorization changes abort the complete export; private operational state stays excluded. |
| Physical delivery recovery | `a287406` repairs retained integration-intent observation. The [real API/worker/Git/staging rehearsal](failure-matrix.md) passes three failure scenarios, plus 27 PostgreSQL and 27 PGlite API regressions. Its CI regression is registered; live provider and human acceptance remain open. |
| Exact release images | `4cc3099` adds [committed-source packaging and trusted-host image verification](release-packaging.md). Twelve cases pass locally, including seven malicious image derivatives and fresh UID-1000 configuration setup. The retained image is the older `4e04280` application checkpoint; final-candidate and installed-operator verification remain open. |
| Reviewed application upgrade | `74ca0b3` adds [exact-image stopped checkpoints and maintenance candidates](application-upgrade.md), durable health/stop receipts, review-only promotion overrides and complete unchanged-state restore proof. The [302-second old/new-image rehearsal](../artifacts/application-upgrade-verification.json) passes with all 300 measured files unchanged during execution; three measured inventory files contain explicitly recorded working-tree changes. The subsequent core successor launcher is verified below; installed promotion/reopening and independent acceptance remain in progress. |
| HTTPS collaboration | `d38fb19` passes [desktop/mobile Nginx transport journeys](private-proxy-verification.md): Secure sessions, exact SSE updates, durable WSS editing and immediate revocation. Three startup/interruption cleanup faults also pass. This uses a self-signed loopback certificate and synthetic OIDC; real tenant and perimeter verification remain open. |
| Live GitHub source access | `2082403` passes [six real-account read checks](github-live-verification.md), using 31 GET requests to one pinned private-repository document. Imported bytes match local Git; audience/path denial, invalid-token failure/recovery and local revocation pass. The existing account has broader permissions; least-privilege provisioning and actual credential revocation remain open. |
| Recovery identity precision | `f0bedff` preserves PostgreSQL identity timestamps to the microsecond during authority carry-forward. The actual PostgreSQL regression failed before the fix and passed afterward. |
| HTTPS/GitHub integration checkpoint | [All four CI jobs passed at `1d6cfbd`](https://github.com/smithdak/coform/actions/runs/37687555588), including the new actual Nginx HTTPS browser and startup-fault checks. The live GitHub read is separate bounded account evidence; CI compiles its verifier. |
| Archive cancellation and schema identity | `c8a595f` passes 15 archive cases, including caller cancellation before and during capture. `4389cc7` adds row/catalog/sequence checkpoints; `2e3107a` complements them with PostgreSQL's own complete schema export fingerprint and two checks, including an actual cancelled database read. Custom SQL authority outside the supported archive profile is refused by `85c50a2`. |
| Retention and operational removal | `85c50a2` adds [reviewed decommissioning](retention-and-decommission.md). Five actual PostgreSQL/Git/Docker rehearsals pass, plus three authority/state cases. Verified archives, approval/accounting history, delivered Git output and permanent fences remain; replaced targets and changed database state are refused. [Exact-source evidence](../artifacts/disposal-verification.json) records the fixture limits. |
| Recovery and retention integration | [All four CI jobs passed at `36787a8`](https://github.com/smithdak/coform/actions/runs/37690001254), including the added complete SQL-state and native schema fingerprint checks. The subsequent upgrade workflow and fresh storage/provider setup need their next integrated checkpoint. |
| Recovered core services and repeat backup | `d858b87` passes the [607-second successor rehearsal](../artifacts/container-successor-verification.json): all four exact-image core services, preserved holds/revocation, current PostgreSQL/container authority, interrupted inventory refresh, and a second verified archive. All 309 measured files stayed unchanged. The later current-image all-role rehearsal covers routine restarts and optional supervisors; independent installed acceptance remains open. |
| Fresh-install operator handoff | `8a8a33a` adds [explicit private bind storage](private-team-storage.md) and passes the actual install→inventory→archive→removal rehearsal in 89.96 seconds. Four storage, seven setup and ten inventory cases also pass. Environment-snapshot, external GitHub overlay and lifecycle setup examples are corrected; [seed-free provider preparation](provider-engineering.md) is implemented at `5ab24ea`; positive assembly validation passed at `b426678` and fresh delivery registration passed at `5fc6c8e`. Existing named-volume installations need a separate migration. |
| Packaged storage setup | [Both fresh setup profiles](../artifacts/private-storage-image-verification.json) pass inside the exact `8a8a33a` image, including credential-preserving retries and immutable Compose rendering. Separate host-tooling evidence covers services and removal. |
| Provider preparation | `5ab24ea` passes six fresh-team PostgreSQL and 159 protocol checks. Current installation/team authority is pinned, injected evidence cannot enable a runtime, and interrupted probes cannot retry. `b426678` additionally validates synthetic publication through real schemas, engineering admission and API startup. No real provider call or billing settlement has occurred. |
| Upgrade integration | [All four CI jobs passed at `9f448f2`](https://github.com/smithdak/coform/actions/runs/37691816299). Subsequent storage/provider and restored-database corrections require their next integrated checkpoint. |
| Storage and provider integration | [All four CI jobs passed at `db6cb85`](https://github.com/smithdak/coform/actions/runs/37695001230), including actual PostgreSQL provider setup and positive publication assembly. Compiled-host, delivery setup and subsequent recovery/HTTPS staging work remain newer slices. |
| Fresh delivery and HTTPS staging | `5fc6c8e` adds [first delivery registration](provider-delivery.md), with eight signed-identity PostgreSQL checks. The [separate HTTPS staging rehearsal](private-delivery-proxy.md) passes desktop/mobile behavior, scoped accessibility, exact assets, cookie isolation and current revocation in 28.68 seconds; SIGTERM cleanup passes separately in 26.35 seconds. No live provider, installed proxy or independent acceptance is claimed. |
| Worker interruption and authority | `c42d749` and `b518069` pass [12 actual-process cases](worker-restart-authority.md): pre-journal death, mid-call/local/API result loss, exact Temporal retry identity, current shared revocation and real 60-second expiry. Unknown charges and consumed allowance remain. No live account or installed restart authority is claimed. |
| CI placement repair | Check, browser and packaging passed at `c29f373`; integration exhausted its 20-minute bound in duplicate Chromium downloads. `c42d749` reuses the existing browser setup for HTTPS staging and registers worker crash verification. [All four CI jobs passed](https://github.com/smithdak/coform/actions/runs/37700177431). |
| Application promotion and reopening | The [366.265-second original-Compose rehearsal](upgrade-promotion-verification.md) replaces all four core services with the reviewed candidate image, preserves full SQL/schema/files and service execution policy, verifies maintenance/reopening boundaries, and captures a verified new-release archive. All 303 measured source files stayed unchanged. This disposable synthetic decision does not establish independent installed acceptance. |
| Current integrated checkpoint | [All five CI jobs passed at `75e8e0a`](https://github.com/smithdak/coform/actions/runs/37705727469), including realtime shutdown, scoped document-provider setup and administrator receipt UI. Later installed-role and collaboration additions remain separate. |
| Scoped document provider | `d07818e` adds [reviewed first registration](document-provider.md), runner-only credentials and immutable scope/model admissions. Nine fresh-team PostgreSQL checks pass with stable source evidence. The [79.107-second installed rehearsal](../artifacts/document-provider-installation-verification.json) at tooling `991b2db` verifies all194 runtime files against image `35b847f`, fresh signed synthetic onboarding, actual API/runner recreation, runner-only credentials, new configured inventory and complete cleanup. Real issuer/TLS and live account acceptance remain separate gates. |
| Provider receipt review | `0ac30e9` adds the administrator [receipt workflow](execution-limits.md) with current source authorization, preserved exact retries and explicit charges. PostgreSQL and desktop/mobile browser checks pass, including lost responses, revoked sources and scoped accessibility. Actual billing remains unverified. |
| Realtime shutdown and reconnect | `35b847f` drains accepted API work and loading rooms, closes upgraded transports, and bounds uncertain shutdown. [Six PostgreSQL cases and14 existing regressions pass](realtime-recovery.md); the [current-image rehearsal](../artifacts/installed-core-restart-verification.json) also passes actual installed restart, connected editor reconnection and fresh durable reload. |
| Current UI and request-load checkpoint | [Frozen `da04d83` evidence](../artifacts/current-runtime-ui-load-da04d83.json) passes32 critical and23 PostgreSQL onboarding browser cases with no retries/failures/skips, scoped axe checks and240 correct load responses. Worst p95/p99 are642/676ms against1000/2500ms bounds; all723 measured source files match the exact unchanged commit. Subsequent invitation, channel-access and citation-reader additions need their own checks. |
| Invitation recovery | `5c2f224` retains the original invitation command after response loss and navigation, with fresh eligibility before showing its private link. [25 PostgreSQL,6 UI and4 desktop/mobile cases pass](../artifacts/invitation-recovery-verification.json), including channel revocation, original creator, expiry and mid-read logout. Browser hashes precede the final API-only race guard, which has two separate PostgreSQL cases. |
| Existing channel access | `7325ca3` adds [reviewed membership edits](channel-access.md) with atomic permissions, exact retry and permanent dependent-work fences.103 PostgreSQL cases and2 desktop/mobile axe journeys pass, including still-admin source revocation and retained-form privacy. |
| Readable exact citations | `71a99d7` adds [authorized historical citation reading](discipline-deliverables.md) in deliverable and comparison views.13 PostgreSQL,43 UI and2 browser cases pass;31 further auth/citation cases verify explicit read isolation. Recorded evidence distinguishes post-run hashes from measured before/after closures. |
| Complete current-image recovery | [Exact `a60eeb3` tooling](../artifacts/installed-core-restart-verification.json) passes the full 1424.667-second rehearsal with original `35b847f` and candidate `75e8e0a` images: all four service restart roles, connected realtime editor, actual optional supervisors, complete current inventory and a second verified/staged archive. [Independent audit](../artifacts/installed-core-restart-independent-audit.json) confirms 558 unchanged committed sources and 12-container/private-path cleanup. Later application slices require their own image checkpoint. |
| Combined collaboration checkpoint | [Frozen `5e04c29` evidence](../artifacts/current-runtime-ui-load-5e04c29.json) passes 32 critical and 29 actual-PostgreSQL browser journeys, zero failures/skips/retries, with 737 unchanged committed source files. All 240 load responses pass, worst p95/p99 645/656 ms. A [copy-only design confirmation follow-up](../artifacts/comparison-wording-verification.json) passes both existing desktop/mobile comparison cases. |
| Temporal operator continuation | `b8ac29e` adds [reviewed initialize/stop/reopen controls](recovery-successor-inventory.md), exact container/namespace authority, launch barriers and inventory gates. [Eight actual PostgreSQL/Temporal TAP results pass](../artifacts/temporal-operator-verification.json) in 68.505 s with 432 unchanged measured sources; 13 protocol/process cases and strict types pass. Full installed operator-cycle verification is next. Completed activation apply remains a status check. |
| External release gates | Live coding-provider conformance, dedicated account provisioning, real identity tenant/TLS deployment, independent operator engagement and recovery, and required human acceptance remain unverified. |

The [private-team release rehearsal](private-team-release.md) brings installation, the representative engagement and recovery evidence into one operator walkthrough. All work in this program uses isolated fixtures and reviewable commits. No installed application or customer data was changed by these new rehearsals. Provider spending and external deployment require their specific authorization; neither is inferred from passing tests.

<details>
<summary><strong>Historical 11 September installation checkpoint</strong></summary>

**11 September 2026 · Guided resolution**

Task details, session requests, Engineering, and Releases now put known requirements beside the action that addresses them. Task guides open exact prerequisite work without leaving Inbox, preselect review conditions, and update after a saved decision. When a blocked record has no structured cause, the guide offers clear inspection and adjustment paths.

Agent requests present supplied options and readable operation details. Retained answers survive uncertain responses, with the exact retry or refresh action first. Existing permission, review, and execution decisions remain explicit.

| Validation | Recorded result |
| :--- | :--- |
| Web tests | 171 pass |
| Strict checks and builds | Pass |
| Selected browser journeys across successive runs | 22 unique latest passes; no skips |
| Final affected browser confirmations | Eight task/delivery/recovery cases, then two session recovery cases pass |
| Installed desktop/mobile flows | Four distinct flows pass, including corrected release capture timing |
| Manual visual review | Task, delivery, and session captures reviewed at both widths; focused corrections confirmed |

Existing content, four native sessions, sign-in, configuration, jobs/releases, and the exact allowance are preserved; the native bridge did not restart. Only the API/frontend service changed. The [guided resolution record](ux-guided-resolution.md) and [verification index](../artifacts/ux-guided-work-verification.json) retain current evidence. The browser total reconciles bounded runs; it is not one clean full run on final source. No installed execution was performed. Live-provider conformance and architecture gates remain separate work.

The preceding [journey polish](ux-journey-polish.md), [verification index](../artifacts/ux-final-polish-verification.json), and [requirement audit](../artifacts/ux-goal-requirements-audit.json) retain their original broader scope and counts.

<details>
<summary><strong>Exact installed image and source</strong></summary>

- Image: `sha256:e416eebe0dbcba50521cd983633dbbbd193b58b4ad4482f5bc8e47f55ced81a1`
- Source fingerprint: `0c12001cc9e07c4fdf0a9f7d0e4316ea7f19bd9280d35cbc0b720f1d91801f44`

</details>


</details>

## Architecture gate status

| Gate | Current boundary and remaining work |
| --- | --- |
| A. Executable foundation | Durable workspace, PostgreSQL integration, private-image operation, collaboration, artifact integrity, Temporal execution, and bounded recovery have recorded evidence. The architecture's complete failure matrix and sustained service objectives are not certified. |
| B. Shared intelligence and execution | Scoped immutable context, attributed document suggestions, bounded shared participation, pinned GitHub Markdown and provider engineering through protected broker tools are implemented. Human-reviewed one-level document delegation is implemented; live provider conformance, recursive planning and complete runtime failure coverage remain unfinished. |
| C. Complete engagement path | The local fixture carries an accepted business condition through real source changes, private Git publication, independent build/verification, explicit development integration, and separately authorized staging. Actual preview interaction supports a separate synthetic review and customer decision. Its primary service smoke, repeat-run check, fresh browser story, and complete 11-scenario browser suite pass. Representative client engagements, general autonomous engineering, and broader requirement verification remain unfinished. This gate is not complete. |
| D. Enterprise environments | Initial GitHub document ingestion is implemented. Broader GitHub synchronization, Azure DevOps, Windows and CMS certification are subsequent extensions outside the initial supported release. |
| E. Sustained operation | Shared persisted reservations cover document, engineering, build, integration, promotion, and observation stages with cumulative charged allowance, current authority, fences, and unknown-money holds. Reviewed parent allocation caps, authorized outcome/usage reporting and explicit effort history are implemented. Native billing conformance, measured infrastructure cost and complete scheduling/failure certification remain unfinished. |
| F. Commercial release | OIDC/onboarding, private installation configuration and schema upgrade/interruption rehearsals are implemented. Same-release recovery activation is implemented. Full installed-service recovery, application upgrade/rollback, complete export/deletion/retention and another operator's acceptance remain unfinished. |

## Current operating limits

- **Installation.** Fresh private teams use configured OIDC, PostgreSQL and a private generated service environment via `pnpm setup:team`. No seed token is needed for human bootstrap. HTTPS same-origin collaboration and a reverse-proxy example are provided. Real issuer/TLS deployment and independent operator acceptance remain unverified; public preview hosting and high availability are outside the initial profile.
- **Engineering and sessions.** Engineering admission is human initiated. The protected runtime supports one configured OpenAI provider and the retained deterministic fixture, with exact repository/runtime/path-policy versions. Provider behavior has synthetic SDK and real broker/Git evidence; paid live conformance remains pending. The private My work section provides Codex/Claude account sessions through the host bridge. Linked session progress and deliberately shared final responses appear on authorized tasks; this does not enter the protected delivery pipeline. Recursive delegation remains unfinished. Git integration is queued; conflicts, confirmed-base adoption and separate reviewed rework are implemented. General merges remain outside the profile.
- **Broker limits.** The broker supports at most 256 regular UTF-8 files totaling 5 MB, a bounded 32-operation journal, and 64 MB workspace storage. Git metadata/protected paths, links, binary source, and unsupported encodings are rejected. Cooperative filesystem cancellation assumes trusted operator storage and OS ownership; it does not certify arbitrary native processes sharing that identity.
- **Repository binding.** Engineering publication requires an explicit direct registered development branch, stable private lock, and exact historical physical repository binding. Existing operator checkouts and indexes are preserved. Read-only pinned GitHub Markdown is available separately. Git synchronization/board connectors and general repository maintenance are outside this profile.
- **Build profile.** The document runner cannot modify repositories or certify output. Engineering tools cannot use Docker or attest independent checks. The delivery supervisor supports the registered offline `node build.mjs` profile with a cached pinned Node image and UTF-8 static assets; dependency downloads, arbitrary builds, binary output, external hosting, Windows/CMS profiles, and production connectors remain unfinished.
- **Evidence scope.** Protected static checks establish declared file digests, text, and navigation. An additional protected browser profile verifies configured application interactions and scoped accessibility against exact built output. Neither profile certifies arbitrary requirements prose or every engineering outcome. Human review evidence remains attributed review. Development integration, staging promotion, and customer acceptance remain separate decisions.
- **Recovery.** Candidate, integration and staging observation retains the exact original intents and current source authority. Explicitly reviewed offline target cutover supports verified restored physical identities while retiring old targets. Current-source accounting, security, Temporal/dispatcher generation and private successor configuration are reconciled by an immutable same-release activation plan. The isolated interruption matrix passes; complete installed-service/operator certification remains pending. Retained native sessions/worktrees/account profiles require a dedicated physical migration and currently refuse activation. Hard-loss recovery without original authority is not certified. Missing both durable intent copies cannot prove an effect absent.
- **Shared allowance.** Accounting is per engagement, not yet hierarchical or installation-wide. Defaults are 3,600 charged runtime seconds, 20 applicable attempt units, and two concurrent slots. Document/engineering/build each charge 120 seconds and one attempt at dispatch; integration/promotion/observation each charge 30 seconds and no attempt. A straight engineering-to-staging flow charges 300 seconds and two attempts; retries/observations add allowance. Consumed allowance is never refunded.
- **Provider charges.** Provider dispatch requires configured access, an explicit positive invocation reservation, and sufficient persisted monetary policy. Unknown cost stays held; late overages remain recorded. Fixture/local operations report provider money as not applicable and infrastructure cost as unmeasured. No exact invoice cap or complete cost-accounting claim is made.
- **Policy history.** Human policy changes preserve counters. Legacy unmetered activity remains outside the accounting period; potentially active legacy work is quarantined. Missing metered history requires restoration. General delegated budgets, rollover, provider billing automation, and full usage reconciliation remain open.
- **Dispatcher.** Installed [durable cursors and pending work](adr/0010-durable-dispatcher-progress.md) preserve progress across API/worker restart. The adopted isolated Temporal restart, ambiguous-start and queued-authority stories and full installation gate passed. Stable workflow identities and current API admission remain authoritative. Outbox retention, parent-plan scheduling, broad failure injection and sustained service objectives remain incomplete. Initial source ingestion is implemented separately.
- **Attribution and visibility.** Artifacts with incomplete contributor history cannot qualify for new business acceptance; edits or condition selection do not invent authors. Standalone human drafts use engagement audience, while generated drafts inherit scoped source permissions. Dedicated policies for private human documents, direct messages, and guest artifacts remain incomplete.
- **Data lifecycle.** Database records, immutable blobs, broker journals, Git intents/objects, and staging state need coordinated backup and retention. Quiesced private archives and isolated PostgreSQL/Temporal rehearsals are implemented. Same-release activation is rehearsed in isolation. Full installed recovery, orphan cleanup, complete export/deletion and broader concurrent scheduling loads remain unfinished; bounded outcome, usage and attributed effort reporting is implemented.

The [implementation plan](implementation-plan.md), [context/delivery decision](adr/0002-context-and-delivery-boundaries.md), [execution reservation decision](adr/0003-execution-reservations.md), and [engineering runtime decision](adr/0004-engineering-runtime-boundary.md) define the remaining target. See [local delivery](local-delivery.md) and [local engineering](local-engineering.md) for the supported operator profiles.

## Implemented boundaries

| Boundary | Current implementation |
| --- | --- |
| Durable workspace | Strict TypeScript/Zod contracts; Hono commands and queries; private human sessions and origin checks; PostgreSQL-compatible persistence; atomic command receipts, immutable revisions, and durable outbox events. PGlite supports local development and the same application invariants. |
| Collaboration and visibility | Scoped channels/messages, pinned conversation-derived work, ownership changes, shared documents, immutable snapshots, evidence, and version-bound decisions. SSE, resource reads, commands, cached receipts, and projections recheck current source access. Source amendments do not rewrite an accepted work origin. |
| Shared editing and artifacts | Hocuspocus/Yjs persists attributed updates before durable-save acknowledgment. Acceptance binds the persisted frontier. Filesystem artifact bodies are immutable, tenant-scoped, synchronized before publication, and digest-checked on authorized retrieval. Contributor history excludes prior coauthors from independent evidence; incomplete legacy attribution stays incomplete. |
| Captured context | Accepted artifact versions, exact message/source revisions, content digests, objective, retrieval settings, and whole-source omissions form immutable bundles. Selected condition bodies and their original accepted sources are mandatory complete inputs. Owner/assignee access and output audiences are checked. Dependency-DAG authorization reuses checks within one walk and refreshes on later requests. |
| Reviewed dependencies | Separate immutable human proposal and decision; bounded whole-closure graph validation; exact customer-accepted predecessor records; fresh readiness review and explicit start; immutable prerequisite receipt retained through document, engineering, build, integration, and staging boundaries. Current access is rechecked for new authority and retained provenance. Plans never implicitly start work. |
| Business acceptance | Immutable condition versions have exact source/artifact digests and attributed human acceptance decisions. Explicit work selection preserves old versions and advances the work revision. New execution and delivery preserve the selected business binding; protected delivery evidence cannot satisfy business acceptance. Independent evidence requires complete implementation attribution and the exact selected condition, acceptance identity, and current deliverable. |
| Document execution | Temporal dispatches ready document work to a restricted runner. Dispatch binds a worker, journal, reservation, and fixed deadline before provider invocation. Heartbeat/deadline cancellation and fresh publication checks apply. Missing provider configuration blocks before dispatch. Preparation retains its original artifact and an attributed editable draft. A saved-selection task returns an immutable attributed proposal, with separate human application. Stale selection blocks before dispatch, unchanged output records no proposal, and missing invocation journals retain their slot until the deadline. |
| Engineering admission | Engineering work explicitly selects the registered fixture runtime, repository revision/base, path policy, and accepted requirements. The API checks membership, source audience, dependencies, context, capabilities/conformance, grants, and shared budget before admitting a durable attempt. Engineering work is excluded from the document runner independently at scheduling and admission. |
| Bounded engineering tools | A separate supervisor runs only operator-configured deterministic replacements through the file broker. Every operation loads fresh API authority and passes shared rules. Exact file anchors, immutable source generations, operation receipts, and checkpoint/patch digests govern bounded reads, edits, and checkpoint export. A durable pre-dispatch marker prevents repeated execution when session/journal state is missing. |
| Private Git candidates | The supervisor freezes the checkpoint, receives a separate publication grant, and records the full immutable Git intent before CAS. Git plumbing constructs the attributed commit without modifying the operator checkout/index or running hooks/filters. Private candidate refs, the exact registered base, source bytes, metadata, physical target, and lock identities bind the receipt. A shared outer lock and an independently bounded inherited Git lock protect crash recovery. |
| Independent build and integration | A candidate-bound build retains its engineering receipt, original patch, audience, and contributors. The separate delivery supervisor runs the actual offline Docker build and protected HTTP verifier. Human development authorization binds the current exact source/build/evidence/policy; a distinct durable integration operation performs the registered branch CAS. Downloads, evidence, jobs, events, and preview reads recheck retained engineering provenance. |
| Staging and preview | Engineering-derived builds require confirmed development integration before a separate human staging decision. Exact source/output/evidence/requirements/plan/policy/target bindings precede promotion. Receipts record staging truth without customer acceptance. Active content uses a distinct preview hostname, short-lived tickets, and fresh authorization for every asset. |
| Effect recovery | Unknown candidate, integration, and staging outcomes cannot be blindly repeated. Observation requires original durable intent and the historical physical target. Candidate discovery waits for the original deadline, then claims a separate bounded observer; it never reruns the fixture. Observation may restore a missing intent from the other verified durable copy, but cannot invent an absent effect when both copies are missing. |
| Separate service authority | Document, engineering, and delivery credentials/principals differ. Runtime file tools cannot publish Git refs or attest protected checks. The API and document runner receive no Docker socket. Narrow grants, fixed deadlines, current authorization, and fences apply before effects and cached receipts. |
| Shared execution accounting | Document, engineering, build, integration, release, and observation stages reserve under one persisted engagement lock. First dispatch charges full runtime allowance and applicable attempt units once. Settlement releases capacity without refunding consumed allowance. Unknown provider cost retains its money hold; uncertain cleanup retains execution capacity until the fixed deadline. |
| Policy and admission resumption | Authorized members see aggregate allowance projections without restricted execution IDs. Human administrators make revision-bound policy changes or allocate provider receipts without resetting counters. Legacy execution receives explicit quarantine; missing metered history fails closed. Temporal ready-work admission can resume after policy/capacity changes without another ready event or duplicated logical run. |

The seeded identities, client spaces, briefs, and repository content are synthetic installation fixtures. An existing completed live Codex turn with a final response and stopped receipt has [separate read-only evidence](../artifacts/ux-journey-polish-existing-native-evidence.json). This UX pass performed no native invocation, paid model evaluation, or publication to an external client environment; live Claude and complete provider journeys remain unverified.

## Review corrections retained in the implementation

Current authorization now precedes resource projections, direct mutations, cached command receipts, and effects. Reviews reproduced and fixed private-room leaks, outdated fences, prior-coauthor self-review, source-lineage cycles, and engineering-derived artifact/evidence reads that bypassed original patch visibility. General transitive provenance for unrelated historical artifact formats is not claimed.

CRDT initialization must persist before distribution, unloading waits for persistence, and failed persistence closes affected connections rather than issuing a durable-save receipt. Deletion acknowledgment checks both Yjs state vector and content digest. Earlier browser readiness and preview-cookie findings were corrected and verified in their recorded scenarios.

Execution reviews corrected refunded allowance, reused provider receipts, dispatch after unknown sibling usage, missing-ledger resets, and premature slot release after failed container cleanup. Engineering reviews additionally bound every candidate receipt to its immutable intent, rejected filesystem aliases, prevented post-expiry Git starts, and proved that a surviving Git process retains its effect lock after supervisor death. Missing runtime state never grants a second invocation.

## Earlier installation checkpoints

These records describe their own images and fixtures. Their results are not a combined test total or current allowance measurement.

| Checkpoint | Recorded scope | Details |
| :--- | :--- | :--- |
| Journey continuity · 11 September | Session reading, document focus, exact build/release history, and dependency refresh decisions | [Journey report](ux-journey-polish.md) |
| Overview, Releases, and sidebar · 11 September | Team attention, focused release collections, and My work beside Channels | [Overview/Releases report](ux-overview-releases.md) |
| Session workspace · 11 September | Provider controls, branch selection, private sidebar sessions, and compact engineering views | [Session report](ux-session-workspace.md) |
| Unified workspace · 10 September | Shared navigation, direct task actions, readable deliverables, and optional session sharing | [Workspace report](ux-unified-workspace.md) |
| Inbox and panel refinement | Task context beside Inbox, page titles, focus restoration, and panel separation | [Refinement record](ux-cohesion-refinement.md) · [Completion audit](ux-cohesion-completion-audit.md) |
| Client spaces and native sessions | Earlier Team/Work navigation, Inbox, channel administration, and the host bridge | [Client/work report](client-work-verification.md) |
| Wider panel and Settings | Adjustable context and revision-bound execution-policy controls | [UX workstream](ux-ui-workstream.md) |
| Durable dispatcher · ADR 0010 | Persisted consumer progress and three isolated recovery stories | [Decision](adr/0010-durable-dispatcher-progress.md) · [Installation record](../artifacts/dispatcher-installation-verification.json) |
| Reviewed dependencies · ADR 0009 | Accepted ordering and exact prerequisite receipts across execution boundaries | [Decision](adr/0009-reviewed-dependency-plans.md) · [Installation record](../artifacts/dependency-installation-verification.json) |

The UX reports retain their original live-provider and configured-execution limits. Later navigation changes do not turn earlier fixtures into live account evidence.

## Business acceptance verification

The local fixture carries accepted condition/source bodies through engineering, a private Git candidate, an offline Docker build, protected checks, explicit development integration, and separately authorized staging. Actual preview interaction precedes independent synthetic review and a separate customer decision.

| Recorded check | Result |
| :--- | :--- |
| Source and build gate | 352 tests; strict checks/builds across 14 packages and operator scripts |
| PostgreSQL and Docker | 93 API tests; two additional real-Docker checks |
| Fixture boundary proof | 130 focused tests |
| Configured service flow | 45.944 seconds; safe resumption in 15.629 seconds with identical records and allowance |
| Browser suite | 11 scenarios in 119.787136 seconds, with no failures, flakes, or skips |
| Allowance | 300 seconds and two attempts; active reservations returned to zero |

Read the [installation record](../artifacts/business-acceptance-installation-verification.json), [fresh service proof](../artifacts/business-acceptance-verification-fresh.json), [resumption proof](../artifacts/business-acceptance-resumption-verification.json), and [operator guide](local-business-acceptance.md) for exact identities and evidence. This is a synthetic evaluation outcome: no model, native account, external client deployment, or real customer approval was involved.

## Closed engineering milestone verification

This earlier milestone remains separate from the stronger business-acceptance path above.

| Recorded check | Result |
| :--- | :--- |
| Source and build gate | 302 standard tests; strict checks/builds across 14 packages and seven operator scripts |
| PostgreSQL API suite | 75 tests |
| Git and delivery adapters | 37 standard tests and two additional real-Docker cases |
| Fixture boundary proof | 106 focused tests |
| Browser suite | 11 scenarios in 83.7 seconds, with no failures, flakes, or skips |
| Configured path | 300 runtime seconds and two attempts; resumption preserved operations and charges; customer acceptance stayed pending |

The [installation record](../artifacts/engineering-installation-verification.json), [configured engineering proof](../artifacts/engineering-verification.json), [boundary proof](../artifacts/engineering-milestone-boundary-verification.json), and [engineering guide](local-engineering.md) retain the exact source, image, recovery, and fixture limits. Package tests, actual Git/Docker effects, synthetic API protocol fixtures, and browser checks are distinct forms of evidence.

## Historical verification retained

[Verification history](verification-history.md) collects the earlier milestone summaries. Use each original record for its exact source, image, timings, allowance observations, and failures.

| Scenario | Evidence |
| :--- | :--- |
| Canonical documents and attributed proposals | [Source gate](../artifacts/document-proposal-verification.json) · [Browser suite](../artifacts/document-proposal-browser-full.json) |
| Fenced agent suggestions | [Source gate](../artifacts/document-suggestion-verification.json) · [Browser suite](../artifacts/document-suggestion-browser-full.json) |
| Linked document discussion | [Installation record](../artifacts/document-discussion-installation-verification.json) · [Retained business resumption](../artifacts/document-discussion-business-resumption.json) |
| Missing-provider workflow | [Workflow record](../artifacts/workflow-verification.json) |
| Capacity-only resumption | [Resumption record](../artifacts/budget-resumption-verification.json) |
| Forced worker restart | [Recovery record](../artifacts/recovery-verification.json) |
| Local delivery and staging | [Delivery record](../artifacts/delivery-verification.json) |

These bounded checks do not establish current-image recovery certification or sustained service objectives. Raw logs and screenshots remain local; retained summaries and manifests identify the captures from the originating installation.
