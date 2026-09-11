# Persist canonical document edits before broadcasting attributed proposals

[Decision index](README.md) · [Operator guide](../local-document-proposals.md) · [Current status](../implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Decision](#decision)
- [Canonical draft state](#canonical-draft-state)
- [Save and synchronization transaction](#save-and-synchronization-transaction)
- [Attributed proposal profile](#attributed-proposal-profile)
- [Verification gates](#verification-gates)

</details>

> [!NOTE]
> **Recorded status:** implemented and verified on the private evaluation installation, 9 September 2026.

<details>
<summary><strong>Status detail and verification evidence</strong></summary>

The [installation record](../../artifacts/document-proposal-installation-verification.json) binds corrected image `sha256:4d7ec88a605083d7589d3e27ac0255d05c47d6b9d164b0401cf9fffbe984708d` to 427 standard tests, 113 actual PostgreSQL API tests, 14 realtime scenarios, three proposal synchronization scenarios, three isolated browser stories, and all 30 complete browser scenarios passing in 202.89521 seconds. The [retained document migration](../../artifacts/document-proposal-upgrade-verification.json), [repeated initialization](../../artifacts/document-proposal-reupgrade-verification.json), installed empty-text regression, and retained business-acceptance check preserve accepted records. The earlier [canonical-only gate](../../artifacts/canonical-document-verification.json) and [business-acceptance milestone](../../artifacts/business-acceptance-installation-verification.json) remain separate historical evidence.

</details>

## Decision

Make the API's transactionally persisted Yjs state the authority for a live draft. Derive its HTML, content digest, update digest, and deletion-aware save frontier from that same state. A collaboration room applies and broadcasts only complete updates already included in the API's committed state. Build attributed proposals on this boundary, using relative text anchors and explicit immutable human decisions.

The [architecture](../../Coform-Architecture.md) requires durable save confirmation, concurrent collaboration, attributed anchored proposals, and immutable accepted versions. The existing API instead accepts independently supplied HTML and Yjs snapshots under revision comparison. Hocuspocus broadcasts an update before its asynchronous `onChange` persistence finishes. That path cannot safely combine API-applied proposals with concurrent live editing.

The installed Hocuspocus 4.7.0 implementation awaits `beforeSync` before applying either SyncStep2 or Update. It serializes messages per connection, so Coform also needs a queue shared by every connection and refresh for one room. SyncStep1 carries a state vector and must never be treated as a document update. Hocuspocus waits for connection messages before unloading; Coform also drains periodic refresh work, which runs outside that connection queue. Queues, receipts, and failure state belong to the exact room instance so an old completion cannot affect its replacement.

## Canonical draft state

The `@coform/document-sync` package supplies a browser-safe frontier helper and a server-only canonical materializer using the existing pinned Yjs, Tiptap StarterKit, and transformer versions. A state has:

| Field | Meaning |
| --- | --- |
| `schemaVersion: 1`, `materializerVersion: starterkit@1` | Explicit supported representation and rendering profile. |
| `updateBase64`, `updateDigest` | The complete retained Yjs snapshot and SHA-256 of its exact bytes. |
| `content`, `contentDigest` | HTML derived from that snapshot and SHA-256 of its exact UTF-8 body. |
| `stateVector`, `stateDigest` | Yjs clocks plus a digest of the clocks and deletion set; deletion-only edits change the frontier. |

API responses additionally identify the document, current revision, and durable revision. Accepted artifacts retain their original body and digest; normalization of a draft cannot rewrite an accepted version.

Decode and validate canonical base64, size limits, supported root, bounded structure, rich-text schema, and complete dependency integration. Reject unsupported content instead of silently dropping it. An update with pending structures or pending deletions cannot be saved: a later participant must not activate hidden data left by another writer. The client reconnects with its complete synchronized state.

An attached, emptied Yjs text node may materialize with an empty child list where ProseMirror omits that list. Treat these as equivalent only for known schema-node content during comparison. Preserve the original Yjs snapshot, attributes, and marks. Pure and actual two-editor browser regressions cover durable empty paragraphs and immediate delete/retype without changing accepted artifacts.

Initialization materializes the stored draft HTML in the API. A faithful normalization or legacy upgrade preserves recorded contributors, original attribution completeness, and accepted artifacts. It never credits the person opening an editor with historical authorship. A stored state that cannot be faithfully decoded requires explicit recovery rather than replacement with a blank document.

## Save and synchronization transaction

Use the existing authenticated engagement transaction and a document row lock. Recheck the session and original document/source permissions after obtaining the lock. Load the latest snapshot, merge the incoming update, derive the canonical state, and commit its snapshot, metadata, document revision, attribution, outbox event, and command receipt atomically.

The internal commands are:

- `POST /api/internal/documents/:id/state/initialize` with the editor session initializes once from stored HTML or returns the existing canonical state.
- `PUT /api/internal/documents/:id/state` accepts the editor session and Yjs update only. It merges against the latest committed state. Caller-supplied HTML and revision-based snapshot replacement are removed.
- `GET /api/internal/documents/:id/state` returns one consistent authorized canonical snapshot. An uninitialized draft requires initialization first.

A contained duplicate does not advance the revision or add a contributor. A structural update that leaves rendered content unchanged can advance the durable frontier without inventing visible authorship. An actual content change retains historical contributors and adds its authenticated writer.

### Broadcast committed state

For SyncStep2 and Update, the room queue awaits the API command, verifies the returned canonical state contains both the previous room state and the complete incoming update, revalidates connected readers, then applies and broadcasts the committed snapshot and its save receipt. The original protocol frame is now a contained no-op. `onChange` no longer writes to the database.

Refresh the room before SyncStep1 replies and periodically while it is open. This repairs a commit that survived a lost response, and later brings API-applied proposals into existing rooms. Refreshes share the same queue and cannot regress a revision. Unchanged refreshes do not repeatedly broadcast save receipts.

On a failed or unknown persistence response, apply nothing from that frame and close the room before the synchronization framework can acknowledge or apply it. Reconnection or service restart reloads committed truth. Client-local optimistic changes remain distinct from synchronized and durably confirmed state.

## Attributed proposal profile

After the canonical boundary passes service tests, add a separate `yjs-span-v1` proposal profile. Retain existing offset-based proposal records as legacy history; do not apply HTML offsets to a live Yjs document.

The initial proposal replaces one nonempty span within one attached `XmlText` beneath the default fragment. Use relative start and end positions with associations `0` and `-1`, respectively. Resolve without following undone deletions. Read plain text through `toDelta`; `XmlText.toString` serializes formatting.

The server binds the exact selected text, the ordered Yjs character identities of every selected UTF-16 unit, a uniform supported mark set, the text node identity, and its ancestor identities and attributes. A text-only comparison is insufficient: deleting and retyping identical text, including inside unchanged endpoints, must make the original proposal stale. Reject embeds, mixed formatting, cross-node selections, and boundaries splitting a Unicode scalar. Bound the selection to 2,048 UTF-16 units and 8 KiB, and its text node to 16,384 units so repeated public identity lookups remain bounded.

### Create and review an attributed proposal

Fresh creation validates the selection against the current durable revision and frontier, then retains that base. Current-source authorization cannot stand in for the provenance of arbitrary older draft state. A stale creation requires a fresh explicit selection; replay with the original command key still retrieves the authorized immutable result after later edits. The authenticated server supplies the proposer identity and immutable proposal digest. It records a suggestion without changing the draft. The UI shows the original text, replacement, reason, proposer, and decision status.

Applying or rejecting is a separate human command against the exact proposal digest. Application resolves and verifies the original anchor in the latest canonical snapshot, preserving unrelated outside edits. It atomically records one immutable decision, application receipt, attributed draft change, canonical state, and outbox event. A stale anchor records a non-applied outcome and requires a fresh selection; it never guesses where to edit.

A proposal does not accept a document, amend an accepted business condition, replace work selection, or certify a deliverable. Accepted versions, requirements, evidence, and customer decisions remain unchanged. Readers and cached command replays retain the original document and source authorization.

### Attribution and retained source access

Application preserves the proposal's content author in draft attribution; the human decision and application receipt separately identify who approved and submitted the change. Approval of exact attributed text does not invent authorship. Editing its wording requires a new proposal. The draft and later immutable artifacts retain applied proposal references so original source restrictions follow the resulting content, including after later work or document configuration changes. An application cannot publish an originally restricted suggestion to a newly broadened document audience.

The initial profile retains at most 64 applied proposals per document. Existing cyclic source graphs, including a mutable document linked back through its work/context to its own earlier artifact, remain conservatively denied. Supporting that graph requires a separately proven historical document provenance boundary; this slice adds no authorization shortcut.

## Verification gates

Before proposal application, establish canonical HTML/Yjs agreement, concurrent initialization, duplicate updates, preserved historical attribution, deletion-only frontiers, malformed or pending update rejection, and concurrent merges through the actual API. Use actual Hocuspocus connections to prove that a delayed commit or rollback broadcasts no new peer edit or save confirmation, a lost response and restart produce one revision, offline clients converge, and revoked participants cannot replay or receive queued changes.

Then verify proposal anchors against outside insertions/deletions, same-text replacement and undo, formatting changes, removed ancestors, concurrent live updates, lost application responses, restart, source revocation, and accepted artifact immutability. Finally exercise the complete proposer/reviewer browser flow against the rebuilt local installation. Unit probes and screenshots alone do not establish these service boundaries.
