# Private-team browser checkpoint

The original 7 October checkpoint passed **51 distinct browser cases** at its
frozen frontend revision: 19 signed-identity PostgreSQL journeys and 32 isolated collaboration,
private-session, task, design and delivery cases. Three history cases were then
rerun with additional task-detail accessibility checks; they are not counted as
three new journeys. [The compact evidence record](../artifacts/private-team-browser-checkpoint.json)
retains source and screenshot hashes, exact profile boundaries and report counts.

The longer-history profile creates a fresh workspace through signed synthetic
OIDC, then adds 1,000 synthetic historical messages and 200 proposed tasks to its
disposable database. It creates no provider invocation, acceptance decision or
delivery receipt. Desktop (1440×1000), mobile (390×844) and narrow reflow
(320×640) checks cover conversation placement, long text, task filtering and
details, overview, empty results, and recovery from a failed workspace read.
Keyboard checks exercise jump to latest, task selection, clearing an empty search
and retrying the read. Scoped axe checks cover WCAG 2 A/AA, 2.1 AA and 2.2 AA;
all selected contexts have zero violations. Selected rendered captures were also
visually inspected, including the narrow task panel and mobile retry state.

The review corrected an everyday setup issue: a missing optional native-session
bridge now explains that private coding sessions are not configured. It no
longer implies that known sessions failed to refresh. Actual transport errors
remain retryable, while missing configuration or denied access hides cached
private titles. Twenty affected UI/parser tests and strict frontend build checks
pass, and independent review found no remaining issue in this change.

Reproduce against an explicitly disposable loopback PostgreSQL database:

```sh
pnpm --filter @coform/web build
COFORM_ONBOARDING_TEST_DATABASE_URL=<disposable-postgres-url> pnpm test:browser:onboarding
pnpm test:browser:ci
```

The first suite creates and drops its own PostgreSQL schema. The second starts
its own PGlite/API/realtime/native-bridge fixture; it does not use installed
workspace records, even where historical test titles contain “installed.” Use
the Playwright browser cache settings appropriate to the operator environment.
Neither command loads `.env` or invokes a live provider.

These checks do not establish production capacity, live identity/provider
conformance, full assistive-technology usability or independent operator
acceptance. Repeat them after later frontend changes and on the selected release
candidate before closing the release criteria.

## Updated frozen runtime checkpoint

The [8 October UTC checkpoint at `da04d83`](../artifacts/current-runtime-ui-load-da04d83.json)
passes **55 cases**:32 critical collaboration/private-session checks and23
signed-identity PostgreSQL onboarding checks, including the newer administrator
provider-receipt journeys. All pass once with no retries, failures or skips.
Scoped axe assertions cover the selected rendered states. All723 measured source
files matched the exact commit before and after execution. The240-request local
workload also passes its five operation limits (worst p95/p99:642/676ms against
1000/2500ms).

The evidence retains the wrapper’s original cleanup diagnostic: a bare socket
bind mistook four TIME_WAIT sockets for a running listener. Independent listener,
connection, process and PostgreSQL schema checks confirmed cleanup. Test outcomes
were preserved; no tests were repeated to replace that diagnostic.

This checkpoint precedes the subsequent invitation retry, existing-channel access
and citation-reader changes. Those additions require their own targeted evidence
and the final combined release-candidate browser pass.
