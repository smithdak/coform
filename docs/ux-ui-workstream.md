# UX/UI workstream

[Documentation](README.md) · [UX history](README.md#ux-and-verification-records) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Client spaces, Team, and Work follow-up](#client-spaces-team-and-work-follow-up)
- [Wider panel and Settings follow-up](#wider-panel-and-settings-follow-up)
- [Original UX checkpoint](#original-ux-checkpoint)
- [Required completion evidence](#required-completion-evidence)
- [Verification and installation](#verification-and-installation)
- [Remaining authorization](#remaining-authorization)
- [Method and baseline](#method-and-baseline)

</details>

> [!NOTE]
> **Historical checkpoint.** Results and authorization notes apply to the source and installation recorded here. See [current status](implementation-status.md) for later changes.

The installed and verified [unified workspace refinement](ux-unified-workspace.md) follows the user's request for one workspace, a private My work channel, direct attention actions, readable deliverables, and automatic linked task updates. The [earlier cohesion refinement](ux-cohesion-refinement.md) preserves its journey matrix and historical evidence. The wider live-provider and configured-execution checks remain separate. The records below retain their original source and installation scope; they are not fresh certification of the latest worktree.

Historical status: the client/Team/Work follow-up was installed with a private native subscription harness for both ChatGPT/Codex and Claude. Its [verification record](client-work-verification.md) retains that exact scope; the mode switch is removed by the latest refinement. Live account login and a real provider turn remain unverified. The earlier configured execution regression approval remains separate; the complete architecture is unfinished. These checks do not establish formal product-benchmark parity or complete accessibility compliance.

## Client spaces, Team, and Work follow-up

A narrow far-left rail switches client spaces and shows attention across authorized spaces. Each client has a Team/Work toggle in the adjacent sidebar. Team defaults to Overview and includes personal Inbox, shared tasks, documents, releases, people and channels. Administrators can create, rename, archive and restore channels. Inbox keeps unread state separate from unresolved work and links directly to the relevant thread, work or private native approval.

Work provides private sessions connected through native ChatGPT/Codex and Claude profiles, with a prompt composer, provider approvals, interruption, nested trajectories, raw events and earlier trace pages. The existing engineering/build controls remain reachable from Work. Settings includes native connections alongside the earlier layout and execution settings. The 480px resizable panel remains available.

### Recorded client and Work evidence

The [source gate](../artifacts/client-work-source-verification.json) passes 764 tests with seven environment-dependent skips and strict checks/builds across 16 packages. The [final browser runs](../artifacts/client-work-browser-verification.json) pass 26 scenarios without failures, flakes or skips against isolated data and deterministic providers. Desktop/mobile review confirms the navigation, attention controls and trace layout. [Installation verification](../artifacts/client-work-installation-verification.json) records all six services running, four apps sharing the new image, 367 matched installed source files and preserved historical data/configuration/allowance. Real subscription sign-in and execution are separate from these fixture results.

## Wider panel and Settings follow-up

The right panel now starts at 480px, supports pointer and keyboard resizing, and remembers a preferred width from 360–720px in this browser. It preserves at least 400px for the main surface when split, stacks on narrower desktop layouts, and uses the full width for mobile Work and People dialogs. Settings presets update open panels immediately; cross-tab changes are picked up after reopening.

Work details lead with the title, status, assignee, exact deliverable version, qualifying condition coverage, and one state-specific next action. Recovery remains prominent. Objective, accepted inputs, allowance details, and exact artifact identifiers are secondary disclosures.

Settings is available in the sidebar and top bar. Layout preferences are editable by the current user. Agents & execution exposes the existing administrator-only engagement policy with exact revision checks, stable save retries, retained drafts and confirmed-save/failed-refresh separation. Installation connections and People & access show actual configuration and membership; model credentials, invitations, role changes and access-token administration remain operator-managed or unavailable in this app. UI testing does not change installed policies.

### Recorded panel and Settings evidence

The [follow-up browser record](../artifacts/ux-panel-settings-browser-verification.json) verifies 31 unique scenarios across a 26-pass/one-failure initial run and seven passing follow-ups. The corrected failure was visible keyboard focus after Settings → People → close. Policy-save cases use fully intercepted browser-local projections and receipts, while checking that the actual installed allowance remains unchanged. The [source gate](../artifacts/ux-panel-settings-source-verification.json) passes 692 tests (including 96 web tests), with seven environment-dependent skips and checks/builds across 15 packages. No configured execution scenario is included.

The follow-up image is `sha256:89cf9e72b1c40341d5141a7ed6cf7cb69303afb5bd9dd1009068957a864f81e9`. Its [installed source comparison](../artifacts/ux-panel-settings-installed-source-verification.json) matches all 317 source/configuration files. Before/after inspection preserves the canonical document, accepted artifact, ten configuration hashes, engineering/delivery jobs, active releases and exact budget projection. The [visual review](../artifacts/ux-panel-settings-visual-review.json) inspects six current desktop/mobile source-preview captures without a blocking finding. All [nine final installed interaction scenarios](../artifacts/ux-panel-settings-installed-browser.json) pass, including the desktop-to-mobile Settings focus correction. The original checkpoint records below remain historical evidence.

## Original UX checkpoint

Navigation is compact and searchable, context opens when requested, and selected work, threads, document links, and review filters survive appropriate navigation. Conversation drafts remain in actor-scoped memory. Document and work collections have useful discovery controls and truthful state labels. Work leads with deliverable review, selected conditions, independent evidence, and the customer decision. Code and Releases provide counted section navigation, readable outcomes, explicit blocked-state guidance, and exact receipts in context.

Unconfirmed commands retain their original key and payload. Confirmed saves distinguish failed refresh from failed persistence. Document typing after a save starts is retained. Message edits keep their original revision. Work notes survive pane closure, while a human confirmation must be made again. Actual session expiry clears private state; a delayed response from an old session cannot erase the new actor's draft. A document's linked work title opens the work panel while preserving the document and editor.

## Required completion evidence

| Area | Required evidence | Current evidence |
| --- | --- | --- |
| Navigation and wayfinding | Keyboard search, mobile navigation, focus restoration, deep links, browser back/reload, clear scope | Workspace and session browser scenarios pass; native mobile panels and nested dialogs contain focus; selected mobile tabs remain visible after reload. |
| Conversation | Latest-message entry, uninterrupted reading, day separation, drafts, threads, mentions, send/error/retry behavior | Browser checks cover resize/follow behavior, touch and keyboard mentions, exact send/edit recovery, thread links, and private draft boundaries. |
| Documents | Search/filter/sort, readable editor, saved state, history, suggestions, discussion, draft retention, acceptance semantics | Save races, live durable receipts, proposal synchronization, discussion, accepted history, navigation guards, and the complete source-to-acceptance journey pass. |
| Work and review | Accurate grouping/filtering, clear creation and requirement selection, readable evidence, decision consequences | Six distinct groups, full review-queue navigation, exact evidence recovery, fresh confirmations, ineligible decision guidance, linked-document navigation, and independent acceptance pass. |
| Code and releases | Coherent installed capabilities, immutable relationships, understandable blocked states and authorized actions | Source checks and desktop/mobile read-only review pass. Two configured execution/authority-dialog regression stories await authorization. |
| Overview and people | Correct activity after long histories, accurate counts, identity and authority presentation | Installed activity reads the current tail while forward replay retains its cursor; counts open the full matching queue; People/sign-in keyboard and render review pass. |
| Design system | Consistent typography, spacing, colors, controls, feedback; actual tokens documented | [DESIGN.md](../DESIGN.md) and `.impeccable/design.json` record the actual system; independent rendered correction reviews found no remaining blocking issue in their reviewed surfaces. |
| Accessibility and resilience | Keyboard main journeys, focus, contrast, 200% zoom, reduced motion, touch, 390px layout, loading/empty/error/long content | Six-view desktop/mobile/reflow checks, actual Chromium 200% zoom, eight text-contrast samples, preserved drafts, stale data/access failures, and long installed collections have scoped evidence. This is not a complete accessibility certification. |
| Full journey | Browser→API→durable data→rendered collaboration and review; existing gates preserved | 76 browser/service scenarios have passing latest results across the full run and focused corrections. The final isolated journey reaches independent evidence and customer acceptance. Configured delivery/engineering remain pending. |
| Final critique | Independent current desktop/mobile review with findings resolved | Two correction reviews, identity/native-zoom review, and the final document-work-link review completed without remaining blocking findings in the inspected scope. |

## Verification and installation

- [Source checks](../artifacts/ux-source-verification.json): 680 package tests plus three setup checks passed, with seven environment-dependent skips; strict checks/builds across 15 packages and 87 web tests. Later shared-dialog and document-link changes passed the web strict/build gate and their meaningful browser journeys. The existing lazy document-editor bundle warning remains.
- [Browser evidence](../artifacts/ux-browser-verification.json):76 scenarios verified across the full installed run and focused corrections; two opt-in scenarios skipped. The full run itself passed 72 and failed 4. Follow-ups fixed test navigation/locator assumptions and a development-only import; the linked-work affordance was added during the complete review journey. This is not represented as one clean 78-case run.
- [Native zoom](../artifacts/ux-native-zoom-review.json): Chromium's native 200% setting changes a configured 1440×900 content viewport to 720×450 CSS pixels with devicePixelRatio2 and visualViewport.scale1. Six main views retain a visible selected tab and reachable primary control without page overflow. Search focus and Escape pass.
- [Identity review](../artifacts/ux-signin-people-review.json): Sign-in, desktop/mobile/zoom People, and mobile Code/Releases reload visibility pass. Desktop People remains modeless; mobile/zoom People traps focus and restores visible focus on close. The isolated browser was closed and zoom restored.
- [Contrast](../artifacts/ux-rendered-contrast.json): eight rendered text samples meet 4.5:1. Responsive tests also emulate reduced motion. These sampled checks are separate from a complete product audit.
- [Activity](../artifacts/ux-installed-activity-verification.json): the point observation reads events 622–821 with watermark 821 while the original forward page retains 1–200. Exact tail/visibility behavior has a focused PostgreSQL API regression; dispatcher/SSE cursor behavior is unchanged.

### Original installed image and preservation

Final image: `sha256:ee96b8acc7c1c2b3ecafc1f4900d5ef04ff071d5c3d0ae6a6fedc81932029f75`. All four app containers share it; all six services run. The [final source comparison](../artifacts/ux-final-installed-source-verification.json) matches all 305 files in the [manifest](../artifacts/ux-final-source-manifest.json). That manifest covers runtime/build/test source and configuration; documentation and verification records are excluded.

The [final installed state](../artifacts/ux-final-installation-state.json) preserves the canonical document, accepted artifact, all 10 recorded configuration hashes, engineering/delivery operations, active release identities, and allowance. 600 seconds and two attempts remain; active reservations and unknown-money holds are zero. No provider was invoked, and no allowance policy was changed or reset. The last image update contains the document-work link and the corrected test steps; its broad regression evidence is supplemented by the complete acceptance journey, independent desktop/mobile review, and final installed UI smoke check.

### Hosted CI follow-up

Post-push verification of `2333791` found a [hosted CI timeout](https://github.com/smithdak/coform/actions/runs/34500697726) in the existing Git snapshot/receipt integration test. Package-local Vitest uses a five-second default; this case had previously approached that bound and passed the isolated local reproduction in 2.8 seconds. A test-only follow-up gives this one case 15 seconds, preserving all assertions and runtime deadlines. The delivery package then passed 38 tests with two configured Docker skips, plus strict typechecking. The installed image and its recorded manifest predate this test-harness change; application runtime files are unchanged.

## Remaining authorization

[Automatic approval review](../artifacts/ux-execution-gate-approval.json) rejected the execution-enabled full suite because it could consume both remaining attempts and mutate shared delivery records. The rejected command did not execute. The standard suite ran with both opt-ins unset.

The concrete remaining action is the configured `delivery.spec.ts` plus the existing successful business-acceptance browser binding in `engineering.spec.ts`. Expected additional allowance is 270 seconds and two attempts, leaving 330 seconds and no attempts. It requires no provider call, new binding, policy increase, or reset. Missing or uncertain existing stages must be inspected before proceeding. Additional user authorization is required for these two scenarios; the UX goal is not marked complete.

## Method and baseline

Impeccable 4.3.1 guidance came from the [official repository](https://github.com/pbakaus/impeccable/tree/67d018fe052853c104a96d441ce175dd5ec4c39d/.agents/skills/impeccable), pinned to commit `67d018fe052853c104a96d441ce175dd5ec4c39d`. Its Operate mode, craft floor, hierarchy, clarity, and responsive guidance informed the work. Markdown guidance was downloaded to `/tmp/coform-impeccable`; the executable context loader and automated detector did not run. Product context is recorded directly in [PRODUCT.md](../PRODUCT.md).

The installed baseline on 10 September 2026 showed 240px of desktop top chrome, an always-open context rail, a 68-document library without discovery controls, and oversized mobile introductions. The resulting system uses warm neutral surfaces, charcoal task text, one restrained green accent, compact navigation, and requested context. Corrected document rows measured 92px desktop and about 121px mobile; the mobile editor reading area began near 379px rather than 590px in that review fixture.

Local screenshots and raw traces are ignored because captures may contain private workspace content. [Intermediate browser history](../artifacts/ux-verification-history.json) retains actual failure and pass counts. Earlier failed runs are diagnostic evidence, not counted as passes. No historical record is rewritten as current certification.
