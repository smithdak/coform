# Independent browser application verification

`browser-application-verifier@1` is the first supported interactive application profile. It builds a dependency-free browser application with the existing `offline-node-build@1` driver, then independently observes the exact built bytes in Chromium. The representative application in `examples/issue-tracker` supports creation, editing, completion, searching, filtering, and browser-local persistence. It has no server data store, remote API, package installation, or shared issue database.

This profile is separate from `static-campaign-verifier@1`. Existing static fixture environments retain their declared text, local navigation, and served-file checks. A browser result establishes its configured scenarios; it does not establish every business requirement, complete accessibility, customer acceptance, or permission to integrate/release. Those human decisions remain separate.

## Supported installation

- Linux amd64 Docker host with working unprivileged Chromium user namespaces.
- The existing pinned Node build image and the browser image cached before execution. Workers use `--pull never`; no network package installation happens during a job.
- Playwright Core `1.63.0` and axe-core `4.14.0`, installed by the repository lockfile outside the candidate.
- An operator-owned delivery configuration with a dedicated verifier identity and a protected browser profile. The engineering path policy must exclude these supervisor files, configuration, and build driver.

The browser image's linux/amd64 manifest was read from the Microsoft registry for `mcr.microsoft.com/playwright:v1.63.0-noble` on 2026-10-07:

```text
mcr.microsoft.com/playwright@sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7
```

Its inspected image configuration ID is `sha256:2c1f4e0fd6450f43ddb46d60c2a6df30855a8588e165b1f2559fb0eda8d7ff35`. Reproduce cache preparation with:

```bash
docker pull --platform linux/amd64 mcr.microsoft.com/playwright@sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7
docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' mcr.microsoft.com/playwright@sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7
```

The [official Playwright Docker guidance](https://playwright.dev/docs/docker) explains version matching, non-root execution, and the seccomp profile required for Chromium sandboxing. Coform vendors the [versioned upstream seccomp profile](https://github.com/microsoft/playwright/blob/v1.63.0/utils/docker/seccomp_profile.json), with provenance and its Apache license beside it. Coform additionally allows `chroot` inside Chromium's user namespace while retaining no outer capabilities. Hosts that cannot run this sandbox fail verification; there is no `--no-sandbox`, privileged-container, `SYS_ADMIN`, or unconfined fallback.

## Registering an application environment

Use the existing real repository and delivery setup described in [local engineering](local-engineering.md) and [local delivery](local-delivery.md). A fresh OIDC team uses its actual onboarding scope IDs and admin-created agent membership; the example does not require seeded identities. Clone/copy the representative source into a dedicated Git repository owned by that team. The candidate path policy may expose the three `src/` files while protecting `build.mjs`.

Generate the same profile for the API and worker from trusted installation code:

```ts
import { browserProfileDigest, browserRequirementVersions, issueTrackerProfile } from '@coform/delivery';

const profile = issueTrackerProfile('your-dedicated-verifier-service-id');
const common = {
  id: 'your-application-staging-id', scope: actualTeamScope, revision: 1,
  requirementVersions: browserRequirementVersions(profile), planRevision: 1,
  policyVersion: 'issue-tracker-staging@1',
  verificationProfileDigest: browserProfileDigest(profile),
};

// One environment entry in the API's COFORM_DELIVERY_BINDINGS.
const apiEnvironment = {
  ...common, name: 'Issue tracker staging',
  verifierActorId: profile.verifierActorId, browserProfile: profile,
};

// Matching entry in the separately credentialed delivery worker's configuration.
const workerEnvironment = {
  ...common, rootPath: '/absolute/private/path/to/issue-tracker-staging', profile,
};
```

Do not put `requiredText` or `navigationPath` on a browser environment; those belong to the static profile. Preserve repository IDs, scope, revisions, private absolute paths, and dedicated service credentials in the existing configuration. Validate with `DeliveryConfigurationSchema` and `DeliveryWorkerConfigSchema` before restarting API/worker. Profile changes require a new environment revision and new build; existing authorizations retain their original digest. Browser clients can choose configured IDs but cannot submit or replace the profile.

The initial scenarios are independently installed in `packages/delivery/src/issue-tracker-profile.ts`:

| Check | Observed behavior |
| --- | --- |
| `issue-lifecycle@1` | Desktop creation, editing, completion, reload persistence, status filtering, automated accessibility, overflow |
| `issue-mobile-search@1` | Mobile creation and search filtering, automated accessibility, overflow at 390 × 844 |
| `issue-keyboard@1` | Keyboard submission, expected focus movement, completion, automated accessibility, overflow |
| `contained-browser-requests@1` | No observed out-of-artifact network request, WebSocket, download, or unexpected window during the scenarios |
| `browser-runtime-errors@1` | No observed page or console errors during the scenarios |

Each scenario starts in a fresh browser context. Checks use exact accessible roles/names and a bounded action schema; profiles cannot inject shell commands, arbitrary JavaScript, arbitrary selectors, or external navigation. The profile digest pins action order, inputs, assertions, viewports, dependency versions, browser image, and verifier identity. Accessibility results use axe's WCAG A/AA rules; incomplete results are retained for human review.

## Execution and evidence

The container has no network, read-only filesystem and trusted mounts, UID/GID 1000, all capabilities dropped, `no-new-privileges`, private IPC, 128 process slots, 768 MiB RAM, one CPU, and bounded temporary storage. Chromium's own sandbox remains enabled. Browser verification receives the original execution deadline and abort signal and cannot renew the allowance. It is capped at 60 seconds by default, at most 120 seconds when explicitly configured, and at most 96 declared steps. Cleanup must finish before a successful record is returned.

The internal serving policy matches the separate-host deployment preview: local scripts/styles/assets and browser storage work, application network APIs and network form submissions are forbidden. The sandbox permits JavaScript form submit handlers so keyboard and native form semantics remain usable. Preview access still rechecks its expiring authority per resource and accepts GET/HEAD only.

Successful records bind source digest, built artifact digest, build/candidate IDs, profile digest, and verifier identity. They retain the observed scenario log, image configuration ID, dependency versions, and its digest. API checkpoints reject missing/changed logs, wrong profile identity, or missing required checks. The delivery review shows profile/scenario identity, declared coverage, and the independent browser observations. Integration and staging still require explicit human authorization for those exact bytes.

## Reproducible verification

Install the lockfile, cache the pinned images, then run:

```bash
COFORM_TEST_BROWSER=1 pnpm --filter @coform/delivery exec vitest run test/browser-verification.test.ts
pnpm --filter @coform/delivery-worker test
pnpm --filter @coform/api exec vitest run tests/delivery.test.ts
pnpm --filter @coform/web exec vitest run src/Delivery.test.tsx
```

The browser suite creates disposable source and real Git commits, uses the protected Docker builder, and exercises the built issue tracker. Adversarial cases retain valid-looking static HTML while breaking JavaScript, persistence, network containment, native form submission, or accessible control names. Each must fail for its specific observed defect. Cancellation must remove its container before returning. Without `COFORM_TEST_BROWSER=1`, Docker-dependent cases are explicitly skipped; unit/protocol tests are not browser execution evidence.

The CI integration job caches both immutable image references, enables the Docker cases, and uploads `browser-application-verification.json`. The successful application test writes that report only after the real build and all configured browser scenarios pass. It retains the exact source/build manifests, profile, observed log and digests, and explicitly marks provider execution, external deployment, and human acceptance as unperformed. Set `COFORM_BROWSER_VERIFICATION_REPORT` to an absolute output path to retain the same report locally. Adversarial test failures still fail the suite even if the separate useful-application report already exists.

This implementation and its local Docker evidence do not certify a live coding provider or real GitHub account, independent customer acceptance, or an independent operator rehearsal. Those release gates require their own separately recorded evidence. The profile is limited to the declared Chromium scenarios and a static browser application with local storage; backend applications, external APIs, other architectures/browsers, and broader accessibility/manual design review remain outside this initial profile.
