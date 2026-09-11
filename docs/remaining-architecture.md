# Remaining architecture work

[Documentation](README.md) · [Architecture](README.md#architecture-and-implementation) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [1. General engineering through an enforced runtime adapter](#1-general-engineering-through-an-enforced-runtime-adapter)
- [2. Bounded participation and reviewed delegation](#2-bounded-participation-and-reviewed-delegation)
- [3. Scoped ingestion and the first real connector](#3-scoped-ingestion-and-the-first-real-connector)
- [4. Accepted design and discipline-specific deliverables](#4-accepted-design-and-discipline-specific-deliverables)
- [5. Concurrent integration and health-checked release](#5-concurrent-integration-and-health-checked-release)
- [6. Private team installation and scoped client review](#6-private-team-installation-and-scoped-client-review)
- [7. Certified enterprise platform engagements](#7-certified-enterprise-platform-engagements)
- [8. Coordinated data lifecycle and recoverable upgrades](#8-coordinated-data-lifecycle-and-recoverable-upgrades)
- [9. Sustained policy and outcome reporting](#9-sustained-policy-and-outcome-reporting)
- [10. Supported release and independent operator acceptance](#10-supported-release-and-independent-operator-acceptance)
- [Sequence after ADR 0010](#sequence-after-adr-0010)

</details>

This roadmap maps the [architecture](../Coform-Architecture.md) to ten remaining delivery slices. It sequences the unfinished product; the [implementation status](implementation-status.md) remains the evidence record for completed work.

<details>
<summary><strong>Baseline architecture milestone · ADR 0010</strong></summary>

The latest closed architecture milestone is [ADR 0010: durable dispatcher progress](adr/0010-durable-dispatcher-progress.md). Its [installation record](../artifacts/dispatcher-installation-verification.json) binds 665 source checks, strict checks/builds across 15 packages, 183 PostgreSQL cases, the 136-case engineering boundary proof, three actual recovery stories and all 49 browser/service scenarios to the installed source/image. Consumer progress, retained business operations and acceptance records survived upgrade and restart without an allowance-policy change. Reproduce the isolated budget restart, accepted-start ambiguity and queued-authority stories with `pnpm verify:dispatcher`. The preceding [ADR 0009 installation](../artifacts/dependency-installation-verification.json) remains historical evidence. Closing these bounded local gates does not complete the broader architecture below.

</details>

| Architecture stage | Existing foundation | Remaining scope |
| --- | --- | --- |
| A — Executable foundation | Durable authorized collaboration and bounded restart evidence | Preserve these guarantees across upgrades and the full failure matrix |
| B — Shared intelligence and execution | Attributed documents/proposals, accepted conditions, scoped context, grants and reservations | General specialist execution, live adapter conformance, ingestion and bounded participation |
| C — Complete engagement path | Synthetic condition-to-code flow using real Git, Docker, verification, integration and staging | Multi-discipline client engagement, general engineering/design, concurrent integration and release health |
| D — Enterprise environments | Local repository and Linux build interfaces | Actual connectors, Windows runners and certified CMS/version fixtures |
| E — Sustained operation | Engagement allowances, unknown-money holds and admission resumption | Hierarchical budgets, scheduling policy, sustained performance and measured outcomes |
| F — Commercial release | Compose setup and local operator runbooks | Team onboarding, data lifecycle, supported upgrades and independent operator acceptance |

## 1. General engineering through an enforced runtime adapter

Add a provider-backed engineering profile and bounded tool loop around the existing workspace broker, checkpoints and repository candidates. Current engineering execution is an explicitly deterministic fixture; document preparation/suggestions already have a provider path that blocks when unconfigured. Certify each native profile separately.

**Depends on:** the completed ADR 0010 boundary and existing context, grants, budgets and broker authority.

**Gate:** useful code from an actual provider passes independent build/behavior checks; out-of-scope tools fail before effects; stale fences, cancellation and lost invocation state cannot produce an unaccounted repeat. Native certification additionally requires actual filesystem/network enforcement and resume-failure recovery.

**External prerequisites:** approved model credentials and a bounded evaluation budget; a supported account for each native profile. Injected tests cannot certify live execution.

## 2. Bounded participation and reviewed delegation

Connect mentions and assignments to durable causal requests, role/capability selection, reviewed plan proposals and explicit delegation mandates. Reuse completed dependency-plan and handoff behavior. Wire the existing pure participation/delegation policies into executing boundaries, including parent/child reservations.

**Depends on:** slice 1 for useful live specialists; aggregate budget enforcement must accompany delegation.

**Gate:** one request yields a bounded response; duplicate events and agent replies cannot create loops; child grants remain subsets; whole-tree limits and human takeover fence every affected attempt. Changed sources require explicit amendments.

**External prerequisites:** none for policy/protocol proof; model access for meaningful live specialist evaluation.

## 3. Scoped ingestion and the first real connector

Start with a GitHub sandbox binding and one document format, then add Azure DevOps under the same contracts. Extend current context provenance with immutable ingestion revisions, useful authorized retrieval, mapped-field authority, webhook deduplication, outbound journals and reconciliation.

**Depends on:** existing source authorization; can proceed alongside slices 1–2.

**Gate:** actual duplicate/out-of-order deliveries do not duplicate work; conflicting edits remain visible; expired access and rate limits produce recoverable blockers; uncertain outbound effects reconcile; source revocation removes derived access before retrieval/publication.

**External prerequisites:** an approved test organization/repository and supported document source. Static payload fixtures establish contract behavior only.

## 4. Accepted design and discipline-specific deliverables

Add functional design alternatives and exact accepted prototype versions, alongside capability and acceptance profiles for discovery, strategy, architecture and delivery management. Existing documents and conditions provide the versioning foundation; a generic generated document does not certify every discipline.

**Depends on:** slices 1–3 and existing independent evidence/decision rules.

**Gate:** two people compare interactive alternatives; the selected version remains bound through code and evidence; actual responsive/accessibility checks pass; stale approvals fail. Strategy artifacts distinguish sourced assumptions and measurement plans from observed business impact.

**External prerequisites:** authorized briefs/assets and stakeholder review, plus credentials for whichever generating adapters are evaluated. Local prototypes need no external hosting.

## 5. Concurrent integration and health-checked release

Extend existing Git compare-and-swap, protected static builds and staging receipts to parallel candidates, an integration queue, explicit conflict/rework, a real application build profile and protected behavior/accessibility/security checks. Add one configured deployment adapter with health checks and supported recovery.

**Depends on:** slices 1 and 4; slice 3 where repositories/targets are remote.

**Gate:** overlapping changes produce a real conflict or reviewed merge; verification binds the integrated candidate; changed heads/conditions invalidate evidence; generators cannot weaken checks; failed health checks record actual target state and verified recovery. Release remains separate from customer acceptance.

**External prerequisites:** local repositories/containers suffice initially; external deployment needs approved credentials and a disposable representative target. Client claims require actual authorized stakeholders.

## 6. Private team installation and scoped client review

Add supported OIDC/TLS onboarding, invitations, role administration, scoped guest review, notification preferences and clear provider/runner readiness. Separate installation/migration privileges from routine runtime database authority.

**Depends on:** existing privacy boundaries; can progress alongside slices 1–5.

**Gate:** a second operator starts a fresh team without seed-token shortcuts; logout/revocation deny API, SSE, Yjs and asset access; guests can review exact permitted outcomes without unrelated history. Setup never grants business acceptance authority.

**External prerequisites:** a test identity provider, deployment/TLS configuration and representative reviewers. One local identity-provider fixture does not certify all enterprise providers.

## 7. Certified enterprise platform engagements

Certify a declared Sitecore or Umbraco version first, then prove the other supported pack independently. Add required Windows execution, tool inventories, licensed prerequisites, versioned capability packs, CMS discovery/deployment and explicit migration/cutover handling where applicable.

**Depends on:** slices 3, 5 and 6 plus enforced runtime capabilities.

**Gate:** actual advertised OS/platform versions build, deploy and recover; absent licensed tools produce precise blockers; authorization/synchronization failures remain recoverable. Avoid claims covering untested historical versions.

**External prerequisites:** appropriate Windows runners, licenses, authorized client repositories/content and environment credentials.

## 8. Coordinated data lifecycle and recoverable upgrades

Coordinate PostgreSQL, outbox/Yjs state, blobs, Temporal, runtime journals, Git intents/objects and staging in backup/restore, migration, export, deletion and retention procedures. Existing process resumption does not establish a complete restore.

**Depends on:** the durable stores; slice 6 defines the supported topology, while connectors add external inventories. Local work can start early.

**Gate:** restore an uncertain in-flight operation without repeating it or losing evidence; missing intent fails closed; deletion covers derived records/caches and documented backup expiry; rehearse failed upgrades and measure recovery-point/time results.

**External prerequisites:** none for local proof; remote backup and connector retention require their actual accounts and policies.

## 9. Sustained policy and outcome reporting

Extend reservations and the durable dispatcher with priority/due-date/critical-path policy, fairness, resource matching, hierarchical limits and bounded history management. Add observed provider usage, explicit unmeasured infrastructure costs and accepted-outcome/operator-time reporting. Evaluate capability changes on representative and held-out authorized cases before promotion.

**Depends on:** slice 2 for delegated accounting, slices 1/4/5 for meaningful outcomes and slice 8 for recovery.

**Gate:** declared concurrent load respects full-tree limits; unknown costs remain holds; backlog/faults do not double-admit work. Measure the architecture's update, runner-failure and ordinary-metadata latency targets under a stated workload; report failures, rework and accepted work per human hour.

**External prerequisites:** local load proof needs none; billing and useful outcome claims need real usage and representative engagements.

## 10. Supported release and independent operator acceptance

Turn the installation/runbooks into supported versions/topologies, upgrades, diagnostics, connector/capability extension guidance and an explicit support/entitlement model. Commercial terms remain an owner decision.

**Depends on:** slices 1–6 and 8–9 for the general product; slice 7 for advertised enterprise support.

**Gate:** an independent operator completes installation, the multi-discipline accepted release, health/recovery and export/restore from documentation, without seeded success. Exercise the applicable architecture §25 failure matrix and record interventions.

**External prerequisites:** a separate operator, authorized stakeholder fixtures, accounts for advertised capabilities and commercial ownership decisions.

## Sequence after ADR 0010

Prioritize general engineering alongside the local parts of team installation and coordinated restore. Add participation and ingestion to ground useful specialist work, then design and broader integration/release verification. Schedule enterprise packs when their licensed fixtures are available; measure sustained outcomes on the resulting real work before independent release acceptance. Preserve the already completed collaboration, business acceptance, proposal execution, discussion, prerequisite and local delivery boundaries throughout.
