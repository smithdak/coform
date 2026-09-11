# UX cohesion completion audit

[Documentation](README.md) · [UX history](README.md#ux-and-verification-records) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Authoritative checkpoint](#authoritative-checkpoint)
- [Requirements and observed behavior](#requirements-and-observed-behavior)
- [Remaining work and authorization boundary](#remaining-work-and-authorization-boundary)

</details>

> [!NOTE]
> **Historical checkpoint.** Results and authorization notes apply to the source and installation recorded here. See [current status](implementation-status.md) for later changes.

**Superseded UI checkpoint:** the user's later feedback reopened navigation, task panels, modals, and sharing. [Unified workspace refinement](ux-unified-workspace.md) records that implemented, installed, and verified refinement. The following audit remains evidence for its earlier image; its assertion of no remaining material UI work does not apply to the new request or current source.

This reconciliation records the verified Inbox/title and panel-distinction installations on 10 September 2026 and the remaining requirements of the wider client/Team/Work goal. It supersedes the installation-pending conclusion in the temporary `/tmp/coform-final-requirement-audit.md`. It does not supersede the source boundaries or failures recorded in earlier artifacts.

The Inbox/title request and the subsequent request to make the right panel easier to distinguish are installed and verified. Successful live Codex and Claude turns and the previously gated configured execution stories remain pending.

## Authoritative checkpoint

The current [panel verification index](../artifacts/ux-panel-distinction-verification.json) records image `sha256:bd5361bd8799dcb83e950e95c82d30c610b259d746c8cba828361a86126e0d0b`. Its [373-file source manifest](../artifacts/ux-panel-distinction-source-manifest.json) has fingerprint `97598dcbcd9a25c248bc8a94aa3fb1f416136614fdf603dbd14c292592100eb5`; independent reconciliation finds no current source mismatch and identifies only `apps/web/src/resizable-panel.css` changed since the Inbox checkpoint. All 11 indexed evidence hashes and six screenshot hashes also match. [Image comparison](../artifacts/ux-panel-distinction-image-source.json) matches 372 files, with `.env.example` excluded by the existing Docker rule, and all [27 served static assets](../artifacts/ux-panel-distinction-served-assets.json) match.

The earlier [Inbox verification index](../artifacts/ux-inbox-refinement-verification.json) remains historical evidence for image `sha256:0a2e13abc111af3340bf65aac7d6fd59408c1ec019e1699647c76078708bbeda` and fingerprint `60193201012dff0ef7809878057ac5b702be2ca10d8b9e121491276006d67cc6`. Its 373 source hashes, 15 indexed evidence hashes and 18 screenshot hashes were independently reconciled without a mismatch before the panel edit. The [refinement record](ux-cohesion-refinement.md) contains implementation details and reproducible isolated-fixture commands.

| Evidence | Result | Interpretation |
| --- | --- | --- |
| [Installed panel checks](../artifacts/ux-panel-distinction-installed.json) and build (local file: `artifacts/ux-panel-distinction-build.log`) | Strict frontend build and 6 Work/People panels at desktop, stacked and mobile sizes pass; sampled muted-text contrast is at least 5.66:1 | Current image: distinct panel surface/header/divider, no overflow, retained Inbox selection/filter/Close focus, and keyboard/pointer resizing. No domain/provider writes or errors; temporary authentication closed. |
| Inbox web tests (local file: `artifacts/ux-inbox-refinement-final-web-tests.log`) and build (local file: `artifacts/ux-inbox-refinement-final-web-build.log`) | 117 tests pass; strict frontend build passes | Earlier Inbox/title and document-opening checkpoint; subsequent source change is panel CSS only. |
| [Inbox focused browser run](../artifacts/ux-inbox-refinement-final-browser.json) | 5 pass | Earlier checkpoint: desktop/mobile Inbox continuity, untouched-document navigation, manual-save concurrency and actual collaboration recovery. |
| [Affected regression](../artifacts/ux-inbox-refinement-regression-browser.json) | Initially 22 pass, 1 fail; the failed case passes after correction in the final focused run | All 23 have a passing latest result across reports. This is not one clean complete final-suite invocation. |
| [Installed smoke](../artifacts/ux-cohesion-installed-browser.json) and [installed Inbox/title checks](../artifacts/ux-inbox-heading-installed-final.json) | 15 smoke checks plus 15 heading checks and 3 task-panel journeys: 33 checks | Earlier Inbox image's read-only coverage; these checks are not interchangeable with package or Playwright test counts. |
| [Loaded Engineering inspection](../artifacts/ux-cohesion-installed-engineering-read.json) | 4 desktop/mobile read journeys, 10 captures | Earlier Inbox image: closes its loading-body limitation. No execution occurred. |
| Earlier [cohesion evidence](ux-cohesion-refinement.md#current-evidence) | 99 distinct passing browser scenarios, 2 opt-in skips, across the initial run and corrections | Historical to the earlier cohesion source. Retains initial failures and is not a fresh full-suite pass for the Inbox changes. |
| Earlier [native correction gate](ux-cohesion-refinement.md#installed-native-corrections-and-inbox-follow-up) | 781 source checks pass, 7 environment-dependent skips; native suite has 51 passes | Earlier wider source checkpoint, including 114 web tests. The later 117 web tests are a separate final gate. Deterministic providers do not prove live subscription success. |

These counts must not be added into a single purported full-product test total.

## Requirements and observed behavior

The scope comes from [PRODUCT.md](../PRODUCT.md), the shared-workspace intent in [architecture §4](../Coform-Architecture.md#4-shared-workspace-experience), the [UX workstream](ux-ui-workstream.md) and the latest explicit UI requests. Broader architecture features do not become prerequisites for this refinement merely because they appear in the target architecture.

<details>
<summary><strong>Remove redundant page-title stacks</strong></summary>

**Verified behavior and pointers**

Installed desktop/mobile checks find one primary page heading on Inbox, Overview, Tasks, Documents, Conversation, Releases and Engineering. [App](../apps/web/src/App.tsx) owns the shell heading; distinct object names and authored document headings remain.

**Remaining boundary**

The original Engineering title captures showed loading content; the subsequent loaded inspection closes that read-only body gap.

</details>

<details>
<summary><strong>Open task text beside Inbox and preserve triage context</strong></summary>

**Verified behavior and pointers**

[Inbox panel scenarios](../e2e/inbox-task-panel.spec.ts) and three installed desktop/mobile/native-200%-zoom journeys verify exact objective text immediately below the task title, selected row, retained `view=inbox`, preserved filter and Close focus restoration. The desktop uses the right panel; mobile uses the existing full-width modal panel. Personal read state is unchanged.

**Remaining boundary**

Continuity is reconfirmed on the current panel image at desktop, stacked and mobile sizes. Native zoom remains evidence for the earlier Inbox image.

</details>

<details>
<summary><strong>Distinguish the contextual panel from the main surface</strong></summary>

**Verified behavior and pointers**

Current installed checks verify a sage panel surface, darker header and visible divider on six Work/People panels, with sampled text contrast at least 5.66:1 and working resizing. Selected desktop, stacked and mobile captures received visual inspection without a blocking finding.

**Remaining boundary**

No existing authorized document has an originating discussion, so that conditional panel variant was unavailable for installed capture; no domain data was created to manufacture coverage.

</details>

<details>
<summary><strong>Move coherently among client, Team, Work and channels</strong></summary>

**Verified behavior and pointers**

Native links, browser history, mobile navigation, scoped search, accumulated channel discovery and recovery are covered by [navigation tests](../e2e/client-work-navigation.spec.ts), [workspace UX tests](../e2e/workspace-ux.spec.ts) and the installed smoke. Team task terminology and private Work session terminology agree.

**Remaining boundary**

Historical full mutation journeys remain bound to their fixture/source; installed smoke reads existing data.

</details>

<details>
<summary><strong>Discuss, draft, create tasks and review evidence safely</strong></summary>

**Verified behavior and pointers**

The [journey matrix](ux-cohesion-refinement.md#journey-and-intent-coverage) maps discussion, proposals, exact sources and independent human decisions to existing suites. Final [save UX tests](../e2e/document-save-ux.spec.ts) exercise actual collaboration. The [editor tests](../apps/web/src/document-editor.test.ts) prove opening a list does not author an automatic paragraph; explicit edits still change its frontier. [Review recovery](../e2e/work-review-recovery.spec.ts) retains candidate/evidence/decision separation.

**Remaining boundary**

No real customer outcome or general autonomous engineering capability is inferred from synthetic fixtures.

</details>

<details>
<summary><strong>Use private native coding sessions with truthful recovery</strong></summary>

**Verified behavior and pointers**

[Harness tests](../e2e/harness-work.spec.ts) cover creation, prompt/approval recovery, trajectories and interruption with injected providers. Installed reads verify real connection status and that “Only you” belongs to Sessions; shared Delivery retains its own context. Native startup and sign-in lifecycle defects have source regressions.

**Remaining boundary**

Codex reports ready; Claude requires account-holder sign-in. A successful live turn for each provider is still missing.

</details>

<details>
<summary><strong>Inspect engineering/build and release evidence</strong></summary>

**Verified behavior and pointers**

Fully loaded desktop/mobile inspection reads 27 recorded builds, three protected checks, immutable digests and four engineering jobs; it opens an existing confirmed candidate receipt and restores focus to history. The installed smoke and title checks cover other current navigation.

**Remaining boundary**

Reading retained records does not execute a build, integrate, stage, issue a preview ticket or make an acceptance decision. The configured stories remain gated.

</details>

<details>
<summary><strong>Work with keyboard, small screens, long content and asynchronous state</strong></summary>

**Verified behavior and pointers**

[Accessibility scenarios](../e2e/accessibility-ux.spec.ts) cover eight views across desktop/mobile/reflow, key 44px mobile controls, 16px inputs and sampled contrast. The earlier installed Inbox checkpoint includes actual Chromium 200% zoom; current panel checks add three layout sizes, contrast samples and resize/focus confirmation. Recovery suites cover empty results, unconfirmed commands and interruptions.

**Remaining boundary**

Earlier Inbox and Work native-zoom captures retain their source scope. This is selected accessibility evidence, not formal WCAG certification or measured benchmark parity.

</details>

<details>
<summary><strong>Install without losing existing work or authority</strong></summary>

**Verified behavior and pointers**

The current [panel installation comparison](../artifacts/ux-panel-distinction-installation-verification.json) preserves the recorded canonical brief, accepted artifact, ten configuration hashes, jobs, active releases and exact allowance. Only API was recreated; five other services and the native bridge process remained unchanged. [Authentication continuity](../artifacts/ux-panel-distinction-session-continuity.json) passes, served assets match, and temporary sessions were closed.

**Remaining boundary**

Before/after observations are separate reads, not one transactional snapshot. The comparison proves preservation of the recorded objects and configuration scope.

</details>

## Remaining work and authorization boundary

The [current gate plan](../artifacts/ux-cohesion-remaining-gates.json) was refreshed at 20:19:56 UTC. Its read-only readiness checks find Codex ready, Claude requiring sign-in, no active native session, no active reservation, no ready task and no active document/engineering/delivery job. Allowance remains revision 166 with 480 seconds and one attempt available. These are observed values, to be reread immediately before any authorized change.

1. The account holder must connect Claude through Settings → Agents & execution. Existing Codex readiness does not require another sign-in or credential import.
2. After the recorded execution approval gate is resolved, run the prepared bounded real turn for each provider: at most 30 seconds each, reply-only verification, no approved tool/file operation, and retained provider response, session/trajectory identity and stopped receipt.
3. Complete the previously gated [delivery](../e2e/delivery.spec.ts) and [engineering](../e2e/engineering.spec.ts) stories. The [exact existing engineering stages](../artifacts/ux-cohesion-engineering-existing-stages.json) can be reused without new runtime/attempt charge, but the story still issues a staging-access ticket. Delivery is estimated at 270 seconds and two attempts. Neither test's execution opt-in has been enabled during this refinement.

### Recorded execution proposal

The concrete proposal is at most 330 runtime seconds and four attempts in total. Raising only `generationLimit` from 30 to 33 would add the three missing attempts; runtime/money limits and consumed usage would remain unchanged. It is a proposal, not an applied policy or permission. The [previous automatic approval rejection](../artifacts/ux-execution-gate-approval.json) concerned consuming allowance and mutating shared persistent delivery records; passing fixtures or read-only inspections does not remove that gate.

The loaded Engineering evidence gap and the panel distinction request are closed within their recorded scope. Source reconciliation is complete for the current panel installation. This audit finds no material UI defect requiring another implementation loop before the account/execution gates. The full architecture, formal product-benchmark parity and full accessibility certification remain outside what this evidence proves.
