# Coform

[Documentation](docs/README.md) · [Current status](docs/implementation-status.md) · [Design system](DESIGN.md)

Coform is a private shared workspace for digital experience agency teams and their agents. Delivery leads, designers, engineers, strategists, and reviewers discuss requirements, coauthor documents, assign work, review evidence, and make delivery decisions within client engagements.

The [architecture](Coform-Architecture.md) defines the intended product. [Implementation status](docs/implementation-status.md) records what is implemented and verified.

## Product truth

### Client spaces and navigation

People work in scoped client spaces and channels. Agent identities are explicit; membership and execution authority are separate.

Each client has one workspace and sidebar. **My work** holds private coding sessions beside shared **Channels**. Both use bounded previews that retain the selected destination; sessions prioritize pending responses. Complete session history remains searchable, archives stay reachable, and channels can expand to their full list. Mobile disclosure respects the person’s choices. The client rail switches spaces; **People & agents** sits beside **Settings**.

Returning from a session preserves its discovery context and reading older messages preserves the person’s position. A failed status refresh identifies cached session states as last known. Build and release handoffs retain the exact selected record through reload and browser history.

**All sessions** focuses on search and history; **New session** returns to the retained setup draft. Loading or failed agent-option reads preserve the conversation and prompt and provide clear recovery before sending becomes available.

### Inbox and conversations

**Inbox** brings together authorized mentions, replies, assigned tasks, and pending session approvals. Reading an item does not resolve work or approve an agent action. Administrators can create, rename, describe, archive, and restore channels while keeping archived history readable.

Conversations are shared team discussions. Mentioning an agent does not promise a response or start execution.

### Documents and task state

Documents support durable collaboration, immutable accepted versions, and attributed suggestions. Accepting a document, a condition definition, and a business outcome are separate decisions.

Tasks retain versioned sources, requirements, ownership, execution status, and review evidence. Blocked, failed, cancelled, and completed remain distinct states.

User blockers lead with guided resolution: the known missing input, the person or decision needed, and a direct action. Choosing a review condition opens its exact form; prerequisite links retain Inbox context. When the cause is not recorded, the interface offers clear investigation and restart paths. Session questions use the provider's supplied choices and retain answers until an explicit response. See [guided resolution](docs/ux-guided-resolution.md).

### Engineering, Overview, and Releases

**Overview** leads with task queues, prioritized open work, and recent activity. Execution allowance and installation readiness remain available by disclosure.

**Engineering & builds** opens searchable histories; people deliberately open requests or results. Results lead with the next decision and disclose exact source, checks, and receipts. The configured synthetic fixture is not a general autonomous coding agent.

**Releases** separates current staging, verified candidates, and history. Active targets, pending operations, uncertain outcomes, and historical releases remain distinct. Candidate preparation, build verification, source integration, staging authorization, and customer acceptance are separate operations.

### Private sessions and task sharing

Native ChatGPT/Codex and Claude sessions use a separate host bridge, subscription sign-in, isolated worktrees, explicit provider approvals, and recorded trajectories. Linking a task shares turn progress; sharing final responses requires a separate choice.

Private titles, prompts, reasoning, and tool traces are not task-update fields. Shared updates require current task access and captured source permissions. Successful injected-provider tests do not establish live subscription conformance. See the [native session guide](docs/native-harness.md).

### Session setup and execution

Setup leads with an opening prompt, registered project, connected agent, reviewed branch, and supported model, reasoning, and approval controls. **Create session** prepares the worktree and retains the prompt; **Send prompt** starts a turn.

A branch is bound to its reviewed commit; a moved branch requires renewed review. Unavailable provider capabilities stay unavailable. Session choices cannot raise execution allowance or bypass authority checks.

### Costs and safeguards

Unknown costs remain unknown. Review and execution safeguards must remain effective as the interface improves.

## Voice

Be direct, calm, and helpful. Name the action and its object. Explain consequences where people decide, pair errors with recovery, and keep exact technical receipts available in context.

## Current priority

- Keep **My work** and **Channels** compact, with complete discovery, useful attention counts, and deliberate mobile disclosure.
- Bring team work forward in **Overview** and make **Releases** easy to scan and review.
- Preserve prompt-first session setup and provider-supported controls.
- Keep engineering requests and results focused, Inbox task context visible beside its list, and deliverables readable in modals.
- Support linked progress and deliberately shared final responses for authorized teammates.

The quality benchmark includes T3 Code, Claude, and ChatGPT; this is an ambition, not a claim of parity. The [Overview and Releases record](docs/ux-overview-releases.md) and [preceding session record](docs/ux-session-workspace.md) retain the relevant evidence.

The interface must remain useful with accumulated data, keyboard navigation, small screens, long content, asynchronous updates, empty states, errors, and interrupted work. Visual polish alone does not establish completion.
