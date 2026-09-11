# Verification history

[Documentation](README.md) · [Verification records](README.md#ux-and-verification-records) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Durable dispatcher](#durable-dispatcher)
- [Fenced document suggestions](#fenced-document-suggestions)
- [Canonical documents and proposals](#canonical-documents-and-proposals)
- [Business acceptance](#business-acceptance)
- [Engineering milestone](#engineering-milestone)
- [Execution allowance](#execution-allowance)
- [Private workflow and staging](#private-workflow-and-staging)
- [Engineering fixture](#engineering-fixture)
- [Linked document discussion](#linked-document-discussion)

</details>

Historical verification records formerly collected in the root README. Test counts, image digests, elapsed times, and allowance observations apply only to the milestones described here; they are not current installation measurements.

See [implementation status](implementation-status.md) for current evidence and release gates, or [local development](local-development.md#verify) for verification commands.

## Durable dispatcher

The historical [dispatcher source gate](../artifacts/dispatcher-source-verification.json) passed **665 source checks** (662 package tests and three setup checks), strict checks/builds across **15 packages**, the full **183-case PostgreSQL API suite**, the **136-case engineering boundary proof**, and all three adopted recovery scripts through `pnpm verify:dispatcher`. That milestone's image `sha256:0270c7e4243ae3ffde54a4d3d933462d4507e10d8d5c84c04aff7277a5603b44` then passed all **49 browser/service scenarios in 366.482212 seconds**, with no failures, flakes or skips.

Its [installation record](../artifacts/dispatcher-installation-verification.json) confirms retained source/artifact/decision history and no allowance-policy change. Charged allowance at that milestone was **3,900/4,500 seconds and 28/30 attempts**, with no active reservations, reserved allowance or unknown-money holds. The configured browser operations added 270 seconds and two attempts; the missing-provider and recovery scenarios invoked no model and consumed no allowance. These are historical, bounded fixture/evaluation results, not current installation or allowance measurements; the complete architecture release gates remain unfinished.

## Fenced document suggestions

The fenced suggestion milestone passed **505 source tests**, strict checks/builds across **15 packages**, **128 PostgreSQL API tests**, two explicit real-Docker checks, and the refreshed 130-test runtime boundary proof. Image `sha256:cc7cb3d735194ff57bb7fc714f18d0f03d2581eb9f80a8f878c370e2c9129d83` passed the [complete 40-scenario suite](../artifacts/document-suggestion-browser-full.json) in **278.839525 seconds**, with no failures, flakes, or skips. Seven isolated executor scenarios use injected synthetic provider results through actual service boundaries. The [installed Temporal check](../artifacts/document-suggestion-installed-unconfigured.json) confirms no invocation or consumed charge when the provider is absent. Retained canonical state, accepted artifacts, and the original business-acceptance operations/evidence/decision/allowance remain unchanged. No model or native account was invoked.

## Canonical documents and proposals

The preceding canonical document/proposal milestone passed **427 source tests**, strict checks/builds across **15 packages**, **113 API tests against PostgreSQL**, 14 realtime scenarios, three proposal synchronization scenarios, and three isolated browser stories. Image `sha256:4d7ec88a605083d7589d3e27ac0255d05c47d6b9d164b0401cf9fffbe984708d` passed the [complete 30-scenario browser suite](../artifacts/document-proposal-browser-full.json) in **202.89521 seconds**, with no failures, flakes, or skips. Its migration and retained-business checks remain historical evidence.

## Business acceptance

The business acceptance slice passed `pnpm check`: **352 tests**, strict checks/builds across **14 packages**, and the operator script checks. All **93 API tests against real PostgreSQL**, two additional real-Docker cases, and the 130-test fixture boundary proof passed. Installed image `sha256:b26d1288974fd504eda851bad16ea3e92367a8abe8e75dd8a88cfde0d6f53864` passed the [fresh configured service flow](../artifacts/business-acceptance-verification-fresh.json) in 45.944 seconds and [resumption](../artifacts/business-acceptance-resumption-verification.json) in 15.629 seconds, preserving operation/evidence/decision identities and the same 300-second/two-attempt allowance.

The fresh configured browser scenario passed in 68.060 seconds; the [complete browser suite](../artifacts/business-acceptance-browser-full.json) passed **11 scenarios in 119.787136 seconds**, with no failures, flakes, or skips. Actual preview interaction preceded a separate synthetic review and customer decision; no model, native account, external deployment, or real client approval was involved.

## Engineering milestone

The earlier closed engineering milestone passed **302 tests**, strict checks/builds across 14 packages, seven operator script checks, two additional real-Docker cases, and **75 PostgreSQL API tests**. Its image `sha256:6ac5a1232d8a92b066aa3b1565baf16ecaa787412bff6e2ecc3dcdf393aae750` passed **11 Playwright scenarios in 83.7 seconds**, without failures, flakes, or skips. That historical milestone preserved customer acceptance as pending and remains separate from the stronger business acceptance profile.

## Execution allowance

The earlier execution-budget slice passed 177 unit/integration tests and strict checks/builds across 12 packages. Its delivery adapter suite passed 19 tests, including two additional real-Docker cases. All 53 API tests passed against real PostgreSQL before the final one-line lazy-account initialization-order correction; the complete PGlite suite passed with that correction.

## Private workflow and staging

The private image `sha256:b46156b8b73345455520baee066c087653559115a01f250b0ca3230063dbbb00` passed the configured workflow and workspace-to-staging smoke checks. The full Playwright suite passed all 10 scenarios in 48.4 seconds, including isolated budget, execution-context, and access-boundary fixtures. Missing provider configuration released an undispatched reservation without charging usage; the real local build and release charged 150 seconds of runtime allowance and one attempt, then returned active reservations to zero.

An isolated real Temporal check also resumed the same workflow ID after a capacity-policy change, without another ready event or a paid provider call. Recorded evidence and its limits appear in the [implementation status](implementation-status.md).

## Engineering fixture

At this earlier checkpoint, the engineering source included a bounded file broker, deterministic fixture supervisor, real private Git candidates, candidate-bound builds, and separate human development integration controls. Its 106-test fixture boundary proof and configured API smoke passed. The smoke charged 300 seconds of runtime allowance and two attempts, returned active reservations to zero, and preserved customer acceptance as pending.

The first fresh engineering browser flow passed in 29.8 seconds before the final retry UI correction; the final image's full suite resumed those recorded effects without creating another engineering attempt. These additions are separate from the preceding budget image's verification claim. Follow the [local engineering guide](local-engineering.md) for setup and evidence limits. The complete architecture release gates remain unfinished. Later authorized test releases may replace staging pointers recorded by earlier smoke checks.

## Linked document discussion

The linked discussion milestone passed **526 source tests**, strict checks/builds across **15 packages**, **142 PostgreSQL API tests**, and all **46 browser/service scenarios** in **318.881811 seconds**. Image `sha256:43106f799feffedaf15273c37def09cd762a6640ac7c2bf004de39d66bfd7ea0` preserves canonical revision 4, accepted artifacts, and the original business operations/evidence/decision/allowance. Its unchanged engineering boundary fingerprint permits reuse of the prior 130-case and Docker proof. Populated document discussions are verified with isolated actual API/collaboration services and synthetic preparation checkpoints; retained installation records have no eligible linked document. No model was invoked.
