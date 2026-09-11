# Human-reviewed dependency plans and exact prerequisite acceptance

[Decision index](README.md) · [Operator guide](../local-dependency-plans.md) · [Current status](../implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Decision](#decision)
- [Start from the reviewed accepted outcomes](#start-from-the-reviewed-accepted-outcomes)
- [Current authority and retained provenance](#current-authority-and-retained-provenance)
- [Verification and exclusions](#verification-and-exclusions)
- [Recorded installation evidence](#recorded-installation-evidence)

</details>

> [!NOTE]
> **Recorded status:** implemented and installed gate passed, 9 September 2026.

## Decision

Let a human propose a bounded graph change over existing engagement work and separately accept or reject its exact immutable revision. An accepted plan changes ordering; starting work remains explicit. The first edge means **depends on customer-accepted work**. A saved document, applied suggestion, successful build, development integration, or staging operation cannot substitute for a predecessor's independent evidence and business acceptance decision.

The first profile changes at most 32 work items, with at most eight direct predecessors each. Validate the complete reachable graph, including unchanged outside edges, within a 256-node and eight-edge depth bound. Memoized longest-path checks keep validation linear in graph size. Reject cycles, missing sources, stale snapshots, partial application, and edits to ready, active, reviewing, or closed work. Proposed, blocked, and rework nodes must already have valid accepted business conditions. Live or unresolved effects prevent a plan change.

Store an immutable proposed revision and a separate human decision. Plan acceptance atomically advances each affected work's plan revision and its business binding's plan revision, preserving the exact accepted conditions and policy. An engagement plan revision and a work's business plan revision are different identities. The environment's protected delivery profile is also separate. Preserve a suggestion task's mode and old target; revised suggestion work requires an explicit fresh selection.

## Start from the reviewed accepted outcomes

Readiness resolves actual predecessor work, artifact bytes, condition acceptances, independent evidence, and the unique matching human decision. A completed work revision is one greater than its recorded acceptance decision revision. Normalize and digest that immutable decision without rewriting historical records.

The authorized readiness projection supplies an exact prerequisite digest. The human's start command confirms it; the command captures an immutable receipt under the engagement lock before reserving execution allowance. The receipt retains the downstream plan/business binding and each predecessor's completed revision, decision identity/digest, artifact identity/digest, and full business binding. Carry this identity into the immutable execution context/spec and derived output provenance. Prerequisite bodies enter model context only through existing explicit source selection.

The stable selection digest excludes generated receipt IDs, capture time, and status-only work revision changes. An unchanged valid receipt is reused from engineering through its build and subsequent integration/staging authorizations. It retains original owners, assignees, and source identities, including the predecessor assignee used by independent acceptance validation. Planned engineering/build requirements inputs must be selected when creating work, before the dependency review; there is no existing-work source-edit command in this profile.

### Reaffirm or change the reviewed ordering

When selected business conditions change, a human can explicitly reaffirm the same ordering in a new revision, including an empty ordering. Opening a review requires a fresh authorized result even when another component already cached readiness. Closing and reopening discards the prior confirmation. Historical review reconstructs the original business policy, and a refreshed failed decision attempt requires a new confirmation of its exact immutable revision.

Apply the same rules to Board Ready, direct human Running, document suggestion requests, internal document admission, engineering, direct builds, human integration and staging, and their renewed dispatch/publication checks. Reviewed work whose last edge is removed still needs its accepted plan and exact empty prerequisite receipt; only genuinely unplanned legacy empty-dependency work retains the old behavior.

## Current authority and retained provenance

Separate three operations: capture a human-reviewed current selection, validate current permission before new work/effects/publication, and validate retained original provenance for historical reads or observation. A changed plan cannot authorize an older candidate under new conditions. Explicit candidate resubmission is required to reuse old content. Read-only reconciliation retains the original effect identity and uses its own observer allowance; cleanup never reacquires execution permission or refunds charged allowance.

Plan review requires current access to all displayed nodes. The accountable owner and assignee must be able to read their prerequisite sources. Repeat source and session checks on cached command receipts, execution boundaries, and reads. Dependency edges confer no membership or publication audience. Never expose hidden IDs, titles, or paths through errors, projections, or events.

Validate raw immutable plan and decision records when walking a work's provenance; do not recurse through every peer in a plan. Walk actual predecessor and source edges with ancestry tracking and per-walk memoization. A valid scheduling DAG does not prove that the combined document, artifact, and source graph is acyclic.

## Verification and exclusions

Use actual commands and persistence to establish A → B → C, show B waiting until A has independent evidence and customer acceptance, capture the exact accepted outcome when B starts, and leave C waiting. Exercise stale/partial decisions, outside-edge cycles, private and revoked sources, missing or ambiguous legacy acceptance, plan/business atomicity, last-edge removal, suggestion mode preservation, every execution admission mode, and retained historical reads. Browser checks cover the immutable proposal/review/decision flow and explicit start receipt, including narrow screens and authority loss.

Existing records, counters, journals, accepted artifacts, and condition identities remain intact. There is no automatic decomposition, automatic start on predecessor completion, planner model, recursive delegation, new execution runtime, or new budget pool in this slice. Broader scheduling, typed milestones, and automatic source-impact replanning follow separately.

## Recorded installation evidence

The [source gate](../../artifacts/dependency-verification.json) records 616 source tests, strict checks/builds across 15 packages, 166 PostgreSQL API cases across the full run and corrected parser rerun, three isolated browser stories, a fresh 136-case engineering boundary proof, and two real-Docker checks. The source manifest contains 262 files at fingerprint `8f3eefcb6f8aa24ec344d6dbfb9cfa61bc1507c7da820a2a5644daa60471d5a6`.

Private image `sha256:49b26ad9a011f6e496a4151335466f08e0dcd336cae7e739310344bc3328996d` passed all 49 browser/service scenarios in 358.969131 seconds, with no failures, flakes, or skips. Its [installation record](../../artifacts/dependency-installation-verification.json) includes the actual Temporal run retaining its reviewed prerequisite receipt, then blocking at the unconfigured runner with no consumed allowance. Repeated canonical initialization and the original accepted business delivery resumption passed.

The [first installed run](../../artifacts/dependency-initial-install-failure.json) passed 45 scenarios and exposed four event-refresh starvation failures. Successful API responses contained the new records while repeated SSE history invalidations superseded their in-flight queries. The corrected stream starts at the authorized snapshot watermark and coalesces refreshes while retaining events received during a read. Original failed reports and traces remain preserved. The [held-detail regression](../../artifacts/dependency-refresh-blocked-detail-failure.json) additionally proves that engagement authority refreshes must run independently of delayed detail reads. The final browser test removes the private view before releasing its original authorized response.
