# Produce document suggestions through fenced agent executions

[Decision index](README.md) · [Operator guide](../local-document-proposals.md) · [Current status](../implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Decision](#decision)
- [Request and captured target](#request-and-captured-target)
- [Execution inputs and authority](#execution-inputs-and-authority)
- [Checkpoint and replay](#checkpoint-and-replay)
- [Product trigger and validation gate](#product-trigger-and-validation-gate)

</details>

> [!NOTE]
> **Recorded status:** implemented and installed, 9 September 2026.

<details>
<summary><strong>Status detail and verification evidence</strong></summary>

The [installation record](../../artifacts/document-suggestion-installation-verification.json) binds 505 source tests, strict checks/builds across 15 packages, 128 PostgreSQL API tests, two explicit Docker checks, the refreshed 130-case runtime boundary proof, and all 40 browser/service scenarios to image `sha256:cc7cb3d735194ff57bb7fc714f18d0f03d2581eb9f80a8f878c370e2c9129d83`. Seven isolated executor scenarios use injected synthetic provider results; the actual installed Temporal path verifies a missing-provider blocker with no invocation or consumed allowance. Retained canonical/accepted records and the original business-acceptance operations, evidence, decision, and allowance survive the upgrade. No model or native account was invoked. Existing canonical editing and human-reviewed proposals remain governed by [ADR 0006](0006-canonical-document-proposals.md).

</details>

## Decision

The existing provider-backed document runner supports one additional bounded operation: suggesting replacement text for a human-selected span in a saved draft. It reuses the work scheduler, execution grant, budget reservation, fixed deadline, invocation journal, and internal checkpoint boundary. The document service publishes an attributed proposal; an authorized human separately applies or rejects it through the existing proposal routes.

The runner authenticates as a service and acts only for the agent identified by its current run. It receives no human session, CRDT write permission, or authority to apply its own suggestion. This slice adds no production fixture runtime, free provider mode, native adapter, or provider configuration.

## Request and captured target

`POST /api/documents/:id/suggestion-requests` accepts `workItemId`, `expectedWorkRevision`, `baseRevision`, `baseStateDigest`, `anchor: AnchorRequest`, and a bounded instruction. The profile uses agent-assigned document work with accepted business conditions. Verifying work requires explicit rework; completed work is not silently reopened.

Under the engagement command lock, the API reauthenticates the requesting human, checks current work/document permissions for the requester and assigned agent, rejects overlapping execution, and loads the current canonical document revision. It captures the anchor with the existing `yjs-span-v1` helper and persists an immutable `DocumentSuggestionTarget` containing:

- Identity, full scope, document/work references, resulting ready-work revision, requesting human, assigned agent, instruction, and creation time.
- Base revision, state/update/content digests, and the server-captured `AnchorRecord`.
- The document's original `DocumentProposalSourceBinding`, the work's accepted `BusinessBinding`, and a canonical target digest.

The target ID/digest is stored in a revisioned document-task discriminator before `work.ready` is emitted. The existing stable workflow identity admits the intended operation; an older ordinary-preparation request fails its work revision check. Both `targetId` and `targetDigest` are retained in the admitted run. Admission binds the selected work revision and inputs so a later amendment cannot silently repurpose the target. Legacy absent document tasks continue to mean ordinary preparation. Generic Ready rejects suggestion work with `FRESH_SUGGESTION_REQUIRED`; another invocation requires a fresh saved selection and explicit request.

Request admission checks the prospective source graph rooted at the target document. A dependency on that same draft, including an older accepted artifact that retains its current-document authorization edge, returns `409 UNSUPPORTED_SUGGESTION_SOURCE`. The supported profile requires independent source documents; it does not bypass cyclic provenance to make the request executable.

Fresh public proposal creation retains its current saved-base requirement. The new internal path may later publish against its captured base because the target and its source provenance were recorded while that base was current. It must not reconstruct historical provenance from the document's later configuration.

## Execution inputs and authority

The operation uses the existing `document` execution allowance: at most 120 seconds and one execution attempt, with shared engagement concurrency and provider monetary checks from [ADR 0003](0003-execution-reservations.md). Dispatch and new publication validate the actual persisted grant's operation, exact work/document/target IDs, scope, agent, generation, expiry, reservation, worker ownership, and deadline. Grant `operations` and `targetIds` are checked explicitly. The operation is `document.propose`; it grants no document application capability.

Before dispatch, the API rechecks the initiating authority, assigned agent, current accepted business binding, all original target sources, and all actual run inputs. It resolves the captured anchor against current canonical state: unrelated edits remain valid; a changed selected span requires a fresh selection. Provider readiness and valid context precede durable dispatch and its allowance charge.

### Model inputs and retained provenance

The runtime receives `{objective, contextBundle, selectedText, instruction}` with mandatory accepted condition bodies and their original sources. The shared 60,000-character limit counts UTF-16 units in the objective, selected text, instruction, and all retained source bodies. The provider prompt serializes the objective only once, inside the bundle. This is a text allowance, not a token or complete JSON-byte limit; mandatory sources cannot be silently omitted. Source text is untrusted data. The model returns only bounded plain-text `{replacement, reason}`; it cannot supply document IDs, anchors, authors, grants, source bindings, or CRDT updates.

The proposal preserves every consumed source. Its server-owned execution binding contains `runId`, `attemptId`, the original `fencingGeneration`, `targetId`, `targetDigest`, `contextBundle: {id, digest}`, and the immutable original `BusinessBinding` alongside the original document binding. The bundle's source bodies do not substitute for accepted condition identities: the bundle does not itself contain their acceptance decision IDs. Retained-source checks follow both original document provenance and the actual execution bundle, including later proposal/application reads, command replays, and derived draft/artifact access.

Live execution authority is separate from historical access. Creating a new proposal requires the current worker, grant, lease, deadline, assignment, and selected business conditions. Reading or applying an existing proposal verifies immutable original bindings and current reader/source permissions; it does not require the original run to remain active or its conditions to remain the work's current selection. Raw immutable admission and target records establish execution provenance with the existing ancestry and completed-node memo. This avoids a generic proposal → mutable run → output-proposal cycle while retaining cycle denial and traversal bounds.

## Checkpoint and replay

A strict suggestion result branch in the internal run checkpoint revalidates live publication authority under the engagement lock, then atomically creates one immutable proposal, records `outputProposalId` on the run, settles execution, and emits the outbox event. The proposal author comes from the run's agent, and the target's captured anchor and source binding are preserved. The run becomes `verifying` and the work becomes `waiting-for-decision`. Suggestion output cannot cross into ordinary artifact submission or replace the work candidate.

Publication leaves the draft, accepted artifact, work candidate, business conditions, and customer decision unchanged. A stale selected span discovered before dispatch blocks invocation. If it changes during invocation, the captured proposal may still be published while live authority remains valid, for the existing audited stale-decision behavior; do not require successful anchor resolution again at publication or silently rebase it.

Human application resolves the anchor against the latest canonical state. Unrelated concurrent edits continue through canonical synchronization. Application still checks current sources and publication audience and records the agent as content author separately from the human approver. Neither execution settlement nor proposal application completes the work or substitutes for artifact acceptance and customer review.

Application captures every currently authorized document reader before the mutation, commits canonical state and appended proposal provenance inside the transaction, then performs fresh document/source authorization walks for all captured readers. A newly introduced cycle or unreadable source returns `409 PUBLICATION_SOURCE_INVALID` and rolls back the snapshot, metadata, and outbox before an application or decision is stored. Successful pre-mutation walks are not reused to authorize the changed graph.

### Replay, no-change results, and stop evidence

The durable runner result binds operation, run, attempt, worker, fence, reservation/deadline, target identity/digest, and context identity/digest before checkpoint submission. Lost checkpoint responses replay the same result and produce one proposal. Cached receipt reads require current retained-source authorization and confer no fresh execution authority. Missing or dispatched-only journals, uncertain dispatch responses, revoked authority, or an elapsed deadline cannot authorize another invocation or late new publication.

If the validated result exactly repeats the selected text, the runner records an explicit blocked/no-change outcome with its runtime and usage and creates no proposal. The bound cached result follows the same path without invoking the provider again.

A blocked checkpoint may report `executionStopped: true` only as a trusted observation that the local runtime promise settled or a fully bound cached result proves local completion. The flag is rejected on other checkpoint statuses. Without this observation, dispatched blocked outcomes retain their execution slot until the fixed deadline; undispatched blocked attempts release their unused reservation.

Successful publication settles local execution normally. Unknown, missing, or mismatched journals provide no stop proof. Local SDK settlement or abort does not prove remote provider processing or billing stopped: unavailable provider cost remains unknown and held, never invented as zero.

## Product trigger and validation gate

**Ask assigned agent** is available beside a supported, durably saved document selection. The UI shows the assigned agent, instruction, required work state, and existing execution allowance. Request → exact admitted run → output proposal is read from authorized records; absence of a run does not invent an admission failure. A successful result enters the current proposal review list. An unconfigured provider is reported as blocked.

The isolated checks use explicitly synthetic injected runtime responses with actual API, executor, persistence, and collaboration services. No agent login session is created. Recorded coverage includes:

- Exact scope/target/operation enforcement, competing workers, handoff, cancellation, fixed deadlines, and cumulative accounting.
- Mandatory condition/source bodies, original plus execution-source revocation during invocation and receipt replay, and no widening of the publication audience.
- Outside concurrent edits, same-text deletion/recreation, stale human decisions, exact attribution, and unchanged accepted artifacts.
- Lost result responses, duplicate checkpoints, durable result replay, missing journals, and unknown invocation/monetary outcomes without reinvocation.
- No-change result/replay, uncertain versus observed-local-stop accounting, source-cycle request denial, and transactional post-application reader protection.

Installation verification passed. The actual Temporal workflow stops the unconfigured request before provider dispatch or consumed runtime/attempt charges and releases its undispatched reservation without a fabricated usage observation. Synthetic service tests do not establish model quality, provider billing behavior, or a configured paid/native execution. Those require separate explicit evaluations and evidence.
