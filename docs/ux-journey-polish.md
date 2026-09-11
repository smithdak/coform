# Journey continuity polish

[Documentation](README.md) · [Current status](implementation-status.md) · [Product brief](../PRODUCT.md)

This pass follows the Overview, Releases, and sidebar refinement. Its purpose is to keep people oriented as they move between private sessions, shared documents, task reviews, builds, and releases. It preserves the warm neutral design, one workspace navigation, and the separation between a review and an execution decision.

## Intent and changes

| Person’s intent | Observed problem | Resulting behavior |
| :--- | :--- | :--- |
| Find an older private session and return to the search | Opening a result discarded search, expanded history, and return focus | All sessions retains search, result count, archive disclosure, and the originating row through the visible return control and browser Back |
| Read earlier session messages | Prepending history moved the reader to the oldest loaded message | The visible message and its position remain stable; keyboard focus follows that message |
| Understand whether an agent needs a response | A failed sidebar refresh left cached row status looking current | Rows explicitly say **Last known**, with an explanation and Retry; stale attention counts are hidden |
| Read a document’s accepted versions | Versions opened far below the toolbar | The disclosure opens beneath its trigger, identifies its expanded state, and supports keyboard entry and return |
| Edit a message and continue reading | Opening and finishing an edit could leave focus on the page body | Explicit editing focuses the text; Cancel and confirmed Save return to the edit control when the person has stayed in that interaction |
| Follow a build into release review, or return to its setup | Cross-page links lost the selected record or opened the collection instead | Exact build, candidate, and release identities survive links, reload, and browser history; unavailable identities have an explicit recovery |
| Use a panel or modal with a keyboard | Hidden controls inside closed disclosures could be chosen as the focus-loop endpoint | Keyboard wrapping follows visible controls, including nested disclosures, and excludes disabled, hidden, and inert controls |
| Record a reviewed dependency plan | A background read could disable the decision button during a click without feedback | The explicit action shows **Checking revision…**, waits for the exact authorized revision, and sends the captured decision only if its current sources still match |
| Read a document or deliverable | The app title repeated an identical authored heading | Documents use the matching authored H1; HTML and Markdown reading previews show one matching title while preserving the exact original |
| Browse all private sessions | Session setup loaded above history and displaced the search | All sessions contains search and history; New session returns to the retained setup draft |
| Continue an existing session | Loading agent options looked like a removed model or missing connection | Loading and read failures have their own states; retry preserves the conversation and prompt, with Send disabled until options are available |

Session discovery state uses the existing actor and engagement scoped recovery store and clears with the private session cache on sign-out. It does not share private session titles or prompts with the team. Reading versions does not create, accept, or submit a document revision. Delivery links select records; they do not authorize builds, integration, or staging.

## Review method

Three parallel reviews covered personal work, collaboration, and delivery. Each captured the incumbent desktop and mobile behavior before making a bounded correction. Impeccable’s Operate, critique, audit, craft-floor, and polish guidance informed the review. Its context launcher and automated detector were unavailable in this environment; the reviewers read the existing product and design context directly. No automated Impeccable score, detector pass, or benchmark parity is claimed.

The baseline records retain measurements and screenshot paths:

- [Personal work](../artifacts/ux-journey-polish-personal.json)
- [Documents and editing](../artifacts/ux-journey-polish-collaboration-baseline.json)
- [Task details and readable modals](../artifacts/ux-journey-polish-collaboration-review-surfaces.json)
- [Build and release handoffs](../artifacts/ux-journey-polish-delivery-baseline.json)

The broader browser run also checks authorization changes, delayed responses, exact retry commands, shared editing, keyboard navigation, touch targets, and small-screen layout. Older tests that still expected the removed session picker or undisclosed task controls are corrected to follow the current UI while retaining their original behavioral assertions. Initial failures and confirmation runs remain separate evidence.

## Verification and installation

The [final verification index](../artifacts/ux-final-polish-verification.json) identifies the exact source, image, checks, captures, and limits. The [requirement audit](../artifacts/ux-goal-requirements-audit.json) maps the full frontend request to its evidence; the [preceding checkpoint](../artifacts/ux-journey-polish-verification.json) retains the broader journey runs.

| Check | Recorded result |
| :--- | :--- |
| Web tests | 164 pass across 27 files |
| Strict source checks and production builds | Pass |
| Browser outcomes across successive runs | 138 scenarios have passing results; two configured execution profiles remain skipped |
| Final affected browser confirmation | 11 pass, including desktop/mobile title, recovery, catalog, and modal checks |
| Independent manual review | 16 final desktop/mobile images viewed; no material visual defect |
| Installed read-only confirmation | Four affected flows pass, with 12 captures and no page errors or unexpected writes |
| Image and serving identity | 415 packaged source files match the manifest; all 30 served files match the installed image |

The browser count reconciles successive runs, not one clean full suite on final source. The last correction pass began with nine passes and five failures. It exposed an initial draft-editor snapshot bug and session tests whose fixtures were too small to show the compact navigation's history link. The corrected cases and rich-text modal checks all passed without relaxing a timeout or product guard. The [reconciliation](../artifacts/ux-final-polish-browser-reconciliation.json) retains these results and the earlier broad runs. One earlier plan-confirmation POST timed out for an unproven reason; its bounded instrumented confirmation passed. That limit remains in the preceding checkpoint.

Only the API/frontend service was replaced. The [installation comparison](../artifacts/ux-final-polish-installation-verification.json) preserves the canonical document and accepted artifact, ten configuration hashes, jobs, releases, volumes, and five unrelated services. Sign-in and all four native sessions survived unchanged; the native bridge retained its process and configuration. No installed provider or work command was performed. Temporary authentication, browsers, and the isolated fixture were cleaned up.

The installed image is `sha256:4f1ce66242f122fa8c4bd6b6023de5ed404d66fc727d2b21349448b2f35120e3`, with source fingerprint `7652d500292e2182490248b4c0af623988ea8594b84abb2ab1bc7dfb0d39c3b5`. It was built offline from the preceding verified image, with updated frontend source and tests. The Vite chunk-size warning remains.

## Verification limits

The frontend assessment covers the supported journeys in the requirement audit. It is professional design judgment against the supplied product and design criteria, not a comparative market-leadership claim. Rich-text modal variants and unavailable-catalog states were checked using explicit isolated projections; exact build handoffs retain their earlier synthetic coverage because the installed dataset does not expose every candidate state.

Configured engineering and delivery execution profiles were not rerun. Recorded allowance remains revision 169: 180 runtime seconds, zero attempts, and zero active reservations. This pass changed neither limits nor usage. Complete live-provider conformance and the architecture's release gates remain separate work, recorded in [implementation status](implementation-status.md).

A read-only inspection found an existing completed live Codex turn with a nonempty final response and a stopped receipt. The [sanitized evidence](../artifacts/ux-journey-polish-existing-native-evidence.json) records hashes and event classifications without the private prompt or response. It is existing execution evidence, not a new invocation during this polish pass, and it does not establish live Claude, approvals, file effects, task sharing, or the protected delivery path.
