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
  dialog: "16px"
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

## Overview

**Creative North Star: "A calm, readable work environment"**

Coform is a working application. Warm neutral surfaces, charcoal text, and a restrained green action accent give conversations, documents, and decisions room to be read. Familiar controls and compact navigation support repeated use. The system uses the local operating system's sans serif font; it makes no remote font requests.

This is an extracted record of the current source, informed by the installed baseline and two rendered UX rounds on 10 September 2026. The corrected library rows measure 92px on desktop and about 121px on mobile; the mobile editor reading area begins at about 379px rather than 590px. Independent reviewers confirmed the conversation, search, document, Code, Releases, and Overview corrections; Work and native-zoom confirmation are recorded in the UX workstream. This document does not establish whole-product accessibility compliance, complete UX coverage, or parity with the user's benchmarks. [PRODUCT.md](PRODUCT.md) owns product truth; [the UX workstream](docs/ux-ui-workstream.md) owns the full completion requirements.

**Key Characteristics:**

- Readable task text with quieter, still legible metadata.
- Compact persistent navigation and context opened when requested.
- Dense collections, generous reading space, and explicit review consequences.
- Semantic states shown with words and supporting icons or color.

## Colors

The primary palette is green plus warm neutrals. The frontmatter records the reused CSS primitives from [styles.css](apps/web/src/styles.css); semantic warning, failure, and informational treatments remain separate component rules.

The green family belongs to primary actions, selected navigation, links, and live or accepted state indicators. It is not the default color for paragraphs or inactive surfaces. Charcoal carries titles and content; muted text carries secondary descriptions and metadata. Paper is the main working background, white is an editable or raised surface, and the sidebar and subtle surface provide restrained separation.

Dividers use the line color; stronger boundaries identify inputs and controls. Border contrast alone is not evidence of keyboard accessibility. The common focus treatment is an explicit green outline, and state labels retain their text.

Computed contrast must be checked in the rendered state, including nested avatar overrides, placeholders, selected rows, and enabled actions. The correction batch restores green live and selection dots after the first screenshots exposed nearly invisible neutral indicators. The presence of tokens does not prove every legacy component has been normalized.

## Typography

One system sans serif family serves navigation, forms, headings, and prose. Monospace is reserved for exact identifiers, code, and digests; it is not a display style.

The fixed source scale is 12, 13, 14, 15, 16, 18, 22, and 24px at the default 16px root size. Metadata starts at 12px; general controls use 14px; conversation and task text use 15px; document prose uses 16px. Titles are usually 18–24px. The document's own heading hierarchy and the sign-in introduction have larger, explicitly scoped values.

Conversation prose uses a 1.65 line height and document prose 1.75. Document paragraphs are constrained to 75ch; compact rows and structured data use the available width. Dense layout should come from ordering and spacing, rather than shrinking important text. The mobile composer and modal text inputs use 16px text.

## Layout

The desktop shell uses a 240px sidebar, a 48px top bar, a minimum 72px engagement header, and 44px tabs. The first desktop review showed 164px of top chrome, compared with 240px in the installed baseline. Work, people, and discussion context appears on demand. Context is normally 360px, with narrower intermediate layouts and an overlay or stacked treatment on small screens.

At 760px and below, navigation becomes a drawer. The correction batch omits the engagement description and uses a minimum 56px engagement header. The sign-in form comes first on mobile. A separate short-desktop rule reduces sign-in spacing at heights of 680px and below.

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

### Verification coverage

| Surface | Current evidence |
| --- | --- |
| Conversation and navigation | Keyboard search, mobile focus restoration, deep links, resize/reading continuity, scoped drafts, immutable send/edit retries, and current-session cache boundaries pass browser checks. |
| Document library and editor | Compact rows and editor controls have independent visual confirmation. Save checks preserve later typing and distinguish a confirmed save from a failed refresh. The full installed collaboration/acceptance regression is tracked separately. |
| Work details and conditions | Deliverable, selected conditions, independent evidence, and customer decision lead the rail. Blocker/status links focus their sections. Isolated API/browser checks confirm exact evidence replay, retained notes, fresh confirmations, and disabled decision entry for blocked work. |
| Code and releases | Counted history/result and current/candidate navigation has rendered desktop/mobile confirmation with focus restoration. Actual installed authority dialogs remain part of the final regression gate. |
| Overview and people | Metrics open the complete matching queue, preserve the filter through reload, and use the Board's status definitions. People distinguish membership from execution authority. Latest activity reads the chronological tail without changing replay cursors. |
| Accessibility and resilience | Six primary tabs pass desktop, 390px mobile, and 720px reflow checks. Eight rendered text samples meet 4.5:1. True Chromium 200% zoom passes the six main views; identity surfaces and the final installed run are recorded in the workstream. |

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
