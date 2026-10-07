# Reviewed Linux release packages

The initial release profile is Linux/amd64, the local Docker Engine Unix socket, Node 24.20.0 and pnpm 11.22.0. Packaging creates a new private directory and a new image; it does not stop services, open installed data, publish an image, or replace `coform:local`.

Use a reviewed exact Git commit. The staging command reads Git objects rather than working files, so modified files, ignored JavaScript, `.env`, dependencies, and other untracked files cannot enter the release. Tracked symbolic links, submodules, private-file names and credential-bearing `.npmrc` configuration are refused. Review the selected commit itself for accidentally committed credentials: filename checks are not a secret scanner.

```sh
# The parent must already be an operator-owned directory with mode 700.
node --import tsx scripts/release/cli.ts stage \
  --repository /absolute/reviewed-checkout \
  --revision EXACT_COMMIT_ID \
  --directory /private/releases/selected-release
node --import tsx scripts/release/cli.ts inspect \
  --directory /private/releases/selected-release
```

Inspect `SOURCE-MANIFEST.json`, the generated `Dockerfile`, and `.dockerignore` before building. The manifest pins the original Git commit/tree/blob identities, every source file's bytes and executable mode, lockfile digest, Node base image digest, pnpm version and generated recipe. `source/` is a minimal shallow Git checkout with the original commit identity; it contains no earlier history. Keep this checkout unchanged as source correspondence evidence. Do not run setup or a dependency install inside it.

```sh
node --import tsx scripts/release/cli.ts build \
  --directory /private/releases/selected-release --timeout-seconds 1200
node --import tsx scripts/release/cli.ts verify \
  --directory /private/releases/selected-release
```

The reviewed pinned Node base must be available locally. A build may download public npm dependencies. It receives no inherited Docker credential configuration, private environment, build secrets, SSH forwarding, installed filesystem mounts, or mutable checkout files. The generated recipe performs a clean `pnpm install --frozen-lockfile` and `pnpm build`.

Verification reads the candidate filesystem from a **never-started container** through the local Docker Engine archive API. The trusted operator process parses bounded archives without extracting them and refuses links, special files, path traversal, changed tracked files, extra files in executable source directories, and a copied `.git` directory. Candidate Node, shell, scripts and dependencies do not produce the evidence. Node bytes are compared with a separate observation of the pinned base image. The web output receives its own file inventory digest. `IMAGE-RECEIPT.json` pins these observations, the immutable image ID and the generated Compose overlay. A unique `coform-release:…` tag is only a convenience; deployments select the image ID.

Source staging is deterministic for a selected commit and recipe. Docker image bytes are not promised to reproduce bit for bit: dependency installation and asset generation remain build operations. The receipt certifies the observed source, Node binary, web output and selected image, not independent trustworthiness of every dependency, operating-system executable or package-manager byte. The pnpm version is package metadata, not a binary attestation. The frozen lockfile and reviewed build scripts are the dependency trust boundary. Retain the manifest and receipt digests outside the build directory when recording release approval.

The operation deadline defaults to 20 minutes and accepts 1–3600 seconds. Cancellation terminates local commands and bounds cleanup of owned inspection containers. The profile permits at most 10,000 tracked files/100 MB source, 10,000 web files/100 MB output and a 256 MB Node binary. An interrupted build retains `BUILDING` and any `BUILD-IMAGE-ID`; it is not adopted or silently rebuilt. Inspect the owned incomplete package and use a fresh destination. A daemon-side interrupted build can leave unused image layers; remove only artifacts proven to belong to that attempt. No cleanup targets installed images or volumes.

## Fresh installation using the verified image

`compose.release.yaml` overrides all four core application services with the immutable image ID, removes their build directives, and selects `COFORM_RELEASE_ENV_FILE` explicitly. Configuration files and generated credentials belong outside the source package. Use `docs/team-onboarding.md` for the private OIDC input and HTTPS origin requirements.

The current image runs as UID/GID 1000. The new installation directory, private OIDC input and external lifecycle control directory must have compatible ownership. Host recovery additionally requires the same operator to read every relevant `/proc` process and private filesystem root; packaging does not establish that privilege profile. Do not claim full host recovery acceptance from image verification.

For a **new, empty** installation directory and external control parent directory, the verified image can run the setup command without a host dependency install. The selected `control-directory` child must not exist yet; setup creates its namespace. Bind each parent at its exact host path. Replace `IMAGE_ID` with the receipt's `sha256:…` value. This setup invocation writes only the explicitly mounted fresh installation/control directories.

```sh
docker --host unix:///var/run/docker.sock run --rm --pull never \
  --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --env TSX_DISABLE_CACHE=1 --user 1000:1000 --workdir /private/new-team \
  --mount type=bind,src=/private/new-team,dst=/private/new-team \
  --mount type=bind,src=/private/new-control-parent,dst=/private/new-control-parent \
  --mount type=bind,src=/private/team.json,dst=/private/team.json,readonly \
  --entrypoint /usr/local/bin/node IMAGE_ID \
  --import /app/node_modules/tsx/dist/loader.mjs /app/scripts/setup-team.ts \
  --config /private/team.json --control-directory /private/new-control-parent/installation

export COFORM_RELEASE_ENV_FILE=/private/new-team/.env
docker --host unix:///var/run/docker.sock compose \
  --project-name NEW_UNIQUE_PROJECT --env-file /private/new-team/.env \
  -f /private/releases/selected-release/source/deploy/compose.yaml \
  -f /private/releases/selected-release/compose.release.yaml \
  --profile app config --quiet
```

Review the project name, loopback ports, volumes, control mount, image ID and private configuration before the corresponding `up -d --no-build --pull never` operation. An existing project name can select existing services and data, so use a new project only for fresh installation. Do not use `private:up` or `--build` for this release package. Optional host engineering/delivery workers still require their explicit supported configuration and source/runtime correspondence; this overlay selects only API, realtime, runner and workflow-worker.

For a fresh installation intended to support reviewed operational removal, select
the [private bind-store profile](private-team-storage.md) during this first setup.
Create a separate private data parent owned by UID/GID 1000:1000, add its writable
bind at the same absolute path to the setup container, and pass
`--data-directory /private/team-data-parent/stores`. The final `stores` child must
not exist. Append `-f /private/new-team/.coform-team-storage.yaml` immediately after
the verified release overlay on **every** Compose command. An external API-only
GitHub source overlay follows it. Review the effective mounts before launch.
PostgreSQL retains its dedicated named volume; this option does not convert any
existing named-volume installation or change Docker volume ownership.

For an existing installation, prepare a separate reviewed upgrade plan and coordinated backup before any replacement. See [supported upgrade rules](supported-upgrade.md) and [recovery activation](recovery-activation.md). Packaging alone is not upgrade authorization or an application upgrade rehearsal.

## Reproduce release evidence

```sh
COFORM_RELEASE_TEST_PACKAGE=/private/releases/selected-release pnpm test:release
```

With a verified package selected, the suite repeats external image verification and creates disposable derivative images with changed source, ignored shadow JavaScript, copied Git state, a replacement Node binary, linked source parents, injected startup environment, and an undeclared health-check hook. Each is refused and removed. Without that variable, actual-image cases are explicitly skipped while isolated package/archive/configuration checks still run.

The dedicated packaging CI job stages the exact `GITHUB_SHA`, builds a fresh image, runs this suite and retains only nonsecret manifests, receipt and Compose overlay as artifacts. The fresh setup-container rehearsal additionally requires the supported operator UID 1000; GitHub's UID 1001 runner explicitly skips that case. Local UID-1000 evidence verifies the documented setup command and rendered Compose selection. Neither that local case nor CI constitutes full host recovery privileges, real-issuer acceptance, production deployment or independent operator sign-off.
