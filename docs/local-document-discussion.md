# Discussion beside a shared document

[Documentation](README.md) · [Current status](implementation-status.md)

Keep a shared document and the conversation that created its work open together. Read and reply in the originating thread while retaining the live editor and its unsaved changes.

## Use the linked discussion

Open a document prepared for work that originated from a conversation. Choose **Open discussion** to show that exact originating thread. Read and reply while the live editor stays open. The same messages appear in the engagement's Conversation view.

**View source revision** shows the immutable message revision used to create the work. The current discussion can contain a later edit, including when the work originated from a reply. An edit to the source does not replace the work's original message, selected business conditions, or accepted document version.

### Reply and keep your draft

Reply with **Send message** or Ctrl/Cmd+Enter. Mentions remain attributed conversation content and do not start an agent execution. Closing or navigating away with an unsent reply asks before discarding that draft. Reply drafts stay bound to their own thread; a delayed response from another document cannot clear them.

### Layout and focus

On desktop the discussion sits beside the editor. On a narrow screen it follows the document in a scrollable layout. **Close discussion** returns keyboard focus to the document action. Opening, closing, and resizing the pane preserve the live editor and edits awaiting durable confirmation.

## Sources and access

A standalone document has no inferred discussion. The link comes only from the document's existing work and its original thread. Missing or inaccessible sources produce an unavailable state, without falling back to another channel.

Current channel and source permissions apply to messages and historical revisions. If access is revoked or a source query fails, private text and reply controls are removed. Late responses do not reopen that content. Public commands recheck session validity after waiting for the engagement lock; internal collaboration retains its explicit editor-session checks.

Replies do not accept a document, change a work candidate, authorize execution, provide independent evidence, or record customer approval. Those remain separate actions.

## Verify

<details>
<summary><strong>Recorded milestone evidence</strong></summary>

This slice keeps an existing work-origin thread visible beside its linked document. [ADR 0008](adr/0008-linked-document-discussion.md) records the boundary. The [installed gate](../artifacts/document-discussion-installation-verification.json) passes 526 source tests, 142 PostgreSQL API tests, and all 46 browser/service scenarios. Populated discussion behavior uses isolated actual services; retained installation data has no eligible linked document yet.

</details>

```sh
pnpm check
pnpm test:postgres
pnpm exec playwright test e2e/document-discussion.spec.ts
```

The browser suite uses isolated actual API, persistence, collaboration, and Chromium services. Its setup creates messages, linked work, accepted conditions, and generated document records through existing commands and an explicitly synthetic preparation checkpoint. It invokes no model and adds no installation records or fabricated linkage rows.
