# Native subscription harness

Work is a session workspace for ChatGPT/Codex and Claude subscriptions. The Coform API authorizes each request; a separate host process runs the native clients. Sessions have isolated Git worktrees, private account profiles, persisted prompts and provider events, revision-bound approvals, interruption, and resumable provider session identities. Team contains the collaborative overview, inbox, channels, tasks, documents, and releases.

## Local setup

Use a POSIX host (Linux is covered by the process tests). Install the native Codex and Claude Code clients on the host. They must be available in the setup process's PATH. Coform records their executable paths; it does not install them or import an existing account. Use Node 22.23 or newer and run `pnpm install` in the repository.

Register an existing Git repository against its full Coform engagement scope:

```sh
pnpm setup:harness \
  --project-path /absolute/path/to/repository \
  --project-id my-project --project-name 'My project' \
  --organization-id org-coform --workspace-id workspace-studio \
  --client-id client-northstar --client-space-id space-northstar \
  --engagement-id eng-northstar
pnpm harness:start
```

These scope identifiers are examples from the local seed. Use the identifiers of the engagement that should access the repository. Setup writes private `data/harness/config.json` and `data/harness/api.env` files. Running setup again preserves the configuration, token, sessions, and account profiles. Stop the harness before editing configuration; additional projects need unique identifiers and explicit scope bindings.

For an API running directly on the host, load `data/harness/api.env` into that API process. `COFORM_HARNESS_URL` and `COFORM_HARNESS_TOKEN` belong only in the API environment. The default harness address is `127.0.0.1:3104`; its authority callback uses `http://127.0.0.1:3001`.

For the Docker installation, first read the private Compose network gateway:

```sh
docker network inspect coform_default --format '{{json .IPAM.Config}}'
```

Pass that gateway as `--host` during initial setup. A container cannot reach a host service through the container's own loopback address. Bind only to the private Docker gateway, then append `-f deploy/compose.harness.yaml` to the installation's **existing** Compose layers. Preserve delivery, engineering, and business-acceptance layers when they are configured. The overlay loads the private API environment without placing provider credentials in containers. Keep `pnpm harness:start` running under the host's process supervisor; the harness is deliberately excluded from `dev:full`.

## Connect and work

Open **Settings → Agents & execution**, or **Work → Agent connections**. Connect ChatGPT/Codex using the provider's device sign-in. Connect Claude using its native subscription sign-in; paste the authorization code if requested. Each Coform user signs in to a separate native profile. Account credentials remain on the host. Coform checks the native client's subscription status and rejects API-key fallback for these connections.

Choose **Work → New session**, a project, a connected agent, and an optional model. Creating a session makes a detached Git worktree without sending a prompt. Sending a prompt reserves one shared attempt and the chosen runtime limit, then dispatches a single native turn. Subsequent prompts resume the recorded native session. Review individual tool or input requests before allowing them. Interrupt stops the current native process group. An independent guardian also stops that group if the bridge dies or the original deadline expires; a confirmed receipt requires observing the group stopped. Archive preserves the session and trace.

Subscription billing remains with the provider. Coform's monetary ledger does not pretend to measure subscription usage; provider-reported usage remains in the trace. Runtime and attempt limits are shared with the engagement's other execution. Sign-in and session creation do not reserve an execution attempt.

## Trace and recovery

The trajectory keeps the native events received by the bridge, including text, exposed reasoning summaries, tool input/output, file operations, plans, subagent activity, approval requests, and usage records. Parent relationships use provider identities. Missing parent history remains visible as such; Coform does not invent hidden model reasoning or missing child events. Codex child-thread history is read when the native protocol supplies those identifiers. Claude child text is explicitly enabled through its Agent SDK.

The app loads trace pages and preserves earlier records as newer events arrive. Append validation uses an incremental in-memory log cursor and hash, with a full validation on startup or recovery, so a new delta does not reread the full preceding history. Select an event for its exact original data. Markdown rendering is a reading view; raw text remains available. The adjustable trace panel shares the browser's 480px default width preference and stacks when there is insufficient room.

Mutations carry exact request identities. Lost responses retain their request for explicit recovery. A durable write-ahead journal joins event records with session and command state before execution starts. On a harness restart, previously active attempts become interrupted with an uncertain execution receipt; they are not automatically replayed. Allowance holds are reconciled only from matching stop receipts. The API verifies the original owner's current membership and execution reservation, and the bridge checks that authority before dispatch, approvals, and during the run.

## Operational limits

The native bridge is intended for a trusted local/operator installation. Separate profile directories and worktrees provide application separation, not OS isolation between mutually untrusted host users. Native tools run with the harness operating-system account's permissions. The bridge authenticates its API caller and rejects browser-origin calls; never expose its service token or bind it publicly.

Native subscriptions must be signed in by the account holder. Automated integration tests inject deterministic providers and temporary protocol processes; those tests establish application behavior without demonstrating a successful live subscription turn. Native client versions can change their protocols. A completed provider login and real turn should be checked with the intended account before relying on that provider in production.

References: [Codex App Server](https://learn.chatgpt.com/docs/app-server), [Claude programmatic usage](https://code.claude.com/docs/en/headless), [Claude CLI reference](https://code.claude.com/docs/en/cli-reference), [T3 Code installation](https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md).
