# Keep a linked document and its originating discussion visible together

[Decision index](README.md) · [Operator guide](../local-document-discussion.md) · [Current status](../implementation-status.md)

> [!NOTE]
> **Recorded status:** installed and verified, 9 September 2026, 21:10:40 UTC. The [installation record](../../artifacts/document-discussion-installation-verification.json) closes this slice separately from the preceding [fenced document suggestion](0007-fenced-document-suggestions.md) milestone.

## Decision

The architecture's workspace model lets people keep a discussion and its artifact visible together. Add a discussion pane to a document that already has an authorized `workItemId` whose work records a conversation origin. Resolve that exact `document → work → origin` relationship; a channel currently selected elsewhere in the interface is not a substitute.

Reuse the existing channel messages and human reply command. Show the originating root and current replies beside the live editor, with attribution. The work may originate from a reply, so highlight its exact message while retaining the containing thread. Opening, replying, closing, or resizing the pane must preserve the live editor and its unsaved state.

The pane distinguishes current discussion from the immutable message revision used to create the work. A source-revision disclosure loads and checks the exact message ID, revision, scope, channel, and thread through the existing authorized revisions endpoint. A later source edit does not silently amend work, selected conditions, or accepted versions.

## Authority and asynchronous responses

Resolve records from the latest authorized engagement projection. The channel and revision queries retain their own authorization boundaries. Query failure replaces cached source content with an unavailable state; loss of the document, work, or channel closes the pane. A delayed read or send response cannot restore revoked content, reopen a closed pane, or clear another thread's reply draft.

Public commands revalidate the current cookie session immediately after acquiring the engagement lock, before source checks and cached receipt replay. Existing membership checks remain required. This closes the shared gap where a queued command could retain its middleware actor after logout or expiry. The check uses the database's current clock after a lock wait. Internal transport remains separately bearer-authenticated; canonical collaboration continues to revalidate the editor session supplied in its request body rather than requiring a browser cookie.

Replying uses the actual session actor and fixed original thread. Mentions do not authorize agent execution. This slice introduces no new document linkage, thread record, guest permission, agent trigger, execution grant, budget policy, or acceptance command.

## Layout and verification

Use a readable adjacent pane on desktop and a stacked document/discussion layout on narrow screens. Opening focuses the discussion heading; closing restores focus to the document action. Keep send, source history, and close controls reachable at 390 pixels without a modal overlay or editor remount.

Verify two people replying and editing concurrently through actual browser, API, persistence, and collaboration services. Setup may use an explicitly synthetic ordinary document-preparation checkpoint to create the existing authorized linkage; it must not invent linkage rows or invoke a model. Cover reply-origin history, source edits, membership and session revocation, queued commands, delayed successful responses, navigation, keyboard behavior, and unchanged accepted artifacts, work origins, and execution allowance. Retained source access and session checks also need direct API regressions.

Reviewed dependency plans follow separately. They require explicit plan decisions and exact prerequisite acceptance receipts across every execution boundary; a useful discussion pane does not establish that scheduling capability.

## Current source evidence

The source gate passes 526 tests and strict checks/builds across 15 packages, including 45 web tests. All 142 API tests also pass on PostgreSQL in 130.62 seconds. Six actual isolated browser/service scenarios passed in 42.900212 seconds, including fully settled delayed reads/sends across revocation and a successful reply delayed across two authorized document threads. Both fixture runs were admitted and dispatched before either unknown-cost checkpoint, preserving finite charges and holds without inventing a provider receipt.

Desktop/source-history/390-pixel screenshots were inspected with no layout correction required. The 130-case engineering boundary proof is reused only after confirming its source fingerprint is unchanged.

Image `sha256:43106f799feffedaf15273c37def09cd762a6640ac7c2bf004de39d66bfd7ea0` passed all 46 installed/isolated browser scenarios in 318.881811 seconds, with no failures, flakes, or skips. This final suite includes the shared public-session guard refactor. It renders its sign-in page without browser errors. Its actual Temporal saved-selection request completed with one blocked run, no provider invocation, no consumed allowance, and a released undispatched reservation.

Repeated canonical initialization preserves revision 4, accepted artifact bytes, and attribution. The retained business check preserves original operations, evidence, decision, and allowance. Authorized retained-data inventory finds no eligible document-work-origin links; populated discussion behavior is therefore verified through the isolated services, not claimed as a retained installed-data scenario.
