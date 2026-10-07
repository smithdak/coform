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

Do not delete an intent, selection, or container receipt to force a retry. Keep the evidence for reviewed repair when a never-started continuation is unavailable. Routine restart of a previously healthy service needs a separate reviewed restart protocol; this initial-start slice does not implement that protocol or claim complete operational recovery. An API process crash does not itself require database restoration. Stopping targets only the exact recorded service container and leaves PostgreSQL, Temporal, other services, and original data unchanged.

## Evidence boundary

The isolated successor rehearsal uses actual original and candidate images, PostgreSQL, Temporal, and normal successor activation. It first interrupts the candidate before database initialization and proves complete original-state equality. It then retains a real unknown-cost reservation, original attempt and deadline, revoked membership, and dormant historical workflow while rejecting old credentials and the retired generation.

Full operation also requires a fresh effective inventory for all four recovered services, the replacement database, and the owned Temporal instance, followed by a stopped-service backup rehearsal. The original Compose inventory intentionally rejects host networking; do not substitute it or treat API health alone as repeatable recovery certification. The separate recovered-container inventory profile supplies that boundary. Installed cutover, external identity-provider acceptance, native retained sessions, and independent operator acceptance remain separate release gates.
