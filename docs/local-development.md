# Local development and evaluation

[Documentation](README.md) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Run locally](#run-locally)
- [Enable collaboration and workflows](#enable-collaboration-and-workflows)
- [Private installation](#private-installation)
- [Verify](#verify)
- [Optional delivery profile](#optional-delivery-profile)
- [Optional engineering profile](#optional-engineering-profile)

</details>

Detailed setup, execution, and verification instructions for Coform’s local profiles. Start with the [README](../README.md#run-locally) for a quick introduction, and check [implementation status](implementation-status.md) for supported capabilities and remaining release gates.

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

### Configure document preparation

To enable customer-account document preparation, explicitly configure `OPENAI_API_KEY` and `OPENAI_MODEL`, a positive `providerReservationMinor` in the API setting `COFORM_EXECUTION_LIMITS`, and a positive monetary limit on the persisted engagement account. Restart the affected services. Follow [execution allowance operations](execution-limits.md) to inspect or change the policy without resetting usage. Model IDs for this document runner are supplied by the installation operator; it does not silently select a vendor route or model.

Do not configure a provider for unattended paid work until the remaining budget and operational gates in the status document meet your requirements. Without configuration, ready work assigned to Atlas becomes blocked with the missing dependency recorded.

### Execution and recovery limits

The runner prepares a draft or proposes replacement text for an explicitly requested saved selection. It has no shell, repository, browser, messaging or deployment tools. Its local journal reconciles completed output and blocks uncertain invocations. It permits one active execution at a time, caps a generation at 4,096 output tokens and two minutes, and renews authority every twenty seconds.

The API reserves a shared engagement allowance before execution and charges runtime and attempts once at dispatch. A fixed deadline cannot be extended by heartbeats. Unknown provider charges keep their monetary holds; an uncertain invocation journal retains its concurrency slot until the deadline. These controls are not an exact final-bill guarantee.

### Review context and submit a result

Accept a shared document version, define and accept a business condition from it, and explicitly select that condition for work before execution. Historical accepted source versions remain usable; later draft edits do not replace them. Each execution records the complete condition and original source bodies, objective, exact versions, and digests. Mandatory condition inputs cannot be omitted to fit the context budget. Open the work item's captured context to inspect that record. Sources and results remain subject to current access rules.

A prepared result has an immutable original artifact and an agent-attributed shared draft. Edit the draft, accept its current saved version, and choose **Submit for review** to make that version the work's new candidate. This invalidates earlier candidate decisions and leaves the work awaiting independent verification. Document contributors remain recorded across edits; a previous coauthor cannot qualify as independent simply because someone else made the last edit.

For native subscription sessions, use the separate [native harness guide](native-harness.md). The harness is excluded from `pnpm dev:full`.

## Private installation

For a fresh private team, follow [team onboarding](team-onboarding.md) to configure OIDC, your HTTPS origin, and the private JSON setup file:

```sh
pnpm setup:team --config /private/coform-team.json
pnpm private:up
```

For sample evaluation only, use `pnpm setup:local` in a separate fresh checkout, then `pnpm private:up`.

Open the configured HTTPS origin for your team, or **http://localhost:3001** for sample evaluation. The Compose profile uses PostgreSQL, persistent Temporal development storage, the API serving the built UI, collaboration, workflow worker and runner. Ports bind to loopback. All base images are pinned by digest. This is a single-host development/private evaluation profile; live identity-provider acceptance, supported production Temporal operations, runtime database-role separation and remaining release verification remain tracked release gates.

The profile runs six Compose services, with the API serving the built UI at port 3001 and persisting data in PostgreSQL. The optional local delivery supervisor runs separately on the operator host. See [implementation status](implementation-status.md) for recorded installation verification.

Do not run the host API and container API on port 3001 at the same time. The PGlite and container PostgreSQL profiles use separate stores; switching profiles is not a data migration.

## Verify

```sh
pnpm check                 # Strict checks, invariant/integration tests, production web build
pnpm test:postgres         # Same API suite against real PostgreSQL in an isolated test schema
pnpm verify:dispatcher     # Serial isolated PostgreSQL/Temporal recovery proofs; local infrastructure required
pnpm preflight             # Runtime, configured dependencies and unsupported capabilities
pnpm exec playwright install chromium
pnpm test:e2e              # With pnpm dev:full running and local setup complete
COFORM_TEST_URL=http://localhost:3001 pnpm test:e2e  # Against the private Compose installation
```

See [verification history](verification-history.md) for milestone reports and [implementation status](implementation-status.md) for the current checkpoint.

`COFORM_CHROMIUM_PATH` can select an existing Chromium executable for browser verification. Browser tests add clearly named sample work/documents to the local evaluation workspace; they do not contact model providers or external client systems. API tests isolate their own databases/schema. Live verification artifacts are recorded under `artifacts/` and Playwright reports under `playwright-report/`.

Source control retains verification summaries and manifests. Raw execution logs, browser traces, screenshots, local credentials and runtime stores remain local; paths to those captures in historical summaries describe the originating verification installation.

### Workflow and restart checks

Run the deterministic workflow checks against the local Compose evaluation installation with no paid provider configured:

```sh
node --import tsx scripts/verify-workflow.ts
node --import tsx scripts/verify-recovery.ts
```

These scripts load `.env` and create sample verification work. The recovery check deliberately interrupts the local Compose runner and workflow worker, then restores the services. Normal execution and forced worker restart recovery have passed: Temporal history confirms a heartbeat timeout, a retry, and completion with exactly one logical run.

## Optional delivery profile

The optional [local delivery profile](local-delivery.md) connects **Engineering & builds** and **Releases** to a real synthetic Git repository and private staging target:

```sh
pnpm setup:delivery
pnpm private:delivery
pnpm delivery:worker       # Keep the separate host supervisor running
node --import tsx scripts/verify-delivery.ts
COFORM_TEST_DELIVERY=1 COFORM_TEST_URL=http://localhost:3001 pnpm test:e2e
```

The smoke explicitly authorizes only its synthetic local staging release. A confirmed promotion leaves customer acceptance pending; record that decision separately after reviewing the deliverable.

## Optional engineering profile

The optional [local engineering profile](local-engineering.md) extends this flow with operator-prescribed source edits, an immutable patch and Git candidate, and a separate human decision to integrate verified source before staging:

```sh
pnpm verify:engineering-boundary
pnpm setup:engineering          # Requires setup:delivery; preserves existing bindings
pnpm private:engineering
pnpm engineering:worker         # Separate terminal: bounded source fixture supervisor
pnpm engineering:delivery-worker # Separate terminal: replaces the earlier delivery supervisor
```

Use **Engineering** explicitly when creating a task, then open **Engineering & builds → Engineering fixture**. This profile needs no model key and does not establish native account conformance or autonomous interpretation of requirements. The guide documents the verified fixture flow, recovery procedure, and remaining limits.
