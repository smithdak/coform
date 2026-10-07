# Engagement outcomes and effort

Open **Overview → Outcomes & effort** to inspect the currently authorized shared records for an engagement. The report supports rolling 7, 30, 90, and 365 day periods and separate pages of 20 accepted outcomes, rejection decisions, and effort entries. It refreshes while open and offers an explicit refresh.

## What the measurements mean

- **Provider usage** includes dispatched, metered document, coding-provider, and shared-reply attempts whose original sources remain readable. Input and output tokens have separate reporting coverage. A reported zero is shown as zero; an absent measurement is shown as **Not reported**. Charges come from recorded monetary receipts in the account’s currency and minor units, never a token-price estimate. Unknown charges and dispatched attempts still awaiting a charge report remain separate. Reservations and parent delegation allocation caps are not charges. Private native sessions, subscriptions, local infrastructure, and older unmetered usage are outside this report; the execution allowance remains the broader engagement accounting view.
- **Human-accepted outcomes** are current completed tasks with an exact accepted candidate, a human decision, independent passing evidence, and accepted business conditions that still validate together. The report retains the artifact ID, digest, decision, evidence IDs, and requirement versions. Creating an artifact, completing a task, or passing a build is insufficient. Current roles do not certify an external customer’s identity, and this count does not measure business impact or release acceptance.
- **Explicit rework decisions** count recorded human rejections of exact candidates, preserving the work/source snapshot from each decision. Reruns are not inferred to be rework. The current rework queue is shown separately and is independent of the selected period.
- **Recorded operator effort** is an explicit self-report for a shared task: a UTC date, 1–480 minutes, coordination/review/implementation/recovery category, and an optional shared note of at most 500 characters. It is an estimate, not tracked elapsed time, billing, or productivity. Unrecorded effort remains unknown.

Attempt windows use dispatch timestamps and decision windows use decision timestamps. Effort uses the UTC calendar dates intersecting the selected period, including its first and last date. Later receipt reconciliation and effort corrections can change a previous period’s totals. The report labels its generation time.

Shared assignment replies currently lack a full immutable task-source graph. After that task revision changes, their usage is conservatively omitted rather than inferring historical access. Mention replies retain their original channel/message authorization. Consequently report totals describe visible supported records, not all engagement expenditure. They must not be used as an invoice or a complete accounting export.

## Recording and correcting effort

Choose **Record my effort**, select a task, and save an estimate. New dates must be within the past year, including today in UTC. Authorized internal teammates can read the entry and its history. Only its author can correct or void it, and that author must still have access to both the current task and its original recorded sources and candidate.

A correction requires the reviewed revision and a reason. It appends an immutable version; it does not replace the previous values. A void removes the entry from the recorded-minute total and keeps it in the list and history. Voided entries cannot be revived. An existing historical date remains correctable or voidable after it ages out of the reporting window; selecting a different date uses the normal one-year limit. Each entry supports at most 100 versions.

Closing a form keeps its draft in session memory. If a response is lost, **Retry saved request** reuses the exact request and idempotency key. Fields remain locked until the command outcome is known, avoiding a duplicate entry. Session reset clears retained drafts.

## Privacy and supported limits

Reports and effort records are available only to internal human administrators and members. Guest/client roles, agents, and services cannot obtain them. Counts and pages exclude records whose current or original provenance is no longer readable. Effort history, replayed command receipts, and activity visibility recheck that provenance even when a task later selects different sources. Source-service outages return a visible error; the UI hides stale totals and entry details after a failed refresh.

Reports run in one read-only, repeatable-read database transaction with request-local row and completed-authorization reuse. Inspection is limited to 1,000 records per scanned kind, 1,000 rejection events in the period, 3,000 inspected records overall, and 20 MB of scanned entity JSON. Processing checks a ten-second deadline between records; individual remote authorization uses the existing bounded source-request deadline. Exceeding these limits returns an explicit unavailable report, never a partial total. A shorter window reduces historical reservations and rejection events; oversized current task or effort inventories require an operator to review engagement size. No hidden-record total is returned.

## Reproducible verification

```sh
pnpm --filter @coform/api exec vitest run tests/reporting.test.ts --testTimeout=30000
TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/DATABASE pnpm --filter @coform/api exec vitest run tests/reporting.test.ts --testTimeout=30000
pnpm --filter @coform/web exec vitest run src/EngagementReport.test.tsx src/Overview.test.tsx
pnpm --filter @coform/web build
COFORM_ONBOARDING_TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/DATABASE pnpm test:browser:onboarding e2e/reporting.spec.ts
```

The API suite covers exact acceptance/evidence binding, retained rejection history, partial provider token and charge coverage, private-session exclusion, author-only correction/void history, period pagination, source revocation after mutable task changes, idempotent replay authorization, source outage errors, and historical corrections. The engineering protocol suite also checks coding-provider usage projection. UI tests cover missing measurements versus reported zero, stale-data hiding, immutable correction history, and uncertain-response draft recovery.

The browser journey uses a fresh isolated PostgreSQL schema and real signed OIDC validation against a synthetic identity transport. Two separate browser identities onboard through the normal invite flow, record independent evidence, and explicitly accept an exact artifact. The report and effort forms run on desktop and mobile with WCAG 2 A/AA, 2.1 AA, and 2.2 AA axe checks, clipping checks, durable history assertions, and screenshots. It invokes no live identity tenant or provider account; these checks do not certify those external dependencies or actual provider billing.
