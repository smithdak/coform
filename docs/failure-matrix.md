# Initial-profile failure verification

This matrix covers Linux/PostgreSQL, the read-only GitHub Markdown connector, one configured coding-provider adapter, and the protected issue-tracker/static-staging application profile. [The machine-readable map](failure-matrix.json) identifies runnable checks and their evidence boundaries. A mapped test is a coverage entry, not a claim that a live account, deployment host, or independent operator has passed it.

Run package tests from their package through `pnpm --filter … exec vitest run …`. Do not use root-level Vitest filename discovery: an installation may retain historical source worktrees under `data/`. Supply an explicit disposable `TEST_DATABASE_URL` for PostgreSQL checks. The mapped API/persistence commands use the same 15-second test timeout as `pnpm test:postgres`; serialize PostgreSQL suites because their advisory-lock identities are shared. The new scheduling and delivery-effects rehearsals do not read `.env` or installed records.

| Failure or boundary | Executable coverage | What it establishes |
| --- | --- | --- |
| Duplicate/out-of-order internal events, cursor loss and stale observations | API `dispatcher.test.ts`; `pnpm verify:scheduling` | Exact durable cursor/generation CAS, persisted consideration rotation, duplicate dispatch suppression and unrelated eligible progress. Scheduling uses real coordinators and Temporal; it does not kill/restart the coordinator process. |
| Simultaneous children, occupied parent/global capacity, unknown provider money | API `delegation.test.ts`, `budget.test.ts`; `pnpm verify:scheduling` | Ordinary leaf reservations enforce parent and engagement caps; unknown holds remain unknown. Healthy scopes progress while another scope is blocked. No global FIFO completion guarantee. |
| Runner interruption before settlement or after a committed checkpoint | `pnpm verify:scheduling`; engineering-worker `worker.test.ts` | Real runner process restarts do not repeat the injected provider invocation; ambiguous attempts retain their accounting hold. Engineering tests cover retained journals and definite unused admission separately. |
| Source outage, permission revocation during fetch and later SSE access | API `source-ingestion.test.ts`, `github-source.test.ts`, `engineering.test.ts`; `pnpm verify:scheduling` | Immutable repository/path/commit/blob identity, current scope/audience/account checks, bounded transport and recovery after access returns. Package tests inject transport; [bounded private-repository reads](github-live-verification.md) have separate live-account evidence. |
| Protected path escape, candidate checkpoint loss, source/ref races | Runtime-engineering `workspace.test.ts`; engineering-worker `worker.test.ts`; delivery `engineering-candidates.test.ts` | File-broker boundaries and actual local Git CAS, including an orphan Git process after supervisor SIGKILL. Adapter tests do not independently establish API authorization. |
| Plausible HTML with broken application behavior, byte/profile substitution, cancellation | Delivery `browser-verification.test.ts` with `COFORM_TEST_BROWSER=1`; API `delivery.test.ts` | Actual offline browser scenarios reject broken JavaScript, persistence, accessibility and containment; exact profile and output bindings reach immutable API evidence. |
| Concurrent reviewed integrations, stale approval, overlapping changes and rework | API `engineering-delivery.test.ts`; delivery `engineering-candidates.test.ts` | Persistent integration ordering, no renewal while waiting, actual competing Git candidates, retained conflict evidence and reviewed fresh-base adoption. No automatic merging or customer acceptance. |
| Git/staging effect succeeds but its successful API checkpoint is lost | `pnpm verify:delivery-effects` | Actual PostgreSQL → API → worker → Git/staging flow; a fresh worker instance observes the original effect under a separate bounded reservation without repeating it. |
| Human handoff after durable dispatch but before Git/staging effect; old preview authority | `pnpm verify:delivery-effects` | Current API authority blocks the physical effect. Later observation reports no effect; existing preview cookies stop working after membership revocation. |
| Staging pointer corruption/races or uncertain promotion | Delivery `delivery.test.ts`; API `delivery.test.ts`; `pnpm verify:delivery-effects` | Filesystem integrity/CAS, original-operation observation and exact retained artifact serving. The profile is private static staging, not an external production deployment. |
| Interrupted schema upgrade, future/corrupt migration history, concurrent startup | Persistence `upgrade.test.ts` with `TEST_DATABASE_URL` | Real PostgreSQL rollback/restart and preservation of historical rows/receipts. Historical fixture rows are not independent domain-accounting conformance evidence. |
| Backup/restore interruption, old-process fencing, current revocations and accounting | `pnpm test:recovery` with explicit disposable PostgreSQL and Temporal flags | Archive and actual activation boundaries, current authority/accounting carry-forward, old-generation denial and immutable release attestation. Full activation injects foreign-process inspection; independent installed-operator rehearsal remains separate. |
| Open HTTPS sessions revoked; proxy startup interrupted | `pnpm test:proxy-fixture`; `pnpm test:browser:proxy` | Actual Nginx/PostgreSQL desktop/mobile sessions, SSE/WSS closure and startup cleanup. Requires the disposable onboarding database and cached browser/proxy images; synthetic OIDC and a self-signed loopback certificate. |
| Candidate changes state, is replaced, or stops before verification finishes | [Application upgrade rehearsal](application-upgrade.md) | Exact old/new image, complete stopped checkpoint, durable maintenance health and conservative restore refusal. The opt-in image test requires both verified package paths and UID/GID1000. Installed promotion and restored successor startup remain separate evidence. |
| SQL state or archive changes; bounded capture is cancelled | `pnpm test:postgres-schema`; release `upgrade-state.test.ts`; `pnpm test:recovery` | Complete row/sequence and native schema comparisons, unsupported SQL authority refusal, cancellation and no partial archive publication. Actual database tests need their explicit fixture variables. |
| Interrupted core successor launch, changed container/PG identity, active writers or interrupted inventory refresh | [Recovered container launch](container-recovery-launch.md), [current successor inventory](recovery-successor-inventory.md), release `upgrade-successor.test.ts` | All four verified core services, current authority and a second verified archive pass the explicit actual-image fixture. Foreign process inspection is injected; optional workers, ordinary restart epochs and independent installed acceptance remain separate. |
| Remote staging URL, cookie boundary, revoked preview or interrupted proxy | [Private HTTPS staging](private-delivery-proxy.md); `pnpm verify:delivery-proxy`; `pnpm test:delivery-proxy-interruption` | Actual PostgreSQL/Git/build/staging/Nginx and desktop/mobile browsers verify exact assets and revocation; SIGTERM removes the exact owned proxy/schema/files. Synthetic actors/engineering and self-signed loopback TLS; installed DNS/certificates remain separate. |
| Reviewed removal interrupted or original targets replaced | [Retention/decommission tests](retention-and-decommission.md) in `pnpm test:recovery`; `pnpm test:team-storage` | Exact physical identity, private quarantine retry, preserved archive/output and permanent retirement fences. Fresh private-bind install-to-removal passes with real Temporal; existing application named-volume conversion/removal is not certified. |

## Delivery-effects rehearsal

From the repository root, run:

```sh
TEST_DATABASE_URL=<disposable-local-postgres-url> pnpm verify:delivery-effects
```

Prerequisites are Linux/amd64, workspace dependencies, local Docker at `/var/run/docker.sock`, at least 500 MB free temporary storage, and both pinned images already present:

- `node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e`
- `mcr.microsoft.com/playwright@sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7`

The command does not pull images. It uses an empty private Docker configuration, random PostgreSQL schemas, temporary local repositories and private staging directories. Containers run through the existing constrained offline builder and protected browser verifier. Cleanup addresses only resources created by the invocation. Set `COFORM_DELIVERY_EFFECTS_REPORT` to choose the report path; the default is `artifacts/release-delivery-effects-report.json`.

Each of three scenarios has a declared three-minute lifetime. Each creates a broken issue-tracker baseline, restores the useful repository-owned implementation through the actual protected engineering file broker, publishes a private Git candidate, and builds/verifies its exact bytes. The deterministic fixture invokes no coding provider. Its synthetic local sessions and fixture-protocol conformance registration are explicit test boundaries, not evidence of fresh OIDC onboarding or provider certification.

The first scenario loses the successful integration checkpoint after the Git effect, then loses the successful release checkpoint after staging promotion. Explicit synthetic human observation requests create distinct 30-second, zero-generation reservations. Fresh worker instances confirm the original effects without dispatching another effect, changing the Git reflog or rewriting the staging pointer. The preview serves the exact verified files and denies the existing cookie after a public membership revocation.

The remaining scenarios perform a public human work handoff after durable dispatch and before the physical Git/staging effect. Current effect authority refuses each operation. New observers record `not-integrated` or `not-promoted`; they do not renew the old decision or create an effect. Every scenario leaves customer acceptance pending and creates no customer decision record.

The October 7, 2026 report passed all three scenarios in 49.5, 32.0 and 32.2 seconds on Node 22.23.2/Linux x64. It retains measured-source hashes, actual image identities, public request outcomes, immutable intents/receipts, budget reservations, protected browser observations, Git heads and exact staging pointers. The source hash check and owned-resource cleanup passed. It found a real protocol mismatch: the worker supplied its retained integration intent during normal observation, while the API attempted to insert the already-retained immutable row. The API now accepts the exact original intent without replacement and rejects altered location/provenance; the focused API regression covers repeated observation, changed repository location, corrupted work identity and restoration when the API intent is absent.

The transport fault is injected before API settlement after a real effect. This specific rehearsal uses fresh worker instances, not supervisor SIGKILL or installed-process restart. Separate candidate and scheduling checks cover their stated process-kill cases. Do not combine those facts into an untested claim of complete process crash coverage at every instruction boundary.

## External and independent release gates

The local matrix does not close these gates:

- An authorized live GitHub test repository and real credential revocation/rate-limit behavior.
- A configured real coding-provider account producing useful work, independently verified delivery, and actual provider billing reconciliation within a human-approved spending limit.
- Fresh-team identity-provider onboarding and the complete documented engagement/recovery workflow performed by an independent operator on the supported installation.
- Capacity and latency measurements on the final deployment host, and explicit human/customer acceptance of the delivered outcome.

GitHub webhook ingestion and external repository writes are outside the initial read-only connector; no webhook certification is claimed. Azure DevOps, Windows, additional providers and CMS certification remain later extensions.
