# Coform

<p align="center">
  <img src="docs/assets/readme-banner.svg" alt="Coform — Shared work. Clear decisions." width="1200" />
</p>

<p align="center">
  <strong>A private shared workspace for delivery teams and their agents.</strong><br />
  Discuss requirements, coauthor documents, and move work through review in one client workspace.
</p>

<p align="center">
  <a href="#run-locally">Quick start</a> ·
  <a href="#the-workspace">The workspace</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="docs/implementation-status.md">Project status</a>
</p>

---

## The workspace

Coform brings delivery leads, designers, engineers, strategists, and reviewers together inside scoped client engagements. Shared team work and private coding sessions live in one workspace, with explicit decisions about what to run, share, and accept.

Use one installation for one client, with multiple projects or engagements. Each new project gets its own memberships, channels, and idle agency team; credentials, execution allowances, and account consent are not copied. Separate clients that require independent infrastructure or operators should use separate installations. [Client separation](docs/agency-teams.md#client-separation) explains the boundary and shared infrastructure limits.

The sidebar’s project picker shows the current client and project. Collapsing the sidebar keeps page links, My work, channels, and Settings available as labeled icons. Settings groups project configuration, agents and work, and personal preferences into searchable sections; drafts stay intact while switching sections within the same project.

| Space | What you can do |
| :--- | :--- |
| **Overview & Inbox** | Find open tasks, recent team activity, mentions, replies, and pending session approvals. |
| **Channels & Documents** | Discuss requirements, edit together, review attributed suggestions, and retain immutable accepted versions. |
| **Tasks** | Capture versioned sources and business conditions, review dependencies, assign work, and inspect evidence. |
| **My work** | Prepare private ChatGPT/Codex or Claude sessions in isolated worktrees, with optional task progress and final-response sharing. |
| **Engineering & builds** | Inspect source candidates and independent build results, then make an explicit development integration decision. |
| **Releases** | Review verified candidates, authorize staging, and browse operation history. |

### From requirements to reviewed outcomes

1. **Agree on the work.** Accept a document version, define and accept business conditions, and review dependency ordering.
2. **Start deliberately.** Select the exact accepted conditions and explicitly start work within the engagement’s authority and allowance.
3. **Review the result.** Inspect the captured context, edit a prepared draft, and submit its accepted version for independent verification.
4. **Make the delivery decision.** Keep source integration, staging authorization, and customer acceptance as separate decisions.

> [!NOTE]
> Coform is in active development. The private installation is intended for local development and evaluation. Engineering delivery currently uses an explicitly configured deterministic fixture; native subscription sessions use a separate host bridge. See [implementation status](docs/implementation-status.md) for verified capabilities and [remaining architecture](docs/remaining-architecture.md) for unfinished release gates.

## Run locally

**Prerequisites:** Node **24.20.0** and pnpm **11.22.0**. Node 22.23+ also supports development; containers use Node 24.

```sh
git clone https://github.com/smithdak/coform.git
cd coform
pnpm install --frozen-lockfile
pnpm setup:local
pnpm dev
```

Open **[localhost:5173](http://localhost:5173)** and paste Alex’s token from `data/local-access.json` into the sign-in form. Use Jordan’s token in another browser profile or private window to try collaboration. Morgan belongs to a separate client space and cannot access Northstar.

Setup writes private tokens to `data/local-access.json` and configuration to `.env`; both are excluded from source control. Sample engagement content is labeled. Local development persists data through PGlite in `data/postgres`, owned by one API process; stop that process cleanly before backing up the directory.

### Enable collaboration and workflows

With Docker installed, replace `pnpm dev` with:

```sh
pnpm infra:up
pnpm dev:full
```

This starts the web app, API, Hocuspocus document service, Temporal worker, and restricted document runner. Open a shared document and choose **Live editing**. A saved version is confirmed only after the service acknowledges persistence.

Document preparation requires an explicit model, provider credentials, and execution allowance. Without configuration, work assigned to Atlas records the missing dependency and becomes blocked. See [local development](docs/local-development.md#enable-collaboration-and-workflows), [execution limits](docs/execution-limits.md), and [dispatcher setup](docs/local-dispatcher.md) for configuration and operating details.

### Use private native sessions

Follow the [native harness guide](docs/native-harness.md) to register a repository, run the separate host bridge, and connect each account holder’s subscription. The harness is excluded from `pnpm dev:full`.

Open **My work** in the sidebar, then choose a registered project, connected agent, and local branch. **Create session** prepares an isolated worktree and carries your opening prompt into the conversation; **Send prompt** starts the turn. Model, reasoning, and approval choices come from the provider’s supported capabilities.

Sessions stay private unless their owner links a task and chooses what to share. Linking shares turn progress; sharing final responses is a separate option. Native tool approval, development integration, staging, and customer acceptance each retain their own authorization step.

### Private installation

For a fresh private team, configure your organization’s OIDC identity provider and save the private configuration described in [team onboarding](docs/team-onboarding.md):

```sh
pnpm setup:team --config /private/coform-team.json
pnpm private:up
```

Open your configured HTTPS origin. Setup generates PostgreSQL/service credentials and an active installation generation without sample users or local access tokens. The Compose profile runs PostgreSQL, persistent Temporal development storage, the API serving the built UI, collaboration, the workflow worker, and the document runner. Ports bind to loopback behind your HTTPS proxy, and base images are pinned by digest.

For sample evaluation at **[localhost:3001](http://localhost:3001)**, use `pnpm setup:local` in a separate fresh checkout. The host API and container API both use port 3001; run one profile at a time. PGlite and container PostgreSQL have separate stores, so switching profiles is not a migration. Live identity-provider acceptance, supported production Temporal operations, database-role separation, and remaining release verification are tracked in [implementation status](docs/implementation-status.md).

<details>
<summary><strong>Optional delivery and engineering profiles</strong></summary>

The [local delivery profile](docs/local-delivery.md) connects **Engineering & builds** and **Releases** to a synthetic Git repository and private staging target. The [local engineering profile](docs/local-engineering.md) adds operator-prescribed source edits, immutable patches, Git candidates, and a separate human integration decision.

Follow the [delivery setup commands](docs/local-development.md#optional-delivery-profile) and [engineering setup commands](docs/local-development.md#optional-engineering-profile) to run their separate host supervisors. These profiles need no model key. A staging promotion leaves customer acceptance pending; the [business acceptance guide](docs/local-business-acceptance.md) covers independent condition evidence and the separate customer decision.

</details>

## Verify

```sh
pnpm check          # Strict checks, unit/integration tests, production build
pnpm preflight      # Runtime, configured dependencies, unsupported capabilities
```

| Check | Command | Prerequisite |
| :--- | :--- | :--- |
| PostgreSQL API suite | `pnpm test:postgres` | Local PostgreSQL; uses an isolated test schema |
| Dispatcher recovery | `pnpm verify:dispatcher` | Healthy local PostgreSQL and Temporal |
| Browser flows | `pnpm test:e2e` | Local setup, Chromium, and `pnpm dev:full` |
| Private installation flows | `COFORM_TEST_URL=http://localhost:3001 pnpm test:e2e` | Chromium and the running Compose installation |

Install browser dependencies with `pnpm exec playwright install chromium`, or select an existing executable with `COFORM_CHROMIUM_PATH`. Browser tests add labeled sample work and documents to the evaluation workspace; they do not contact model providers or external client systems. API tests isolate their own databases or schemas.

For recovery scripts and evidence handling, see [local verification](docs/local-development.md#verify). [Implementation status](docs/implementation-status.md) owns the current checkpoint; [verification history](docs/verification-history.md) retains earlier milestone reports, image digests, and their limits.

## Structure

A TypeScript monorepo managed with pnpm and Turborepo.

| Area | Location | Responsibility |
| :--- | :--- | :--- |
| Web workspace | [`apps/web`](apps/web) | React, Vite, TanStack Query/Router, and Tiptap |
| API & storage | [`apps/api`](apps/api) · [`packages/persistence`](packages/persistence) | Hono commands and queries, SQL migrations, sessions, durable outbox, immutable records |
| Core rules | [`packages/contracts`](packages/contracts) · [`packages/domain`](packages/domain) | Runtime schemas, authorization, acceptance, planning, and execution invariants |
| Collaboration | [`apps/realtime`](apps/realtime) · [`packages/document-sync`](packages/document-sync) | Hocuspocus/Yjs synchronization, canonical documents, durable save receipts, proposal anchors |
| Workflows | [`packages/workflows`](packages/workflows) · [`apps/workflow-worker`](apps/workflow-worker) | Deterministic Temporal workflows and durable dispatch |
| Document runtime | [`packages/runtime-api`](packages/runtime-api) · [`apps/runner`](apps/runner) | Restricted AI SDK document preparation and invocation journal |
| Engineering runtime | [`packages/runtime-engineering`](packages/runtime-engineering) · [`apps/engineering-worker`](apps/engineering-worker) | Scoped file tools, durable checkpoints, deterministic fixture supervisor |
| Native sessions | [`apps/harness`](apps/harness) | Private subscription sessions, isolated worktrees, optional task sharing |
| Delivery | [`packages/delivery`](packages/delivery) · [`apps/delivery-worker`](apps/delivery-worker) | Git candidates, isolated offline builds, protected verification, staging, preview listener |

## Documentation

| Start here | Explore further |
| :--- | :--- |
| [Documentation index](docs/README.md) | Reading paths for product, setup, architecture decisions, and verification |
| [Product overview](PRODUCT.md) | Audience, workspace behavior, and product boundaries |
| [Architecture](Coform-Architecture.md) | Full product specification and intended system design |
| [Implementation status](docs/implementation-status.md) | Current evidence, supported capabilities, and operating limits |
| [Remaining architecture](docs/remaining-architecture.md) | Unfinished work, dependencies, and acceptance gates |
| [Local development](docs/local-development.md) | Setup, runtime configuration, optional profiles, and verification |
| [Native sessions](docs/native-harness.md) | Repository registration, account connections, approvals, and task sharing |
| [Document collaboration](docs/local-document-proposals.md) | Saved versions, attributed suggestions, and [linked discussion](docs/local-document-discussion.md) |
| [Dependency plans](docs/local-dependency-plans.md) | Human-reviewed ordering and accepted prerequisite outcomes |
| [Design system](DESIGN.md) | Interface principles, visual language, and component guidance |
| [Build order](docs/implementation-plan.md) · [Architecture decisions](docs/adr) | Implementation sequence and the reasoning behind system boundaries |

The architecture describes the intended product. Current implementation and verification remain scoped to the evidence in the status documents; the complete released-engagement gate has not been met.
