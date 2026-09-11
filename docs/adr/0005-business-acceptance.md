# Preserve accepted business conditions through execution and delivery

[Decision index](README.md) · [Operator guide](../local-business-acceptance.md) · [Current status](../implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Problem and decision](#problem-and-decision)
- [Immutable records and execution context](#immutable-records-and-execution-context)
- [Authoritative commands and selection](#authoritative-commands-and-selection)
- [Delivery and evidence separation](#delivery-and-evidence-separation)
- [Historical records and observation](#historical-records-and-observation)
- [Initial product path and required verification](#initial-product-path-and-required-verification)
- [Recorded verification](#recorded-verification)

</details>

> [!NOTE]
> **Recorded status:** implemented and verified for the local deterministic fixture, 9 September 2026.

<details>
<summary><strong>Status detail and verification evidence</strong></summary>

The configured primary API/broker/Git/Docker/staging flow passed with actual preview interaction, independent synthetic review, and an explicit synthetic customer decision. Repeating it preserved operations, evidence, decision, and allowance. Full source checks passed 352 tests; all 93 API tests passed against real PostgreSQL. The fresh configured browser story and complete 11-scenario browser suite also passed. The [installation record](../../artifacts/business-acceptance-installation-verification.json) preserves the exact evidence and limits.

</details>

## Problem and decision

Before this slice, delivery build admission replaced a work item's `acceptanceRequirementVersions`, `planRevision`, and `policyVersion` with the configured deployment profile's values. The protected verifier recorded evidence against those static check identifiers, allowing normal work acceptance to evaluate the substituted set. This implementation preserves the accepted business set and separates its evidence. Passing a protected navigation, content, or output-integrity check does not prove every condition in the accepted requirements document.

Implement structured accepted requirements before live document proposals. Preserve business conditions throughout document execution, engineering, independent builds, development integration, and staging. Keep protected deployment checks as a separate authority and evidence boundary. Customer acceptance requires explicit evidence for every selected accepted business condition against the current immutable deliverable.

The first product profile is one explicitly written condition, accepted by a human, with independent human verification of its eventual deliverable. Contracts may represent multiple conditions, but the initial UI must complete this one-condition path before adding extraction, automated condition evaluators, or broader requirement management. No model provider or native runtime is enabled by this change.

This decision extends the [architecture](../../Coform-Architecture.md), [context and delivery boundary](0002-context-and-delivery-boundaries.md), [shared execution accounting](0003-execution-reservations.md), and [engineering runtime boundary](0004-engineering-runtime-boundary.md).

## Immutable records and execution context

Use strict schemas and canonical serialization. The shared names below are implemented in [requirement contracts](../../packages/contracts/src/requirements.ts) and [pure requirement rules](../../packages/domain/src/requirements.ts); API, domain, supervisor, and browser validation must remain consistent.

| Record | Required fields and meaning |
| --- | --- |
| `RequirementVersion` | `id`, `requirementId`, `revision`, full `scope`, `title`, `condition`, `source`, `verification`, `createdBy`, `createdAt`, `artifactVersionId`, and `digest`. A version is immutable. The initial `source` is one exact accepted document artifact `{artifactVersionId, artifactDigest}`. |
| Condition artifact | An immutable `ArtifactVersion` containing the exact canonical JSON requirement body. Its body includes version identity, scope, condition, source binding, declared verification method, and attribution. It excludes its own artifact reference, its digest, and the later acceptance decision, avoiding a circular digest. `RequirementVersion.digest` equals the artifact's SHA-256 digest of its exact UTF-8 body. |
| `RequirementAcceptance` | Immutable `id`, `scope`, `requirementVersionId`, `requirementDigest`, `actor`, `outcome: accepted \| rejected`, `reason`, and `createdAt`. The accepting actor must be an authorized human. The decision accepts the condition definition, not the future deliverable. |
| `RequirementRef` | `{requirementId, versionId, artifactVersionId, digest, acceptanceId}`. The reference binds the condition body and the exact human acceptance decision. |
| `BusinessBinding` | `{schemaVersion: 1, requirements: RequirementRef[], planRevision, policyVersion}`. References are unique, deterministically ordered, and match the selected work conditions. The containing work, job, or authorization provides the full scope. |

The initial verification declaration is `{kind: 'human-review', profileVersion: 'human-review@1'}`. It is a declared review method, not evidence that verification occurred. A future mapping to protected automated checks requires an explicit trusted evaluator contract, exact parameters, and an actual result for this condition. Matching names or a statement in prose cannot establish that mapping.

The accepted source artifact and its body digest are required provenance. A mutable document ID, the latest draft revision, or a context summary is insufficient. Accepting a source document does not accept every newly extracted condition. Accepting a condition does not grant access to its source or widen the source audience. The initial profile can constrain sources to accepted document artifacts, which also prevents cyclic condition-source references.

### Mandatory accepted context

At admission, the immutable ContextBundle includes both the accepted condition artifact body and its exact original accepted source artifact. The WorkSpec and EngineeringSpec retain the same selected version references through their business binding. Opaque requirement IDs alone are not useful execution instructions and do not satisfy this boundary. Conditions are never silently dropped or truncated to fit a context limit; admission fails with a visible reason if the complete required inputs exceed the supported context budget.

Reuse existing artifact context sources where practical. A condition artifact qualifies as an accepted input only through its matching immutable `RequirementAcceptance`; its media type, author, or existence cannot self-certify acceptance. The API validates the condition body against the version record, acceptance decision, source artifact, scope, and exact digests before materializing execution context.

## Authoritative commands and selection

Creation records an attributed proposed version and its immutable condition artifact. Human acceptance or rejection creates a separate immutable decision under current scope and source authorization. A requirement proposer and acceptor may be human, including the same authorized human: accepting a business condition is distinct from independently verifying an implementation. Neither a runtime nor a caller-supplied actor field can impersonate the human acceptance decision.

### Select and replace conditions

Selecting a set for work is an explicit command with the expected current work revision and exact accepted `RequirementRef` values. It advances the work revision, records the selected set, and preserves all previously accepted versions and decisions. `WorkItem.acceptanceRequirementVersions` contains the selected condition version IDs; it is not repurposed for deployment check IDs. Work plan and policy remain business bindings and change only through their corresponding explicit commands.

Selection must reject an unresolved external effect or coordinate cancellation of an active execution through the existing lifecycle; it cannot simply replace bindings while an old effect remains executable. The revision change fences stale publication and new effects. It does not erase original receipts, pretend a process stopped, release an uncertain execution slot, or replenish budget allowance. Changing a condition creates a new immutable version and acceptance decision before an explicit replacement set is selected.

Implement command receipts, immutable records, work changes, and outbox events in the existing engagement transaction. Repeated keys with identical commands return the same result only after fresh authorization; changed payloads conflict. Authorization covers the actual actor, work, condition artifact, acceptance record, and original source. Readers, downloads, events, execution-context materialization, and evidence reads retain that provenance check after source revocation.

### Authority checks and verified loaders

Pure operations include `assertAcceptedRequirement`, `assertAcceptedRequirements`, `createBusinessBinding`, `assertCurrentBusinessBinding`, `assertHistoricalBusinessBinding`, `assertRequirementContext`, and `assertBusinessEvidence`, plus an extension to `assertAcceptance` that receives the actual accepted condition records. An ID list, supplied digest, or boolean `accepted` flag is not sufficient input to an authority check. Infrastructure remains responsible for loading immutable records and proving current visibility.

The trusted loader calls async `verifyRequirementRecords` to hash actual condition/source artifact bodies with WebCrypto and validate their records. Its result carries the two computed `bodyDigests` alongside the immutable records; those observations are not accepted from public commands. Synchronous acceptance checks consume this verified record set so existing synchronous work transitions remain usable. Async engineering eligibility independently recomputes those bodies before checking the work/spec binding and mandatory context. No custom cryptographic primitive or native runtime is introduced.

## Delivery and evidence separation

New delivery jobs, development-integration authorizations, and staging authorizations carry `businessBinding`. Preserve the existing top-level delivery `requirementVersions`, `planRevision`, and `policyVersion` as explicitly protected-profile bindings for compatibility with the tested adapters; their values must come from that profile rather than overwrite the work. Human-facing DTOs and labels distinguish the two sets.

Every fresh document or engineering admission must contain the selected accepted business binding and condition bodies. Every fresh build, integration, or staging effect must carry and validate the same relevant business binding, current work revision/policy, accepted condition records, original source visibility, and the existing exact artifact, repository, environment, grant, reservation, and fencing bindings. A failed-build retry preserves the original business binding; it cannot inherit newly selected requirements while retaining an older candidate.

Evidence gains an explicit server-assigned purpose:

| Purpose | What it can establish |
| --- | --- |
| `business-acceptance` | A result for one exact condition version, condition digest, and acceptance identity against one exact candidate artifact ID/digest. The initial evaluator is a human review with an explicit observation and environment. |
| `protected-delivery` | Results of the operator-controlled build or deployment profile against its exact candidate/output/profile. These can support development integration or staging policy but cannot substitute for business-condition evidence. |
| Missing purpose on an old row | Unclassified historical evidence. It remains readable under current authorization and is not automatically promoted to either new purpose. |

The existing `requirementVersion` field can remain the exact selected condition version ID on business evidence; add its requirement digest and acceptance ID. Purpose and evaluator identity are determined by the authorized API path, not accepted as arbitrary caller assertions. Protected service credentials cannot mint human review evidence, and a human review cannot claim to be an automated protected test.

### Independent customer acceptance

Customer acceptance requires independent passing business evidence for every current selected condition, the exact current deliverable, current work/plan/policy, and an explicit human deliverable decision. Existing independence checks still exclude the artifact author, every recorded artifact contributor, and the assignee. Human authorship or acceptance of the condition does not exempt that person if they also contributed to the implementation. Incomplete implementation attribution cannot be repaired by selecting a new requirement.

Development integration, staging authorization, preview access, and customer acceptance remain distinct decisions. A human may approve staging after the fixed protected profile passes while business conditions still await review; the UI must show that pending state. An available interactive preview is a place to collect observations, not implicit evidence that every condition passed.

## Historical records and observation

`businessBinding` is optional when parsing old stored jobs and authorizations, and mandatory when creating fresh ones or authorizing fresh effects. Do not infer a historical business set from a work row that earlier delivery code may already have overwritten. Do not relabel old static-check evidence, synthesize old acceptance decisions, or treat an old source document's acceptance as an extracted condition decision.

New customer acceptance and new effects without explicit accepted business bindings fail with an actionable legacy-state reason. Recovery requires a human to create and accept the intended condition, select it explicitly, and admit a new execution or delivery intent. That is a new decision with new evidence requirements, not a silent historical migration. Old customer decisions remain historical records and are not retroactively presented as satisfying this stronger policy.

Existing authorized reads and previews may continue for confirmed historical releases. Observation may inspect an uncertain original operation using its exact persisted historical intent, source visibility, target/configuration, and separately bounded observer reservation. It cannot dispatch the effect again. Observation retains an original business binding when present, but does not require that binding to remain the current work set; a later amendment cannot prevent truthful inspection of an old operation.

Missing old business bindings do not grant fresh mutation authority, and a missing original target cannot be replaced with a new target to manufacture a negative result.

## Initial product path and required verification

The first complete path is: open an accepted source document, write one reviewable condition, accept that exact version, explicitly select it for work, execute the current document or deterministic engineering profile with both immutable inputs, inspect the resulting deliverable, record independent condition-specific human evidence, and make an explicit customer acceptance decision. The Code and Releases views continue to show protected checks separately. The work evidence form must select and display the exact condition rather than silently choosing the first string identifier.

The verification requirements for this boundary are:

1. The immutable condition artifact body/digest and source body/digest reach actual execution context; mismatched bodies, opaque-ID-only context, truncated conditions, and merely proposed versions are rejected.
2. Selecting a replacement version advances work revision and fences stale effects without changing old artifacts, decisions, evidence, receipts, or charged allowance. Failed-build retries cannot substitute a new business set.
3. Build admission preserves work conditions and business plan/policy. Protected checks pass while customer acceptance remains pending until every selected condition has qualifying evidence.
4. Static evidence, unknown legacy evidence, wrong condition digests, wrong acceptance identities, missing conditions, and evidence for a prior deliverable cannot establish customer acceptance.
5. An implementation author, contributor, or assignee cannot independently verify their own deliverable, including when that person also proposed or accepted its condition.
6. Source revocation or audience narrowing removes access to derived condition artifacts, jobs, context, and evidence through the shared authorized paths. A cached successful command does not bypass current access.
7. Duplicate commands and concurrent selection/acceptance attempts produce one immutable result or a revision conflict. A condition acceptance cannot impersonate another participant or imply deliverable acceptance.
8. Legacy reads, existing preview access, and exact historical observation remain available under current authorization; new unbound effects and new legacy acceptance fail. Observation after an amendment never re-dispatches the old effect.
9. A configured local engineering/build flow and browser story show the condition text actually used in context, separate protected checks, explicit human review, and unchanged pending customer acceptance after staging. Protocol fixtures remain labeled separately from actual execution evidence.

Live attributed proposals remain the subsequent document slice. They require a shared canonical Yjs merge/materialization transaction, one-span relative anchors, immutable proposal decisions, deletion-aware durable frontiers, source authorization, and broadcast only after persistence. Applying a draft proposal must not amend an accepted requirement or accepted deliverable automatically. Native adapter conformance, model-based extraction, automatic business-condition evaluators, and the full architecture remain outside this initial profile.

## Recorded verification

The [fresh configured service record](../../artifacts/business-acceptance-verification-fresh.json) passed in 45.944 seconds. It includes exact condition/source bodies in the actual engineering context, protected-only acceptance denial, the real candidate/build/integration/staging path, and actual preview interaction/navigation without page errors. Customer acceptance stayed pending after staging, then a separate attributed synthetic review and decision completed the work. No model, native account, external deployment, or real client approval occurred.

The [resumption record](../../artifacts/business-acceptance-resumption-verification.json) passed in 15.629 seconds with identical operation, evidence, decision, and charged-allowance identities. The primary path charged 300 seconds and two attempts across four reservations, then returned active reservations to zero. These are conservative allowances, not measured infrastructure costs.

`pnpm check` passed 352 tests and strict checks/builds across 14 packages and the operator scripts. The 93-test API suite passed on real PostgreSQL with files run serially and a 15-second per-test timeout; two additional real-Docker checks passed. The source-fingerprinted installation proof passed 130 focused tests. The fresh configured browser scenario passed in 68.060 seconds (68.725463 seconds total). The [complete browser suite](../../artifacts/business-acceptance-browser-full.json) passed all 11 scenarios in 119.787136 seconds, with no failures, flakes, or skips. The prior engineering milestone remains historical evidence. The [operator runbook](../local-business-acceptance.md) records installation and recovery limits.
