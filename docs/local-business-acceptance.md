# Local accepted business condition fixture

[Documentation](README.md) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Prepare the operator configuration](#prepare-the-operator-configuration)
- [Start the combined installation](#start-the-combined-installation)
- [Exercise the accepted-condition flow](#exercise-the-accepted-condition-flow)
- [Run the recorded acceptance checks](#run-the-recorded-acceptance-checks)
- [Allowance, recovery, and evidence limits](#allowance-recovery-and-evidence-limits)

</details>

This profile carries an explicitly accepted business condition through real local engineering, build, integration, and staging, then records a separate independent review and customer decision. It extends the [local engineering profile](local-engineering.md) using separate repositories and staging targets. The adapter still applies operator-prescribed source changes; it does not interpret arbitrary prose or invoke a model or native account. [ADR 0005](adr/0005-business-acceptance.md) defines the acceptance and historical-record boundaries.

## Prepare the operator configuration

Use Node 24, pnpm, Docker, Git, Linux `flock`, and an already cached pinned Node build image. The supported builder uses `--pull never`, disables container networking, and installs no dependencies. The existing private installation and both `data/delivery` and `data/engineering` configurations are prerequisites. If those installations do not exist, follow their setup steps first; do not delete or reset an existing fixture to recreate them.

With a stable source tree, run:

```sh
pnpm verify:engineering-boundary
pnpm setup:business-acceptance
```

### Proof and conformance lifetime

The first command records the tested source fingerprint and fixture protocol evidence in `artifacts/engineering-boundary-verification.json`. Initial setup requires a matching proof less than 24 hours old and checks the fingerprint again before publishing the new enabled runtime registration. The conformance record expires seven days after the proof observation. Rerunning a proof does not silently renew an existing runtime registration.

### Configuration and preserved state

Setup writes new configuration under `data/business-acceptance`. It merges previous engineering and delivery registrations, preserving their original service credentials, worker state directories, candidate journal root, effect locks, repository roots, and staging targets. It does not rewrite anything under `data/engineering` or `data/delivery`, rotate credentials, reset Git, or start a service. Conflicting old identities or inconsistent historical state cause an error instead of replacement.

Private JSON, environment, metadata, and proof files are created exclusively with mode `0600` under a mode `0700` installation directory. `fixture.json` is written last. Reentry preserves a completed installation; an incomplete directory is retained for operator inspection and is never automatically cleaned up or reset.

### Binding reference

| New binding | Identifier or path |
| --- | --- |
| Fixture runtime | `runtime-business-acceptance-fixture`, revision 1, `brokered-files@1` |
| Primary repository | `repository-business-acceptance`, `data/business-acceptance/repository` |
| Primary staging | `environment-business-acceptance-staging`, `data/business-acceptance/staging` |
| Browser repository | `repository-business-acceptance-browser`, `data/business-acceptance/browser-repository` |
| Browser staging | `environment-business-acceptance-browser-staging`, `data/business-acceptance/browser-staging` |
| Combined engineering configuration | `data/business-acceptance/worker.json` |
| Combined delivery configuration | `data/business-acceptance/delivery-worker.json` |
| API metadata and service credentials | `data/business-acceptance/api.env` |
| Fixture metadata | `data/business-acceptance/fixture.json`; its `browser` object identifies the independent browser scenario |

The new repositories have distinct physical directories and effect locks. Both combined supervisors retain the **same historical candidate journal root**, and each repository uses the same effect lock in engineering and delivery. Earlier runtime registrations remain available for authorized historical observation; old records do not gain fresh business acceptance or execution authority by being loaded into the combined configuration.

## Start the combined installation

Stop the previous host supervisors before launching their combined replacements. Use Ctrl-C in the terminals running `engineering:worker`, `engineering:delivery-worker`, or `delivery:worker`; do not leave an older delivery supervisor competing for the preview listener. Preserve their state directories. An interrupted or uncertain operation requires its existing recovery path, not deletion of its journal.

Rebuild and start the private services with the additional API overlay:

```sh
pnpm private:business-acceptance
```

Then keep each combined host supervisor running in its own terminal:

```sh
pnpm business-acceptance:worker
```

```sh
pnpm business-acceptance:delivery-worker
```

Open `http://localhost:3001`. The preview remains on the separately authorized `127.0.0.2:3004` host, including previews of earlier registered releases. Engineering and delivery receive their own existing service credentials. The launcher passes only the selected credential/configuration, API URL, process path, and production mode; provider keys and the general document-runner credential are not inherited. Docker remains available only to the trusted delivery supervisor.

## Exercise the accepted-condition flow

1. Use Northstar's synthetic identities. Create a requirements document from the primary fixture's `requirementsContent`, save it, and accept that exact version. Later draft edits do not replace the accepted source.
2. Create one observable business condition from the accepted source. Review its text, immutable body/digest, and provenance, then explicitly accept the **condition definition**. Its proposer and acceptor may be the same authorized human; this does not accept an implementation.
3. Create engineering work and explicitly select the accepted condition. Selection advances work revision. Keep the source document available to the owner, agent, and intended output audience. The actual captured context must contain both the complete condition artifact and its original source body; an opaque version ID or an omitted mandatory source is insufficient.
4. In **Engineering & builds**, select the new repository/runtime and run the deterministic fixture. Inspect the attributed checkpoint, patch, and confirmed private Git candidate. Request the candidate's independent build and protected verification using its matching new staging environment.
5. Review and explicitly authorize development integration, then make a separate staging decision in Releases. The business condition, work plan, and business policy remain unchanged through both operations. Protected file, content, and navigation checks remain separately labeled deployment evidence.
6. After staging is confirmed, open its authorized preview and observe the required heading, button result, and navigation. Work must still show customer acceptance pending at this point.
7. An authorized human who is independent of the artifact author, all recorded contributors, and the assignee records a result against the exact condition acceptance and current deliverable. Make a separate explicit customer acceptance decision using that evidence. Only this last step completes the business outcome.

### Attribution and changed conditions

Complete implementation attribution is required for independent business evidence for every artifact type. Selecting a new condition cannot repair an old artifact's unknown authorship. An unanchored Git build without established complete implementation provenance can still have historical delivery records, but it cannot establish business acceptance merely because its protected checks passed.

The initial UI supports this single-condition human-review profile. Automatic extraction, general business-condition evaluators, live attributed document proposals, and native engineering are later work. A definition change creates a new immutable version and decision, then an explicit replacement selection. Old versions, evidence, context, and decisions remain intact. Fresh effects require current bindings; authorized observation may inspect an original exact intent without repeating its effect.

## Run the recorded acceptance checks

<details>
<summary><strong>Recorded milestone evidence</strong></summary>

The configured primary business-acceptance flow, safe resumption, fresh configured browser story, and complete 11-scenario browser suite pass on the new private image. They exercise actual preview interaction followed by separate synthetic review and customer decisions. The [installation record](../artifacts/business-acceptance-installation-verification.json) binds the results to the image and source; the earlier engineering milestone remains separate evidence.

</details>

Run the primary smoke without concurrent Northstar jobs changing shared allowance or its active staging target:

```sh
pnpm verify:business-acceptance
```

This invokes `scripts/verify-engineering.ts --business-acceptance`. It uses the new primary fixture and separate `artifacts/business-acceptance-verification-progress.json` and `artifacts/business-acceptance-verification.json` records; the original engineering smoke's metadata and progress are preserved. The script checks actual condition/source context, protected-only acceptance denial, real local Git/Docker/staging, actual browser interaction, and a separately attributed **synthetic fixture review and customer decision**. Those evaluation decisions do not claim a real client approved a campaign or that a human manually operated the automated browser.

The script preserves stable operation identities. Rerun it to resume recorded successful stages after a partial failure; it must not repeat an uncertain effect or reset an advanced repository. Its own output artifact is the evidence of completion, not the presence of a setup file.

Once a run is recorded as passed, rechecking it reads the retained operations, conditions, evidence, and decision, and opens its existing preview. Fresh execution commands are disabled. It checks that this invocation adds no allowance, so unrelated work completed since the original run does not invalidate its original accounting proof. Keep its successful evidence file and progress together; missing history must be restored. The [later resumption check](../artifacts/business-acceptance-later-resumption-verification.json) verified this after the separate browser executions.

After the primary smoke, exercise the dedicated browser repository separately:

```sh
COFORM_TEST_ENGINEERING=1 COFORM_ENGINEERING_FIXTURE_PATH=data/business-acceptance/fixture.json COFORM_TEST_URL=http://localhost:3001 pnpm exec playwright test e2e/engineering.spec.ts
```

The browser scenario uses `fixture.browser` and its own named work. Do not manually advance that repository before its first test. Chromium must be installed; `COFORM_CHROMIUM_PATH` may select an existing binary. An independently registered repository/base is required for an unrelated fresh scenario after integration advances a branch.

## Allowance, recovery, and evidence limits

The primary engineering-to-staging path charges **300 seconds of runtime allowance and two execution attempts**: 120 seconds/one attempt for engineering, 120 seconds/one attempt for build/verification, 30 seconds/no attempt for development integration, and 30 seconds/no attempt for staging. Definition acceptance, condition selection, evidence recording, and the customer decision do not invoke a model or consume an execution attempt. The browser repository's separate run consumes its own allowance. Retries and bounded observation consume additional reservations.

These are conservative charged allowances, not measured elapsed time or a monetary bill. Provider money is not applicable to the fixture; infrastructure cost remains unmeasured. Use [execution allowance operations](execution-limits.md) to inspect or change policy without erasing usage. Unknown process stop or effect outcome remains distinct from budget settlement.

Keep original journals, recorded intents, registered roots, refs, and effect locks available during recovery. Restoring historical configuration for observation cannot grant a new integration or promotion. Missing both intent copies is a blocker, and an empty replacement directory cannot prove an old effect absent. Legacy jobs without business bindings remain readable and may retain authorized preview/observation access; new effects and new business acceptance require explicit accepted records.

| Verification layer | Current recorded scope |
| --- | --- |
| Contracts and pure rules | 121 passing domain tests, including 23 requirement tests, plus strict contract/domain checks. |
| New fixture boundary | 130 passing focused tests; source fingerprint `76527502e11544e5a1a825207d33c307bb32e307f87541678c81b4d1b67dee58`. This is deterministic fixture protocol evidence, not native-account conformance. |
| Frontend and isolated UI story | 24 frontend tests and the isolated full UI condition story pass. These are separate from configured engineering service acceptance. |
| Standard and database checks | `pnpm check` passed 352 tests and strict checks/builds across 14 packages and operator scripts. All 93 API tests passed against real PostgreSQL with files run serially and a 15-second per-test timeout; two additional real-Docker tests passed. |
| Installed private runtime | Image `sha256:b26d1288974fd504eda851bad16ea3e92367a8abe8e75dd8a88cfde0d6f53864`, configuration digest `sha256:f28296e65291e89898f0f23754cb4b00c4cec68d6b3e11b4f7520f15b83b01a4`. All four application containers use that image; six Compose services and two combined host supervisors run together. |
| Configured primary flow | The [fresh service smoke](../artifacts/business-acceptance-verification-fresh.json) passed in 45.944 seconds with real local engineering/build/staging, actual browser interaction, protected-only acceptance denial, and separate synthetic review/customer decisions. It charged 300 seconds and two attempts and returned active reservations to zero. |
| Safe resumption | The [repeat-run check](../artifacts/business-acceptance-resumption-verification.json) passed in 15.629 seconds with identical operations, evidence, decision, and allowance. No repository reset or provider invocation occurred. |
| Installed UI and configured browser | Read-only desktop and 390-pixel mobile inspection passed without unexpected errors; historical records remained visible. The fresh configured browser scenario passed in 68.060 seconds (68.725463 seconds total). The [complete browser suite](../artifacts/business-acceptance-browser-full.json) passed all 11 scenarios in 119.787136 seconds, with no failures, flakes, or skips. Its engineering resumption took 16.356 seconds. |
| Earlier engineering milestone | The [installation record](../artifacts/engineering-installation-verification.json) retains its completed 302-check/75-PostgreSQL/11-browser evidence. Its prior 106-test [boundary proof](../artifacts/engineering-milestone-boundary-verification.json) and test report are archived separately from the new proof. |

The broker remains bounded to 256 regular UTF-8 files totaling 5 MB, 32 operations, and 64 MB of workspace storage. The offline static Node profile has no package downloads, arbitrary runtime shell, external network, binary assets, recursive delegation, or general merge queue. No paid model, native account, external deployment, or real customer approval is performed. The full architecture remains unfinished; see the [implementation status](implementation-status.md).
