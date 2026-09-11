# Client spaces, Team, and Work verification

[Documentation](README.md) · [UX history](README.md#ux-and-verification-records) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Implemented behavior](#implemented-behavior)
- [Source evidence](#source-evidence)
- [Browser evidence](#browser-evidence)
- [Installation and live-provider evidence](#installation-and-live-provider-evidence)

</details>

> [!NOTE]
> **Historical checkpoint.** Results and authorization notes apply to the source and installation recorded here. See [current status](implementation-status.md) for later changes.

This record covers the client-space navigation and native session implementation. The source gate, 26 selected browser scenarios, and installation checks pass. Subscription sign-in and live provider turns remain unverified.

## Implemented behavior

- The client rail selects a full client space. **Team** opens Overview and contains Inbox, channels, tasks, documents, and releases. **Work** opens private agent sessions, with the existing engineering/build controls still available separately.
- Inbox combines authorized engagements within the selected client space for the current user. Mentions, thread replies, assignments, work requiring attention, and the user's pending native approvals have exact destinations. Durable **read/unread** state is independent of **needs action**; marking read does not finish work or answer an approval. Native bridge outages retain ordinary items and display a notice that native attention was not checked.
- Human engagement administrators can create, rename, archive, and restore channels. Creation records both channel membership and membership access. Exact revisions and stable command identities protect retries. Archive preserves authorized history and prevents new messages or edits.
- The API and native bridge enforce current human membership, full scope, and private session ownership. A session creates a separate Git worktree and records its provider identity. Turns retain prompts, provider events, nested trace relationships, exposed reasoning summaries, tool/file activity, approvals, and provider-reported usage. Append/replacement events and earlier trace pages remain inspectable; missing provider detail is not invented.
- Native turn admission durably reserves shared runtime, attempts, and concurrency before dispatch. Retrying an uncertain response preserves the original attempt and deadline. The bridge checks current API execution authority before dispatch and approvals and during execution. A separate guardian stops the native process group after bridge death or the original deadline. A teardown failure remains uncertain; an exact confirmed stop receipt can release its slot before the fixed deadline, after which the bounded-lifetime reaper may release it. Runtime and attempt consumption is not refunded.

## Source evidence

The machine-readable record is [client-work-source-verification.json](../artifacts/client-work-source-verification.json). It retains SHA256 hashes and completion timestamps for the logs, package counts, skipped profiles, and verification boundaries.

| Check | Result | Evidence |
| --- | --- | --- |
| Full `pnpm check` | 764 passed, 7 skipped; strict checks and builds for 16 packages; operator scripts strict | `artifacts/client-work-source-check.log` |
| Final focused web tests | 114 passed across 19 files | `artifacts/client-work-web-final.log` |
| Final web strict/build | Passed; 2,499 modules transformed | `artifacts/client-work-web-build-final.log` |

The 764 total comprises 761 package tests and three local setup tests. The later 114-test web run is a recheck, not an additional unique-test count. Turborepo reused matching cached results for unchanged tasks. Five PostgreSQL concurrency cases and two Docker execution cases were skipped in the standard profile; this record does not claim a fresh PostgreSQL or Docker acceptance run.

Relevant source coverage includes ten harness API tests, nine channel/Inbox API tests, and 34 harness package tests. Four harness lifetime cases use actual temporary Node processes to verify abrupt parent loss, deadline termination of a leader and descendant, cancellation with a confirmed stop callback, and an `EPERM` teardown that remains uncertain. Other harness tests use injected providers and temporary protocol/storage fixtures. The final web build retains an advisory warning for the 581.89 kB minified Documents chunk; the build succeeds.

## Browser evidence

The [browser record](../artifacts/client-work-browser-verification.json) preserves all intermediate failures and the final two clean runs: 17 scenarios in 54.932650 seconds and nine in 13.251041 seconds. All **26** pass with no failures, flakes, or skips. Six cover the new client and Work journeys; 20 cover existing accessibility, panels, settings, navigation, and session recovery.

The fixture in [scripts/client-work-fixture.ts](../scripts/client-work-fixture.ts) uses fresh PGlite data, the built web app, actual API and harness bridge, deterministic injected providers, and actual API authority/stop callbacks. It launches no Codex or Claude CLI, uses no provider account, and consumes no installed allowance. Private test credentials stay in a temporary access file.

The new journeys cover client/Team/Work navigation; channel creation, exact retry, archive/restore and retained history; personal Inbox read/action separation; session creation, streaming replacements, nested raw trajectories, reload, exact allowance, approvals, denial, interruption, ownership boundaries and settings connections. Earlier failures exposed a prompt-draft/command recovery-key collision, which is fixed. Other corrections made default client selection, request origins, asynchronous modal focus and mobile transition timing explicit.

Desktop and 390px mobile screenshots were reviewed after the corrections. The final Inbox capture has a fully closed navigation drawer, and the selected Work session matches the attention status in its header. The eight [rendered contrast samples](../artifacts/client-work-rendered-contrast.json) meet 4.5:1. These scoped checks do not establish complete accessibility compliance or product parity.

## Installation and live-provider evidence

The [installation record](../artifacts/client-work-installation-verification.json) records image `sha256:1c31c2f1f46aa1352a8b01b556bf860cf761adad224cf38b1ae57edb00de94a0`. All six Compose services run, with all four application containers on that image. The [source comparison](../artifacts/client-work-installed-source-verification.json) matches 367 installed files against fingerprint `a0ae856f83f993fd79c5732cf0c87efe9f9897ee61d26462770c3e47984206e9`; the 368-file manifest also includes `.env.example`, which the existing Docker ignore rule intentionally excludes from the image.

Before/after reads preserve canonical revision 4 and its exact digests, the accepted artifact and attribution, ten historical configuration hashes, engineering/delivery jobs, active releases and the entire allowance projection. Revision 163 retains **600 seconds and two attempts**, with zero active reservations. No policy changed and no installed execution was started. The new native bridge configuration and service actor are additive.

### Host bridge and Compose layers

The operator-host native bridge runs as `coform-harness.service`, a transient user service with restart-on-failure, bound to the private Docker gateway. It is active for this local session; this record does not claim boot-persistent provisioning. The API retains all existing delivery, engineering and business-acceptance Compose layers plus the native harness overlay. The regular app is at `http://localhost:3001`.

### Read-only browser inspection

The [installed browser inspection](../artifacts/client-work-installed-browser.json) passes ten read-only checks in 11.099 seconds, with eleven desktop/mobile captures and no unexpected page, console or HTTP errors. Both real native clients are detected, with their connections marked sign-in-required and no sessions created. The initial diagnostic classified the expected anonymous session-check 401 as a failure; the corrected harness records that exact pre-authentication response separately and still rejects any post-authentication error.

Budget, channels and native sessions are unchanged, and the temporary login is closed. Account-holder subscription sign-in and an actual live provider turn are **not verified** by the source, fixture or read-only installation evidence.

### Subscription and isolation limits

The host bridge supports native ChatGPT/Codex and Claude subscription connections and rejects API-key fallback. Subscription billing is not a measured per-turn monetary charge in Coform; absent token/cost observations remain absent. See [native-harness.md](native-harness.md) for setup, recovery, and operating instructions.

The supported deployment is a trusted local/operator host. Separate profile directories, application ownership checks, and worktrees are not OS isolation between mutually untrusted users: native tools run with the bridge operating-system account's permissions. Native client protocol compatibility and a successful account-holder turn must be checked against the intended installed client versions before relying on live execution.
