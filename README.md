# Coform

A private shared workspace for delivery teams and their agents. The product specification is [Coform-Architecture.md](Coform-Architecture.md); the [implementation status](docs/implementation-status.md) distinguishes working code from the full release gates.

The [remaining architecture checklist](docs/remaining-architecture.md) groups the unfinished work into ten concrete slices, with dependencies, acceptance gates and required external accounts or client fixtures.

Humans can separately propose and review dependency ordering, then explicitly start work from exact customer-accepted outcomes. Shared documents retain attributed edits, reviewed suggestions, and their originating discussion. The historical dispatcher image passed all 49 browser/service scenarios; the [ADR 0010 installation record](artifacts/dispatcher-installation-verification.json) binds those checks to that milestone's source and image. See the [session workspace status](docs/ux-session-workspace.md) for the current UX work. Follow the [dependency guide](docs/local-dependency-plans.md), [discussion guide](docs/local-document-discussion.md), and [suggestions guide](docs/local-document-proposals.md). The actual planned Temporal path retains its prerequisite receipt and blocks at the unconfigured model without invocation or consumed allowance.

The local business acceptance profile carries explicitly accepted condition bodies through engineering and delivery, then requires independent condition-specific evidence and a separate customer decision. Its earlier [installation record](artifacts/business-acceptance-installation-verification.json) and [operator runbook](docs/local-business-acceptance.md) remain historical evidence.

[Durable dispatcher progress](docs/adr/0010-durable-dispatcher-progress.md) is now installed and its milestone is closed. Its [three serial recovery stories](artifacts/dispatcher-recovery-verification.json) passed against actual PostgreSQL, HTTP APIs, Temporal and the production workers: budget-deferred restart, an accepted start with a lost response, and queued work whose current authority no longer permits admission. The installed consumer survives restart without resetting its progress. Run `pnpm setup:local` to add the required stable [dispatcher configuration](docs/local-dispatcher.md) before starting the updated workflow worker. The preceding [ADR 0009 installation](artifacts/dependency-installation-verification.json) remains historical evidence.

## Run locally

Use Node **24.20.0** and pnpm **11.22.0**. Node 22.23+ also supports development, but the container baseline is Node 24.

```sh
pnpm install --frozen-lockfile
pnpm setup:local
pnpm dev
```

Open **http://localhost:5173**. The setup command writes private access tokens to `data/local-access.json` and configuration to `.env`, both excluded from source control. Paste Alex's token into the sign-in form. Open another browser profile or private window with Jordan's token to collaborate. Morgan belongs to a separate client space and cannot access Northstar.

The initial data is labeled sample engagement content. No model execution, customer acceptance, external build or deployment is fabricated. Local development persists PostgreSQL data through the PGlite adapter under `data/postgres`. Stop the process cleanly before backing up that directory; it is owned by one API process.

## Enable collaboration and workflows

Docker is required for the local Temporal integration environment:

```sh
pnpm infra:up
pnpm dev:full
```

This starts the web application, API, Hocuspocus document service, Temporal worker and restricted document runner. Use **Live editing** in a shared document. Saved versions are accepted only after the service confirms persistence; a live broadcast alone is not a save receipt.

To enable customer-account document preparation, explicitly configure `OPENAI_API_KEY` and `OPENAI_MODEL`, a positive `providerReservationMinor` in the API setting `COFORM_EXECUTION_LIMITS`, and a positive monetary limit on the persisted engagement account. Restart the affected services. Follow [execution allowance operations](docs/execution-limits.md) to inspect or change the policy without resetting usage. Model IDs for this document runner are supplied by the installation operator; it does not silently select a vendor route or model. Do not configure a provider for unattended paid work until the remaining budget and operational gates in the status document meet your requirements. Without configuration, ready work assigned to Atlas becomes blocked with the missing dependency recorded.

The runner prepares a draft or proposes replacement text for an explicitly requested saved selection. It has no shell, repository, browser, messaging or deployment tools. Its local journal reconciles completed output and blocks uncertain invocations. It permits one active execution at a time, caps a generation at 4,096 output tokens and two minutes, and renews authority every twenty seconds. The API reserves a shared engagement allowance before execution and charges runtime and attempts once at dispatch. A fixed deadline cannot be extended by heartbeats. Unknown provider charges keep their monetary holds; an uncertain invocation journal retains its concurrency slot until the deadline. These controls are not an exact final-bill guarantee.

Accept a shared document version, define and accept a business condition from it, and explicitly select that condition for work before execution. Historical accepted source versions remain usable; later draft edits do not replace them. Each execution records the complete condition and original source bodies, objective, exact versions, and digests. Mandatory condition inputs cannot be omitted to fit the context budget. Open the work item's captured context to inspect that record. Sources and results remain subject to current access rules.

A prepared result has an immutable original artifact and an agent-attributed shared draft. Edit the draft, accept its current saved version, and choose **Submit for review** to make that version the work's new candidate. This invalidates earlier candidate decisions and leaves the work awaiting independent verification. Document contributors remain recorded across edits; a previous coauthor cannot qualify as independent simply because someone else made the last edit.

## Use private native sessions

Open **my-work** under **Channels** to prepare a private ChatGPT/Codex or Claude session. The landing page shows the opening-prompt form, **Needs you**, recent sessions, and archived sessions. Your sessions also appear as child links beneath **my-work** in the shared sidebar, so you can return to a conversation or pending approval while using Inbox, Tasks, Documents, or other workspace pages.

Choose a registered project, connected agent, and local branch. Model and reasoning choices come from the native provider's catalog; **Approval permissions** describes the supported permission scope. **Create session** prepares an isolated worktree and carries the opening prompt into the conversation for review. **Send prompt** starts the turn within the selected runtime and shared allowance. Model, reasoning, and approval choices can change for a subsequent turn. The session's provider, project, and captured branch commit remain fixed; use **Change agent or branch in a new session** to start with different context.

Follow [native harness setup and usage](docs/native-harness.md) to register a repository and connect each account holder's subscription. Sessions remain private unless their owner links a task and chooses what to share. Native sign-in and session creation do not start a model turn. Native tool approval, task sharing, development integration, staging, and customer acceptance retain their separate authorization steps.

## Private installation

```sh
pnpm setup:local
pnpm private:up
```

Open **http://localhost:3001**. The Compose profile uses PostgreSQL, persistent Temporal development storage, the API serving the built UI, collaboration, workflow worker and runner. Ports bind to loopback. All base images are pinned by digest. This is a single-host development/private evaluation profile; enterprise OIDC, supported production Temporal operations, runtime database-role separation and restore certification remain release gates.

The private image has been built and exported successfully. All six Compose services run together against real PostgreSQL at port 3001. The optional local delivery supervisor runs separately on the operator host.

Do not run the host API and container API on port 3001 at the same time. The PGlite and container PostgreSQL profiles use separate stores; switching profiles is not a data migration.

## Verify

```sh
pnpm check                 # Strict checks, invariant/integration tests, production web build
pnpm test:postgres         # Same API suite against real PostgreSQL in an isolated test schema
pnpm verify:dispatcher    # Serial isolated PostgreSQL/Temporal recovery proofs; local infrastructure required
pnpm preflight             # Runtime, configured dependencies and unsupported capabilities
pnpm exec playwright install chromium
pnpm test:e2e              # With pnpm dev:full running and local setup complete
COFORM_TEST_URL=http://localhost:3001 pnpm test:e2e  # Against the private Compose installation
```

The historical [dispatcher source gate](artifacts/dispatcher-source-verification.json) passed **665 source checks** (662 package tests and three setup checks), strict checks/builds across **15 packages**, the full **183-case PostgreSQL API suite**, the **136-case engineering boundary proof**, and all three adopted recovery scripts through `pnpm verify:dispatcher`. That milestone's image `sha256:0270c7e4243ae3ffde54a4d3d933462d4507e10d8d5c84c04aff7277a5603b44` then passed all **49 browser/service scenarios in 366.482212 seconds**, with no failures, flakes or skips. Its [installation record](artifacts/dispatcher-installation-verification.json) confirms retained source/artifact/decision history and no allowance-policy change. Charged allowance at that milestone was **3,900/4,500 seconds and 28/30 attempts**, with no active reservations, reserved allowance or unknown-money holds. The configured browser operations added 270 seconds and two attempts; the missing-provider and recovery scenarios invoked no model and consumed no allowance. These are historical, bounded fixture/evaluation results, not current installation or allowance measurements; the complete architecture release gates remain unfinished.

The fenced suggestion milestone passed **505 source tests**, strict checks/builds across **15 packages**, **128 PostgreSQL API tests**, two explicit real-Docker checks, and the refreshed 130-test runtime boundary proof. Image `sha256:cc7cb3d735194ff57bb7fc714f18d0f03d2581eb9f80a8f878c370e2c9129d83` passed the [complete 40-scenario suite](artifacts/document-suggestion-browser-full.json) in **278.839525 seconds**, with no failures, flakes, or skips. Seven isolated executor scenarios use injected synthetic provider results through actual service boundaries. The [installed Temporal check](artifacts/document-suggestion-installed-unconfigured.json) confirms no invocation or consumed charge when the provider is absent. Retained canonical state, accepted artifacts, and the original business-acceptance operations/evidence/decision/allowance remain unchanged. No model or native account was invoked.

The preceding canonical document/proposal milestone passed **427 source tests**, strict checks/builds across **15 packages**, **113 API tests against PostgreSQL**, 14 realtime scenarios, three proposal synchronization scenarios, and three isolated browser stories. Image `sha256:4d7ec88a605083d7589d3e27ac0255d05c47d6b9d164b0401cf9fffbe984708d` passed the [complete 30-scenario browser suite](artifacts/document-proposal-browser-full.json) in **202.89521 seconds**, with no failures, flakes, or skips. Its migration and retained-business checks remain historical evidence.

The business acceptance slice passed `pnpm check`: **352 tests**, strict checks/builds across **14 packages**, and the operator script checks. All **93 API tests against real PostgreSQL**, two additional real-Docker cases, and the 130-test fixture boundary proof passed. Installed image `sha256:b26d1288974fd504eda851bad16ea3e92367a8abe8e75dd8a88cfde0d6f53864` passed the [fresh configured service flow](artifacts/business-acceptance-verification-fresh.json) in 45.944 seconds and [resumption](artifacts/business-acceptance-resumption-verification.json) in 15.629 seconds, preserving operation/evidence/decision identities and the same 300-second/two-attempt allowance. The fresh configured browser scenario passed in 68.060 seconds; the [complete browser suite](artifacts/business-acceptance-browser-full.json) passed **11 scenarios in 119.787136 seconds**, with no failures, flakes, or skips. Actual preview interaction preceded a separate synthetic review and customer decision; no model, native account, external deployment, or real client approval was involved.

The earlier closed engineering milestone passed **302 tests**, strict checks/builds across 14 packages, seven operator script checks, two additional real-Docker cases, and **75 PostgreSQL API tests**. Its image `sha256:6ac5a1232d8a92b066aa3b1565baf16ecaa787412bff6e2ecc3dcdf393aae750` passed **11 Playwright scenarios in 83.7 seconds**, without failures, flakes, or skips. That historical milestone preserved customer acceptance as pending and remains separate from the stronger business acceptance profile.

The earlier execution-budget slice passed 177 unit/integration tests and strict checks/builds across 12 packages. Its delivery adapter suite passed 19 tests, including two additional real-Docker cases. All 53 API tests passed against real PostgreSQL before the final one-line lazy-account initialization-order correction; the complete PGlite suite passed with that correction.

The private image `sha256:b46156b8b73345455520baee066c087653559115a01f250b0ca3230063dbbb00` passed the configured workflow and workspace-to-staging smoke checks. The full Playwright suite passed all 10 scenarios in 48.4 seconds, including isolated budget, execution-context, and access-boundary fixtures. Missing provider configuration released an undispatched reservation without charging usage; the real local build and release charged 150 seconds of runtime allowance and one attempt, then returned active reservations to zero. An isolated real Temporal check also resumed the same workflow ID after a capacity-policy change, without another ready event or a paid provider call. Recorded evidence and its limits appear in the [implementation status](docs/implementation-status.md).

The engineering source includes a bounded file broker, deterministic fixture supervisor, real private Git candidates, candidate-bound builds, and separate human development integration controls. Its 106-test fixture boundary proof and configured API smoke passed. The smoke charged 300 seconds of runtime allowance and two attempts, returned active reservations to zero, and preserved customer acceptance as pending. The first fresh engineering browser flow passed in 29.8 seconds before the final retry UI correction; the final image's full suite resumed those recorded effects without creating another engineering attempt. These additions are separate from the preceding budget image's verification claim. Follow the [local engineering guide](docs/local-engineering.md) for setup and evidence limits. The complete architecture release gates remain unfinished. Later authorized test releases may replace staging pointers recorded by earlier smoke checks.

The linked discussion milestone passed **526 source tests**, strict checks/builds across **15 packages**, **142 PostgreSQL API tests**, and all **46 browser/service scenarios** in **318.881811 seconds**. Image `sha256:43106f799feffedaf15273c37def09cd762a6640ac7c2bf004de39d66bfd7ea0` preserves canonical revision 4, accepted artifacts, and the original business operations/evidence/decision/allowance. Its unchanged engineering boundary fingerprint permits reuse of the prior 130-case and Docker proof. Populated document discussions are verified with isolated actual API/collaboration services and synthetic preparation checkpoints; retained installation records have no eligible linked document. No model was invoked.

`COFORM_CHROMIUM_PATH` can select an existing Chromium executable for browser verification. Browser tests add clearly named sample work/documents to the local evaluation workspace; they do not contact model providers or external client systems. API tests isolate their own databases/schema. Live verification artifacts are recorded under `artifacts/` and Playwright reports under `playwright-report/`.

Source control retains verification summaries and manifests. Raw execution logs, browser traces, screenshots, local credentials and runtime stores remain local; paths to those captures in historical summaries describe the originating verification installation.

Run the deterministic workflow checks against the local Compose evaluation installation with no paid provider configured:

```sh
node --import tsx scripts/verify-workflow.ts
node --import tsx scripts/verify-recovery.ts
```

These scripts load `.env` and create sample verification work. The recovery check deliberately interrupts the local Compose runner and workflow worker, then restores the services. Normal execution and forced worker restart recovery have passed: Temporal history confirms a heartbeat timeout, a retry, and completion with exactly one logical run.

## Structure

- `apps/web`: React, Vite, TanStack Query/Router and Tiptap workspace.
- `apps/api`, `packages/persistence`: authorized Hono commands/queries, SQL migrations, sessions, durable outbox and immutable records.
- `packages/contracts`, `packages/domain`: runtime schemas and pure authorization, acceptance, planning, budget, document and operation invariants.
- `apps/realtime`: authenticated Hocuspocus/Yjs synchronization and durable save receipts.
- `packages/document-sync`: canonical rich-text materialization, deletion-aware save frontiers, and identity-bound proposal anchors. See the [document suggestions guide](docs/local-document-proposals.md).
- `packages/workflows`, `apps/workflow-worker`: deterministic Temporal workflow and outbox dispatcher.
- `packages/runtime-api`, `apps/runner`: restricted AI SDK document preparation and invocation journal.
- `packages/runtime-engineering`, `apps/engineering-worker`: scoped file tools, durable source checkpoints, and an explicitly labeled deterministic engineering fixture supervisor. This flow is separate from native account sessions.
- `apps/harness`: private native subscription sessions in the **my-work** channel, with optional task progress and final-response sharing. Follow [native harness setup](docs/native-harness.md); integration, staging, and customer acceptance keep their separate authorization steps.
- `packages/delivery`: local Git candidate snapshots, isolated offline Node builds, protected verification, and filesystem staging adapters connected through authorized durable workspace jobs.
- `apps/delivery-worker`: the separate trusted local build/release supervisor and authorized preview listener. Follow [local delivery setup](docs/local-delivery.md) to configure its optional profile.

Read the [build order](docs/implementation-plan.md) and [bootstrap decision](docs/adr/0001-build-order-and-local-development.md) before expanding the implementation. The complete architecture includes capabilities that are not implemented or certified yet; the stage C released-engagement gate has not been met.

The [context and delivery decision](docs/adr/0002-context-and-delivery-boundaries.md) records the implemented execution boundary and the required next integration steps.

The optional [local delivery profile](docs/local-delivery.md) connects **Engineering & builds** and **Releases** to a real synthetic Git repository and private staging target:

```sh
pnpm setup:delivery
pnpm private:delivery
pnpm delivery:worker       # Keep the separate host supervisor running
node --import tsx scripts/verify-delivery.ts
COFORM_TEST_DELIVERY=1 COFORM_TEST_URL=http://localhost:3001 pnpm test:e2e
```

The smoke explicitly authorizes only its synthetic local staging release. A confirmed promotion leaves customer acceptance pending; record that decision separately after reviewing the deliverable.

The optional [local engineering profile](docs/local-engineering.md) extends this flow with operator-prescribed source edits, an immutable patch and Git candidate, and a separate human decision to integrate verified source before staging:

```sh
pnpm verify:engineering-boundary
pnpm setup:engineering          # Requires setup:delivery; preserves existing bindings
pnpm private:engineering
pnpm engineering:worker         # Separate terminal: bounded source fixture supervisor
pnpm engineering:delivery-worker # Separate terminal: replaces the earlier delivery supervisor
```

Use **Engineering** explicitly when creating a task, then open **Engineering & builds → Engineering fixture**. This profile needs no model key and does not establish native account conformance or autonomous interpretation of requirements. The guide documents the verified fixture flow, recovery procedure, and remaining limits.
