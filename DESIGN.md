---
name: Coform
description: A readable shared workspace for people, agents, and reviewed work.
colors:
  green: "#2c624e"
  green-hover: "#224e3e"
  green-light: "#e9f0eb"
  on-accent: "#ffffff"
  ink: "#242729"
  muted: "#63676a"
  subtle: "#73777a"
  paper: "#faf9f6"
  surface: "#ffffff"
  surface-subtle: "#f3f2ee"
  surface-selected: "#e8e9e3"
  sidebar: "#f1f0eb"
  line: "#dedfd9"
  line-strong: "#b9bdb7"
typography:
  title:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "1.375rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.025em"
  body:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
  reading:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.75
  label:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1.4
  metadata:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  control: "8px"
  card: "12px"
  dialog: "14px"
spacing:
  tight: "4px"
  related: "8px"
  compact: "12px"
  group: "16px"
  section: "24px"
components:
  button-primary:
    backgroundColor: "{colors.green}"
    textColor: "{colors.on-accent}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "8px 13px"
  button-primary-hover:
    backgroundColor: "{colors.green-hover}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "8px 13px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "10px 12px"
  work-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "16px"
  document-row:
    textColor: "{colors.ink}"
    padding: "14px 12px"
  navigation-item:
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    padding: "8px 11px"
---

# Design System: Coform

[Documentation](docs/README.md) · [Current status](docs/implementation-status.md) · [Product brief](PRODUCT.md)

<details>
<summary><strong>On this page</strong></summary>

- [Overview](#overview)
- [Colors](#colors)
- [Typography](#typography)
- [Layout](#layout)
- [Elevation & Depth](#elevation--depth)
- [Shapes](#shapes)
- [Components](#components)
- [Do's and Don'ts](#dos-and-donts)
- [One workspace and My work](#one-workspace-and-my-work)
- [Team Overview and focused Releases](#team-overview-and-focused-releases)
- [Journey continuity refinement](#journey-continuity-refinement)
- [One page heading and Inbox task continuity](#one-page-heading-and-inbox-task-continuity)
- [Right panel separation](#right-panel-separation)

</details>

## Overview

**Creative North Star: "A calm, readable work environment"**

Coform is a working application. Warm neutral surfaces, charcoal text, and a restrained green action accent give conversations, documents, and decisions room to be read. Familiar controls and compact navigation support repeated use. The system uses the local operating system's sans serif font; it makes no remote font requests.

These rules cover workspace navigation, sessions, Overview, Releases, task actions, and reading surfaces. [PRODUCT.md](PRODUCT.md) owns product behavior; [implementation status](docs/implementation-status.md) identifies current verification. The [UX workstream](docs/ux-ui-workstream.md) retains the wider requirements and historical evidence. Earlier checks do not certify later source, complete accessibility, or benchmark parity.

**Key Characteristics:**

- Readable task text with quieter, still legible metadata.
- Compact persistent navigation and context opened when requested.
- Dense collections, generous reading space, and explicit review consequences.
- Semantic states shown with words and supporting icons or color.

## Colors

The primary palette is green plus warm neutrals. The frontmatter records the reused CSS primitives from [styles.css](apps/web/src/styles.css); semantic warning, failure, and informational treatments remain separate component rules.

| Role | Token | Use |
| :--- | :--- | :--- |
| Accent | `#2c624e` | Primary actions and meaningful active states |
| Main text | `#242729` | Titles and readable content |
| Supporting text | `#63676a` | Secondary descriptions and metadata |
| Page | `#faf9f6` | Warm paper background |
| Surface | `#ffffff` | Editing and raised reading surfaces |
| Sidebar | `#f1f0eb` | Persistent navigation |
| Divider | `#dedfd9` | Separation between related surfaces |

The green family belongs to primary actions, selected navigation, links, and live or accepted state indicators. It is not the default color for paragraphs or inactive surfaces. Charcoal carries titles and content; muted text carries secondary descriptions and metadata. Paper is the main working background, white is an editable or raised surface, and the sidebar and subtle surface provide restrained separation.

Dividers use the line color; stronger boundaries identify inputs and controls. Border contrast alone is not evidence of keyboard accessibility. The common focus treatment is an explicit green outline, and state labels retain their text.

Computed contrast must be checked in the rendered state, including nested avatar overrides, placeholders, selected rows, and enabled actions. The correction batch restores green live and selection dots after the first screenshots exposed nearly invisible neutral indicators. The presence of tokens does not prove every legacy component has been normalized.

## Typography

One system sans serif family serves navigation, forms, headings, and prose. Monospace is reserved for exact identifiers, code, and digests; it is not a display style.

| Text role | Default size | Line height |
| :--- | :--- | :--- |
| Title | `1.375rem` | `1.3` |
| Body | `0.9375rem` | `1.5` |
| Reading | `1rem` | `1.75` |
| Label | `0.875rem` | `1.4` |
| Metadata | `0.75rem` | `1.4` |

These defaults match the token definitions above; the surface-specific rules below describe their application.

The fixed source scale is 12, 13, 14, 15, 16, 18, 20, 22, and 24px at the default 16px root size. Metadata starts at 12px; general controls use 14px; conversation and task text use 15px; document prose uses 16px. Titles are usually 18–24px. The document's own heading hierarchy and the sign-in introduction have larger, explicitly scoped values.

Conversation prose uses a 1.65 line height and document prose 1.75. Document paragraphs are constrained to 75ch; compact rows and structured data use the available width. Dense layout should come from ordering and spacing, rather than shrinking important text. The mobile composer and modal text inputs use 16px text.

## Layout

The desktop shell uses a 240px sidebar, a 48px top bar, a minimum 72px engagement header, and 44px tabs. The first desktop review showed 164px of top chrome, compared with 240px in the installed baseline. Work, people, and discussion context appears on demand.

### The Readable Context Rule

The right panel defaults to 480px, with a preferred width between 360px and 720px. Its actual split width is clamped to leave at least 400px for the main workspace. If the available desktop workspace cannot fit both minimum widths, the panel stacks below the main surface. At 760px and below, Work and People use a full-width dialog; document discussion remains stacked with its document. Temporary size constraints preserve the preferred width.

### The Adjustable Context Rule

In split layout, the panel's left divider supports pointer dragging and keyboard resizing. Left Arrow widens it, Right Arrow narrows it, Shift increases the step from 16px to 48px, and Home and End select the currently available bounds. Double-click restores 480px. Settings offers the same width preference and a layout reset. The preference is saved in this browser, with an in-memory fallback when storage is unavailable; it stores no work content or authority and is not an account-wide setting.

At 760px and below, navigation becomes a drawer. The correction batch omits the engagement description and uses a minimum 56px engagement header. The sign-in form comes first on mobile. A separate short-desktop rule reduces sign-in spacing at heights of 680px and below.

### Tasks, documents, and conversation rhythm

Work has Board and List layouts. The Board preserves six truthful status groups in horizontally scrollable columns at least 240px wide; it does not squeeze every group into one viewport. Mobile initially selects List and keeps a subsequent explicit layout choice. Document discovery uses compact rows with title, preview, attribution, accepted/draft revision, and date; metadata folds below the title on mobile. Long titles may increase row height.

Conversation rows have a 16px gap without additional per-message vertical padding. Day separators add 8px margins within that rhythm. The document editor keeps its title and metadata compact; on mobile the selection helper shares the formatting row and the two suggestion actions share the next row. The reading area retains its own padding and line measure.

## Elevation & Depth

Most working surfaces use a border or a neutral background difference. Cards do not translate upward on hover. Overlays use elevation to describe their position above the workspace, not to decorate ordinary content.

The popover shadow is `0 8px 28px #24272916, 0 2px 6px #24272908`; dialogs use `0 20px 70px #24272926`. Dialog backdrops are solid translucent charcoal without decorative blur. Focus uses an outline rather than a shadow glow.

State transitions are brief: the current button and row treatments use 150ms; the navigation drawer retains 180ms. Reduced-motion styles make transitions and animations effectively immediate and restore automatic scrolling. No page-load choreography is part of this system.

## Shapes

Controls use modest rounded corners, cards use the card radius, and dialogs use the dialog radius recorded above. Compact document rows are separated by straight dividers rather than individual rounded containers. Small status badges use a compact rounded shape with a word and, where available, an icon.

The logo remains the existing geometric mark and wordmark. Lucide provides the interface icon vocabulary. No illustrative raster or external font asset was added for this UX pass.

## Components

Buttons use a consistent primary, secondary, text, and icon vocabulary. Primary actions have white text on green; secondary actions have charcoal text on white with a border. Disabled controls remain visibly disabled. A disabled action should explain its specific unmet condition nearby; a tooltip alone is insufficient on touch screens. Work, build, and release review controls explain unmet conditions at the point of action; exact authority remains enforced by the API.

Search uses the same input vocabulary in the sidebar command dialog and within collections. The command dialog exposes keyboard navigation, current engagement scope, and results from authorized data. Native selects remain native. Menus that must escape scrolling ancestors use a fixed portal; the conversation mention menu is one implemented example.

Review surfaces keep business condition definitions, evidence, and the resulting human decision distinct. Technical identity remains available through exact-source and receipt disclosures. A compact summary must not hide the specific version a person is confirming. Shared editing retains its durable-save and authorization indicators through layout changes.

### The Next Step Rule

Work details lead with the title, actual status, assignee, and one state-specific action. The action opens the relevant conditions, deliverable, evidence, or decision form directly. Exact eligibility, source identity, and fresh human confirmation still apply. An unresolved command takes priority and retains its exact recovery. Objective and observed progress follow; Inbox expands the objective immediately. Review content stays together, while Context & activity and Task settings use collapsed disclosures. Session progress is shown separately from review evidence and business acceptance.

Known blockers use the shared `ResolutionGuide`: a pale green surface, a short reason, and concrete actions or supplied choices. Show the next missing requirement before a long form. Preserve focus during prerequisite refresh; after a completed review, move to the next action only while the submitting control still owns focus. Distinguish current user action, another person's review, and operator recovery. Do not infer precise causes or permission from a generic blocked status.

### The Readable Modal Rule

Common dialogs use a white surface, a clear sticky header, readable spacing, and a consistent action footer. Opening focuses the first form field or reading title; closing restores the opener without stealing focus from a newly opened dialog. Deliverable previews verify the exact artifact identity and display prose, known condition definitions, recorded file changes, or build file inventories. A manifest states that file contents are not included. Unknown structured formats explain their limits, with exact original source available by disclosure and download. JSON is not the default reading experience.

### The Settings Scope Rule

Settings is reachable from the sidebar and top bar, with Layout, Agents & execution, and People & access sections. People & agents also opens directly beside Settings in workspace administration. Layout provides browser-local width and navigation preferences, including 480px, 560px, and 640px width presets and reset. Agents & execution shows the engagement's recorded allowance; an authorized human administrator can edit the existing provider, runtime, attempt, and concurrency limits through an explicit revision-bound save.

Limits preserve recorded usage and reservations, and increasing them can allow already-ready work to start. Uncertain saves retain the exact request for an explicit retry; a confirmed save with a failed refresh retries the read. Installation connections report configuration only, not successful connectivity. Project and runner registration remain operator-managed; My work exposes subscription sign-in and supported per-session model, reasoning, and approval choices.

People & access shows the current account and authorized membership counts and opens the existing people panel; invitations, role changes, and access-token management remain unavailable in the app.

### Historical verification coverage

Earlier visual, keyboard, save/recovery, and accessibility checks are recorded in the [UX workstream](docs/ux-ui-workstream.md) and [cohesion refinement](docs/ux-cohesion-refinement.md). Their counts remain bound to those checkpoints; they do not certify later source, whole-product accessibility, or live provider execution. Use [implementation status](docs/implementation-status.md) for the current checkpoint.

## Do's and Don'ts

- Do use charcoal for the content people came to read, with muted text reserved for supporting information.
- Do preserve explicit agent attribution, exact versions, and the difference between editing, execution, and approval.
- Do reduce repeated introductions and expanded technical detail before reducing text size.
- Do keep important review text readable at the point of confirmation.
- Do verify the rendered result with real accumulated data, keyboard navigation, and small screens.
- Don't introduce remote fonts, invented metrics, pretend execution controls, or decorative activity indicators.
- Don't treat a source token, screenshot, or passing isolated test as proof that the full UX workstream is complete.
- Don't hide a changed source or authorization failure behind a stale successful view.
- Don't use automatic retries or layout changes to silently renew a person's review of a different version.

## One workspace and My work

A narrow far-left client rail establishes the current client. One adjacent sidebar reads in this order: workspace pages, My work, Channels, and administration. My work and Channels are peer sections with their own disclosure controls; private sessions are not nested inside the shared channel list. Each preview is limited to three rows and keeps its current destination; pending responses receive priority within the session preview.

The My work heading opens its landing and retains the full Needs you count even when collapsed. All sessions opens complete history, while Show all channels expands the shared list inline. People & agents sits beside Settings, and channel management stays next to the channel heading. Real links retain current-page state and modified-click behavior.

### Mobile navigation and focus

Desktop initially exposes the bounded previews. In the mobile drawer, inactive collections initially collapse and the active collection opens; explicit expansion takes precedence over those defaults. The shared navigation content scrolls above the administration area. Shorter navigation comes from grouping and disclosure, preserving readable text and 44px mobile targets. Selected items remain in previews, and disclosure state and keyboard focus must survive ordinary data refreshes.

### Session discovery and setup

Opening My work without a session shows a landing page, never an automatically selected conversation. Prompt-first setup is followed by Needs you, up to six recent sessions, and an archived-session disclosure. All sessions changes the recent area into complete unarchived history, searchable by title, provider, or status. It initially shows eight matching rows, with Show more to reach every older session.

A compact Needs you count filters the history to sessions needing a response, avoiding repeated session titles; archives stay reachable. Activating All sessions focuses and scrolls its heading once after loading; searching and background refreshes must not steal focus. The sidebar count represents sessions with pending responses, including a reported pending approval before a matching status update; a session link can carry the exact pending approval.

Refresh failures expose recovery and do not present stale counts as current attention. Session setup places project, coding agent, branch, model, reasoning, and approval controls beside the opening prompt. Optional naming and task sharing sit in Session options. Create session prepares the workspace and transfers the opening prompt into the retained composer draft for a separate Send prompt action.

### Conversation and approvals

An opened session uses one conversation column with its title once in the content. The composer retains unsent drafts across session changes and keeps the maximum run time beside Send prompt. Project and isolated-workspace context use a disclosure below the composer. Changing the coding agent or source branch starts a new session. The provider trajectory opens only when requested, shares the adjustable panel preference, and stacks when the conversation cannot retain 400px.

Raw records remain behind deliberate disclosure. Agent Markdown uses readable paragraphs, lists, code blocks, and tables. A visible approval banner points to the exact request; Inbox also exposes pending requests without equating read state with approval. Account sign-in lives under Agents & execution and My work's agent connections.

### Sharing session updates

A session may link to an authorized task during creation or through Session details. Linking shares turn progress automatically; sharing final responses is an explicit option, initially off. Changes apply to future turns and preserve prior updates on their original task. Teammates read authorized Session updates in task details; final responses open in a reading modal. A completed agent turn is not a completed task or an acceptance decision.

## Team Overview and focused Releases

Overview leads with compact task-queue links, then prioritized open tasks and recent team activity. Blocked, failed, and review work appear before ordinary ready or running tasks; completed and cancelled work remain accessible through the full task list. Task rows open their existing context rather than adding another overview workflow. Execution allowance, reported charges, and installation readiness sit inside Execution & installation. Configuration status remains distinct from a successful execution or measured business impact.

### Release collections and decisions

Releases uses three counted collections: Current staging, Candidates, and History. Current staging includes active targets and pending or uncertain operations. Candidates show verified build records with explicit readiness or the missing next step. History retains all staging and reconciliation operations. Each collection keeps its own search and progressive list limit; candidates additionally filter by readiness. A selected record replaces its list with a focused result, and Back restores the list context and opening row when it remains available.

Release results lead with the next action or recorded consequence. Business conditions, exact build verification, promotion receipts, and release identity remain available through deliberate disclosures. Staging authorization stays a separate human confirmation of the exact build and target. Creating a temporary staging access link and reconciling an uncertain operation remain explicit actions; navigating or searching the release lists does not perform them. Development integration and customer acceptance keep their separate decisions.

### Native provider controls

Native account status, available models, and supported reasoning levels come from the provider clients. Approval permissions expose only the bridge-supported policies, with an explanation of the selected policy. Unsupported choices remain unavailable; a failed catalog read explains recovery instead of inventing choices. Controls are checked again before execution, and they do not change the engagement allowance or remove human approval boundaries. Branch selection uses registered project branches and their exact commits; a moved branch requires a fresh review before session creation. Private session identity is tied to the current human and full engagement scope.

### Engineering and build flows

Engineering & builds opens a compact overview, with task-first rows, search, and eight initial history records followed by Show more. Build & verification and Engineering fixture identify the two kinds of work. A request form opens deliberately and keeps its inputs when the person returns to history. An existing task deep link opens its recorded engineering result; without a record, it opens the relevant setup. Selecting a result moves focus into that result, and Back restores history context.

Results lead with the actual task, recorded status, and next useful decision. A confirmed source candidate offers Review build setup; a blocked build explains its blocker; an uncertain operation requires reconciliation. Exact commits, execution context, accepted conditions, protected evidence, and receipts remain available through disclosures. Development integration has a separate operation history. Build readiness depends on matching records, and integration and release controls retain their current eligibility and explicit human confirmations. Technical detail stays progressive without concealing the version being authorized or implying customer acceptance.

## Journey continuity refinement

All sessions presents search and history without setup content. New session returns to the retained prompt and choices. Existing-session option reads show loading and retry states while preserving the conversation; unsupported-selection guidance requires a successful capability read.

A matching leading authored H1 supplies the document title; a stable named document region retains entry focus as content synchronizes. Rich-text reading modals omit a matching leading text-only heading from the reading projection while retaining the original source. Distinct headings and headings containing links or image references remain intact.

Shared work discovery and creation use **Tasks**, **New task**, **Create task**, and **Search tasks**. My work's landing page and sidebar children provide private session navigation. Search uses **Search this client**, and archived channel results identify their state. References to candidate preparation point to **Engineering & builds**, matching the actual navigation.

Channel management uses a 720px maximum desktop width and a searchable active/archived list. Returning from edit or archive/restore restores the relevant channel control; editing an archived channel keeps the Archived view. Membership selection shows its actual 200-member limit and adds search for longer lists. Mobile navigation, channel actions, Inbox refresh and key session controls use 44px targets; mobile session inputs use 16px text.

Inbox read changes announce the confirmed result and keep keyboard triage on the next relevant control. Announcements resolve their title from the current authorized Inbox projection. Connection detours return to the retained New session draft. Approval answers remain in actor/session-scoped memory until confirmed, and deliberate interruptions use a neutral recorded state with a clear continuation action.

All sessions retains its search, expanded results, archive disclosure, and originating row through session navigation. Loading earlier messages preserves the visible message and its position, including after a failed read. When session status cannot refresh, rows identify their state as **Last known** and offer Retry. Stale attention counts do not appear current.

Document versions open directly beneath their trigger, focus the disclosure heading, and return focus when closed. Explicit message editing focuses the text; completing an edit restores its trigger only while that interaction still owns focus. Panel and modal keyboard loops include controls in visible disclosures and exclude hidden, inert, and disabled descendants. A plan decision clicked during a background read shows **Checking revision…**, retains the exact confirmation, and stops if its current sources changed.

Build, candidate, and release links retain the exact selected record in the URL. Reload and browser history preserve that identity and the selected release collection. Missing records show an unavailable state with a route back to the collection. The [journey polish record](docs/ux-journey-polish.md) owns this pass’s evidence and limits.

The [earlier refinement record](docs/ux-cohesion-refinement.md) preserves that pass’s source, browser and screenshot evidence. Those checks remain historical; they do not certify later refinements or live-provider behavior.

## One page heading and Inbox task continuity

The workspace section bar owns each page's visible title. Surface headers carry useful descriptions, filters, counts or actions without repeating that title. Navigation labels and distinct task, document, session and section names remain available. An embedded delivery view retains its contextual heading because it has no standalone workspace heading.

Inbox puts its filters and refresh control in one toolbar. Opening a task keeps the Inbox route and list mounted, marks the selected row, and opens the resizable right panel. The task objective is expanded after the next-action area, preserving authored line breaks. Closing the panel restores the opening control; task changes within an open panel do not send focus back to the prior row. Small screens use the full-width panel with contained keyboard focus. Read state remains a separate explicit action.

Mobile Tasks search, assignee and status controls use 16px text and at least 44px targets, as do their adjacent task actions.

## Right panel separation

Context panels use a white reading surface, a warm neutral header (`#f2f1ed`), and a single clear boundary (`#b9beb6`). The divider becomes a top edge when the workspace stacks. The resize grip (`#79867a`) remains visible against both adjacent surfaces. Supporting text stays legible while the selected task's next action carries the strongest emphasis. This treatment applies to task details, People, and document discussion through the shared panel shell. It replaces the earlier sage treatment after the user's follow-up feedback; the earlier panel evidence remains historical.
