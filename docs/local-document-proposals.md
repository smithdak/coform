# Shared document suggestions

[Documentation](README.md) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Ask the assigned agent](#ask-the-assigned-agent)
- [Review a suggestion](#review-a-suggestion)
- [Save and reconnect](#save-and-reconnect)
- [Source visibility and history](#source-visibility-and-history)
- [Verification commands](#verification-commands)

</details>

Propose a replacement for a saved text selection, or ask the assigned agent to prepare one. Review the attributed suggestion before applying it to the shared draft.

## Ask the assigned agent

1. Give document work an agent assignee and select accepted business conditions whose source documents are independent of the draft being edited.
2. Open the target draft, enable **Live editing**, and wait for the saved state. Select one supported text span and choose **Ask assigned agent**.
3. Select the work item, review the agent and original text, enter the instruction, and submit. The request captures the saved selection and advances the exact work revision to Ready.
4. The workflow admits that request with its immutable source context and existing execution allowance. A configured runner can return one attributed suggestion. Review it through the normal **Apply to draft** or **Reject** actions below.
5. A blocked request shows its recorded reason. An unconfigured model makes no provider invocation or consumed runtime/attempt charge. Changed selections require a fresh selection; unchanged model output records no proposal. Reviewable work requires explicit rework before another request. The generic Ready action cannot replay an old suggestion target.

### Captured inputs and provider setup

The runner receives the instruction, selected text, objective, and complete mandatory accepted source bodies. This input is limited to 60,000 UTF-16 text units; instruction text is limited to 8,000. This is a text allowance, not a token estimate. The provider response supplies replacement text and a reason; the API derives the target, agent author, and source provenance from the authorized run.

The private installation needs explicit `OPENAI_API_KEY` and `OPENAI_MODEL` configuration on the runner, a positive invocation monetary reservation, and sufficient persisted engagement policy before provider dispatch. No model or price is chosen automatically. Each dispatched document execution charges the existing 120-second/one-attempt allowance. Unknown provider cost remains held. A confirmed local invocation stop releases its concurrency slot; a missing or uncertain journal does not establish that stop and retains the slot until its fixed deadline. See [execution limits](execution-limits.md).

## Review a suggestion

1. Open a shared document and enable **Live editing**. Wait for the current draft to be saved.
2. Select text within one paragraph and choose **Suggest replacement**. Review the captured original, enter replacement text and a reason, then choose **Record suggestion**. An empty replacement suggests deletion.
3. A human reviews the attributed suggestion and chooses **Apply to draft** or **Reject**. The decision dialog binds the exact suggestion and records a reason.
4. Application checks the original text identities and formatting against the current saved draft. Edits outside that selection can remain. Wait for the shared editor to confirm the applied version.
5. If the selection changed, the application attempt becomes **Stale** and makes no edit. Select the current text to record a new suggestion. Rejected and stale suggestions remain in document history.

The proposer remains the content author. The human who applies the exact replacement is recorded separately as its approver. The same person can propose and apply draft text; this does not grant independent verification credit. Accepted document versions, agreed business conditions, work selection, release authorization, and customer acceptance remain separate records and actions.

### Supported selections

The current selection profile supports one nonempty text span with uniform formatting, up to 2,048 UTF-16 units and 8 KiB. Mixed formatting, cross-node selections, unsupported content, and split Unicode characters cannot be proposed. Selection and replacement preserve supported original formatting; changing formatting requires a normal editor change and a new selection.

Recording requires the selected version to remain current. If another person saves while the suggestion dialog is open, close it and make a fresh selection. Later outside edits remain compatible with an already recorded suggestion. This initial profile supports up to 64 applied suggestions per document.

## Save and reconnect

The API persists the canonical Yjs snapshot and derives the displayed HTML in the same transaction. The collaboration service verifies that committed snapshot before it broadcasts an edit and its durable-save confirmation. Client-local changes awaiting that confirmation are still unsaved.

If persistence fails or its response is lost, the affected editor disconnects. Reconnecting loads committed state and merges retained local edits. Retrying an API command with its original idempotency key returns its authorized durable result. A separately keyed decision cannot apply a suggestion twice. A later full snapshot from another editor is merged with current state rather than replacing an applied suggestion.

Opening an existing document initializes its canonical representation once from its stored content. This preserves accepted artifacts and recorded contributor history. Unsupported or inconsistent legacy state fails with an explicit error; opening the editor never silently replaces it with an empty document.

## Source visibility and history

A proposal records its original document audience and context/work sources. Current access to those sources is required to read or act on it, including on cached command replay. Applying the proposal requires every current document reader to have access to its original sources. Broader sharing cannot silently publish a restricted suggestion.

Applied proposal references follow the resulting draft and its later accepted artifacts. Changing work selection or document configuration does not erase the content's original source restrictions. Existing accepted artifacts retain their original bodies, digests, and contributors.

Source graphs that lead from a mutable document back to its own earlier artifact through linked work or context remain unsupported. An agent request with that lineage is rejected before it creates a target or readies work. Application also checks every prior document reader against the resulting draft inside the same transaction; a newly introduced source cycle rolls back the complete application.

### Identity and verification scope

The private sign-in flow creates human sessions only. The agent runner authenticates as a service bound to its agent execution. Isolated executor tests inject synthetic provider results through the real API, journal, ledger, and collaboration boundaries. They establish authority and recovery behavior without establishing model quality or provider billing conformance.

## Verification commands

<details>
<summary><strong>Recorded milestone evidence</strong></summary>

The [canonical document and proposal decision](adr/0006-canonical-document-proposals.md) describes saved selections and human review. The [fenced agent execution](adr/0007-fenced-document-suggestions.md) path is installed and verified: 505 source tests, 128 PostgreSQL API tests, seven isolated executor scenarios, and the complete 40-scenario browser/service suite passed. The [installation record](../artifacts/document-suggestion-installation-verification.json) also confirms the actual Temporal unconfigured-provider path creates a blocker without invocation or consumed allowance. Model output in configured service tests is explicitly synthetic.

</details>

Use the normal [local setup](../README.md) and Node 24 environment:

```sh
pnpm check
pnpm test:postgres
pnpm exec playwright test e2e/realtime-access.spec.ts e2e/document-proposal-sync.spec.ts e2e/document-proposals.spec.ts
pnpm exec playwright test e2e/document-suggestion-execution.spec.ts e2e/document-suggestion-requests.spec.ts
```

The HTTP/WebSocket and proposal browser suites create isolated databases and services. Run database suites sequentially on the evaluation host. The separate configured workspace suite also verifies the built private installation; its historical results are retained in the [implementation status](implementation-status.md).
