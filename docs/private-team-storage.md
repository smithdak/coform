# Private storage for a fresh team

The opt-in `linux-private-bind-stores@1` profile gives API artifacts, runner
journals and Temporal separate operator-owned bind directories. It supports the
filesystem boundary used by [reviewed decommissioning](retention-and-decommission.md).
PostgreSQL keeps its ordinary dedicated Docker named volume and logical backup
transport. Existing installations and named volumes are unchanged.

This profile requires Linux, the supported local Docker socket and an operator
with UID/GID **1000:1000**, matching the application and pinned Temporal images.
Setup refuses a different operator before provisioning. Verify the selected
images' actual UID and GID before granting them private mounts; a configured
image username alone is not proof. Recovery/removal also requires complete host
process visibility, which matching UID alone does not establish.

## Provision only a fresh installation

Keep the verified release package unchanged. Create distinct operator-owned
mode-0700 parents for private configuration, application stores and lifecycle
authority. The final data and control children must not exist. For example:

- `/private/new-team`: private configuration directory.
- `/private/team-data-parent`: private parent; setup creates its `stores` child.
- `/private/team-control-parent`: private parent; setup creates its `control` child.

Keep all paths canonical, without symbolic links. Data must be outside both
configuration and control, and neither may be nested within data. Place the
private OIDC input described in [team onboarding](team-onboarding.md) at
`/private/new-team/team.json`, mode 0600. A previously served installation is not
a fresh installation, even if its `.env` has been moved.

From a separate reviewed tooling checkout with frozen dependencies, change the
operator shell into the new configuration directory and invoke setup explicitly:

```sh
cd /private/new-team
/absolute/node --import /absolute/tooling/node_modules/tsx/dist/loader.mjs \
  /absolute/tooling/scripts/setup-team.ts --config /private/new-team/team.json \
  --control-directory /private/team-control-parent/control \
  --data-directory /private/team-data-parent/stores
```

Alternatively use the [verified-image setup command](release-packaging.md), adding
a writable bind for `/private/team-data-parent` at the identical container path
and the same `--data-directory` option. The image must contain this setup profile;
record its exact receipt rather than assuming an older image supports the option.
No identity account or coding provider is contacted by setup.

Setup creates mode-0700 `api`, `runner` and `temporal` children. It publishes
`.coform-team-storage.json` with their physical identities, the lifecycle binding
and operator identity, plus `.coform-team-storage.yaml`, a Compose override.
The retained `.coform-team-storage.intent.json` records the original provisioning
intent. These files are private configuration, not disposable cache.

## Review and use the exact overlay order

```sh
export COFORM_RELEASE_ENV_FILE=/private/new-team/.env
docker --host unix:///var/run/docker.sock compose \
  --project-name NEW_UNIQUE_PROJECT --env-file /private/new-team/.env \
  -f /private/releases/selected-release/source/deploy/compose.yaml \
  -f /private/releases/selected-release/compose.release.yaml \
  -f /private/new-team/.coform-team-storage.yaml \
  --profile app config --quiet
```

Inspect a private rendering of `config` before launch; it contains credentials,
so never publish or attach it. Confirm the receipt's immutable image ID for all
four application services, separate bind sources for API/runner `/app/data`, the
Temporal `/home/temporal` bind, `create_host_path: false`, the unchanged PostgreSQL
named volume and read-only external control mounts. Review loopback port bindings
and project identity; choose explicit free loopback ports if another installation
uses the defaults. Inventory requires explicit ports, not Docker-assigned random
ones. For [GitHub sources](github-sources.md), append its external API-only overlay
after the storage overlay and confirm those credentials reach only the API.

After the normal installation/deployment decision, repeat **the same project,
environment and ordered files** with `up -d --no-build --pull never`. Use those
same inputs for status and stop operations. The abbreviated `pnpm private:up`
does not include this profile and must not be used for this installation. Setup
does not start services or perform storage migration.

The application initializes its own empty artifact/journal subdirectories on
healthy startup. Do not create fake stores to satisfy inventory checks. Keep the
data-parent and each generated root private and under the same operator identity.

## Capture current authority and retain it

Use [effective recovery inventory](recovery-inventory.md) with the six exact
container identities. Include the private setup `.env`, retained OIDC input,
three storage records above, and any API-only GitHub environment/overlay in
`operatorConfigurationFiles`. They become standalone captured files; do not
capture the tooling checkout, release package or `node_modules`. Keep the inventory
directory under its own private parent outside data and lifecycle authority.

The generator observes each service's actual configuration and writes separate
`api.env`, `runner.env`, `workflow.env` and `realtime.env` snapshots. API and runner
may both use `/app/data` inside their containers while resolving to different host
roots. PostgreSQL's Docker-managed host path is recorded through inspection but
is not copied or required to be readable by the operator; its database is captured
through the explicit PostgreSQL 18 transport. Any change to selected configuration
or container authority requires an explicit inventory refresh.

Before archive capture, activation or decommissioning, stop every writer and
complete the documented process/database checks. Preserve lifecycle authority
outside every capture/removal root. A decommission plan separately retains its
verified private archive, authority/accounting history and permanent tombstones.
This profile does not remove retained archives, delivered outputs, PostgreSQL
server/volume metadata, remote records or physical storage remnants.

## Interruption and existing installations

Repeat setup to validate the exact retained profile. It will not recreate a
missing data root, adopt a replacement inode, alter ownership or switch a retained
data directory. A fully published manifest can republish only its missing exact
overlay. A crash before the manifest leaves its intent and partial files for
inspection; preserve them and use a separately reviewed fresh installation while
the original has never served work. Do not delete the intent or copy a manifest
to bypass those checks. Credential publication follows the separate pending-file
rules in the onboarding guide.

An existing named-volume installation needs a separately reviewed migration.
Adding `--data-directory` to it is refused, even when services are stopped. No
automatic conversion or ownership fix is provided.

## Reproduce the disposable evidence

```sh
node --import tsx scripts/team-storage.test.ts
COFORM_TEAM_STORAGE_PACKAGE=/private/verified-release \
  node --import tsx --test scripts/team-storage-compose.test.ts
```

The second command requires the supported operator mapping and a verified cached
image. It starts a unique project with actual API/runner/PostgreSQL/Temporal,
checks the generated binds and API-only source environment, builds an effective
inventory, prepares a retained archive and applies reviewed operational removal.
It verifies PostgreSQL server/volume preservation before cleaning up its own
fixture. Its JSON report records source/image identities and successful cleanup.
Foreign `/proc` inspection is explicitly injected; realtime and workflow remain
created/stopped. No live issuer, provider spend, installed change or independent
operator acceptance is established by this rehearsal.
