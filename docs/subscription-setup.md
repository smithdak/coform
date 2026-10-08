# Connect a ChatGPT subscription to Coform

This is the Linux operator setup for Coform's Sign in with ChatGPT public-client integration. It uses the owner's explicitly authorized ChatGPT plan through the public Responses API. It does not read Codex/Claude credential files, import an API key, purchase model credit, or fall back to a paid API runtime. Coform login and ChatGPT authorization remain separate.

The auth and transport checks use signed synthetic OAuth and model fixtures. A real owner must still complete sign-in, receive an account-specific model catalog, authorize a bounded engagement, and accept a real completed delivery before live subscription support is certified. Availability, plan limits, and workspace permission come from the signed-in account; local execution limits do not describe remaining ChatGPT allowance.

The supported first deployment has a private Linux operator directory and the existing reviewed private-team installation. The packaged runner executes as UID 1000; its bind-mounted credentials must belong to that same UID with directory mode `0700` and file mode `0600`. Do not mount credentials in the API, web, realtime, workflow, or delivery services. The host and runner use kernel locks to serialize refresh. A copied credential directory is not another supported installation.

## Owner sign-in and model selection

As the human engagement administrator, download the setup selection from Coform's subscription settings. It contains your Coform owner ID, full engagement scope, and current agent IDs; it contains no tokens. Save it locally, then create separate private directories for credentials and generated setup files:

```sh
install -d -m 700 /absolute/private/coform-subscription
install -d -m 700 /absolute/private/coform-subscription/credentials
install -d -m 700 /absolute/private/coform-subscription/setup

pnpm subscription:setup connect \
  --directory /absolute/private/coform-subscription/credentials \
  --selection /absolute/downloads/coform-subscription-selection.json \
  --connection my-chatgpt --label 'My ChatGPT account'
```

`connect` binds an available `127.0.0.1` callback port before opening your system browser. The callback path stays `/auth/callback`. It does not print the authorization URL, which can contain a private ID-token hint. If no graphical browser is available on the server, complete sign-in on your own Linux desktop using the same Coform tool and use the transfer procedure below; a browser on another computer cannot reach the server's loopback callback.

Check the connection and fetch its current catalog without sending an inference request:

```sh
pnpm subscription:setup status \
  --directory /absolute/private/coform-subscription/credentials \
  --selection /absolute/downloads/coform-subscription-selection.json --connection my-chatgpt

pnpm subscription:setup catalog \
  --directory /absolute/private/coform-subscription/credentials \
  --selection /absolute/downloads/coform-subscription-selection.json --connection my-chatgpt \
  --receipt /absolute/private/coform-subscription/setup/owner-receipt.json
```

The receipt contains only the connection's opaque authority reference, its label, and current model choices. Retain it now; import it in Coform's subscription settings after the runner is configured in the next section. The API checks the current worker observation and your owner identity, so an unconfigured runner cannot register the receipt. A receipt is not a credential or consent. Existing receipt files are never overwritten; choose a new filename for an updated catalog.

An identity-only grant is shown as `plan-disabled`. Explicitly reconnect with `--reconsent` to ask for ChatGPT plan permission. Different accounts or workspaces require distinct `--connection` IDs. Reconnecting an existing ID retains its issued client registration and rejects a different verified account identity, even when emails match. Never publish authorization URLs or credential files in an engagement, issue, screenshot, or support transcript.

## Prepare the runner without starting it

Choose an exact model ID from the returned catalog and explicit purposes. The downloaded scope and agent IDs are an operator allowlist; subsequent human consent can narrow it. Use `--agents id1,id2` to choose a subset when needed (at most 16). No unspecified model is selected for you.

```sh
pnpm subscription:setup prepare-worker \
  --directory /absolute/private/coform-subscription/credentials \
  --connection my-chatgpt \
  --selection /absolute/downloads/coform-subscription-selection.json \
  --model EXACT_CATALOG_MODEL_ID --purposes document,suggestion,participation \
  --output /absolute/private/coform-subscription/setup/runner-selection
```

Review `configuration.json`, `runner.env`, `engineering.env`, `compose.subscription.json`, and the file hashes in `PREPARED.json`. No service is stopped, started, or changed by preparation. The directory must be new. The generated overlay adds only the runner's two subscription environment values and one exact writable credential bind mount. The writable mount is required for rotating refresh tokens; it is not shared with the API.

Use a freshly reviewed Coform release image containing this integration, preserving your existing explicit private-team, storage, source, and release-image overlays. Add the generated subscription overlay last when deliberately replacing the runner. For example, expand `EXISTING_REVIEWED_COMPOSE_ARGUMENTS` to the installation's already reviewed `--env-file` and `-f` arguments:

```sh
docker compose EXISTING_REVIEWED_COMPOSE_ARGUMENTS \
  -f /absolute/private/coform-subscription/setup/runner-selection/compose.subscription.json \
  --profile app up -d --no-deps --no-build --pull never runner
```

Do not use this example to build over an installed image or silently restart queued work. Review pending attempts and deployment authority first. After the runner can observe the connection, register the owner receipt and give explicit, expiring consent for each scope/agent/purpose/model with local time, attempt, and concurrency limits. Work retains its exact captured consent and connection revision. Reconnecting or disconnecting changes that authority; it does not revive old attempts.

The engagement's existing [execution allowance](execution-limits.md) also applies. Check its remaining runtime, attempts and capacity before starting work; account consent does not reset those counters. Subscription execution does not require a positive API monetary allowance. Shared replies additionally require the channel's reply policy.

`engineering.env` is only the subscription declaration. It does **not** register an engineering runtime, repository, tool broker, or conformance result. The runner selection above does not authorize engineering. Prepare a separate selection with that explicit purpose and use it for the separately reviewed subscription engineering registration:

```sh
pnpm subscription:setup prepare-worker \
  --directory /absolute/private/coform-subscription/credentials \
  --connection my-chatgpt \
  --selection /absolute/downloads/coform-subscription-selection.json \
  --model EXACT_CATALOG_MODEL_ID --purposes engineering \
  --output /absolute/private/coform-subscription/setup/engineering-selection
```

Follow [subscription engineering registration](subscription-engineering.md) before installing its API/worker configuration. That helper requires a current original-Compose inventory and no existing engineering registration. An already configured subscription runner can be inventoried with registration-only metadata; do not remove its settings to prepare engineering. Keep the inspected configuration unchanged throughout preparation, probing and publication. After registration and its conformance checks pass, the dedicated host launcher can run:

```sh
node --import tsx scripts/subscription-setup/start-engineering.ts \
  --prepared /absolute/private/coform-subscription/setup/engineering-selection \
  --worker-environment /absolute/private/engineering/worker.env
```

That launcher reads the existing lifecycle and engineering service configuration, checks the prepared file hashes and current connection, and rejects API-key provider registrations. It does not inherit an API key. The engineering setup/conformance procedure is a separate prerequisite; runner preparation alone is not evidence of a completed engineering engagement.

## Self-hosted transfer and disconnect

First initialize a distinct stable host ID on the target VM:

```sh
pnpm subscription:setup host --directory /absolute/private/coform-subscription/credentials
```

On the desktop where sign-in completed, export the selected Coform registration to a new private file:

```sh
pnpm subscription:setup export \
  --directory /absolute/private/coform-subscription/credentials \
  --selection /absolute/downloads/coform-subscription-selection.json --connection my-chatgpt \
  --file /absolute/private/coform-subscription/setup/transfer.json
```

Export durably stops local credential checkout before publishing the transfer file. Save the returned nonsecret transfer digest. Move the file over a secure channel such as SSH, preserve `0600` permissions, and remove transport copies. Import with the same Coform owner and connection on the VM:

```sh
pnpm subscription:setup import \
  --directory /absolute/private/coform-subscription/credentials \
  --selection /absolute/downloads/coform-subscription-selection.json --connection my-chatgpt \
  --file /absolute/private/coform-subscription/setup/transfer.json \
  --accepted-digest EXACT_RETURNED_TRANSFER_DIGEST
```

The import accepts only Coform's protected transfer schema, verifies signed account/client/scope identity, preserves the VM's own host ID, and removes the local transfer file. It requires a fresh, unexpired signed token set and expires the export after ten minutes. The VM becomes the refresh owner. It cannot prevent an operator from making extra copies; do not run a duplicated session on multiple hosts. OpenAI currently does not provide host-specific attribution or revocation for transferred sessions. Fetch a new catalog/receipt and prepare a new worker declaration on the destination because its authority reference changes.

To disconnect locally, use `disconnect` with the same directory, selection, and connection flags. The command fences local checkout first, clears tokens, and attempts remote refresh-session revocation. `remoteRevocation: unconfirmed` means you should also disconnect the app in ChatGPT Settings; it never means remote revocation succeeded. Client/account registration and host identity remain for a later deliberate sign-in.

## Interruption and recovery limits

An interrupted one-shot code exchange keeps the issued client ID and requires a fresh authorization. An interrupted refresh is `refresh-uncertain`; Coform does not repeat the possibly consumed rotating token. Reconnect the same registration and renew consent after checking the new reference. Routine successful refresh does not change the authority revision.

A hard process death can leave a private `.write-*` temporary file. Recovery never adopts its contents as account authority. During a reviewed retirement retry, it removes only a complete staged redaction or receipt that exactly matches that operation and its destination. Partial or unrecognized contents stop recovery. Do not inspect their text or delete them with a wildcard: they may contain tokens.

Stop every process using this credential store, including older Coform CLI versions. Inspect only filenames, physical identities, sizes, and hashes, saving a new private proof file:

```sh
pnpm subscription:setup interrupted-writes \
  --directory /absolute/private/coform-subscription/credentials \
  --output /absolute/private/coform-subscription/setup/interrupted-write-proof.json
```

Review the selected filename and hash in that proof. Create a separate `0700` quarantine directory on the same filesystem, outside every credential, configuration, and archive root. Move one exact inspected file using a new destination filename:

```sh
pnpm subscription:setup quarantine-write \
  --directory /absolute/private/coform-subscription/credentials \
  --file /absolute/private/coform-subscription/setup/interrupted-write-proof.json \
  --name EXACT_INSPECTED_WRITE_FILENAME \
  --output /absolute/private/subscription-quarantine/preserved-write.bin \
  --quiesced
```

The command checks the original store, file inode, size, and hash under its authority and registration locks. It preserves the bytes with `0600` permissions, never promotes them to a registration, refuses replaced files and existing destinations, and allows an exact retry after a lost move response. Keep quarantine private and excluded from all archives. Then retry the same reviewed retirement operation. `--quiesced` is an operator attestation; these locks do not stop arbitrary old binaries or copied credentials, so installed writers still need the installation's independent stopped-process and generation fence.

The [effective recovery inventory](recovery-inventory.md#subscription-registration-capture) captures current registration metadata while excluding all rotating credential files. Capture, checksum verification and quarantine staging do not authorize restored execution. The [fresh-owner recovery procedure](subscription-recovery.md) adds reviewed registration retirement and post-login runner activation. Its installed runner-only rehearsal passed with synthetic accounts and Responses, including fresh consent, new work and a second clean backup; it does not certify a real account or independent human acceptance.

Installed engineering recovery and both runner-only subscription upgrade variants have separate passing synthetic rehearsals linked from the [recovery guide](subscription-recovery.md). The upgrade extension is limited to the original Compose runner profile without optional host supervisors; do not apply it to subscription engineering. [Subscription decommission](retention-and-decommission.md) has a reviewed implementation and [focused auth/PostgreSQL proof](../artifacts/subscription-decommission-verification.json); its [installed rehearsal](../artifacts/subscription-installed-decommission-verification.json) also passes on exact `c0062df`. It permanently redacts the selected local store and retains a purpose-bound tombstone that cannot authorize recovery. Never omit the credential descriptor or treat decommission as a sign-in reset. Never restore old access/refresh tokens and try them automatically: a backup may predate token rotation or revocation. Recovery creates a fresh disconnected host and newer authority; after actual owner sign-in, a separate review pins the exact observed connection and model selection before workers can start, followed by new consent. Keep these limits in the operator release acceptance record.

Protocol references: [Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), [Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions), [Self-hosted VMs](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms), and [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference).
