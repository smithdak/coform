# Coform

Coform is a shared workspace for digital experience agency teams and their agents. Delivery leads, designers, engineers, strategists, and reviewers collaborate within client engagements. The product supports sustained daily work: discussing requirements, coauthoring documents, assigning work, reviewing evidence, and making delivery decisions.

The authoritative product scope is [Coform-Architecture.md](Coform-Architecture.md). Current implemented capabilities and limits are recorded in [docs/implementation-status.md](docs/implementation-status.md). The architecture describes the intended product, not proof that every capability exists.

## Product truth

- People work in scoped client spaces and channels. Agent identities are explicit; membership and execution authority are separate.
- Each client space has Team and Work. Team opens on Overview and contains the shared collaboration areas; Work contains private coding sessions connected to each person's ChatGPT/Codex or Claude subscription. The far-left rail switches client spaces.
- The personal client Inbox brings together authorized mentions, thread replies, assigned tasks, and pending coding-session approvals. Reading an item does not resolve the underlying work or approve an agent action. Channel administrators can create, rename, describe, archive, and restore channels; archived history stays readable.
- Conversations are shared team conversations. Mentioning an agent does not promise a model response or start execution.
- Document drafts support durable collaboration, immutable accepted versions, and attributed suggestions. Accepting a document version, accepting a condition definition, and accepting a business outcome are different decisions.
- Work has versioned sources, requirements, ownership, execution status, and review evidence. Blocked, failed, cancelled, and completed are distinct states.
- Engineering and delivery controls expose the installed capabilities. A configured synthetic fixture must not be described as a general autonomous coding agent.
- Native Work sessions use a separate operator-host bridge, subscription sign-in, isolated worktrees, explicit provider approvals, and recorded trajectories. They do not automatically publish, integrate, stage, or establish customer acceptance. Successful fake-provider tests do not establish live native subscription conformance.
- Unknown costs remain unknown. Review and execution safeguards must remain effective as the interface improves.

## Voice

Direct, calm, and helpful. Name the action and its object. Use brief helper text at the decision where it matters. Explain errors with a useful recovery. Keep technical receipts available in context while leading with the consequence for the team.

## Current priority

The current user-directed workstream covers the client rail, Team/Work navigation, personal Inbox, channel management, and a real subscription-connected Work harness for both ChatGPT/Codex and Claude. Its UX benchmark is the quality of leading daily AI workspaces such as T3 Code, Claude, and ChatGPT. This is a quality ambition across the implemented application, not a claim of current parity. Team collaboration remains distinct from each person's private coding sessions.

The interface must remain useful with real, accumulated engagement data, keyboard navigation, small screens, long content, asynchronous updates, empty states, errors, and interrupted work. Visual polish alone does not establish completion.
