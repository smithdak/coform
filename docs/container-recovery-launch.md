# Launching a recovered release image

This command selects an independently verified release image for an already activated replacement installation. It supports the four core services on one Linux host with UID/GID 1000, PostgreSQL 18, and the original external installation control directory. It does not replace the existing host launcher or reinterpret that launcher's pinned Node executable as the image runtime.

The activation plan must already be complete. The selected release package must match the independently pinned host checkout's exact commit, tracked source, lockfile, and built web bytes. Keep the immutable package source separate from the host checkout used for installed host dependencies. The new launch plan separately records the image's verified Node runtime, the activation and configuration digests, exact effective environment, command, and physical mount identities. Application dependencies retain the documented clean frozen-lockfile trust boundary.

The initial and failed-upgrade recovery paths use the same activation procedure. For a failed upgrade, first obtain the exact unchanged-state original-release bridge described in [application-upgrade.md](./application-upgrade.md). Continue through normal full restoration and successor activation using that original release. This launcher cannot waive release equality, revive the original generation, or make a changed database compatible with older binaries.

## Review and start

Use a private operator directory outside application checkouts, restored data, and the control directory. As with activation, launch the CLI directly from an unrelated working directory; a `pnpm` parent holding a checked source directory can correctly fail process inspection. Full Linux `/proc` visibility and matching ownership remain required. Disposable tests that inject foreign-process inspection do not certify a normal operator's host visibility.

For each service, save a mode-0600 request in that private directory:

```json
{
  "version": 1,
  "service": "api",
  "staged": "/srv/coform-recovery/replacement",
  "releasePackage": "/srv/coform-releases/reviewed-original",
  "directory": "/srv/coform-operator/api-launch",
  "reviewer": "operator reviewing this exact image and activation"
}
```

Use the same staged installation and package, but separate request and launch directories, for `runner`, `realtime`, and `workflow`. Start and verify API first, then the other services. No service starts when its plan is prepared.

```sh
/absolute/node --import /absolute/tsx-loader /absolute/coform/scripts/release/activation-container-cli.ts plan --request /srv/coform-operator/api.request.json
/absolute/node --import /absolute/tsx-loader /absolute/coform/scripts/release/activation-container-cli.ts start --directory /srv/coform-operator/api-launch --accept-digest EXACT_PLAN_SHA256
/absolute/node --import /absolute/tsx-loader /absolute/coform/scripts/release/activation-container-cli.ts verify --directory /srv/coform-operator/api-launch
```

Inspect the private `CONTAINER-PLAN.json` before accepting its digest. It contains credentials and must never be attached to an issue or public evidence report. CLI output contains identifiers and outcomes only. Every command accepts `--timeout-seconds` from 1 to 3600, defaults to 120 seconds, and handles cancellation. Docker uses only the local Unix socket and a fresh empty client configuration; it does not select remote contexts or pull images.

The command preserves the compiled loopback addresses through Linux host networking. Containers run as `node`, with a read-only root filesystem, no added capabilities, no privilege escalation, and a private 16 MiB temporary filesystem for the process loader. API receives its exact restored artifact directory, control directory, and reviewed web directory. Runner receives its restored journal directory and control directory. Realtime and workflow receive only control. The control and web mounts are read-only. The staged archive, PostgreSQL server files, other services' journals, and whole application checkout are not container mounts.

Each generation selects one immutable launch plan per service. A plan cannot silently acquire different credentials, mounts, image, runtime, or container identity. API and runner verification checks active health; realtime and workflow verification checks the exact ready event emitted by the byte-verified application. All verify a read with the new service authority. These readiness checks do not run a provider request, create a business job, or claim independent acceptance of the application's behavior.

## Interrupted startup and stopping

`start` records its intent before Docker creation and never automatically repeats an uncertain start. Inspect the exact owned object:

```sh
/absolute/node --import /absolute/tsx-loader /absolute/coform/scripts/release/activation-container-cli.ts status --directory /srv/coform-operator/api-launch
/absolute/node --import /absolute/tsx-loader /absolute/coform/scripts/release/activation-container-cli.ts stop --directory /srv/coform-operator/api-launch
```

If creation completed and its exact container ID was durably recorded, an operator may explicitly accept `continue-created` with the same plan digest. This requires Docker to prove that the recorded object is still `created`, has PID 0, no start timestamp, and restart count 0. The tool rechecks lifecycle, credentials, mounts, stopped originals, process visibility, and port availability before that first start. A crash after creation but before recording the ID permits observation and stop only. Exited, replaced, or previously started objects cannot use this continuation. There is no command to replay a stopped worker's execution under this receipt.

If Docker accepted the first start but its response or `CONTAINER-LAUNCHED.json` publication was lost, use `observe-start --accept-digest EXACT_PLAN_SHA256`. This command never starts a process. It requires the exact recorded ID, unchanged authority and physical configuration, and the exact retained global Docker event cursor recorded in the pre-start guard, followed by exactly one target start. Full validation precedes guard publication; state is checked across cursor capture and immediately before startup. Observation captures the bounded interval before image verification can evict it, then rechecks current authority and execution before publishing evidence. Missing cursor, an extra manual start, replacement or conflicting timestamps refuses observation. Older receipts without pre-start guards cannot acquire this observation authority. Status and stopping remain available for the owned object; absent evidence is not permission to replay it.

Do not delete an intent, selection, or container receipt to force a retry. Keep uncertain evidence for reviewed repair. Stopping targets only the exact recorded service container and leaves PostgreSQL, Temporal, other services, and original data unchanged.

## Reviewed core-service restarts

A stopped, previously verified API, runner, realtime or workflow process can restart on the same active generation, exact Docker ID, image, configuration, and physical stores. A normal API crash does not require restoring the database. Runner and workflow restart preserve their existing journals, dispatcher consumer/namespace, attempt identities and deadlines; they do not authorize uncertain provider work to run again. The [12 causal worker checks](worker-restart-authority.md) establish these runtime boundaries with synthetic transport. The [current-image all-role rehearsal](../artifacts/installed-core-restart-verification.json) passes these installed restart and reconnect checks; independent operator acceptance remains separate. Do not use Docker's manual restart command or enable an automatic restart policy: those executions have no accepted epoch.

After the previous process has exited (or after `stop`), prepare a private reviewed restart plan:

```sh
/absolute/node --import /absolute/tsx-loader /absolute/coform/scripts/release/activation-container-cli.ts restart-plan --directory /srv/coform-operator/api-launch --reviewer 'operator identity'
/absolute/node --import /absolute/tsx-loader /absolute/coform/scripts/release/activation-container-cli.ts restart --directory /srv/coform-operator/api-launch --accept-digest EXACT_RESTART_SHA256
/absolute/node --import /absolute/tsx-loader /absolute/coform/scripts/release/activation-container-cli.ts verify --directory /srv/coform-operator/api-launch
```

Inspect `CONTAINER-EPOCH-0001-PLAN.json` before accepting its digest. Numbered epoch records retain the exact previous execution, readiness, and stopped state; the original receipts remain immutable. Planning and effects serialize on the service lock. Every start rechecks active lifecycle, current source/runtime/configuration, stopped original services, process visibility and port availability. A pending or unverified epoch blocks inventory publication; refresh the recovered-container inventory after verification. The initial supported bound is 64 restart epochs per recorded container. Realtime stop allows 20 seconds for its bounded 15-second document drain; a forced stop still leaves unconfirmed writes uncertain. Replacement beyond that bound needs a separately reviewed replacement contract and is not silently accepted as another epoch.

For a lost restart response, use `observe-start` with the **restart** digest. Observation requires the retained global event cursor in its immutable pre-start guard, followed by exactly one target start within the accepted intent's time window. An extra start, missing cursor, truncated history or daemon-history loss refuses certification. If an intent and guard were published but no start occurred, `continue-restart` with the same digest must first prove zero effects after that guard and the exact unchanged stopped state. It then repeats full validation and appends a new guard retaining the prior no-effect proof before starting once. The same guard continuation applies to an interrupted `continue-created` operation. Each execution permits at most 64 guard records; no receipt or guard is replaced. Neither operation guesses from an absent receipt. An uncertain process can be stopped by exact ID without certifying its execution; an execution stopped before readiness may require explicit repair rather than automatic replay.

Guards use `CONTAINER-GUARD-NNNN.json` for the initial execution and `CONTAINER-EPOCH-NNNN-GUARD-NNNN.json` for restarts. Their private event cursors contain action names, container IDs and timestamps only. Successful starts also prove this guarded interval, so a concurrent manual restart cannot be adopted as the accepted execution. A durably published `CONTAINER-OBSERVED.json` or epoch observation permits completing interrupted receipt publication without repeating the start or requiring evicted engine history.

Verification binds readiness to the new `StartedAt`. Realtime logs are read only from that execution's timestamp, and the current service-authorized API read must succeed. Unknown holds, fixed execution deadlines, permissions, durable document state and other application data are retained. Health verification itself does not dispatch work or certify a complete user collaboration journey.

## Evidence boundary

The [initial core successor evidence](../artifacts/container-successor-verification.json) uses actual original and candidate images, PostgreSQL, Temporal, and normal successor activation. Its one test passed in 607 seconds with all 309 measured source files unchanged. It first interrupts the candidate before database initialization and proves complete original-state equality. It then launches all four core services, retains a real unknown-cost reservation, original attempt and deadline, revoked membership, and dormant historical workflow while rejecting old credentials and the retired generation. It generates a fresh effective inventory, stops the recovered writers, and captures, verifies and stages a second complete archive. This report predates routine restart epochs and optional worker follow-ons; those need their own evidence.

Full operation also requires a fresh effective inventory for all four recovered services, the replacement database, and the owned Temporal instance, followed by a stopped-service backup rehearsal. The original Compose inventory intentionally rejects host networking; do not substitute it or treat API health alone as repeatable recovery certification. The separate recovered-container inventory profile supplies that boundary. Installed cutover, external identity-provider acceptance, native retained sessions, and independent operator acceptance remain separate release gates.

## Current-runtime installed rehearsal

To extend the combined successor fixture with runner/workflow epochs and a connected editor, select `COFORM_WORKER_CONTAINER_RESTART_TEST=1` together with `COFORM_CONTAINER_RESTART_TEST=1`, the two verified upgrade packages and the existing optional-worker variables when applicable. This mode refuses an original image whose core application/package runtime sources, migrations, dependency lock or build configuration differ from the host assertions. It has an explicit 30-minute test deadline; individual activation operations retain 120-second bounds.

The extension uses synthetic fixture sessions only after checking that activation removed the original sessions. It creates and saves a document through the actual API, keeps its WebSocket client open across the reviewed realtime restart, then verifies automatic reconnect, fresh durable reload and current revoked-member refusal. Temporary fixture sessions are deleted before the retained accounting and authorization checks. Runner/workflow epochs keep the same exact container, image and installation generation; post-restart checks retain the original unknown reservation, attempt, deadline and dormant workflow. This is distinct from the 12 causal injected-provider process tests and does not establish live provider billing or independent operator acceptance. The [earlier full run](../artifacts/installed-core-restart-verification.json) passed one test with zero skips in 1424.667 seconds, using original image `35b847f`, candidate image `75e8e0a`, and isolated tooling commit `a60eeb3`. Its [independent audit](../artifacts/installed-core-restart-independent-audit.json) confirms 558 unchanged source files and exact cleanup.

The [current complete cycle](../artifacts/installed-temporal-cycle-verification.json) passes in 1551.058 seconds with exact `b8ac29e` tooling/original image and the documentation-only `1c5adf2` candidate image. Its [independent audit](../artifacts/installed-temporal-cycle-independent-audit.json) confirms all 574 unchanged committed source files, all eleven phases, exact image receipts and complete fixture cleanup. It includes the later collaboration runtime, actual engineering/delivery supervisors, all core restart roles, full successor inventory and a second verified/staged archive, followed by the [reviewed Temporal reopen](recovery-successor-inventory.md). Post-reopen checks retain the original workflow, unknown reservation, attempt/deadline and revocations. Subsequent Docker stock-policy compatibility changes have separate CI evidence; this cycle does not claim those later tooling bytes, live-provider work, a second generation activation or independent human acceptance.

## Retained failed rehearsal attempts

The successful current-image rehearsal is recorded above. Earlier failed attempts remain available for inspection:

| Attempt | Evidence and outcome |
| --- | --- |
| [First](../artifacts/optional-recovery-restart-first-failure.json), 301 seconds | Stable measured working-tree sources, with explicit differences from the baseline commit. Image verification evicted required first-start Docker history; this prompted the immutable pre-start cursor guard. |
| [Second](../artifacts/optional-recovery-restart-second-failure.json), 564 seconds | Exact isolated commit `0218f21`. Concurrent fixture planners exceeded the unchanged 30-second lock-acquisition bound. The fixture now accepts only that specific contention result and explicitly replans after both contenders finish. |
| [Third](../artifacts/optional-recovery-restart-third-failure.json), 919 seconds | Exact isolated commit `f3da88f`; all 324 measured files unchanged. Both API restart epochs passed, but the realtime restart refused a missing pre-start cursor during concurrent intentional Docker-history eviction tests. Six retained container IDs, the source Compose project and the owned fixture directory were independently confirmed absent afterward. |

None of these reports certifies the complete combined workflow. A missing engine-history cursor remains an uncertain execution, even when the service is running; do not repeat its start or delete its receipts. Serialize history-destructive verification tests against restart critical windows on the same Docker daemon. The later successful current-image rehearsal preserves these guards and records its result separately.
