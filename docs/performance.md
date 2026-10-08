# Private-team performance profile

Run `TEST_DATABASE_URL=<disposable-local-postgres-url> pnpm verify:load` to exercise the API over loopback HTTP with real PostgreSQL. It creates a unique schema, synthetic sessions and history, then drops its schema. It does not read `.env`, use installed workspace records, call a provider, or start agent work. Set `COFORM_LOAD_REPORT` to choose the JSON report path.

The initial workload uses 12 simultaneous participants, 1,000 historical messages, 200 tasks, and 20 requests per participant. Each participant cycles through workspace snapshots, conversation reads, Inbox reads, message writes, and a cross-client permission denial. The 240 measured requests include full response-body transfer. The declared acceptance limits are zero unexpected responses, at most 1,000 ms at the 95th percentile and 2,500 ms at the 99th percentile **for each operation**, rather than a pooled average that could hide one slow journey.

The first run found workspace snapshots at 1,704 ms p95. Each task repeated reads of the same channel and memberships while walking its source permissions. The API now reuses entity rows only inside the existing read-only, repeatable-read transaction. Bulk lists also populate point reads. Every source and permission check still runs, returned rows are copied to prevent mutation of retained authority, and no data cache survives the request. Subsequent requests observe membership and channel revocation.

The measured follow-up passed all five operation limits. The report records per-operation latency, errors, response sizes, throughput, runtime and hardware, and hashes of the measured read-path sources. Tests additionally verify that a 200-task snapshot stays below 100 database queries, filters work after channel removal, and denies a later request after membership revocation.

This is a development API benchmark, not a production capacity guarantee. The profile excludes browser rendering, external network and identity-provider latency, provider execution, scheduling fairness, and monetary reconciliation. The [concurrent scheduling rehearsal](scheduling-performance.md) now supplies separate bounded agent, interruption, and accounting evidence. Live provider and deployment-host capacity remain separate release gates. Repeat the profile on the final supported deployment, alongside concurrent bounded agent workloads, before certifying release criterion R6. Larger histories still need pagination and broader measurements; these results do not imply unlimited history support.

The frozen `da04d83` checkpoint on 8 October UTC repeats this workload: all240
responses were correct, all five operation limits passed, and the worst measured
p95/p99 were642/676ms. The [combined evidence record](../artifacts/current-runtime-ui-load-da04d83.json)
includes the source closure, exact commit and raw load-report digest alongside
its browser checks. It predates the subsequent invitation, channel-access and
citation-reader additions; the final candidate and deployment host still need
verification within the same declared limits.

The [later `5e04c29` checkpoint](../artifacts/current-runtime-ui-load-5e04c29.json)
includes invitation recovery, channel membership and citation reading. All 240
responses are correct; the worst per-operation p95/p99 are 645/656 ms, within the
same 1,000/2,500 ms limits. All 737 measured application/tooling/test sources match
the unchanged committed checkout. These results retain the declared local profile
and its exclusions; deployment-host and live-provider measurements remain open.

The separate [subscription scheduling workload](subscription-scheduling.md) passed
29 checks at `8f933383` using the actual coordinator, Temporal workflows and runner
with synthetic account observations and Responses. Its 32-child profile completed
28 results, retained one interrupted invocation without replay, and left three
siblings unstarted. Independent accounts overlapped while a shared account stayed
within its concurrency limit; token observations and `null` monetary usage remained
distinct. The [source-bound evidence](../artifacts/subscription-scheduling-verification.json)
includes the original-deadline recovery and independent post-run cleanup audit.
This supplements the API-key workload; actual subscription plan controls,
provider behavior and deployment-host capacity remain outside its evidence.
