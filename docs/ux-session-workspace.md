# Session workspace refinement

[Documentation](README.md) · [UX history](README.md#ux-and-verification-records) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Direction](#direction)
- [Verification plan](#verification-plan)
- [Implemented behavior](#implemented-behavior)
- [Verification evidence](#verification-evidence)
- [Installed result](#installed-result)

</details>

> [!NOTE]
> **Historical checkpoint.** Results and authorization notes apply to the source and installation recorded here. See [current status](implementation-status.md) for later changes.

The September 11 request moves People & agents beside Settings, shortens Engineering & builds, and makes My work a landing page with private session children in the shared sidebar. The root screenshot `Screenshot 2026-09-11 080618.png` is a reference for the composer and model picker structure. Its displayed model names are not a capability catalog.

## Direction

Use the existing warm neutral Coform design. Keep one client sidebar. Put People & agents in its bottom administration group above Settings. My work opens a landing page; selecting a child opens that exact session, retains its draft, and highlights the current child. Waiting approvals have a visible Needs you label and parent count, including while the session list is collapsed or the user is on another workspace page.

Keep provider, model, reasoning, approval and branch choices near session setup and the composer. Choices must come from real supported capabilities and reach the native invocation. Creating or opening a session does not itself run a turn. Source branch selection creates an isolated worktree; it does not switch the shared source checkout. Existing exact-command recovery, scope, allowance, stop receipts and sharing consent remain effective.

Engineering & builds separates its overview, request forms and selected results. Lead each result with its state and the next available action. Keep task and candidate identity readable; fold technical configuration and receipt history. Integration, staging and customer decisions remain separate explicit actions.

## Verification plan

- Verify private sidebar children, landing/deep-link/back navigation, retained drafts and attention from a real injected-provider approval at desktop and mobile sizes.
- Verify setup and composer controls against actual backend persistence and provider command construction, including incompatible choices and exact retry.
- Verify compact Engineering & builds navigation, eligible actions, unsubmitted forms, result details and responsive layout without running installed configured execution.
- Run affected source tests and strict builds, then one batched desktop/mobile visual review and a bounded correction confirmation when needed.
- Keep new reports and screenshots under `ux-session-workspace-` names. Do not overwrite prior checkpoint evidence.

The earlier live-provider/account and configured-execution approval gates remain separate. They do not block this authorized implementation or isolated fixture verification.

## Implemented behavior

My work now starts with an opening prompt and a setup strip for coding agent, project and reviewed branch. Optional naming and task sharing use a disclosure. Session creation retains the opening prompt without submitting it; Send prompt starts a turn. Provider, project and branch identify an immutable session workspace. A visible new-session link supports changing those choices, while model, reasoning and approval settings can change for the next turn.

### Provider and branch controls

The native catalogs use Codex app-server model discovery and Claude SDK model discovery. Unsupported choices fail before allowance admission. Branch creation rechecks the selected branch and commit before creating an isolated worktree. These controls preserve exact-request retry and existing privacy/sharing boundaries.

### Sidebar and engineering navigation

The shared sidebar lists private session children with the current selection and visible Needs you states. The parent attention count remains visible when children are collapsed. People & agents is in the administration group directly above Settings. Engineering & builds starts with searchable, bounded histories; request forms and selected results occupy their own views, and results lead with their next step.

## Verification evidence

The [full source gate](../artifacts/ux-session-workspace-source-check.json) passed 849 package tests and three setup checks, with seven environment-dependent skips, plus strict checks and builds across 16 packages. It precedes the bounded review correction; a final web gate covers that correction. Native protocol and isolated Git evidence is in [native controls](../artifacts/ux-session-workspace-native-controls.json). It does not establish live provider execution.

### Browser results and review corrections

The initial browser run passed 14 scenarios. Two navigation assertions expected HTTP200 for successful creation; the API correctly returned201. Correcting that test expectation produced two passing navigation confirmations, for 16 unique current passing scenarios across those runs. A separate two-case chat capture confirmation overlaps those scenarios. All initial reports remain available.

The [manual finish review](../artifacts/ux-session-workspace-finish-review.json) inspected twelve desktop/mobile captures and identified two issues: insufficient mobile transcript space and inherited landing-control form styles. The [bounded confirmation](../artifacts/ux-session-workspace-finish-confirmation.json) marks both findings resolved and recommends shipping. The [final web gate](../artifacts/ux-session-workspace-web-confirmation.json) passed 144 tests, strict checking and builds. Two chat and two landing/navigation confirmations pass; these overlap the 16 unique scenarios above. No automated Impeccable detector result is claimed because its engine is unavailable in this session.

Browser session journeys use an isolated real API, authentication, persistence and native bridge with deterministic injected providers. Engineering screenshots use explicitly synthetic GET-only projections to exercise the compact views. Neither invokes installed providers nor proves configured builds, integration or staging.

## Installed result

Image `sha256:c84f7099893b16c05491f34d4ae8c72fcf0be32134d18b719a431bbb0d3c7828` is running locally from source fingerprint `dbc57b869a04974429317e685ec5a968c4f65ecc096e2278e733f4995d962ed3` (397 files). The image matches 396 included source files; the existing Docker ignore excludes `.env.example`. All 28 served frontend assets match the image.

### Installed browser flows

The [installed browser check](../artifacts/ux-session-workspace-installed.json) passes all four My work / Engineering & builds flows across desktop and 390px mobile, with 14 captures, no page errors, no unexpected requests and no domain writes. It opens existing sessions and unsubmitted forms. The connected Codex catalog and repository branch choices are visible. An initial test locator matched a hidden engineering heading as well as the visible one; the corrected accessible-heading locator passes without an application change. Its initial report and captures are preserved.

### Preserved state and remaining scope

The [installation comparison](../artifacts/ux-session-workspace-installation-verification.json) preserves canonical revision 4, accepted artifact, ten configuration hashes, jobs, releases, and all five unrelated service identities. The idle native bridge restarted once to load its new controls, retaining configuration and provider state. The [session comparison](../artifacts/ux-session-workspace-native-sessions-after.json) confirms both existing native sessions, paged events, approvals, receipts and persisted bytes are unchanged. Authentication survives the API replacement.

Allowance remains revision 166: 480 seconds, one attempt, zero active reservations. Codex is ready; Claude still requires account sign-in. No live native turn, configured build, integration, staging or customer decision was executed during this refinement. Those earlier verification gates remain separate.

The owned fixture is stopped, both fixture ports are closed, and its private access file is removed. Installed browser and temporary authentication sessions are closed. The [verification index](../artifacts/ux-session-workspace-verification.json) binds current evidence and its limits. Previous checkpoint evidence remains historical.
