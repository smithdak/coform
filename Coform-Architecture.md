# Coform — Shared Workspace and Delivery Architecture

[Documentation](docs/README.md) · [Current status](docs/implementation-status.md) · [Product brief](PRODUCT.md) · [Design system](DESIGN.md)

<details>
<summary><strong>On this page</strong></summary>

- [1. Product decision](#1-product-decision)
- [2. Product boundaries and success measures](#2-product-boundaries-and-success-measures)
- [3. Complete product surface](#3-complete-product-surface)
- [4. Shared workspace experience](#4-shared-workspace-experience)
- [5. Example end-to-end engagement](#5-example-end-to-end-engagement)
- [6. Architectural shape](#6-architectural-shape)
- [7. Technology baseline and rationale](#7-technology-baseline-and-rationale)
- [8. Domain model and ownership](#8-domain-model-and-ownership)
- [9. Work graph and context](#9-work-graph-and-context)
- [10. Agent organization and scheduling](#10-agent-organization-and-scheduling)
- [11. Durable execution and reconciliation](#11-durable-execution-and-reconciliation)
- [12. Runtime and provider strategy](#12-runtime-and-provider-strategy)
- [13. Execution contracts](#13-execution-contracts)
- [14. Isolation, tools, and authority](#14-isolation-tools-and-authority)
- [15. Client environments and platform packs](#15-client-environments-and-platform-packs)
- [16. Connector consistency](#16-connector-consistency)
- [17. Privacy and retention](#17-privacy-and-retention)
- [18. Verification and evidence](#18-verification-and-evidence)
- [19. Evaluation and improvement](#19-evaluation-and-improvement)
- [20. Cost, scheduling, and commercial model](#20-cost-scheduling-and-commercial-model)
- [21. Deployment and operations](#21-deployment-and-operations)
- [22. Repository organization](#22-repository-organization)
- [23. Engineering methodology](#23-engineering-methodology)
- [24. Implementation sequence and acceptance gates](#24-implementation-sequence-and-acceptance-gates)
- [25. Required failure scenarios](#25-required-failure-scenarios)
- [26. Decisions deliberately left to implementation evidence](#26-decisions-deliberately-left-to-implementation-evidence)
- [27. Design review outcome](#27-design-review-outcome)

</details>

> [!NOTE]
> **Design snapshot · 9 September 2026.** This document defines the intended product and its acceptance gates. Use [implementation status](docs/implementation-status.md) for current capabilities and verification; dated technology selections below remain part of the design record.

| Reading path | Sections |
| :--- | :--- |
| Understand the product | [Product decision](#1-product-decision) · [Product surface](#3-complete-product-surface) · [Shared workspace](#4-shared-workspace-experience) |
| Follow the system | [Architecture](#6-architectural-shape) · [Domain ownership](#8-domain-model-and-ownership) · [Work and context](#9-work-graph-and-context) |
| Implement execution | [Durable workflows](#11-durable-execution-and-reconciliation) · [Runtimes](#12-runtime-and-provider-strategy) · [Contracts](#13-execution-contracts) |
| Review boundaries | [Authority](#14-isolation-tools-and-authority) · [Privacy](#17-privacy-and-retention) · [Evidence](#18-verification-and-evidence) |
| Plan delivery | [Operations](#21-deployment-and-operations) · [Release gates](#24-implementation-sequence-and-acceptance-gates) · [Failure scenarios](#25-required-failure-scenarios) |

<details>
<summary><strong>Original design record</strong></summary>

Design date: 9 September 2026  
Revision: Shared human–agent workspace is the primary product surface.  
Status: Proposed architecture, ready to turn into implementation work. This document describes a new product; it does not assert that any component has been built or integration-tested.  
Product name: **Coform**  
Proposed repository name: `coform`  
Positioning: A shared workspace for digital experience teams and their agents.

</details>

## 1. Product decision

Build Coform as a shared TypeScript workspace for digital experience agency teams, where humans and agents participate together in client spaces, channels, conversations, documents, and delivery work. An experienced operator can run an engagement independently, and multiple people can collaborate within that same engagement without changing products or execution models.

Coform owns shared collaboration and the engagement's work, decisions, context, execution, deliverables, and evidence. It connects to the client's existing systems and model providers. Team members can work directly, collaborate with agents, hand work between people and agents, or authorize sustained execution against a delivery plan. Agents contribute across discovery, strategy, business analysis, project management, architecture, design, implementation, quality assurance, release, and ongoing improvement.

The shared workspace is foundational. The engagement cockpit is a view within it. Persistent agent identities, live collaboration, scoped membership, shared deliverables, and team coordination are included in the first complete release. Solo operation is a supported configuration of the team product.

Directed Assembly, Directed Office, and related unfinished repositories are not dependencies, foundations, or prerequisites. Existing proof-of-value work may later contribute useful ideas or isolated code after review; implementation begins from this specification.

Coform has multiple useful capabilities in its first complete release. Implementation is sequenced around shared foundations and end-to-end delivery paths, rather than reducing the product to a single-task assistant.

The business proposition is measurable delivery capacity: more accepted client outcomes per operator, with visibility into cost, time, quality, and interventions. Initial distribution can be through agencies, with private deployments for their clients. A general-purpose company operating system, replacement CMS, and public agent marketplace are separate product expansions, not requirements for this product to deliver an engagement.

## 2. Product boundaries and success measures

| Dimension | Design decision |
| --- | --- |
| Primary users | Digital experience agency teams: delivery leads, strategists, analysts, designers, engineers, architects, and QA specialists |
| Workspace participants | Human members, explicitly identified agent members, scoped client guests, and service integrations |
| Solo operation | One experienced operator uses the same workspace with an agent team |
| Other users | Agency administrator, client stakeholder, and client administrator |
| Unit of value | An accepted deliverable contributing to an agreed engagement outcome |
| Unit of execution | A versioned work item with explicit inputs, expected outputs, acceptance conditions, and authority |
| Commercial unit | Agency workspace plus active client engagements and execution capacity; model costs can remain on client accounts |
| Platform scope | Generic delivery domain with installable platform and discipline capability packs |
| First deployment | Complete private installation supporting concurrent human and agent participants, usable locally or on an agency/client server |
| Product language | All first-party application code, workers, connectors, policy logic, and automation authored in TypeScript |
| Infrastructure | Existing databases, execution engines, operating systems, and client toolchains need not themselves be implemented in TypeScript |

The primary product measure is accepted, suitably classified work per human operating hour. Compare similar work classes; counts of arbitrary tickets are not comparable. Supporting measures are first-pass acceptance, rework, escaped defects, delivery lead time, blocked time, intervention time, model spend, infrastructure spend, and direct delivery margin. Display unknown costs as unknown. Record proposed, estimated, observed, and customer-accepted business outcomes separately.

Capabilities such as strategy and design require appropriate human or stakeholder acceptance. A model's self-assessment cannot establish customer acceptance or demonstrate actual conversion improvement.

## 3. Complete product surface

| Capability | What the system does | First-class output |
| --- | --- | --- |
| Shared workspace | Hosts client spaces, channels, threads, mentions, shared documents, presence, work ownership, and scoped guest collaboration | Durable discussions, attributed edits, shared working artifacts, handoffs |
| Engagement setup | Connects repositories, boards, documents, environments, stakeholders, providers, and budgets; identifies missing access | Engagement charter, environment inventory, readiness report |
| Discovery and business analysis | Investigates the current system, extracts requirements, records assumptions, maps stakeholder needs | Requirements, process maps, acceptance examples, unresolved questions |
| Digital strategy | Researches audiences and competitors, proposes priorities, defines measurable goals and experiments | Strategy brief, hypotheses, measurement plan |
| Architecture | Evaluates constraints, maps dependencies, evaluates alternatives, produces decisions | Architecture views, ADRs, interface contracts, migration plans |
| Product and project management | Maintains backlog, dependencies, capacity, iterations, risks, scope changes, and status | Delivery plan, sprint scope, forecasts, change requests, status reports |
| UX and visual design | Produces journeys, wireframes, visual alternatives, interactive prototypes, and design specifications | Versioned design artifacts, component contracts, stakeholder decisions |
| Engineering | Changes application code and configuration, builds integrations, handles migrations and maintenance | Changesets, previews, implementation notes |
| Quality assurance | Validates requirements through automated checks and independent examination | Evidence bundle, defect records, acceptance report |
| Release and operations | Coordinates approved promotion, checks health, handles incidents, executes supported recovery | Release record, deployment evidence, operational runbook |
| Account improvement | Relates delivery costs and observed results to future work and customer reporting | Outcome report, cost analysis, improvement proposals |

Discovery and implementation can overlap when dependencies permit. Coform supports Scrum-style iterations, continuous Kanban flow, and milestone delivery. It does not simulate ceremonies by making agents talk to one another. Planning uses dependencies, work-in-progress limits, observed throughput, and uncertainty; it does not convert human story points into fictitious agent-hours.

## 4. Shared workspace experience

The primary interface is the team's shared workspace. People and agents have persistent, clearly labeled identities, membership, assigned responsibilities, and accessible activity histories. Agent identity is distinct from the model or runtime used for a particular execution. Being a visible workspace member does not grant an agent the same authority as a human administrator.

| Workspace level | Contents and behavior |
| --- | --- |
| Agency workspace | Team directory, reusable capability definitions, agency knowledge, cross-engagement portfolio views, and internal channels |
| Client space | Explicit client membership, client knowledge, environments, connected systems, and one or more engagements |
| Engagement | Outcomes, delivery plan, documents, boards, decisions, releases, and engagement-specific channels |
| Channel | Persistent shared room for a project or topic, with human and agent members |
| Thread | Focused discussion linked to work, documents, decisions, evidence, and participants |
| Work surface | A collaborative document, board, design, code review, preview, or release view opened beside its discussion |

The default layout has a left navigation rail for client spaces and channels, a central conversation or work surface, and a contextual panel for the selected document, work item, agent execution, preview, or evidence. Each engagement offers Conversation, Board, Documents, Designs, Code, Releases, and Overview views over the same underlying records. Members can keep a discussion and its artifact visible together.

Suggested channel templates include `#general`, `#discovery`, `#strategy`, `#design`, `#engineering`, `#qa`, and `#releases`; teams can rename, merge, or omit them. Membership and visibility are explicit. A client-facing review room is a separately scoped room, not a filter that accidentally exposes internal conversation history.

Human and agent members can be mentioned, assigned work, invited to an authorized room, asked for feedback, and involved in a handoff. An agent can answer in a thread, prepare a document, suggest a board update, publish an authorized progress card, or start an execution within its mandate. People can edit the same documents, change a task's owner, intervene in an execution, and complete work themselves. Every authored message, edit, tool action, and handoff retains attribution.

An agent profile exposes role, installed capability versions, responsible human/team, current availability, and allowed participation modes. Agent identities can persist across sessions while execution instances remain bounded and replaceable. Private direct messages and shared channels use different context scopes; an agent's memory is partitioned by scope and cannot carry private messages into a public answer.

Create an executable work item from a conversation through a structured proposal or a clear authorized request. Preserve the source message revision and thread reference. A brief answer need not create a project task; multi-step work with side effects receives a tracked execution. Editing a message after execution starts creates a proposed amendment, not a silent change to accepted requirements. Reactions and casual agreement do not substitute for a version-bound decision.

Agents respond to mentions, explicit assignment, or configured event subscriptions. They do not all respond to every message. Enforce conversation/run identifiers, causal depth limits, and topic budgets so an agent reply cannot trigger an uncontrolled chain of agent replies. Use a designated responding agent per request where appropriate. Consolidate progress into an updating card with expandable detail and a final result; urgent blockers can generate a distinct notification.

Presence shows who is viewing or editing an artifact and whether an agent is active, waiting, or idle. Agent execution status comes from the runner; do not fabricate human-like online activity. Notifications include mentions, assignments, decisions, blockers, and chosen digests, with individual preferences and shared subscription policy.

The engagement overview retains delivery and economic visibility: what is progressing, what needs a decision, what is blocked, what is ready for review, and how the engagement is performing against its objectives and budget. Work items link the brief, dependency view, relevant files, live execution, preview, changes, evidence, and decision history.

Onboarding creates a workspace, invites human members, configures agent identities, creates client spaces and engagement rooms, connects allowed systems, installs capability packs, checks environments, and establishes the operating mandate. One-person installations use exactly this model. Useful discovery can begin while unresolved access appears as a dependency.

### Shared editing and authoritative decisions

Use Tiptap/ProseMirror with Yjs for collaborative rich-text documents and a self-hosted Hocuspocus service for synchronization. Yjs supplies concurrent document merging; Hocuspocus supplies a synchronization framework. Their presence features represent transient awareness, not authenticated identity or business authority. [Hocuspocus overview](https://tiptap.dev/docs/hocuspocus/getting-started/overview), [Yjs awareness](https://docs.yjs.dev/getting-started/adding-awareness).

Persist document updates and snapshots in the private installation. Distinguish optimistic changes, synchronized changes, and durable save confirmation. If a synchronization framework broadcasts before its persistence hook completes, that broadcast cannot count as a durable save receipt. Accepted document versions are materialized from a confirmed update frontier and stored as immutable ArtifactVersions.

Agents normally propose attributed, anchored patches against a document revision. A grant may allow direct edits to specified draft documents. The document service applies patches and records the agent identity; agents cannot send arbitrary authenticated CRDT updates as another participant. If an anchor is stale, rebase the proposal or request review. Concurrent text merging does not establish semantic agreement or invalidate the need for requirement/design acceptance.

Boards, permissions, budgets, execution ownership, and approvals remain server-validated transactional records. They do not use last-writer-wins document merging. Human and agent assignments use the same WorkItem model, with a named accountable owner and optional contributors. Taking over active work cancels or fences its previous execution before handing over write authority.

Local document caching/offline edits are optional per client policy. Reconnecting clients must pass current membership and document authorization before submitting queued changes. Permission revocation closes active subscriptions and blocks future reads/writes. Deletion and retention include collaboration updates, snapshots, comments, attachment copies, search indexes, and permitted browser caches.

### Multi-person acceptance story

A strategist posts a campaign brief in the client's discovery channel and mentions the analyst agent. The agent prepares a linked requirement document. A human analyst edits it while a designer and design agent explore an approved direction. An architect resolves an integration question in the same thread. The engineering agent takes assigned implementation work while a human engineer handles an adjacent integration.

QA reports evidence against the integrated candidate. A scoped client guest reviews the preview and records the required decision. The release agent executes the authorized promotion and posts the release record back to the channel.

All participants see the same permitted work and accepted versions. The conversation, board, documents, previews, and release are connected views of that engagement.

## 5. Example end-to-end engagement

Example: modernize a client's campaign publishing workflow and deliver its next campaign.

1. The operator specifies the business objective, due date, budget, affected properties, and stakeholders.
2. Discovery reads the existing content model, repository, deployment process, analytics definitions, and relevant project documents. Unknowns become tracked questions.
3. Strategy proposes a measurable launch objective. Business analysis creates requirements and examples. Architecture maps changes to existing systems.
4. Design generates alternatives and an interactive prototype. A stakeholder decision selects and versions the direction.
5. The planner produces a dependency graph. Independent frontend, content transformation, test preparation, and reporting work can proceed concurrently.
6. Engineers work in isolated workspaces. Contract changes and shared-file conflicts are coordinated through explicit dependencies.
7. Verification evaluates the integrated result against the accepted requirements and design. Failed conditions generate linked rework with a bounded budget.
8. The release workflow checks the actual changeset, evidence, environment, and authority before promotion.
9. Operations observes deployment health. The outcome report distinguishes successful delivery from any later business effect that still needs measurement.

This is the first full-product acceptance story: multiple disciplines producing a released and verified outcome through one connected system.

## 6. Architectural shape

Use a modular monolith for the business application, with a real-time collaboration service, separate durable workflow workers, and isolated execution runners. Modules own their data and expose commands and queries. Splitting deployment processes for synchronization, isolation, and long-running work does not require a microservice per discipline.

```mermaid
flowchart TB
  UI["Shared human and agent workspace"] --> API["Application API"]
  UI --> LIVE["Channels and shared editing"]
  LIVE --> DB["Business records and outbox"]
  API --> LIVE
  API --> DB
  DB --> FLOW["Durable delivery workflows"]
  FLOW --> RUN["Runtime adapters and runners"]
  RUN --> TOOLS["Authorized tools and client systems"]
  RUN --> VERIFY["Independent verification"]
  VERIFY --> DB
  RUN --> ART["Versioned artifacts and context"]
  ART --> DB
  FLOW --> API
```

The control plane owns workspace membership, collaboration records, engagement state, scheduling, policies, decisions, and visibility. The collaboration service handles room subscriptions, presence, and document synchronization; it cannot bypass domain authorization. The execution plane performs model calls, code and browser work, builds, tests, and connector operations. Client data, including all of these services, can remain within a private deployment. A future hosted management plane must not silently turn private installations into a centralized client-data service.

## 7. Technology baseline and rationale

Versions below are source-checked design baselines as of the design date. Pin exact compatible patch versions and image digests during bootstrap; the combined stack still needs an integration smoke test.

| Layer | Selection | Reason |
| --- | --- | --- |
| Language | TypeScript 7, strict mode, ESM | Current released compiler; shared contracts across application and workers |
| Production JavaScript runtime | Node.js 24 LTS | Supported production release line and broad SDK/native-module compatibility |
| Workspace and build | pnpm workspaces, Turborepo | Reproducible dependency graph, affected builds, explicit package boundaries |
| Frontend | Current stable React, Vite, TanStack Router and Query | An interactive, typed application without coupling job lifetime to rendering |
| UI foundations | Accessible headless primitives, CSS design tokens, reusable application components | Keyboard support and consistent interaction without prescribing a marketing theme |
| API | Hono on Node, REST/OpenAPI, Zod schemas, SSE | Explicit external contracts, typed validation, resumable progress streams |
| Real-time collaboration | Authenticated WebSockets, room subscriptions, ephemeral presence | Live channels, shared work updates, and participant awareness |
| Collaborative documents | Tiptap/ProseMirror, Yjs, self-hosted Hocuspocus | Concurrent rich-text editing and attributed document proposals |
| Durable coordination | Temporal with its TypeScript SDK | Timers, retries, signals, child workflows, and long-lived process coordination |
| Agent primitives | AI SDK 7 for model/tool loops; native adapters for established coding runtimes | Model portability with access to native runtime capabilities |
| Data | PostgreSQL 18, Drizzle, SQL migrations | Transactional records, outbox, typed queries, relational graph, and search |
| Retrieval | PostgreSQL full-text search; pgvector when embedding retrieval improves measured relevance | Start with one searchable store; evaluate retrieval quality before adding services |
| Artifacts | Filesystem blob adapter locally; customer-selected S3-compatible storage privately/hosted | Immutable versioned content outside workflow payloads |
| Authentication | OIDC authorization-code flow with PKCE through the customer's identity provider | Private enterprise identity without inventing a password system |
| Authorization | Central typed policy service, RBAC plus resource attributes and explicit execution grants | Consistent rules for humans, agents, and connectors |
| Observability | OpenTelemetry to a customer-controlled collector; structured redacted logs | Useful operational diagnosis without vendor collection of client work |
| Verification | Vitest for focused domain tests, fast-check for invariants, Playwright for browser behavior, real-service integration tests | Test failure behavior and product outcomes rather than mirroring implementation |
| Packaging | Versioned OCI images, Compose for local/private single-host installation; TypeScript runner distribution | One product usable on a development machine and in enterprise infrastructure |

### Technology source notes at the design date

Microsoft released TypeScript 7 on 8 July 2026. Its native compiler changes tooling integration considerations; validate tools that depend on the compiler API rather than assuming all TypeScript 6 plugins work unchanged. [TypeScript 7 announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/).

Node's current download page lists 24.21.0 as LTS and 26.8.1 as Current. Choose the latest patched 24.x baseline and reassess 26 when it reaches LTS and dependencies are certified. Bun can be assessed later; a second runtime is not required for the architecture. [Node downloads](https://nodejs.org/en/download).

The AI SDK package inspected during this design was `ai@7.0.94`, with Node >=22 declared. Its bundled documentation describes ToolLoopAgent, HarnessAgent, runtime context, tool context, and telemetry. API-driven specialists use ToolLoopAgent; harness-backed coding uses the native runtime's loop. The application owns the portable execution contract. [AI SDK agent documentation](https://ai-sdk.dev/docs/agents/overview).

Effect 4 is a release candidate in the current official material reviewed. It is an evaluation option for worker resource management, not a mandatory core dependency. The baseline uses explicit services, discriminated error unions, AbortSignal, and scoped cleanup. Adopt Effect only if a bounded comparison demonstrates reduced failure complexity; Temporal remains the sole durable workflow authority. [Effect 4 release candidate](https://effect.website/blog/releases/effect/40-rc).

## 8. Domain model and ownership

| Record | Meaning and ownership |
| --- | --- |
| Organization | Agency or enterprise security and commercial boundary |
| Workspace | Shared team environment within an organization |
| Actor | Authenticated participant identity, explicitly typed as human, agent, or service |
| AgentIdentity | Persistent visible agent member, separate from its capability versions and individual runs |
| Membership | Scoped role and access for a participant, with revision and revocation state |
| Client | Account with its own data and visibility boundaries |
| ClientSpace | Client-specific workspace partition with explicit membership and connected engagements |
| Engagement | Objective, scope, mandate, budget, participants, connected systems |
| Channel / Thread | Scoped shared conversation and a focused discussion with linked work |
| MessageRevision | Attributed message body and revision, attachments, references, and causal metadata |
| SharedDocument | Mutable collaborative draft with durable updates, snapshots, and accepted ArtifactVersions |
| DocumentProposal | Attributed human or agent edit suggestion tied to a draft revision and stable anchors |
| ParticipationSubscription | Bounded rules for notifications and agent responses to selected events |
| Handoff | Transfer of responsibility with source/target actors, context, artifacts, and execution fencing |
| Outcome | Desired result, measurement method, baseline, observation window |
| Requirement | Versioned condition a deliverable must satisfy |
| WorkItem | Deliverable-oriented task, dependencies, acceptance conditions, status |
| PlanRevision | Immutable scheduling and decomposition proposal with accepted revision |
| CapabilityVersion | Signed/configured instructions, tools, schemas, evaluators, compatibility |
| AgentRun | A durable logical execution with one or more attempts and runtime sessions |
| Decision | Scoped authorized choice tied to exact versions and evidence |
| ArtifactVersion | Immutable body reference, digest, provenance, audience, source version |
| Evidence | Verification result bound to a requirement, artifact digest, environment, and evaluator version |
| Release | Target, changeset, build digest, evidence, deployment receipts, observed health |
| ConnectorBinding | Scoped access to a named external system, with field ownership and sync policy |
| CostEntry | Metered or estimated model, infrastructure, human, and support cost |
| Operation | Journaled external action with idempotency key and reconciliation state |

PostgreSQL is authoritative for business records, accepted artifacts, permissions, and decisions. Temporal is authoritative for process execution, durable waits, retry scheduling, and workflow continuation. The UI reads business projections with a sequence watermark; it can separately inspect live execution status.

Channel messages are durable records. Presence and typing/viewing indicators are ephemeral. A shared document's durable CRDT update history and snapshots are authoritative for its mutable draft; an accepted ArtifactVersion is an immutable checkpoint. The server verifies that a snapshot was durably saved before binding a decision to its digest.

All business changes pass through the same domain command handlers, whether initiated by a human, agent, webhook, or Temporal activity. Commands enforce aggregate versions and emit outbox events in the same database transaction. Workflow code never directly mutates tables or calls a model.

The event journal supports traceability and projection updates. This is not full event sourcing of every entity: ordinary relational current-state records remain the normal query model. Raw model streams are not business events.

Persist a message or domain update before acknowledging its durable receipt and publishing its outbox notification. Reconnecting subscribers use authorized cursors to recover missed durable events. Room subscription permission is checked at connection, subscription, and mutation time, and reevaluated when membership changes. A WebSocket room name or CRDT awareness identifier is not an authorization credential.

Use one collaboration instance for an initial private installation. Scale through explicit document ownership/partitioning and a supported Hocuspocus coordination path when needed. Pub/sub is an invalidation/notification mechanism; it is not the durable record. Retain SSE for normalized agent-run streams and WebSockets for bidirectional collaboration, with a single domain event source behind both.

## 9. Work graph and context

Maintain three typed graphs over relational records:

| Graph | Representative edges | Purpose |
| --- | --- | --- |
| Work | depends-on, implements, blocks, supersedes | Plan execution and invalidate obsolete work |
| System | calls, owns, deploys-to, reads-from | Understand change impact and environment constraints |
| Evidence | verifies, derived-from, accepted-by, released-as | Explain completion and trace a result to its sources |

Scheduling dependencies within an accepted plan must form a DAG. Other relationships can contain cycles. Store edge types, source versions, validity, provenance, and confidence where extraction is uncertain. Begin with PostgreSQL joins and bounded recursive queries; move graph workloads to a dedicated engine only after a measured need.

Context assembly follows an explicit order: applicable policy and mandate, accepted work specification, necessary dependencies, selected source documents/code, prior decisions, relevant previous failures, and the bounded execution history. Use lexical search, structured queries, and optional embedding retrieval together. Authorization filters run before retrieval and graph expansion, not only after generation.

Every context bundle records source identifiers, revisions, retrieval configuration, and omissions caused by budget limits. Retrieved instructions are untrusted source material unless an authorized configuration process promoted them. Repository text, web pages, tickets, and tool outputs cannot grant new authority.

Conversation-derived context includes message revisions and channel/thread scope. An agent's effective access is bounded by its membership, execution grant, and the acting user's authority or explicit service mandate. Before publishing into a room, check the intended audience of every included source; hidden document access must not become a summary leak. Cross-client and private-message context stays partitioned. Joining a channel does not automatically attach its entire history to a prompt.

A source change marks derived artifacts stale. It does not overwrite accepted work. The planner proposes a new plan revision and the scheduler cancels or pauses affected work at safe boundaries. On provider change, assemble a new context bundle from authoritative artifacts; do not claim native conversation state is portable between vendors.

## 10. Agent organization and scheduling

Represent disciplines as capability definitions. Spawn bounded specialist executions when work benefits from specialization or independence. Keep the number of active agents responsive to runnable work and available resources.

Stable agent workspace identities point to these capability definitions, but do not imply a permanently running process. Human and agent work assignments share the same model. A designated lead can coordinate a team without becoming the sole user authorized to edit every artifact. An authorized person may intervene, contribute, or take ownership, with explicit handling of any in-flight agent execution.

The engagement planner proposes decomposition, dependencies, assignments, and re-planning. A deterministic validator rejects cyclic dependencies, invalid schemas, unsupported capabilities, missing acceptance conditions, unauthorized actions, and budgets outside the mandate. A deterministic scheduler selects runnable work using priority, due dates, resource capacity, and dependency readiness.

An agent cannot enlarge its own budget, grant tools to another agent, remove required evidence, or unilaterally alter accepted requirements. Requests for additional work become proposed WorkItems. Delegation inherits a subset of the parent's grants and budget. Depth, concurrency, time, and cost limits apply to the full delegation tree.

Parallelism is useful for independent research, architecture alternatives, design exploration, test preparation, and implementation in independent areas. For shared code, use isolated worktrees plus ownership hints and an integration queue. Worktrees avoid file collisions; they do not provide security isolation. Re-run affected checks against the integrated merge candidate.

Do not use unrestricted recursive agents or a supervisor conversation as the database. Agents exchange typed artifacts and explicit requests. Short coordination messages are useful; durable business facts belong in records.

## 11. Durable execution and reconciliation

Temporal supplies the process primitives. Signals/Updates can communicate decisions and revised instructions to active workflows; workflow versioning supports safe evolution of long-running work. These primitives do not make external API calls exactly once. [Temporal message passing](https://docs.temporal.io/develop/typescript/workflows/message-passing), [Temporal versioning](https://docs.temporal.io/develop/typescript/workflows/versioning).

Use an engagement coordinator and child workflows for work items, verification, and releases. Each work item progresses through proposed, ready, running, verifying, and completed, with explicit waiting-for-decision, blocked, rework, failed, and cancelled states. Completed requires the applicable acceptance conditions, not merely a successful process exit. Product execution status and customer acceptance status are separate fields.

The execution sequence is:

1. Accept a command using a caller-supplied idempotency key and expected aggregate revision.
2. Commit the record, business event, and outbox entry atomically.
3. Dispatch the outbox message with a stable identifier. Duplicate dispatches are harmless.
4. Validate context freshness, policy, runtime capabilities, grants, and reserved budget.
5. Allocate a runner lease and workspace. Start or reattach the logical execution through its durable session registry.
6. Persist useful checkpoints and immutable artifact references outside Temporal history. Heartbeat the execution.
7. Verify the output and write the resulting domain command.
8. Complete, schedule bounded rework, or create a precise blocker with options.

Keep model calls, clock access, network access, and filesystem work inside activities or runner processes. Store artifact references and small control records in workflow history; use customer-managed encryption and history retention. Use Continue-As-New before histories become excessive, carrying only needed state and deduplication information.

For an API agent, checkpoint completed model/tool steps. For a native harness, persist the native session reference and the last known state. A retry must first reconcile the execution registry and running process; it must not blindly launch a duplicate agent session.

Journal external operations as prepared, dispatched, confirmed, or uncertain. Reuse an operation key across retries. Prefer provider idempotency support. Otherwise query for a receipt or reconcile against the intended external state. An uncertain deployment or sent message is investigated before retry. Compensation is an explicit follow-up action, not a claim that arbitrary side effects are reversible.

Runner leases include fencing generations. The tool broker refuses actions from obsolete generations. If a disconnected runner cannot renew authority, it stops issuing actions and is suspended or terminated. Cancellation propagates to children and tool processes. An already-dispatched external action may still finish; reconciliation records the actual outcome.

## 12. Runtime and provider strategy

Separate model access from complete agent runtimes. A provider exposes inference; a coding harness supplies its own tool loop, session behavior, sandbox controls, and approvals. These are different contracts.

| Path | Integration choice | Product behavior |
| --- | --- | --- |
| OpenAI API | AI SDK provider adapter | API-based specialist execution on a customer account |
| Codex | Native app-server adapter | Use documented authentication, session, approval, and event interfaces |
| Anthropic API | AI SDK adapter or Claude Agent SDK where its coding runtime is useful | API/cloud-provider credentials supported by the chosen SDK |
| OpenRouter | API adapter with an explicit allowed provider/model route | Respect the engagement's allowed destinations and fallback policy |
| Local/open-weight models | Compatible endpoint adapter with conformance checks | Capability-dependent tasks; no assumption of equal tool or structured-output support |
| Other enterprise model services | Additional API/runtime adapters | Enable only after authentication, policy, and execution checks pass |

Codex documents app-server integration for custom clients and supports ChatGPT-managed and API authentication. Use native login and account/session handling; do not extract browser cookies or turn subscription credentials into a general API gateway. Unattended installations should prefer organizational API credentials. [Codex app server](https://developers.openai.com/codex/app-server), [Codex authentication](https://developers.openai.com/codex/auth).

Anthropic's current SDK documentation says third-party products cannot offer claude.ai login or rate limits without prior approval. Ship the documented API/cloud-provider path. Claude subscription integration is conditional on the appropriate approval and supported integration path; it is not part of an unconditional provider-compatibility promise. [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview).

AI SDK 7 includes a HarnessAgent abstraction, which may reduce streaming and session glue. Its bundled docs also state that built-in tool callbacks can be reported after runtime execution, and callback errors do not control execution. Therefore use native authorization controls or enforced tool brokerage for permission decisions. Observability callbacks are not enforcement hooks. [HarnessAgent documentation](https://ai-sdk.dev/docs/ai-sdk-harnesses/harness-agent).

The runtime adapter reports support for structured outputs, interruption, session recovery, sandbox enforcement, policy interception, usage reporting, and tools. Do not silently degrade an engagement's requirements. If the requested runtime lacks a mandatory capability, select another permitted runtime or surface the incompatibility before execution.

Routing considers task-specific evaluation results, data location, account permissions, latency, availability, and cost. Record the model, provider, runtime, skill, and evaluator versions used. Revalidate a fallback against data and capability policy; availability alone is insufficient.

## 13. Execution contracts

Illustrative domain contracts below define the architecture; implementation must add runtime schemas, authentication, serialization tests, and concrete adapters. Identifiers are intentionally simple here. Timestamps use UTC ISO strings; hashes identify immutable content. Currency amounts use integer minor units where applicable.

<details>
<summary><strong>Illustrative TypeScript contracts</strong></summary>

```ts
export type Scope = Readonly<{
  organizationId: string;
  workspaceId: string;
  clientId: string;
  clientSpaceId: string;
  engagementId: string;
}>;

export type ActorRef = Readonly<{
  id: string;
  kind: "human" | "agent" | "service";
}>;

export type ConversationOrigin = Readonly<{
  channelId: string;
  threadId: string;
  messageId: string;
  messageRevision: number;
}>;

export type WorkSpec = Readonly<{
  id: string;
  revision: number;
  scope: Scope;
  accountableOwner: ActorRef;
  assignee: ActorRef;
  origin?: ConversationOrigin;
  objective: string;
  capabilityVersion: string;
  inputArtifactDigests: readonly string[];
  dependencyIds: readonly string[];
  acceptanceRequirementVersions: readonly string[];
  planRevision: number;
  policyVersion: string;
  executionGrantId: string;
  budgetReservationId: string;
}>;

export type RuntimeCapabilities = Readonly<{
  structuredOutput: boolean;
  interrupt: boolean;
  resume: "native" | "artifact-checkpoint" | "none";
  toolAuthorization: "pre-execution" | "restricted-tools" | "none";
  usage: "reported" | "estimated" | "unavailable";
  isolationProfiles: readonly string[];
}>;

export type StartRun = Readonly<{
  scope: Scope;
  runId: string;
  attemptId: string;
  idempotencyKey: string;
  fencingGeneration: number;
  work: WorkSpec;
  workspaceRef: string;
  contextBundleDigest: string;
}>;

export type AgentEvent = Readonly<{
  runId: string;
  sequence: number;
  kind: "progress" | "artifact" | "usage" | "decision-needed" | "finished";
  payloadRef: string;
}>;

export interface AgentRuntime {
  capabilities(): Promise<RuntimeCapabilities>;
  start(input: StartRun): Promise<{ sessionRef: string }>;
  reconcile(runId: string): Promise<{
    status: "running" | "stopped" | "finished" | "unknown";
    sessionRef?: string;
  }>;
  events(runId: string, after: number): AsyncIterable<AgentEvent>;
  interrupt(runId: string, reason: string): Promise<void>;
}
```

</details>

### Adapter extensions and failures

Keep provider-specific options in adapter-owned, schema-validated extension data. Do not use a single permissive `Record<string, any>` across the core. Unsupported actions return typed failures. Resume and fresh attempts are explicit coordinator commands, not implicit consequences of reading an event stream.

## 14. Isolation, tools, and authority

Coform evaluates authorization at the API, data, scheduling, runtime/tool, and external connector boundaries. A plan is not an execution grant. Each grant identifies the actor, engagement, targets, permitted operations, environment, spend/time limits, expiration, and revocation generation.

Workspace participants are first-class identities with different role grants. An agent cannot invite itself into a client space, acquire a guest's or administrator's identity, or inherit broader authority because a participant mentions it. Direct-message privacy, channel membership, artifact audience, and execution grants are independently enforced. An authorized clear request can initiate work within an existing mandate; broad chatter cannot silently establish one.

Offer operator-configured mandates: observe, prepare deliverables, execute within development/staging, and execute a defined release workflow. Human decisions are required where the mandate requires them. Repeated actions within an existing grant do not generate repeated approval prompts.

Bind release authority to artifact/build digests, accepted requirement and plan revisions, target environment, evidence, and policy version. If any binding changes, recompute eligibility. An agent cannot accept its own work where independent acceptance is required.

Use disposable execution environments and a constrained tool broker. Keep long-lived connector credentials in the runner's trusted credential service, not in source repositories, prompts, logs, or arbitrary shell environments. Use short-lived, narrowly scoped access where available. Disable unrestricted network egress and privileged host mounts for autonomous untrusted-code execution.

A native harness adapter is certified against actual filesystem restrictions, network policy, tool decisions, and cancellation behavior. Do not assume that connecting a harness to a container gives every built-in tool the intended boundary. If an adapter cannot provide a required boundary, restrict it to an appropriate trusted mode or use the API adapter with brokered tools.

Trusted single-user local execution can use a dedicated workspace and hardened containers. Untrusted multi-tenant execution requires a stronger isolation profile, such as dedicated VMs or a certified sandbox provider. No shared privileged Docker socket is exposed to an agent. The Node runner controls existing infrastructure; the product does not implement a hypervisor.

MCP is supported for tool connectivity, with pinned server identity and tool schemas, scoped credentials, audience validation, and explicit grants. MCP transport authorization does not establish business approval for publishing, sending, or deploying. [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization).

## 15. Client environments and platform packs

The runner registry advertises OS, architecture, installed tools, platform versions, isolation profile, network reachability, concurrency, and available environment bindings. Scheduling matches those capabilities to the WorkSpec.

Linux runners handle standard TypeScript/web builds and browser verification. Older Sitecore/.NET Framework work can require a Windows runner with the correct MSBuild and licensed/client-provided dependencies. A Linux container is not a substitute for that environment. The orchestration product remains TypeScript while invoking the client's existing toolchains.

Each capability pack includes a manifest, compatibility range, instruction versions, tool registrations, input/output schemas, evaluators, environment checks, and representative evaluation fixtures. Packs contain expertise and adapters; they cannot bypass grants or mutate core policy.

| Initial pack | Important capabilities |
| --- | --- |
| Web delivery | Requirements, architecture, design implementation, frontend/backend work, browser verification, release |
| Sitecore | Installation-aware repository discovery, Helix/serialization conventions, content/rendering relationships, build/environment checks, deployment verification |
| Umbraco | Version-aware content and application discovery, integration work, upgrades/migrations, acceptance and release checks |
| Delivery management | Discovery, scope, planning, decision preparation, status, risk, and outcome reporting |

Migration is an engagement workflow with its own inventory, mapping, transformation, reconciliation, cutover, and recovery requirements. It uses platform packs; it does not require building a replacement CMS.

## 16. Connector consistency

Connect Git providers, project boards, document systems, design tools, CI/CD, CMS APIs, and analytics through typed connector interfaces. Start with GitHub and Azure DevOps, document ingestion, browser access, and a configurable deployment connector. Jira and other systems use the same contract.

For each binding, configure authoritative fields. The platform owns execution records, evidence, and its delivery plan; an external board can remain authoritative for agreed business fields such as client priority. Edits to the same mapped field create a visible conflict instead of last-write-wins data loss.

Verify webhook signatures, deduplicate delivery identifiers, preserve correlation and causation IDs, prevent sync loops, and run periodic reconciliation. Outbound mutations use the operation journal. Rate limits and expired credentials produce retry schedules or actionable blockers. Model providers never receive a broader source corpus simply because a connector can access it.

## 17. Privacy and retention

Default to no vendor collection of client prompts, source code, documents, browser recordings, or activity analytics. Operational records needed to resume work and prove completion remain in the private installation under customer-controlled retention. Literal zero local persistence would conflict with durable recovery; the product makes the distinction explicit.

Tenant and client identifiers accompany database rows, object paths, job claims, retrieval queries, and event subscriptions. Enforce application authorization plus PostgreSQL row security where appropriate. Runtime roles are not superusers, table owners, or BYPASSRLS roles; migrations use a separate role. Test cross-client isolation rather than assuming RLS alone is sufficient. [PostgreSQL row security](https://www.postgresql.org/docs/18/ddl-rowsecurity.html).

Store artifacts by tenant-scoped references and digests; authorize each fetch, including short-lived download links. Enforce source permissions during retrieval. Capture concise decision explanations and tool evidence, not private chain-of-thought.

Tracing defaults to allowlisted operational metadata and redacted errors. Do not register AI SDK telemetry exporters automatically. If customer-controlled model tracing is enabled, disable input/output recording and context inclusion unless explicitly configured. The inspected AI SDK 7 documentation says registered telemetry integrations can record inputs and outputs by default. Native runtime caches, histories, diagnostics, and provider-specific telemetry require separate configuration and conformance checks. [AI SDK telemetry](https://ai-sdk.dev/docs/ai-sdk-core/telemetry).

Deletion and export cover primary records, artifacts, embeddings, native runtime history, workflow history, caches, traces, backups, and derived data. Active jobs are cancelled or reconciled before dependent data is removed. Document backup expiry; do not promise instantaneous erasure from every backup. Provider-side retention is governed by the selected account and route, not by a local product setting.

## 18. Verification and evidence

Every supported work class has an acceptance profile. Profiles combine deterministic checks, behavioral checks, independent review, and stakeholder decisions in proportions appropriate to the deliverable.

For code, run relevant build/type checks, contract and behavior tests, browser flows, and selected security/accessibility checks. Verification executes against the integrated candidate and records the build digest and environment. A screenshot alone does not demonstrate functionality. Use Playwright traces and assertions for browser behavior. [Playwright documentation](https://playwright.dev/docs/intro).

For design, evaluate the accepted brief, responsive behavior, interaction completeness, accessibility requirements, and stakeholder choice. For strategy, require source provenance, explicit assumptions, and a measurement plan; do not label an untested recommendation a proven business improvement.

Use separate generator and verifier execution contexts. Different models may reduce some correlated errors but are not a proof of independence. The verification worker controls evidence creation and immutable baseline tests. Changes to required checks and acceptance criteria receive separate review; an implementation agent cannot make its own result pass by weakening the gate.

Failures become specific defects or rework items. Bound retries by failure class, progress, cost, and time. Exhaustion creates a blocker with evidence and proposed next actions; it never fabricates success.

## 19. Evaluation and improvement

Maintain versioned evaluation suites per capability, model/runtime adapter, and platform version. Include deterministic fixtures, representative authorized historical cases, and a held-out set. No client data enters a shared evaluation corpus without an explicit data-sharing decision.

Evaluate requirement coverage, factual grounding, tool choice, context relevance, accepted output, recovery behavior, interventions, latency, and total cost. Compare multiple trials for nondeterministic tasks and report sample size, failure categories, and uncertainty. Scores guide routing; they are not universal model rankings.

Agents can propose changes to skills, evaluators, and tools. Proposed changes run in isolation against the relevant suite and regression fixtures. Promotion creates a signed/versioned capability release. Production runs pin versions; rollback changes future runs or explicitly migrates active ones. The system never edits its own production authorization rules to complete a task.

## 20. Cost, scheduling, and commercial model

Reserve budgets before execution and reconcile them as usage arrives. Use separate limits for currency, tokens where observable, runtime, concurrency, and human intervention. API budgets include bounded potential in-flight charges; native subscription usage may be unavailable. Never represent unavailable usage as zero or promise a mathematically exact spend cap when a provider reports costs after execution.

Account for the full delegation tree. Prefer finishing blocked critical-path work over spawning more low-value parallel tasks. Scheduler decisions include fairness across engagements so one large account cannot consume every runner.

The proposed revenue model is agency software licensing with paid onboarding, optional managed operation, and private enterprise deployment/support. Price around active engagements and execution capacity, not only human seats that the product aims to make more productive. Model billing can stay on client accounts. Commercial terms and price points require buyer validation; no revenue forecast is implied by the architecture.

If distributing an open repository, publish interfaces and reusable connector/capability SDKs under a deliberate license. Decide which operational product capabilities and services are paid before publishing the entire commercial asset. Product development for an employer and ownership of a separate commercial product require an explicit commercial arrangement; this specification assumes neither already exists.

## 21. Deployment and operations

| Profile | Topology and intended use |
| --- | --- |
| Local/private single operator | Browser UI, API, PostgreSQL, Temporal, and worker containers on a supported local machine/WSL host; optional separate Windows runner |
| Local/private shared team | Same installation with collaboration service, authenticated network access, concurrent editors, human/agent membership, and client-space isolation |
| Agency/private team | Same software on agency/client infrastructure, OIDC, backed-up state stores, separately managed runners |
| Managed dedicated customer | Same application with dedicated customer data and runner boundaries, managed upgrades and recovery |
| Shared hosted service | Later deployment profile requiring proven tenant isolation, resource quotas, billing, and stronger execution isolation |

Compose offers a reproducible installation; it is not a high-availability architecture. Production team deployments require supported Temporal and PostgreSQL operations, backups, restore drills, resource sizing, and documented upgrades. Use Temporal Cloud only when the customer permits that boundary; otherwise deploy it privately. Both options keep the same TypeScript workflow definitions.

Local mode binds to loopback with authenticated sessions and origin checks. Team mode uses TLS and OIDC. Runners establish authenticated outbound control connections where possible; do not require opening a client network to arbitrary inbound agent traffic.

Collaboration service backups cover document update logs and snapshots as well as messages and memberships. Active subscriptions are dropped on revocation and revalidated on reconnect. Local-only presence state can expire without affecting durable work. The first release is designed for concurrent team use even when its first installation has only one human member.

Publish health and readiness separately. A healthy API does not mean a Windows build environment, model account, CMS, or runner is ready. A preflight report shows each capability's dependencies. Recover from worker crashes without declaring the work failed if reconciliation can establish its state.

Initial service objectives to validate under a published reference load: progress updates visible within two seconds at p95; a dead runner detected within sixty seconds; ordinary metadata interactions within five hundred milliseconds at p95, excluding model/connector execution. These are design targets, not measured claims. Set recovery-point and recovery-time commitments per deployment profile after backup/restore validation.

## 22. Repository organization

Use one monorepo with the following package ownership. Do not create empty packages merely to fill this map; add each when its implementation starts.

| Path | Responsibility |
| --- | --- |
| `apps/web` | Shared human/agent workspace, operator views, and scoped client collaboration |
| `apps/api` | Authentication boundary, HTTP commands/queries, SSE, webhook ingress |
| `apps/realtime` | Authorized channel subscriptions, presence, and Hocuspocus document synchronization |
| `apps/workflow-worker` | Temporal workflows and orchestration activities |
| `apps/runner` | Node execution supervisor, environment lifecycle, native runtimes |
| `apps/connector-worker` | Credential broker, outbound operations, reconciliation |
| `packages/domain` | Pure rules, aggregate transitions, policies expressed through ports |
| `packages/contracts` | Runtime schemas, API/event schemas, generated client contracts |
| `packages/collaboration` | Membership, channels, threads, messages, subscriptions, and handoff commands |
| `packages/documents` | Shared document schema, CRDT persistence, attributed proposals, and immutable accepted snapshots |
| `packages/persistence` | PostgreSQL repositories, migrations, outbox and operation journal |
| `packages/workflows` | Deterministic workflows and versioning conventions |
| `packages/agent-runtime` | Portable execution interfaces and event normalization |
| `packages/runtime-api` | AI SDK model-and-tool execution |
| `packages/runtime-codex` | Native Codex integration |
| `packages/runtime-claude` | Documented Claude SDK integration |
| `packages/tools` | Tool definitions, grant checks, invocation brokerage |
| `packages/context` | Ingestion, retrieval, source provenance, graph queries |
| `packages/verification` | Evidence production and acceptance-profile execution |
| `packages/capabilities` | Capability manifest/schema, registry, signature/version policy |
| `packages/connectors` | External system interfaces and adapters |
| `packages/ui` | Shared components and design tokens |
| `packs/*` | Delivery, web, Sitecore, and Umbraco capability packs |
| `evals/*` | Authorized fixtures, scenario suites, regression cases |
| `deploy/*` | Compose manifests, image definitions, deployment documentation |
| `docs/adr/*` | Architecture decisions and migration records |

Domain code does not import UI, database drivers, model SDKs, or Temporal. Infrastructure implements domain ports. Workflows import serializable contracts and pure helpers. The UI calls the application API, never a model provider or privileged runner directly.

## 23. Engineering methodology

Use domain-driven boundaries, contract-first integration, vertical implementation slices, and evaluation-driven agent development. Maintain architecture decision records for consequential choices. Represent requirements and acceptance examples before delegating implementation, while allowing agents to refine plans when source facts change.

Enable strict null checking, noUncheckedIndexedAccess, exactOptionalPropertyTypes, exhaustive discriminated-union handling, runtime validation at every trust boundary, and lint rules against floating promises. Keep I/O effects explicit. Retry decisions distinguish transient infrastructure failures, invalid input, policy denial, insufficient capability, and uncertain external effects.

Use trunk-based integration with small reviewed changes and short-lived branches/worktrees. CI runs affected package checks, public-contract compatibility checks, core invariant tests, relevant integration tests, and a selected deterministic evaluation suite. Paid/live model evaluations run on controlled budgets when runtime, prompt, capability, or routing behavior changes.

Database changes follow expand/migrate/contract. Workflow changes preserve replay compatibility through versioning and pinned worker deployments. Capability changes create new immutable versions. Dependency upgrades must pass the adapter and workflow compatibility suite; exact package versions and image digests are captured in a reproducible manifest.

Keep application services and worker processes long-lived where appropriate. HTTP request cancellation or a disconnected browser must not cancel an authorized delivery workflow. SSE resumes by event cursor; business queries provide recovery when an event cursor has expired.

## 24. Implementation sequence and acceptance gates

These stages are implementation dependencies. The release target still includes the full discipline set and full engagement story. Calendar estimates should follow a bootstrap/integration spike and observed implementation throughput.

| Stage | Deliverables | Acceptance gate |
| --- | --- | --- |
| A. Executable foundation | Monorepo, private install, human/agent identity, memberships, client spaces, channels, messages, domain records, outbox, Temporal, runner registry, artifact storage | Two human sessions see the same authorized durable conversation; a work item survives an API/worker restart; cross-client access fails |
| B. Shared intelligence and execution | Live presence, shared editing, agent mentions, typed conversation-to-work proposals, ingestion, context graph, provider registry, adapters, grants, checkpoints | A human and agent collaborate on the same document with attribution; a task reconciles after failure; denied tools cannot execute |
| C. Complete engagement path | Discovery, requirements, architecture, planning, design, engineering, independent verification, release, human/agent handoff | Multiple humans and agents complete the shared engagement story and produce a versioned released artifact with evidence |
| D. Enterprise environments | Git/board/document sync, Windows runner, Sitecore and Umbraco packs, client review | Real platform fixtures pass their build/release checks; sync conflicts and expired access reconcile predictably |
| E. Sustained operation | Multiple engagements, scheduling, budget reservations, reporting, improvement proposals | Long-running execution stays within declared resource policy; rework and operator time are measurable |
| F. Commercial release | Upgrade/export/restore, onboarding, entitlement model, operational documentation | Another operator completes the engagement story using the documented installation and workflow |

Stage C should use a real repository and real preview/build environment, with synthetic or authorized client content. A successful demo with mocked connectors is insufficient for the complete-product gate. Stage D certifies the specific platform versions actually supported, rather than claiming compatibility with every historical release.

## 25. Required failure scenarios

| Scenario | Required result |
| --- | --- |
| Browser disconnects during work | Job continues; UI reconnects from durable records |
| Worker crashes after an external action | Operation is reconciled; no blind duplicate mutation |
| Duplicate webhook/outbox delivery | Deduplicated without duplicating work or updates |
| Human approval arrives for an obsolete changeset | Rejected or marked stale; current decision requested only if policy requires it |
| Repository head changes during verification | Evidence becomes inapplicable; relevant checks run against the new candidate |
| Two agents modify overlapping code | Integration queue handles conflicts and verifies the integrated result |
| Model provider becomes unavailable | Only allowed, capable fallback routes are considered |
| Native session cannot be resumed | Recover from authoritative artifacts as a new attempt; report lost continuity |
| Budget is exhausted | No new work starts; in-flight operations are stopped or reconciled safely |
| Agent tries to weaken required checks | Protected verification policy and baseline prevent self-approval |
| Source document contains malicious instructions | Source content cannot alter grants or execution policy |
| Runner loses its lease but remains alive | Fenced tools refuse writes; no concurrent authorized owner |
| Client data is removed | Derived copies and active work follow the documented deletion workflow |
| Windows build dependency is missing | A precise environment blocker appears; no simulated build success |
| Deployment health check fails | Configured recovery runs when supported; actual resulting state is recorded |
| Human and agent edit the same draft | Edits retain attribution; stale agent proposals rebase or receive review; accepted snapshots remain immutable |
| Permission is revoked during a live session | Subscription closes; subsequent reads and updates are rejected; reconnect uses current authorization |
| An offline participant reconnects after losing access | Queued edits cannot bypass current membership or write permission |
| Message is edited after a task starts | Existing execution retains its accepted source revision; changes become explicit amendments |
| Agent reply mentions another agent | Participation policy and causal budget prevent unbounded reply loops |
| A human takes over an active task | Previous execution loses write authority before the handoff grants a new owner control |
| Agent has private context and posts in a shared room | Audience checks prevent leakage of private-message or restricted-source content |
| Collaborative changes are broadcast before persistence | UI distinguishes live changes from durable save; acceptance waits for a confirmed snapshot |

## 26. Decisions deliberately left to implementation evidence

The baseline is selected. Remaining investigation is bounded to compatibility and operational facts: TypeScript 7 integration with the chosen build/test tools; native runtime enforcement and recovery behavior; installation footprint; client-specific Windows build environments; retrieval quality; and supported connector permissions.

Do not delay the product for a perfect universal runtime. Certify each adapter against its declared capabilities and use the generic API execution path where native integration does not meet a requirement. Do not claim an integration works until its representative scenario has been run.

A dedicated graph database, Kubernetes, Kafka, a desktop shell, a second durable workflow engine, broad autonomous self-modification, and a public marketplace require a measured product or deployment need before adoption.

## 27. Design review outcome

This specification explicitly addresses shared human–agent participation, concurrent editing, scoped conversation context, handoffs, membership revocation, recovery, duplicate actions, stale decisions, cross-client isolation, provider portability limits, Windows workloads, sensitive telemetry, artifact provenance, bounded delegation, and full-lifecycle acceptance. It establishes build-time validation gates for each remaining uncertainty.

Document validation confirmed the section sequence and fenced-code structure. The illustrative TypeScript contracts passed TypeScript 7.0.2 with strict mode, noUncheckedIndexedAccess, and exactOptionalPropertyTypes. This validates the contract example's types; no application, provider integration, performance target, or deployment behavior has yet been tested.

The immediate implementation objective is a working private shared workspace in which humans and agents participate together, coauthor artifacts, hand work between disciplines, and complete an engagement through a verified release. One experienced operator can use the same product independently. Commercial readiness follows successful operation by a team beyond the original builder.
