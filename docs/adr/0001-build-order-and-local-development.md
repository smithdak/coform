# Build shared foundations as vertical slices

[Decision index](README.md) · [Operator guide](../local-development.md) · [Current status](../implementation-status.md)

> [!NOTE]
> **Recorded status:** accepted for implementation, 9 September 2026.

## Decision

Coform starts from the architecture specification, without importing unfinished products. The implementation order follows the critical path: authenticated shared conversation → transactional work and immutable artifacts → independent review → collaborative editing → durable orchestration → certified real delivery integrations.

Build each path through contracts, pure domain rules, persistence, API and UI before adding another service boundary. Parallelize work on these layers against explicit contracts, then integrate and test the combined result. Do not create empty packages for later stages.

## Runtime and storage

The monorepo uses the registry-available TypeScript 7.0.2, Node 24.20.0 production runtime, pnpm 11.22.0 and exact versions in the workspace catalog and lockfile. The architecture's proposed Node 24.21.0 was not available in the inspected registry; the runnable baseline takes precedence over an unverified version claim.

PostgreSQL remains the database. An additional PGlite adapter runs the same parameterized SQL and migrations for persistent local development and isolated integration tests. PGlite is one process, not a replacement for PostgreSQL in a shared server deployment. PostgreSQL and Temporal are also exercised as real local services. [PGlite filesystem documentation](https://pglite.dev/docs/filesystems) describes its Node filesystem persistence.

Temporal is the only workflow engine. The local Compose profile uses the CLI development server with a persistent database. It is a local integration environment, not a supported highly available Temporal deployment. Before a team production rollout, replace it with a supported self-hosted Temporal installation and validate backup, upgrade and restore procedures.

The initial entity repository stores scoped, indexed JSONB business projections. Commands enforce transactions, aggregate revisions, attribution and outbox publication. This reduces bootstrap duplication while keeping domain objects separate from storage. Dedicated tables, migration-role separation and tested RLS are required before an enterprise deployment is certified.

## Identity and execution

Local identity uses generated, private bootstrap tokens exchanged for expiring HttpOnly sessions. No default password or public token is shipped. OIDC and installation onboarding remain explicit release gates; the local token configuration must not be advertised as enterprise identity.

The API runtime prepares documents through a restricted AI SDK ToolLoopAgent with no privileged tools. Native coding runtimes, arbitrary shell execution and deployment connectors are not enabled by this adapter. Model configuration is explicit. Unknown costs remain unknown. Invocation journal entries prevent an uncertain model response from silently starting another paid request.
