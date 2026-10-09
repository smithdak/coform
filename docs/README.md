# Coform documentation

<p align="center">
  <img src="assets/readme-banner.svg" alt="Coform — Shared work. Clear decisions." width="1200" />
</p>

<p align="center">
  <strong>Understand the product. Run the workspace. Follow the evidence.</strong><br />
  A guide to Coform’s product direction, local operations, and architecture decisions.
</p>

<p align="center">
  <a href="../README.md">Repository</a> ·
  <a href="#product-and-design">Product &amp; design</a> ·
  <a href="#setup-and-operations">Setup &amp; operations</a> ·
  <a href="#architecture-and-implementation">Architecture</a> ·
  <a href="#ux-and-verification-records">Verification</a>
</p>

---

## Choose a starting point

| I want to… | Start here |
| :--- | :--- |
| Understand who Coform serves and how it works | [Product brief](../PRODUCT.md) |
| Try the workspace locally | [Quick start](../README.md#run-locally), then [local development](local-development.md) |
| Install a private team | [Release packaging](release-packaging.md), [private storage](private-team-storage.md), then [OIDC onboarding](team-onboarding.md) |
| Connect a coding agent and start a private session | [Native session setup](native-harness.md) |
| Find out what is implemented and verified | [Implementation status](implementation-status.md) |
| Plan the next implementation slice | [Remaining architecture](remaining-architecture.md) and [build order](implementation-plan.md) |
| Understand a technical decision | [Architecture decision index](adr/README.md) |

> [!NOTE]
> The architecture describes the intended product. Setup guides describe supported local profiles. Verification records describe specific source and installation checkpoints; historical counts and images are not current measurements. Use [implementation status](implementation-status.md) to locate the current evidence and unfinished release gates.

## Product and design

| Document | What you’ll find |
| :--- | :--- |
| [Product brief](../PRODUCT.md) | Audience, workspace behavior, voice, and current product priorities |
| [Design system](../DESIGN.md) | Colors, typography, layout, component rules, and journey continuity |
| [Product architecture](../Coform-Architecture.md) | The complete intended product, system boundaries, execution contracts, and release gates |

## Setup and operations

### Start and configure the workspace

| Guide | Use it for |
| :--- | :--- |
| [Local development](local-development.md) | Node/pnpm setup, collaboration, Compose installation, and verification commands |
| [Native sessions](native-harness.md) | Registering repositories, connecting subscriptions, approvals, sharing, and recovery |
| [Execution allowance](execution-limits.md) | Inspecting shared runtime, attempt, and monetary limits without resetting usage |
| [Client plugins](plugins.md) | Installing agency teams, workflow templates, and approved tool integrations |
| [Durable dispatcher](local-dispatcher.md) | Stable consumer identities, coordinated upgrades, and isolated recovery checks |
| [Supported schema upgrades](supported-upgrade.md) | Forward migration, rollback on failure, interrupted startup rehearsal, and installed-upgrade limits |
| [Reviewed application upgrades](application-upgrade.md) | Exact old/new image checkpoints, maintenance verification, explicit promotion and fenced restore eligibility |
| [Recovery inventory](recovery-inventory.md) | Private snapshots of actual Compose and host-service settings, mounts and identities |
| [Fresh private storage](private-team-storage.md) | Operator-owned application stores, exact retries and a complete install-to-removal rehearsal |
| [Document and shared-response provider](document-provider.md) | Fresh scoped agent registration, runner-only credentials, immutable attempts and separate allowance decisions |
| [ChatGPT subscription setup](subscription-setup.md) | Owner sign-in, account model selection, protected worker setup and explicit consent for shared work |
| [First provider registration](provider-engineering.md) | Real team identities, disabled preparation, separate account conformance and reviewed engineering configuration |
| [First delivery registration](provider-delivery.md) | Current engineering journal and repository, protected application checks, separate staging configuration and human delivery decisions |
| [Private HTTPS staging](private-delivery-proxy.md) | Separate preview hostname, scoped secure cookies and desktop/mobile revocation checks |
| [Coordinated backup](local-recovery.md) and [activation](recovery-activation.md) | Quiesced archives, exact same-release restoration, current authority and interrupted recovery |
| [Recovered container launch](container-recovery-launch.md) and [successor inventory](recovery-successor-inventory.md) | Reviewed immutable core images, current restored topology and a subsequent backup |
| [Retention and decommissioning](retention-and-decommission.md) | Reviewed operational removal, preserved archives and delivered outputs, and interrupted cleanup |
| [Realtime document recovery](realtime-recovery.md) | Bounded shutdown, durable saves, uncertain outcomes and current-access reconnect |
| [Private-team release rehearsal](private-team-release.md) | The complete operator/engagement walkthrough, evidence record, supported profile, and open release gates |
| [Private-team browser checkpoint](browser-release-checkpoint.md) | Realistic history, narrow layouts, keyboard use and failed-request recovery |
| [HTTPS collaboration rehearsal](private-proxy-verification.md) | Secure sessions, live events, shared editing and revocation through the documented Nginx proxy |
| [Exact release packaging](release-packaging.md) | Committed-source image builds, trusted-host verification and immutable Compose selection |
| [Concurrent scheduling](scheduling-performance.md) | Declared PostgreSQL/Temporal workload, fairness, shared caps and interrupted runner behavior |
| [Delivery failure matrix](failure-matrix.md) | Executable failure checks and physical Git/staging effect recovery |

### Collaborate and review work

| Guide | Use it for |
| :--- | :--- |
| [Agency teams](agency-teams.md) | Default department leads, specialist teams, client setup and scoped coordination |
| [Review policy](review-policy.md) | Independent agent or human review, explicit assignments and retained acceptance evidence |
| [Document suggestions](local-document-proposals.md) | Saved selections, agent requests, attributed suggestions, and explicit human review |
| [Linked discussion](local-document-discussion.md) | Keeping a document and its originating conversation visible together |
| [Dependency plans](local-dependency-plans.md) | Proposing ordering, reviewing accepted prerequisites, and explicitly starting work |
| [Interactive design review](design-review.md) | Authoring functional alternatives, comparing immutable versions, and binding implementation to the accepted design |
| [Discipline deliverables](discipline-deliverables.md) | Discovery, strategy, architecture and delivery plans with exact source provenance and independent review criteria |
| [Reviewed delegation](reviewed-delegation.md) | Human-reviewed specialist children, shared limits, explicit starts and parent takeover |
| [Engagement reporting](engagement-reporting.md) | Authorized outcomes, usage coverage, rework and attributed effort corrections |
| [Readable engagement export](engagement-export.md) | Permission-checked JSON downloads and the boundaries of portable copies |
| [Live GitHub read verification](github-live-verification.md) | Pinned private source imports, current access checks and bounded real-account evidence |

### Exercise local delivery

Follow the profiles in order when preparing a fresh evaluation installation:

1. **[Delivery](local-delivery.md)** — connect a registered Git repository to an offline build, protected checks, and private staging.
2. **[Engineering](local-engineering.md)** — add prescribed source edits, immutable candidates, and a separate development integration decision.
3. **[Business acceptance](local-business-acceptance.md)** — carry an accepted condition through delivery, independent review, and a separate customer decision.

These profiles use explicitly synthetic content and deterministic engineering fixtures. Their evidence remains distinct from live native subscription execution and real customer acceptance.

## Architecture and implementation

| Document | What you’ll find |
| :--- | :--- |
| [Implementation status](implementation-status.md) | Current checkpoint, supported boundaries, operating limits, and historical evidence |
| [Remaining architecture](remaining-architecture.md) | Ten remaining slices, dependencies, acceptance gates, and external prerequisites |
| [Implementation plan](implementation-plan.md) | Build sequence and checks required before expanding each slice |
| [Architecture decisions](adr/README.md) | Ten records covering persistence, execution, delivery, documents, and scheduling |

### Package and process guides

| Guide | Boundary |
| :--- | :--- |
| [Engineering file broker](../packages/runtime-engineering/README.md) | Bounded file operations, durable workspace state, replay, and publication |
| [Engineering supervisor](../apps/engineering-worker/README.md) | Operator configuration, dispatch, checkpoints, and observation |
| [Delivery adapter](../packages/delivery/README.md) | Git candidates, isolated builds, independent checks, integration, and staging |

## UX and verification records

Read the refinement sequence from newest to oldest. Each report keeps its original source identity, test scope, corrections, and remaining limits.

| Record | Focus |
| :--- | :--- |
| [Guided resolution](ux-guided-resolution.md) | Direct paths through task blockers, agent questions, and build/release recovery |
| [Journey continuity polish](ux-journey-polish.md) | Session reading and return context, document versions, keyboard continuity, and exact build/release handoffs |
| [Overview, Releases, and sidebar](ux-overview-releases.md) | Team attention, focused release collections, and My work beside Channels |
| [Session workspace](ux-session-workspace.md) | Session setup and provider controls, sidebar attention, and compact engineering flows |
| [Unified workspace](ux-unified-workspace.md) | One shared navigation, direct task actions, readable deliverables, and optional session sharing |
| [Cohesion completion audit](ux-cohesion-completion-audit.md) | Reconciled Inbox and panel evidence for the earlier checkpoint |
| [Cohesion refinement](ux-cohesion-refinement.md) | Journey coverage, findings, corrections, and reproducible isolated fixtures |
| [Client spaces and native sessions](client-work-verification.md) | The earlier Team/Work implementation and its verification boundaries |
| [UX/UI workstream](ux-ui-workstream.md) | Original UX requirements, panel/Settings follow-up, and historical checks |
| [Architecture verification history](verification-history.md) | Earlier dispatcher, document, engineering, and business-acceptance milestones |

Machine-readable summaries and manifests live in [`artifacts/`](../artifacts). Raw logs, screenshots, traces, credentials, and runtime stores remain local. References to those captures describe the installation that produced the record.
