# Produce repository candidates through a bounded engineering runtime

[Decision index](README.md) · [Operator guide](../local-engineering.md) · [Current status](../implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Outcome and scope](#outcome-and-scope)
- [Supported profile and authority records](#supported-profile-and-authority-records)
- [Admission, execution, and checkpoints](#admission-execution-and-checkpoints)
- [Private candidate publication and recovery](#private-candidate-publication-and-recovery)
- [Independent build, development integration, and staging](#independent-build-development-integration-and-staging)
- [Shared execution accounting](#shared-execution-accounting)
- [Verification and remaining gates](#verification-and-remaining-gates)

</details>

> [!NOTE]
> **Recorded status:** implemented deterministic fixture profile, 9 September 2026. Contracts, broker storage, Git adapters, engineering admission, candidate-aware builds, development integration, and bounded observation are implemented. The current source API suite passes against real PostgreSQL. A configured engineering supervisor-to-browser smoke is still a separate pending gate in this record. Native execution remains disabled.

## Outcome and scope

One explicitly assigned engineering WorkItem can produce an attributed source checkpoint and a private Git candidate in a registered local repository. That candidate then needs an independent build and protected verification, an explicit human development-integration decision, and a separate human staging decision. None of those steps grants customer acceptance.

The first runtime is an operator-configured deterministic fixture. It reads real source and applies an exact digest-anchored edit; it launches no model, native harness, shell, package installer, or arbitrary network tool. A successful fixture establishes the execution protocol and the observed repository/build behavior. It does not establish autonomous reasoning, native account compatibility, or completion of the full [architecture](../../Coform-Architecture.md).

| Implemented boundary | Owner |
| --- | --- |
| Runtime registration, conformance provenance, source/spec/attempt/checkpoint bindings | [Engineering contracts](../../packages/contracts/src/engineering.ts) and [pure eligibility rules](../../packages/domain/src/engineering.ts) |
| Admission, immutable context, grants, dispatch, checkpoint publication, candidate intent/receipt, observation records | [Engineering API](../../apps/api/src/engineering.ts) |
| Current source visibility, service credential separation, work creation, document-execution exclusion | [Shared API authorization](../../apps/api/src/app.ts) |
| Bounded source generations, action journal, file anchors, fixture runtime | [Engineering broker](../../packages/runtime-engineering/src/workspace.ts) |
| Private candidate publication and checked development-ref integration | [Git adapter](../../packages/delivery/src/engineering-candidates.ts) |
| Actual candidate build and protected verification, followed by separate staging authorization | [Delivery API](../../apps/api/src/delivery.ts) and delivery supervisor |
| Human integration authority and original-operation reconciliation | [Integration API](../../apps/api/src/delivery-integration.ts) |
| Fixture execution, durable attempt marker, current authority loading, recovery discovery | [Engineering supervisor](../../apps/engineering-worker/src/worker.ts) |

## Supported profile and authority records

`brokered-files@1` permits at most 256 regular UTF-8 files totaling 5 MB. File actions name exact allowed relative paths, expected prior digests or explicit absence, and replacement UTF-8 text. Traversal, absolute paths, links, unsupported bytes, Git metadata, protected operator paths, duplicate edits, and quota violations are rejected. The broker additionally bounds its operation journal and workspace storage. Its README records the current limits and cooperative filesystem cancellation boundary.

Only `repository.readFiles`, `workspace.applyChanges`, and `workspace.checkpoint` are runtime tools. Repository publication belongs to the trusted engineering supervisor through a separate publication grant. Docker, independent verification, development integration, and staging belong to the delivery supervisor. The API, document runner, and runtime-facing tools receive no Docker socket. Public commands select registered IDs and versions; they cannot supply host roots or raw Git refs.

The contracts bind the following records:

| Record | Required identity and provenance |
| --- | --- |
| `RuntimeRegistration` / `RuntimeConformance` | Exact adapter/version, fixture or native mode, capabilities, profile, required check IDs, operator/service-authored report artifacts, observation and expiry times. |
| `EngineeringSpec` | WorkSpec revision and policy, immutable ContextBundle ID/digest, registered repository ID/revision/base, path policy, runtime revision/capabilities, output audience. |
| `EngineeringAttempt` | Full scope, logical run and attempt, actor, runtime/conformance, reservation, grant/generation, workspace, worker/fence, fixed deadline, current durable checkpoint. |
| `WorkspaceCheckpoint` | Those execution bindings, prior checkpoint digest, source manifest/digest, patch artifact/digest, exact contributors and audience, durable receipt. |
| `RepositoryCandidateReceipt` | Exact checkpoint and execution provenance, repository base/candidate commits, immutable source manifest, original operation, supervisor-derived private candidate ref, trusted publisher. |
| `EngineeringObservation` | A distinct execution/reservation/attempt, original candidate operation, current observer worker/fence/grant, and its own fixed deadline. |

Conformance reports remain assertions supported by operator-controlled evidence. Fixture reports are explicitly `fixture-protocol` / `deterministic-fixture`; they cannot be relabeled as native-account reports. A future native report requires an actual session reference and independently observed required checks. Even a syntactically valid native registration is rejected by the current API configuration profile.

The general document service credential, engineering service credential, and delivery service credential must differ. A model/document runner cannot publish engineering candidates or attest protected verification by calling the other internal namespaces.

## Admission, execution, and checkpoints

A work item explicitly selects `executionKind: engineering`. Legacy work without a kind remains document work. The Temporal document scheduler removes engineering candidates, and document run admission rejects them independently. Engineering admission also rejects another active execution for the same work.

The implemented admission command is human initiated. It accepts proposed, ready, blocked, or rework engineering items assigned to an agent, plus exact accepted requirements and configured repository/runtime/path-policy versions. Membership, current source audiences, dependency completion, accepted requirements, and capability/conformance bindings must all pass. General development mandates and recursive accepted-plan scheduling remain later integration work.

Within the engagement transaction, admission records the running work revision, immutable spec/context, narrow grant, reservation, command receipt, and outbox event. Dispatch binds one worker and fixed deadline and charges the full runtime allowance once. A different worker cannot convert an existing dispatched attempt into another invocation. The supervisor writes a durable attempt marker before requesting API dispatch; missing journal/session state does not authorize repeating the fixture.

### Broker actions and checkpoint freezing

Every broker operation carries its canonical body digest, original operation ID, complete execution bindings, and current checkpoint anchor. The fresh API loader supplies actual work, source authority, grant, budget, reservation, and attempt records. The broker runs the pure checks before effects and again at the relevant local boundary. Cached local receipts require current read authority and retain their original request fingerprint; they cannot rewind the API checkpoint or become new tool authority.

API workspace checkpoint publication uses `complete:false`. It validates the actual bounded files, manifest, patch body/digest, contributor attribution, scope, audience, and previous checkpoint. Publication advances the durable checkpoint without settling execution. Preparing a candidate freezes that checkpoint: the API loader reports `toolEffectsAllowed:false`, so the broker rejects fresh effects while permitted cached receipts and supervisor export remain readable.

## Private candidate publication and recovery

Candidate publication has two durable API phases. First, `candidate-intent` allocates the fixed operation ID and separate supervisor publication grant for the final checkpoint. Next, `candidate-dispatch` records the full immutable Git intent before ref mutation: exact commit metadata, checkpoint, candidate commit/ref, registered repository revision, physical repository/Git identities, and effect-lock identity. The private intent never enters the public job DTO.

The Git adapter constructs the commit from the actual immutable source, disables hooks/external filters and inherited Git configuration, checks the registered base, and compares-and-swaps a supervisor-derived private candidate ref. API effect authority requires the full recorded intent. A confirmed receipt must match that intent's exact commit/ref, scope, checkpoint, source digest, and attribution. The API then records the candidate, moves the unchanged work to verifying/pending acceptance, and settles the original execution only after the trusted supervisor has completed its local broker/Git work.

### Observation after the original deadline

A lost publication result remains unresolved. New engineering admission cannot bypass an unresolved candidate operation. Automatic discovery exposes eligible blocked operations only after the original fixed deadline. It never invokes the original fixture again.

Observation then receives a separate 30-second reservation, worker/fence, and observation-only grant. The original slot is retained until its own fixed deadline; seeing a Git ref is not proof that the original runtime stopped. The observer can inspect only the original registered physical target under its effect lock. A missing API intent may be restored from the exact verified local durable intent, without restoring publication authority. If both copies are unavailable, or the historical target/configuration cannot be established, the operation remains blocked rather than being inferred absent in a new root.

An observer records `confirmed` or `not-published` without repeating the Git effect. A recovered candidate can update work only when it still corresponds to this job's unchanged execution or blocked revision; later human work changes are not overwritten. Observer expiry allows a fresh separately charged observer with a new fence. It never replenishes the original execution allowance.

## Independent build, development integration, and staging

Engineering build admission requires the confirmed candidate receipt for the same work, requirements, registered repository/base/candidate, and original patch. The repository adapter verifies both the private candidate ref and the expected development base, then builds the actual candidate source through the existing offline Node profile. The protected verifier checks that immutable output under its operator-controlled profile; it does not treat the engineering actor's report as independent evidence.

A failed build can retry the same candidate only through its exact blocked predecessor at the current work revision, retaining the same receipt, patch, requirements, repository/environment, and plan/policy. A completed build or a changed work revision cannot silently reuse this retry exception. Changed source or an advanced development base requires a new explicitly admitted candidate and current evidence.

Build artifacts preserve engineering contributors and intersect the approved source audience. Authorization of derived delivery jobs, lists/events, preview tickets, build-manifest downloads, and evidence reads rechecks the retained engineering candidate and original patch. The build-manifest read path resolves retained build provenance directly to avoid an artifact-to-delivery-job recursion cycle; evidence authorization follows its exact artifact/digest. This is a concrete engineering-derived build boundary, not a claim that every unrelated historical artifact has general transitive lineage.

### Integration and staging decisions

The human integration command requires the current successfully verified build, exact work revision, source receipt, requirements, and policy. Integration is its own bounded execution. Before compare-and-swap of the registered development branch, the API records the full private Git integration intent. Completion needs the exact intended candidate, source/build/verification identities, authorization, and integration receipt. An advanced base, expired decision, changed operator configuration, or revoked current source access denies effect authority.

Uncertain integration uses a separately admitted observation job. It may restore the original private intent for inspection, but cannot dispatch integration again. A failed/expired observation does not permanently block another observer; its execution allowance remains independently accounted. A matching observation can record historical Git truth without converting it into customer acceptance.

Engineering-derived builds cannot request staging authority until their checked development integration is confirmed. Staging still requires its own human decision, exact current environment/output/verification bindings, durable effect record, and observed receipt. Preview content remains on the separate authorized origin. Development integration, staging promotion, and customer acceptance are three separate decisions.

## Shared execution accounting

All stages use the same engagement account described in [ADR 0003](0003-execution-reservations.md). Queue admission holds capacity and allowance; execution dispatch charges the full reserved allowance once. Renewals do not extend it.

| Stage | Charged runtime allowance | Execution-attempt units |
| --- | ---: | ---: |
| Engineering fixture | 120 seconds | 1 |
| Independent candidate build | 120 seconds | 1 |
| Development integration | 30 seconds | 0 |
| Candidate or integration observation | 30 seconds each | 0 |
| Staging promotion | 30 seconds | 0 |

The straight engineering → build → development-integration protocol consumes 270 seconds of charged allowance and two attempt units; this is neither measured elapsed time nor a monetary charge. Retries and observations consume additional allowance. Fixture/local stages use provider money `not-applicable`; infrastructure costs remain unmeasured. Native/provider execution would require separate validated usage semantics and explicit monetary reservations/unknown-usage handling. It is not enabled here.

## Verification and remaining gates

| Layer | Current evidence and its limit |
| --- | --- |
| Pure contracts/domain | The local suite passes 98 tests, including engineering binding/path/conformance checks and shared zero-attempt observation/integration accounting. These deterministic checks perform no provider calls. |
| Current API on PostgreSQL | `node --import tsx scripts/test-postgres.ts` runs the current source suite in unique schemas on the existing real PostgreSQL service. The latest completed full run passes 75 tests across six files. API engineering/build/integration tests use explicitly labeled trusted-service protocol fixtures, not fabricated claims that those tests executed Git or Docker. |
| Broker / supervisor / real Git adapters | Separate package tests exercise real filesystem generations, local repositories, locks, and process-crash recovery. The source-fingerprinted `verify:engineering-boundary` command gates fixture installation; its result remains distinct from API and configured-service evidence. |
| Configured engineering services and browser | Pending separate confirmation: accepted requirements → configured fixture supervisor → real private candidate → actual Docker build/protected checks → human integration → authorized staging → isolated interactive preview. Existing delivery-only smoke does not establish this new engineering path. |
| Actual native account conformance | Unavailable and disabled. A real pinned adapter/account must separately prove denied built-in tools cause no effects, filesystem/network restrictions, cancellation and descendant termination, session reconciliation, and usage semantics. |
| Full architecture | General native/model engineering, recursive planning/delegation, parent-budget composition, general merges/conflict resolution, external deployment profiles, exhaustive failure matrix, and sustained SLOs remain open. |

Filesystem cancellation is cooperative and requires trusted operator storage/OS ownership. Deterministic fixture tests do not certify arbitrary native processes sharing that identity. A successful package suite, PostgreSQL run, or cached Docker image alone does not close these remaining boundaries.
