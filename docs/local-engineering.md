# Local engineering fixture

[Documentation](README.md) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Configure and start](#configure-and-start)
- [Provider engineering configuration](#provider-engineering-configuration)
- [Exercise the product flow](#exercise-the-product-flow)
- [Allowance and recovery](#allowance-and-recovery)
- [Verification status and limits](#verification-status-and-limits)

</details>

This optional profile prepares an attributed source change, builds its actual Git candidate, and requires separate human decisions for development integration and staging. The engineering adapter applies operator-prescribed JavaScript, content, and stylesheet replacements. It does not call a model, interpret arbitrary requirements, or run a native account session. [ADR 0004](adr/0004-engineering-runtime-boundary.md) describes the boundary and the later capabilities it does not establish.

## Configure and start

Use the [private installation](../README.md#private-installation) with Node 24, pnpm, Docker, Git, and Linux `flock`. The offline builder requires the pinned Node image to be cached locally; it uses `--pull never` and installs no dependencies. Set up the [delivery profile](local-delivery.md) first. No model key or provider configuration is needed for this fixture.

```sh
pnpm setup:local
pnpm setup:delivery
pnpm verify:engineering-boundary
pnpm setup:engineering
pnpm private:engineering
```

### Conformance and fixture bindings

The boundary command runs the focused domain, budget, filesystem, Git, and worker checks. It records the exact tested source fingerprint and fixture protocol results under `artifacts/engineering-boundary-verification.json`. Initial engineering setup requires a matching proof from the preceding 24 hours. It registers fixture conformance with a seven-day validity period; fixture evidence cannot enable a native runtime.

Setup creates two independent repositories and staging targets under `data/engineering`: one for the API smoke and one for browser acceptance. `fixture.json` describes the smoke binding; its `browser` object describes the dedicated browser binding. They have separate repository identities, physical directories, effect locks, and environments. Both start at an exact registered base commit.

### Start the host supervisors

Keep each host supervisor running in its own terminal:

```sh
pnpm engineering:worker
```

```sh
pnpm engineering:delivery-worker
```

Stop the earlier `pnpm delivery:worker` supervisor before starting the combined engineering delivery supervisor. The combined configuration also retains the original delivery bindings, and both delivery processes would otherwise compete for the preview listener at `127.0.0.2:3004`. Use `http://localhost:3001` for the workspace. The API, engineering supervisor, and delivery supervisor must load the same configured binding revisions.

### Credentials and retained configuration

The engineering supervisor holds its own service credential. The Docker-capable delivery supervisor uses the separate delivery credential. The launcher supplies only its selected API URL, configuration, service credential, process path, and production mode. If explicitly configured, only the engineering process also receives `COFORM_ENGINEERING_OPENAI_API_KEY`; the delivery process never receives it. The Compose override supplies the public registrations and service credentials to the API. Private configuration, access tokens, local journals, and repository paths remain under ignored `data/` files.

`setup:engineering` preserves an existing installation. It does not reset its repositories, staging pointers, conformance records, or completed operations. Rerunning the boundary proof does not itself renew an existing registration. Changed or expired runtime/repository policy needs an explicit operator configuration update with appropriate versions and newly observed evidence.

## Provider engineering configuration

For a fresh OIDC team, follow [first provider registration](provider-engineering.md).
It supplies the seed-free prepare, protocol, separately authorized account probe
and reviewed publication commands. The fixture commands above remain development
fixtures and do not configure a newly onboarded team's generated scope.

The fixture remains available, and `setup:engineering` still registers only the fixture. A separate `provider` mode now implements a real OpenAI request/tool loop with the same protected file broker and reviewed delivery pipeline. The API continues to reject `native` account runtimes.

Provider registration requires matching trusted API and worker records:

- The API runtime uses `mode: "provider"`, its explicit adapter ID/version and revision, and `provider: { provider: "openai", model, maxSteps, maxOutputTokens, reservationMinor }`. Select the model ID explicitly; no default model or default paid account is selected.
- The worker's `providers` array contains the matching `runtimeId`, `runtimeRevision`, `adapterVersion`, `repositoryId`, and exact `provider` settings. A repository/runtime pair can select either fixture or provider execution. Existing repository, path policy, checkpoint, and candidate bindings still apply.
- Operator conformance uses `evidenceKind: "provider-account"`, the same `provider` settings, and all six existing checks. Its immutable evidence identifies `executionSource: "actual-provider-session"` and the actual session reference. Neither fixture proof nor injected test results constitute this live evidence. Reusing a conformance record after changing model or limits is denied.
- Configure a positive engagement monetary limit and `reservationMinor` before admission. The human selects the registered runtime; browser payloads cannot override its reservation or model settings.
- Set `COFORM_ENGINEERING_OPENAI_API_KEY` in the private engineering worker environment or its private `worker.env`. The API and delivery process do not receive this key. `pnpm engineering:worker` forwards this key only to the engineering supervisor. Start the worker directly with its explicit configuration when using a separate installation layout.

The worker checks current source membership, accepted context, grant, lease, configuration, and fixed deadline before each provider request and broker operation. The model sees only read/apply tools for its exact source allowlist. It must read before editing; no shell, network tool, Git, integration, release, or approval tool exists. Requests are bounded by the configured step/output limits, at most 31 model tool calls, a 500 KB serialized message limit per model request, and the original 120-second execution deadline. Truncation, no changed source, cancellation, and stale authority block completion. Successful generation is followed by the supervisor's final checkpoint and the existing private candidate path.

Provider token usage is recorded without inventing a price. The monetary reservation is an accounting allowance, not a provider-enforced billing cap. Success, interruption, and uncertain provider outcomes retain unknown cost until an operator supplies an actual provider receipt through the existing budget reconciliation flow. Additional provider admission stops while unknown usage remains.

Current automated evidence uses an injected model adapter, real broker/filesystem/Git, and API accounting tests. Live account conformance and a paid representative engagement remain unverified until authorized credentials, a bounded evaluation budget, and the test repository are available. These implementation tests do not establish that a real model has produced a verified deliverable.

## Exercise the product flow

1. Sign in to Northstar. Create a requirements document using the selected fixture's `requirementsContent`, then accept that saved version. The fixture pins this as context; only the declared protected checks establish automated verification.
2. Create work with **Execution type → Engineering**, select Atlas as the agent assignee, and explicitly select the accepted requirements. Creating or assigning the work does not start execution.
3. Open **Engineering & builds → Engineering fixture**. Select the work, exact repository binding, configured fixture runtime, and accepted requirements. Inspect the base commit and allowed paths, then choose **Run engineering fixture**. Admission checks current source access, conformance, work revision, grant, and shared execution allowance.
4. Wait for **Durable checkpoint recorded** and **Private Git candidate recorded**. Download the immutable patch or inspect the candidate receipt. The patch preserves fixture/actor attribution; these records alone do not mean that a build passed.
5. Switch to **Build & verification**. Select the engineering work, its confirmed candidate, and the matching staging environment. The candidate pins its original repository, base/candidate commits, and requirements. Choose **Request build & verification** and inspect the actual build log and independent protected evidence.
6. Choose **Integrate verified candidate**. Review the exact base-to-candidate change, checkpoint, source and output digests, repository revision, and evidence. Supply a human reason and explicit confirmation. Only a confirmed integration receipt establishes that the registered development branch advanced.
7. Open **Releases** and make a separate staging decision. Review the exact verified output and current target, record a reason, and explicitly authorize the staging release. After promotion is confirmed, create an access link and open the result on its separate host. Exercise the changed heading, preview button result, and details navigation.

Staging remains unavailable for engineering source until development integration is confirmed. Integration and staging leave work in verification with customer acceptance pending. Neither decision certifies every prose requirement or records a customer outcome.

The browser fixture is reserved for the opt-in browser story. For manual exploration, use an independently registered fixture rather than advancing the browser repository before its first acceptance run.

## Allowance and recovery

All executions share the engagement account displayed in **Overview**. Current fixed allowances are:

| Operation | Runtime allowance charged at dispatch | Execution attempts consumed |
| --- | ---: | ---: |
| Engineering fixture | 120 seconds | 1 |
| Independent build and verification | 120 seconds | 1 |
| Human-authorized development integration | 30 seconds | 0 |
| Human-authorized staging release | 30 seconds | 0 |
| Candidate or delivery reconciliation | 30 seconds | 0 |

A successful path therefore charges 300 seconds of allowance and two attempts, excluding retries or reconciliation. These are conservative allowances, not measured CPU or elapsed time. Fixture provider money is not applicable; host/Docker infrastructure costs remain unmeasured. [Execution allowance operations](execution-limits.md) explains how to inspect or change limits without resetting counters.

### Recover an uncertain candidate

The worker writes a durable marker before dispatch. A missing local runtime journal or repeated queued snapshot does not authorize another execution. Polling skips marked queued attempts so independent work can progress. After the original fixed deadline, the worker can acquire a separate bounded observer reservation for an unresolved candidate. It checks the exact original Git intent and physical repository under the effect lock; it never repeats the old source edits or ref publication. Missing both durable intent copies remains a blocker.

Temporary GitHub outages and rate limits hide affected queued jobs from the engineering poll without revoking their grant or charging execution. If access fails between polling and dispatch, the API can issue a specific unused-admission receipt only after the transaction rolls back and a locked check confirms the exact queued job, fence and untouched reservation, with no execution attempt. The worker retains that receipt in its private journal and may retry only the unchanged queued identity under fresh authority. Unrelated queued jobs can progress. The original grant and reservation expiry still apply; restoration of source access does not renew them. A revoked source remains denied. Generic HTTP failures, lost responses, mismatched receipts and any failure after dispatch remain uncertain and cannot enable another execution.

### Reconcile integration and staging

An uncertain development integration has a separate **Reconcile development integration** action in **Engineering & builds**. An uncertain staging operation uses its existing reconciliation action in Releases. Resolve the original operation before starting another effect or changing a binding. A changed base, missing historical repository, revoked source access, or changed configuration stays blocked rather than silently merging, republishing, or inspecting an unrelated empty location.

### Resume an existing fixture

Each supplied repository starts with one operator-pinned base. Successful development integration advances that branch. A human can now [adopt that exact confirmed integration as the next base](integration-queue.md), with a recorded reason and unchanged historical receipts. New attempts retain the adopted base and its complete proof chain; old attempts keep their original base. A recorded integration conflict can enter a separately reviewed rework revision, which still needs a new explicit execution decision. Arbitrary branch heads and unconfirmed effects cannot become a base. Do not reset the branch or delete operation journals to rerun acceptance.

## Verification status and limits

> [!NOTE]
> The results below describe the engineering milestone. See [implementation status](implementation-status.md) for the latest installed checkpoint.

At the recorded engineering milestone, the source passed `pnpm check` with 302 tests, strict checks/builds across 14 packages, and strict checks for seven operator scripts. Two additional real-Docker cases and all 75 API tests against real PostgreSQL also passed. The [recorded fixture boundary proof](../artifacts/engineering-boundary-verification.json) contains 106 passing focused tests. That proof covers the deterministic fixture protocol, real local filesystem/Git behavior, and worker recovery tests with a synthetic control-plane client. Its check labels do not certify an actual native account's network/process isolation or provider usage.

The [configured engineering smoke](../artifacts/engineering-verification.json) passed against the actual API, filesystem broker, Git, Docker builder, protected verifier, and separate staging supervisor. It recorded one engineering attempt and one build attempt, charged 300 seconds of allowance, returned active reservations to zero, and left work in verification with customer acceptance pending. Rerunning the smoke resumed the same records without duplicate effects or additional charged usage.

The first fresh engineering browser story passed in 29.8 seconds and exercised the downloaded patch, real candidate/build evidence, both explicit human decisions, changed preview heading and JavaScript interaction, navigation, mobile layout, and exclusion of the Coform session cookie from the preview host. After the delivery retry UI correction, private image `sha256:6ac5a1232d8a92b066aa3b1565baf16ecaa787412bff6e2ecc3dcdf393aae750` passed all 11 browser scenarios in 83.7 seconds, including safe resumption of those engineering records.

The final run had no failures, flaky results, or skipped tests. Desktop and mobile screenshots are under `artifacts/screenshots/engineering-*`. These engineering results are separate from the earlier budget-slice image and its ten scenarios documented in the [README](../README.md#verify).

### Run the browser story

To run the dedicated browser acceptance story with both supervisors available:

```sh
COFORM_TEST_ENGINEERING=1 COFORM_TEST_URL=http://localhost:3001 pnpm exec playwright test e2e/engineering.spec.ts
```

Run the configured API smoke first, then the browser story, without competing jobs changing the same target or shared allowance during accounting checks. The browser test uses its stable named work and resumes recorded successful stages after a partial failure. Blocked or uncertain stages fail with a recovery explanation. It never resets Git or blindly repeats an integration/release. `COFORM_CHROMIUM_PATH` may select an already installed Chromium binary.

### Supported profile

The broker supports at most 256 regular UTF-8 files totaling 5 MB, 32 tool operations, and 64 MB of workspace storage including abandoned generations. The protected static build installs no dependencies and supports no arbitrary shell, package manager, external network, binary assets, recursive delegation, general merge queue, external hosting, or native autonomous coding. Filesystem cancellation is cooperative, with trusted supervisor-only storage and separately bounded Git subprocesses. Native account compatibility, production isolation and operations, general recovery/migration, and the complete architecture release gates remain separate work. See the [broker](../packages/runtime-engineering/README.md) and [worker](../apps/engineering-worker/README.md) implementation notes.
