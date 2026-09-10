# UX/UI workstream

Status: the UX checkpoint is implemented, reviewed, and installed. The goal remains active pending authorization for two configured execution regression scenarios. Other architecture workstreams remain deferred. This work establishes the evidence below; it does not claim formal parity with T3 Code, Claude, or ChatGPT or complete accessibility compliance.

## Current result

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

Final image: `sha256:ee96b8acc7c1c2b3ecafc1f4900d5ef04ff071d5c3d0ae6a6fedc81932029f75`. All four app containers share it; all six services run. The [final source comparison](../artifacts/ux-final-installed-source-verification.json) matches all 305 files in the [manifest](../artifacts/ux-final-source-manifest.json). That manifest covers runtime/build/test source and configuration; documentation and verification records are excluded.

The [final installed state](../artifacts/ux-final-installation-state.json) preserves the canonical document, accepted artifact, all 10 recorded configuration hashes, engineering/delivery operations, active release identities, and allowance. 600 seconds and two attempts remain; active reservations and unknown-money holds are zero. No provider was invoked, and no allowance policy was changed or reset. The last image update contains the document-work link and the corrected test steps; its broad regression evidence is supplemented by the complete acceptance journey, independent desktop/mobile review, and final installed UI smoke check.

Post-push verification of `2333791` found a [hosted CI timeout](https://github.com/smithdak/coform/actions/runs/34500697726) in the existing Git snapshot/receipt integration test. Package-local Vitest uses a five-second default; this case had previously approached that bound and passed the isolated local reproduction in 2.8 seconds. A test-only follow-up gives this one case 15 seconds, preserving all assertions and runtime deadlines. The delivery package then passed 38 tests with two configured Docker skips, plus strict typechecking. The installed image and its recorded manifest predate this test-harness change; application runtime files are unchanged.

## Remaining authorization

[Automatic approval review](../artifacts/ux-execution-gate-approval.json) rejected the execution-enabled full suite because it could consume both remaining attempts and mutate shared delivery records. The rejected command did not execute. The standard suite ran with both opt-ins unset.

The concrete remaining action is the configured `delivery.spec.ts` plus the existing successful business-acceptance browser binding in `engineering.spec.ts`. Expected additional allowance is 270 seconds and two attempts, leaving 330 seconds and no attempts. It requires no provider call, new binding, policy increase, or reset. Missing or uncertain existing stages must be inspected before proceeding. Additional user authorization is required for these two scenarios; the UX goal is not marked complete.

## Method and baseline

Impeccable 4.3.1 guidance came from the [official repository](https://github.com/pbakaus/impeccable/tree/67d018fe052853c104a96d441ce175dd5ec4c39d/.agents/skills/impeccable), pinned to commit `67d018fe052853c104a96d441ce175dd5ec4c39d`. Its Operate mode, craft floor, hierarchy, clarity, and responsive guidance informed the work. Markdown guidance was downloaded to `/tmp/coform-impeccable`; the executable context loader and automated detector did not run. Product context is recorded directly in [PRODUCT.md](../PRODUCT.md).

The installed baseline on 10 September 2026 showed 240px of desktop top chrome, an always-open context rail, a 68-document library without discovery controls, and oversized mobile introductions. The resulting system uses warm neutral surfaces, charcoal task text, one restrained green accent, compact navigation, and requested context. Corrected document rows measured 92px desktop and about 121px mobile; the mobile editor reading area began near 379px rather than 590px in that review fixture.

Local screenshots and raw traces are ignored because captures may contain private workspace content. [Intermediate browser history](../artifacts/ux-verification-history.json) retains actual failure and pass counts. Earlier failed runs are diagnostic evidence, not counted as passes. No historical record is rewritten as current certification.
