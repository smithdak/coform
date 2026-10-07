# Execution plan and acceptance gates

[Documentation](README.md) · [Architecture](README.md#architecture-and-implementation) · [Current status](implementation-status.md)

The architecture is the product specification. This plan sequences work; it does not reduce the complete release to a chat interface. [Implementation status](implementation-status.md) records what has actually been verified.

The [remaining architecture roadmap](remaining-architecture.md) maps the current installed baseline to ten concrete next slices, their dependencies, acceptance gates and external prerequisites.

## Active private-team release program

The [release program backlog](release-program.json) tracks the seven user-authorized milestones, original release criteria, dependencies and verification evidence. Work began from `82d39c7` on 7 October 2026. The initial supported scope is Linux/PostgreSQL, GitHub, one real coding provider, and one representative application/deployment profile. Additional providers, Azure DevOps, Windows and CMS certification remain subsequent extensions.

General engineering, team onboarding and coordinated recovery proceed in parallel. Each completed implementation slice needs relevant checks and review before integration; a milestone remains open until its full acceptance evidence exists. Injected providers, local identity fixtures and backup protocol tests do not substitute for live provider conformance, supported installation recovery or independent operator acceptance.

## Delivery sequence

| Order | Deliverable | Gate before expanding |
| --- | --- | --- |
| 1 | Reproducible workspace, contracts, pure invariants, persistence, private sessions | Strict checks and cross-client, revision, idempotency and restart tests pass |
| 2 | Conversations, linked work, documents, artifacts, independent decisions | Two real browser sessions share durable records; old decisions and unauthorized reads fail |
| 3 | Hocuspocus/Yjs editing with attributed persistence | Concurrent insertions and deletions converge; save receipts follow persistence; revocation blocks reconnection; accepted versions remain immutable |
| 4 | Temporal dispatcher, bounded document runner, grants and fencing | Ready agent work survives worker restart, duplicates do not duplicate executions, missing providers produce a blocker |
| 5 | Authenticated onboarding/OIDC, structured requirements, scoped context ingestion, document proposals | A human and agent collaborate against the same accepted source version without leaking private context |
| 6 | Real repository adapter, isolated coding execution, independent build/browser verifier, release operation journal | A synthetic client engagement produces an integrated changeset, preview and verified release in a real environment |
| 7 | Azure DevOps/GitHub sync, client review, Windows runner, CMS capability packs | Representative licensed/client-provided fixtures pass actual builds and recovery scenarios |
| 8 | Scheduling fairness, cumulative budget reservations, outcome and operator-time reporting | Concurrent engagements respect full-tree resource policy; unknown costs and outcomes remain explicit |
| 9 | Upgrade/export/deletion/restore, entitlement and installation docs | Another operator completes the entire engagement and recovery story |

## Checks before expanding a slice

Keep critical invariants in the pure domain package. Put authorization and operation reconciliation checks at every executing boundary; a unit-tested helper that is never called by a route does not satisfy the gate. Bind acceptance to exact artifacts, requirements, plan and policy versions.

Before model, runtime or prompt changes, run the deterministic suite, adapter conformance scenarios and controlled-budget live evaluation when configured. Before release integration changes, run against a real repository and preview target. Mocked connectors and screenshots alone cannot establish the complete-product gate.

## Repository baseline

Source files remain reviewable in the shared workspace. Establish the repository's first reviewed baseline before using affected-change CI or publishing a release; no remote repository or commercial distribution decision is assumed.
