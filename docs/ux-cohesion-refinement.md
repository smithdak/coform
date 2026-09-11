# UX cohesion refinement

[Documentation](README.md) · [UX history](README.md#ux-and-verification-records) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Journey and intent coverage](#journey-and-intent-coverage)
- [Findings and corrections](#findings-and-corrections)
- [Current evidence](#current-evidence)
- [Reproducible isolated fixture](#reproducible-isolated-fixture)
- [Method and outstanding scope](#method-and-outstanding-scope)
- [Installed native corrections and Inbox follow-up](#installed-native-corrections-and-inbox-follow-up)
- [Right panel distinction](#right-panel-distinction)

</details>

> [!NOTE]
> **Historical checkpoint.** Results and authorization notes apply to the source and installation recorded here. See [current status](implementation-status.md) for later changes.

The latest user follow-up is tracked in [Unified workspace refinement](ux-unified-workspace.md). It supersedes the Team/Work navigation, session rail, sage panel, and indirect attention flow described in this historical record. Earlier reports retain their original source and installation scope.

This pass reviews the implemented application as a sequence of user intentions: find the right client, understand attention, discuss and draft, create shared tasks, review evidence, and work privately with a coding agent. It preserves the existing warm neutral design and distinguishes Team tasks from private Work sessions. The objective remains broader than the changes or checks completed in this pass; this record does not claim complete accessibility compliance or parity with the named product benchmarks.

The earlier [UX workstream](ux-ui-workstream.md) and [client/Work verification](client-work-verification.md) remain historical evidence. Their 76 and 26 browser scenarios are not fresh passes for the source changed here. Current counts and final source fingerprints belong to the new artifacts named below.

## Journey and intent coverage

| User intention | Required behavior and decisions | Current verification scope |
| --- | --- | --- |
| Enter the workspace and resume safely | Authenticate, select the authorized client, preserve matching routes, and clear private state when the actual session ends | `workspace-session-ux.spec.ts`, `workspace.spec.ts`; the full fixture includes Alex, Jordan and the separate Cedar user Morgan |
| Move between Team and private Work | Understand the active client and area; use native links, browser history, reload, mobile navigation and visible focus | `client-work-navigation.spec.ts`, `workspace-ux.spec.ts`; modified-click coverage added for Work links |
| Find a shared task or document | Search the authorized scope, navigate results with the keyboard, recover from no results, and retain the selected document | `workspace-ux.spec.ts`; visible task/search terminology is aligned with Team navigation |
| Understand personal attention | Distinguish unread from actionable, open exact destinations, and recover uncertain read-state changes without guessing whether they saved | `client-work-navigation.spec.ts`; Inbox keeps ordinary items available when native attention cannot be checked |
| Create and manage channels | Choose exact membership, recover a lost save, rename, archive with retained history, restore and find an accumulated channel list | `client-work-navigation.spec.ts`; channel search and recovery explanations are part of this pass |
| Discuss and continue reading | Send once, reply, mention, edit with the original revision, keep drafts, preserve reading position and jump to the latest message | `workspace-ux.spec.ts`, `message-edit-ux.spec.ts`, `workspace.spec.ts`; the enriched fixture supplies a genuinely scrollable conversation |
| Find, edit and accept a document | Filter/sort the library, receive durable save confirmation, retain later typing, inspect immutable accepted versions and understand acceptance scope | `document-save-ux.spec.ts`, `workspace.spec.ts`; the enriched brief has actual canonical state and a real accepted artifact |
| Discuss a draft or request a suggestion | Keep the linked thread beside the document, select exact saved text, attribute proposals and make a separate human application decision | Existing document discussion/proposal/suggestion suites use their own isolated API and realtime services; full current rerun is distinct from earlier results |
| Create a shared task and its review contract | Preserve its exact source, choose ownership and accepted conditions, recover creation, and group truthful statuses | `creation-recovery.spec.ts`, `workspace.spec.ts`, dependency and execution-context suites; task labels now agree with Team navigation |
| Review a deliverable and make a customer decision | Keep candidate identity, qualifying independent evidence and the human decision separate; retain notes and require fresh confirmation | `work-review-recovery.spec.ts` and existing review suites; the enriched fixture creates real human-submitted candidates for the Overview review queue |
| Start a private coding session | Understand privacy and connection prerequisites, create a session without starting a turn, search sessions and recover missing access | `harness-work.spec.ts`, `accessibility-ux.spec.ts`; mobile entry, empty states, readable inputs and focus are included |
| Continue or stop a coding turn | Preserve prompt and exact-command recovery, inspect trajectories, answer exact approvals, deny effects and interrupt with truthful resulting status | `harness-work.spec.ts` uses deterministic injected providers and actual API authority/stop callbacks; this is not live Codex or Claude account evidence |
| Adjust layout or account connections | Resize without losing the task, restore settings focus, distinguish browser-local preferences from installed configuration and real provider sign-in | Panel/settings and harness suites; no installed allowance or provider-account setting is changed by these fixture checks |
| Inspect engineering and releases | Understand source/candidate/build relationships, blocked reasons, evidence and separate integration, staging and customer decisions | Standard read-only and isolated tests run; configured installed execution/authority stories retain their separate authorization requirements |
| Use all surfaces on a small screen or keyboard | Reach controls, retain focus and content, read sufficiently sized inputs, handle loading/empty/error states and avoid page overflow | Accessibility coverage now includes eight main views at 1440×1000, 390×844 and 720×500, plus mobile navigation and Work creation; 720px reflow is not a fresh native browser-zoom proof |

## Findings and corrections

The independent source and rendered review found a specific set of cohesion gaps:

- Shared navigation said **Tasks**, while its board, creation form and search said **Work**. Visible task entry points, headings and search now use task terminology, reserving the Work area for private coding sessions. API/domain names and exact review records remain unchanged.
- The Work sidebar intercepted modified link clicks while the neighboring Team links supported native browser behavior. The Work links now preserve opening another tab.
- Mobile Work initially offered only a 32px plus icon above a mostly empty list, with a 14px search field. This pass adds a labeled entry action, useful private-session guidance, 16px mobile inputs and larger controls.
- Inbox and session command recovery needed clearer saved-versus-unconfirmed explanations. Recovery copy now identifies the result and the next available action without turning a retry into a different command.
- Channel management lacked discovery controls as the list accumulated. Search and empty-result recovery keep management usable with longer lists, while exact channel revisions and memberships remain enforced.
- Rendered mobile Team/Work links measured 34px, ordinary navigation links 38px and the Inbox refresh control 32px. The mobile targets were raised to 44px. The first expanded browser run then exposed a legacy channel-selector rule that still rendered channel anchors at 37px; the more specific mobile correction is included in the final source.
- The topbar's blanket Private badge also appeared above shared Team and delivery content. Privacy now appears as **Only you** inside the private Sessions list. The collapsed mobile attention shortcut retains its descriptive accessible name when its visible text is hidden.
- Session setup now returns from account connections with its exact draft and focus. A creation request whose outcome is uncertain returns focus to its heading while its fields remain locked; retry preserves the same request. Unsent approval answers survive navigation in actor/session-scoped memory. A deliberate interruption appears once as a neutral recorded result, with a continuation action.
- Inbox keyboard triage continues to the next visible item after removal from a filtered list. Its confirmation resolves the subject from the current authorized projection, so a subsequent access reduction removes the subject from both the visible list and the screen-reader announcement.

The first expanded accessibility run passed all eight views at each of the three viewports and all eight existing contrast samples. Its three failures comprised the actual channel-target cascade issue and two new test locators that incorrectly expected a paragraph's text to exclude its nested Clear search button. The locators were corrected to inspect the actual result region and its separate recovery control. These failures remain in the initial artifact; final results must be recorded separately.

## Current evidence

| Evidence | Result and boundary |
| --- | --- |
| `artifacts/ux-cohesion-accessibility-browser.json` and `.log` | Initial expanded run: 4 passed, 3 failed. Includes all eight views at desktop/mobile/reflow, mobile controls, Work form journeys and sampled text contrast. Final corrections are not counted as passing in this initial record. |
| `artifacts/ux-cohesion-final-source-check.log` | Final `pnpm check` exited 0: strict checks and builds across 16 packages; 761 package tests plus 3 script checks passed, with 7 environment-dependent skips. Unchanged packages reused Turbo's content-addressed cache; web tests and build ran for the changed source. |
| `artifacts/ux-cohesion-full-browser.json` | Complete standard isolated run: 88 passed, 9 failed, 2 explicitly skipped, 0 flaky. The failures are retained, with their corrections and focused evidence below. |
| `artifacts/ux-cohesion-document-helper-final.json` and `ux-cohesion-disclosure-browser.json` | 6 document cases and 2 disclosure cases passed. The helpers now wait for the selected document's editing controls and open the existing folded allowance/accepted-input sections. Application document behavior and immutable-revision assertions were not weakened. |
| `artifacts/ux-cohesion-final-browser.json` | Affected-suite run: 28 passed, 2 failed, 0 skipped/flaky. Includes all 7 accessibility cases, session-draft and exact-retry recovery, current-authority Inbox announcements, channel discovery, and conversation reading continuity. The conversation check now waits for loaded messages and actual overflow before resizing. |
| `artifacts/ux-cohesion-inbox-order-browser.json` and `ux-cohesion-signin-final.json` | Both remaining focused cases passed. Reused fixture data exposed test assumptions: Inbox must focus the actual neighboring read item, and an already completed fixture sign-in presents Sign in again. The corrected checks assert the exact neighboring ID and a fresh successful sign-in receipt. No application correction was needed for these two failures. |
| `artifacts/ux-cohesion-attention-final.json` | Final mobile attention name, keyboard refresh and 44px navigation/Inbox targets: 1 passed. Covers the last App label change. |
| `artifacts/ux-cohesion-rendered-contrast.json` | Eight computed text samples refreshed in the affected-suite run; all meet 4.5:1. This samples conversation, metadata, avatars, placeholder, selected channel, primary action and connection text. |
| `artifacts/ux-cohesion-verification.json` | Source/test/build fingerprints and an explicit latest-result index: **99 distinct scenarios passing, 2 installed execution scenarios skipped** across the complete run and focused corrections. This is a combined evidence record, not a claim that a single final full-suite invocation passed. |
| Final desktop/mobile critique | Eight primary views captured at 1440×1000, 390×844 and 720×500 in `artifacts/screenshots/ux-full-*`. Independent review and the final Sessions/delivery captures confirm readable layout and correctly scoped privacy. Screenshots are local ignored evidence; the manifest records selected inspected captures. |

All reported commands reached terminal results. Earlier failures remain separately inspectable. The first 21-case regression run used the minimal fixture and lacked a canonical accepted document, review candidates and sufficient conversation history; its 17 passes and 4 failures remain in `ux-cohesion-regression.json`. The enriched fixture resolves those data prerequisites through real service/API actions. A selected passing suite cannot establish the full journey matrix by itself.

The original isolated-pass cleanup closed temporary API/realtime ports 3201, 3203 and 3204, removed its fixture access file and closed its verification browsers. That pass did not change installed services. The later installation and Inbox follow-up are recorded below.

## Reproducible isolated fixture

The optional full-journey profile in [scripts/client-work-fixture.ts](../scripts/client-work-fixture.ts) uses fresh PGlite data, the real API, a real isolated realtime service and the existing injected-provider native bridge. It reads no environment file, installed database, native CLI, provider account or operator configuration. It uses temporary session directories and launches no execution worker.

The standard frontend build is verified separately. The temporary frontend build changes only the supported realtime URL to the separate fixture service; it does not inject or replace browser WebSocket behavior. Use an unused API/realtime port pair and keep both commands consistent:

```bash
rtk proxy env VITE_REALTIME_URL=ws://127.0.0.1:3204/collaboration pnpm --filter @coform/web exec vite build --outDir /tmp/coform-polish-web
rtk proxy env COFORM_FIXTURE_PORT=3203 COFORM_FIXTURE_REALTIME_PORT=3204 COFORM_FIXTURE_WEB_DIST=/tmp/coform-polish-web COFORM_FIXTURE_ACCESS_FILE=/tmp/coform-polish-full-access.json node --import tsx scripts/client-work-fixture.ts
```

### Fixture lifetime and credentials

The second command stays running. Record its process/session handle and send SIGINT or SIGTERM to that exact process when finished. Its cleanup stops the injected bridge and realtime service while the API and database are still available, closes the API/database, removes its own matching access file and deletes its temporary session directory. Never reuse or terminate the installed services on ports 3001/3002 for these checks.

The access file is created with mode 0600 and contains fresh fixture-only Alex/Jordan/Morgan tokens. Read it privately in the browser harness; do not print the tokens or copy them into documentation. `fixture: true`, the recorded origin and the explicit test opt-in prevent native harness scenarios from silently falling back to installed data.

### Data prepared by the fixture

When the realtime option is set, fixture preparation:

1. Creates temporary human sessions through the real sign-in endpoint.
2. Initializes `document-brief` through the canonical-state service protocol and accepts its exact durable revision through the human document-acceptance API.
3. Posts 36 alternating human conversation messages through the ordinary message API to support reading-continuity checks.
4. Accepts an explicit condition from the accepted brief, creates two human tasks, selects that condition and submits two actual candidate artifacts. The API moves them into the review queue; no status, accepted-artifact or execution-receipt row is fabricated.
5. Revokes the seed sessions. Browser tests authenticate using their own new sessions.

Without `COFORM_FIXTURE_REALTIME_PORT`, the original minimal client/Work fixture remains available. Full document and accumulated-history journeys require the enriched profile.

### Run the browser suite

Run browser tests with the explicit fixture URL/access file and keep new reports separate from historical artifacts:

```bash
rtk proxy env COFORM_TEST_URL=http://127.0.0.1:3203 COFORM_TEST_ACCESS_FILE=/tmp/coform-polish-full-access.json COFORM_TEST_CLIENT_WORK=1 PLAYWRIGHT_JSON_OUTPUT_FILE=artifacts/ux-cohesion-browser-final.json pnpm exec playwright test --output=/tmp/coform-polish-browser-final --reporter=list,json
```

Set `COFORM_CHROMIUM_PATH` only when the local browser installation requires it. Leave `COFORM_TEST_DELIVERY` and `COFORM_TEST_ENGINEERING` unset for the standard isolated run. Self-contained document/service suites create and close their own fixtures.

## Method and outstanding scope

Impeccable 4.3.1 Operate, critique and audit guidance informed the independent review. The original `/tmp/coform-impeccable` checkout contains markdown guidance but no context launcher. The inspected alternate launcher had no available local engine; a real `detect --json apps/web/src` invocation with downloads disabled exited 127. Therefore this pass has no automated Impeccable detector counts or injected overlay. Browser measurements, screenshots, accessible structure, current source and behavior checks provide the technical evidence. Assessment A completed independently before Assessment B findings entered synthesis.

The independent technical browser used a separate `coform-audit` session and only the explicit isolated fixture; its confirmed close completed after inspection. Baseline captures are under `/tmp/coform-audit-browser`; they include Inbox and Work at desktop/mobile, mobile navigation and the session entry state. Temporary browser captures are not a publication artifact. No overlay server was started. Questions are skipped because the user already requested implementation and iteration across the full goal.

The corrected source has subsequently been installed, with preservation and browser checks described below. Codex currently reports connected; Claude requires the account holder to sign in. A previously attempted native turn failed before receiving a provider session identity. Successful real provider turns and the previously gated installed engineering/release stories remain separate from deterministic fixture success. The original wider goal remains active.

## Installed native corrections and Inbox follow-up

A later installed inspection found two native defects. Completed sign-ins could be changed to cancelled by their old expiry timer; terminal login results now remain terminal, while expiry and cancellation remove stale instructions. The installed Codex 0.153.4 schema requires `workspace-write` for thread start/resume, and the bridge had sent `workspaceWrite`; the exact start/resume payload and provider-process lifecycle now have regression coverage.

The native test report has **51 passes**. The subsequent complete source check has **781 passes and 7 environment-dependent skips**, including 114 web tests, and builds/checks all 16 packages. These deterministic checks do not establish a successful real provider turn.

### Inbox and page-title correction

The user then requested removal of duplicate titles throughout the product and task details beside Inbox. The workspace section bar now supplies the single page heading; repeated titles were removed from Inbox, Overview, Tasks, Documents, Conversation, Releases and standalone Engineering. Inbox keeps its filters and refresh together, omits repeated assignment copy, and opens task details without changing to Tasks.

Its selected item is indicated, its objective text is immediately visible, and the mounted list preserves triage context. Existing accessible names, read-state commands, authority checks and review actions remain intact. Mobile task controls also received the measured 16px text/44px target correction.

The original **99 distinct passing scenarios** record above remains historical to that source. The Inbox follow-up uses its own fixture and reports; it does not replace earlier failures with a fabricated single full-suite pass. The full native-zoom record predates the title changes and proves those earlier installed Inbox/Work checks only.

### Document hydration and browser regression

The first Inbox-specific browser run passed both new desktop/mobile cases. The affected navigation/authority/accessibility regression passed 22 of 23 cases; the document-search case exposed a false unsaved warning immediately after opening an untouched accepted document. Its unchanged focused rerun passed, but that did not resolve the defect. Investigation identified the editor's default trailing-node behavior adding a paragraph to a shared document ending in a list. The initial failure and pre-fix focused result remain separately recorded.

The correction disables only StarterKit's automatic trailing node in shared and standalone document editors. Three tests using the actual Tiptap/Yjs configuration establish unchanged HTML, no local update and the exact canonical frontier when opening a list before or after synchronization; explicit authored edits still change content and frontier. The original two preservation checks failed before the correction and pass afterward. No dirty-state guard, save receipt, authorization or synchronization rule was relaxed. The final web gate passes **117 tests**, with a successful strict frontend build. Reports: `ux-inbox-document-hydration-before.json`, `ux-inbox-document-hydration-after.json`, `ux-inbox-refinement-final-web-tests.log`, and `ux-inbox-refinement-final-web-build.log`.

The final focused browser run passes **5/5**: desktop and mobile Inbox continuity (including task switching and exact focus/scroll restoration), untouched-document search/navigation, manual saves retaining concurrent typing, and real collaboration save/refresh recovery. Together with the earlier affected run, the 23-scenario regression has a passing latest result for every case; the initial failure remains visible in its own report. The fixture on ports 3211/3212 was stopped and its private access file removed.

### Installed Inbox image and preservation

The Inbox checkpoint API/frontend image was `sha256:0a2e13abc111af3340bf65aac7d6fd59408c1ec019e1699647c76078708bbeda` (`coform:ux-inbox-20260910-confirmed`), subsequently replaced by the panel refinement below. Its source manifest fingerprints **373 files** as `60193201012dff0ef7809878057ac5b702be2ca10d8b9e121491276006d67cc6`; **372 image files match**, with the existing Docker exclusion for `.env.example`. All **27 served static assets** match that image. The update recreated only the API container. The other five containers and the native bridge process remained unchanged during this final Inbox update. The earlier native fix involved one separately verified bridge restart with the same unit, configuration and provider connection states.

Before/after comparison preserves the recorded canonical brief and accepted artifact, ten configuration hashes, engineering/delivery jobs, active releases and exact allowance (revision 166; 480 seconds and one attempt available). Existing authentication survived the update; the temporary continuity session was revoked. The full prepared installed smoke passes **15 checks** with 16 captures, including the 16px/44px Tasks inputs and controls, navigation, search, channels, Inbox, Work and connections. It records identical budget/channel/private-session projections and no unexpected page, console or HTTP errors.

Installation evidence: `ux-cohesion-installation-source-manifest.json`, `ux-cohesion-image-source-verification.json`, `ux-cohesion-served-assets.json`, `ux-cohesion-installation-verification.json`, `ux-inbox-refinement-installation-verification.json`, `ux-cohesion-installed-session-continuity.json` and `ux-cohesion-installed-browser.json`. The stable ignored operator override is `data/ux-cohesion/compose.yaml`; rollback files retain the prior image and native source without changing the operator environment.

### Final installed confirmation

The installed title/Inbox confirmation passes **18 checks**: one primary heading on seven views at desktop/mobile plus Inbox at actual Chromium 200% zoom, and three task-detail journeys at desktop/mobile/zoom. Each detail journey verifies immediately visible exact objective text, retained Inbox route, selected row, Close focus restoration, retained Needs action filter and unchanged personal-read projection. There are 18 captures, no page/HTTP errors and no attempted domain writes. The browser restored native zoom, revoked its temporary session and closed. Final evidence and file/capture hashes are indexed in [ux-inbox-refinement-verification.json](../artifacts/ux-inbox-refinement-verification.json).

### Remaining execution scope

The broader remaining account/authority gate is concrete in [ux-cohesion-remaining-gates.json](../artifacts/ux-cohesion-remaining-gates.json): connect Claude as the account holder; proposed generation limit30→33 adds three attempts for at most four planned attempts/330 runtime seconds, keeping runtime/money limits and recorded usage unchanged. No provider turn, provider sign-in, allowance edit or configured execution story was performed during the installation and Inbox checks.

All 18 final title/Inbox captures received independent visual review with no blocking finding. The Engineering desktop/mobile captures show the loading-state body and establish title/chrome layout only; they do not certify fully loaded engineering results.

## Right panel distinction

After the Inbox/title installation, the user requested stronger visual separation between the right panel and the page. The shared panel stylesheet now uses a pale sage body, a darker header, a stronger single divider and a visible resize grip. Supporting text uses related darker colors. The divider becomes a top boundary when panels stack; task, People and document-discussion shells share the same styling. Panel dimensions, routing and commands are unchanged.

The strict frontend build passes. A browser-local stylesheet preview checked Task and People panels at 1440×1000, 960×1000 and 390×844. All six panels have the distinct surface and readable sampled supporting text (5.66:1), no page overflow, retained Inbox filter/selection/close focus, and working keyboard/pointer resizing. Existing authorized documents contain no originating discussion binding, so that panel was inspected in source rather than fabricated in installed data.

The panel image is `sha256:bd5361bd8799dcb83e950e95c82d30c610b259d746c8cba828361a86126e0d0b` (`coform:panel-distinction-20260910`). Its separate [source manifest](../artifacts/ux-panel-distinction-source-manifest.json) covers 373 files at fingerprint `97598dcbcd9a25c248bc8a94aa3fb1f416136614fdf603dbd14c292592100eb5`; 372 image files and all 27 served assets match. Only the API/frontend container changed. The native bridge and five other services, recorded data/configuration/jobs/releases/allowance and pre-existing sign-in were preserved. Earlier Inbox checkpoint artifacts remain intact.

The final [installed browser check](../artifacts/ux-panel-distinction-installed.json), without stylesheet injection, passes all six Task/People panel checks at the same three widths. Sampled supporting text reaches at least 5.66:1 contrast, with no overflow or browser errors. Inbox selection, filter and Close focus restoration pass at all widths; keyboard resizing, pointer resizing and width reset pass on desktop. Before/after state hashes match, no domain writes or provider commands occurred, and temporary sessions were closed.

Installed desktop Task, stacked People and mobile Task captures received visual review with no blocking finding. The [panel verification index](../artifacts/ux-panel-distinction-verification.json) binds the final source, 11 evidence files and six captures. Only the shared panel stylesheet differs from the preceding Inbox source checkpoint.
