# Native subscription harness

[Documentation](README.md) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Local setup](#local-setup)
- [Connect and work](#connect-and-work)
- [Share updates with a task](#share-updates-with-a-task)
- [Trace and recovery](#trace-and-recovery)
- [Operational limits](#operational-limits)

</details>

Open **My work** beside **Channels** in the shared sidebar for private ChatGPT/Codex or Claude sessions. Choose the client in the far-left rail; shared workspace pages remain available.

The landing page combines session setup, **Needs you**, recent sessions, and archives. Private session links appear beneath **My work**. The section count and status labels identify pending responses from anywhere in the workspace; a session link opens its exact pending request when available.

The API authorizes requests; a separate host bridge runs the native clients. Isolated worktrees, account profiles, prompts, events, approvals, and resumable session identities remain private to the owner.

## Local setup

Use a POSIX host (Linux is covered by the process tests). Install the native Codex and Claude Code clients on the host. They must be available in the setup process's PATH. Coform records their executable paths; it does not install them or import an existing account. Use Node 22.23 or newer and run `pnpm install` in the repository.

### Register a project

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

### Connect the API to the host bridge

For an API running directly on the host, load `data/harness/api.env` into that API process. `COFORM_HARNESS_URL` and `COFORM_HARNESS_TOKEN` belong only in the API environment. The default harness address is `127.0.0.1:3104`; its authority callback uses `http://127.0.0.1:3001`.

For the Docker installation, first read the private Compose network gateway:

```sh
docker network inspect coform_default --format '{{json .IPAM.Config}}'
```

Pass that gateway as `--host` during initial setup. A container cannot reach a host service through the container's own loopback address. Bind only to the private Docker gateway, then append `-f deploy/compose.harness.yaml` to the installation's **existing** Compose layers. Preserve delivery, engineering, and business-acceptance layers when they are configured. The overlay loads the private API environment without placing provider credentials in containers. Keep `pnpm harness:start` running under the host's process supervisor; the harness is deliberately excluded from `dev:full`.

## Connect and work

### Connect an account

Open **Settings → Agents & execution**, or **My work → Agent connections**. Connect ChatGPT/Codex using the provider's device sign-in. Connect Claude using its native subscription sign-in; paste the authorization code if requested. Each Coform user signs in to a separate native profile. Account credentials remain on the host. Coform checks the native client's subscription status and rejects API-key fallback for these connections.

### Prepare and send a prompt

Open **My work** or choose **New session** to describe the opening prompt and select a registered project, connected coding agent, and local branch. **Session options** contains the optional title and task-sharing choices. An opening prompt supplies the title when you leave the title blank. **Create session** records the session and prepares its detached Git worktree; it carries the prompt into the conversation without sending it. Review the prompt, controls, and **Maximum run time**, then choose **Send prompt**.

### Model, reasoning, and approval controls

The model list comes from the connected native provider's actual catalog. **Reasoning effort** offers only levels advertised for the selected model; otherwise it shows the provider default. **Approval permissions** offers the supported modes and explains the selected scope. Codex keeps its workspace sandbox enabled: **Review actions** asks before untrusted commands, **Workspace access** allows sandbox actions while retaining escalation approval, and **No escalation** rejects actions needing permissions outside the sandbox. Claude offers **Review actions**, **Allow file edits**, and **Plan only** with its native mode restrictions. There is no unrestricted-access option.

Model, reasoning, and approval selections apply when you send a turn and persist for subsequent turns. Controls are unavailable while a turn is active or waiting for an approval. Choosing a new model resets the reasoning choice to that model's default. An unavailable catalog or stale selection is reported instead of replaced with invented model options; Codex requires readable defaults before resetting a resumed turn's model or reasoning. Review the connection and controls before retrying.

### Branch and session identity

The branch list contains local branches from the registered repository. Session creation captures the selected branch's exact commit; a branch that changes before creation requires a refreshed review. Later branch movement does not retarget the session's detached worktree. The provider, project, and captured branch commit remain fixed for that session. Expand the agent/branch context below the composer and choose **Change agent or branch in a new session** to use different context. A project already on detached HEAD can start from that commit; older sessions without a recorded branch show **Branch not recorded**.

### Interrupt, resume, and archive

Sending a prompt reserves one shared attempt and the chosen runtime limit, then dispatches a single native turn. Subsequent prompts resume the recorded native session. Review any individual tool or input request before allowing it. **Interrupt** stops the current native process group. An independent guardian also stops that group if the bridge dies or the original deadline expires; a confirmed receipt requires observing the group stopped. After interruption, review the output and explicitly send a new prompt to continue. **Archive session**, under **Session details**, preserves the session and trace.

### Usage and billing

Subscription billing remains with the provider. Coform's monetary ledger does not pretend to measure subscription usage; provider-reported usage remains in the trace. Runtime and attempt limits are shared with the engagement's other execution. Sign-in and session creation do not reserve an execution attempt.

## Share updates with a task

Sessions start unlinked, including sessions created before task sharing was introduced. To share, open **Session options → Linked task** during session creation and choose an authorized task. Linking automatically shares fixed turn states with teammates who can read the task and its required sources: starting, working, waiting for the owner, finished, failed, interrupted, or stop unconfirmed. Teammates open the task's **Session updates** section; they cannot open your private session or answer its agent requests.

### Choose what teammates can read

**Also share final responses** is off by default. Enable it only when the final agent text should be visible to authorized task readers. This shares each subsequent completed turn's final response, including any private information the agent repeats in that response. It does not separately publish prompts, tool details, reasoning, approval decisions, errors, or the private session title. The readable response retains its source event identities and digest; an unavailable or oversized response is labeled instead of replaced with invented output.

### Change or remove a task link

To change the link or response choice, open **Session details → Task sharing** while the session is inactive. Save against the current session, link, and task revisions; stale or revoked access requires a fresh review. Unlinking stops new updates and does not erase already published records. Sharing continues independently of the browser, with one progress row per attempt and an immutable final response when available. An unconfirmed stop remains explicit until the original execution can be reconciled.

A shared response is material for review. It does not submit a deliverable, select business conditions, advance task status, or record customer acceptance. Native tool approval also does not authorize Coform development integration or staging. Those remain separate, exact human decisions through **Engineering & builds** and **Releases**, followed by independent condition evidence and the customer decision in **Tasks**. See the [engineering](local-engineering.md) and [business acceptance](local-business-acceptance.md) guides for those boundaries.

## Trace and recovery

The trajectory keeps the native events received by the bridge, including text, exposed reasoning summaries, tool input/output, file operations, plans, subagent activity, approval requests, and usage records. Parent relationships use provider identities. Missing parent history remains visible as such; Coform does not invent hidden model reasoning or missing child events. Codex child-thread history is read when the native protocol supplies those identifiers. Claude child text is explicitly enabled through its Agent SDK.

The app loads trace pages and preserves earlier records as newer events arrive. Append validation uses an incremental in-memory log cursor and hash, with a full validation on startup or recovery, so a new delta does not reread the full preceding history. Select an event for its exact original data. Markdown rendering is a reading view; raw text remains available. The adjustable trace panel shares the browser's 480px default width preference and stacks when there is insufficient room.

### Recover interrupted work

Mutations carry exact request identities. Lost responses retain their request for explicit recovery. A durable write-ahead journal joins event records with session and command state before execution starts. On a harness restart, previously active attempts become interrupted with an uncertain execution receipt; they are not automatically replayed. Allowance holds are reconciled only from matching stop receipts. The API verifies the original owner's current membership and execution reservation, and the bridge checks that authority before dispatch, approvals, and during the run.

## Operational limits

The native bridge is intended for a trusted local/operator installation. Separate profile directories and worktrees provide application separation, not OS isolation between mutually untrusted host users. Native tools run with the harness operating-system account's permissions. The bridge authenticates its API caller and rejects browser-origin calls; never expose its service token or bind it publicly.

Native subscriptions must be signed in by the account holder. Automated integration tests inject deterministic providers and temporary protocol processes; those tests establish application behavior without demonstrating a successful live subscription turn. Native client versions can change their protocols. A completed provider login and real turn should be checked with the intended account before relying on that provider in production.

References: [Codex App Server](https://learn.chatgpt.com/docs/app-server), [Claude programmatic usage](https://code.claude.com/docs/en/headless), [Claude CLI reference](https://code.claude.com/docs/en/cli-reference), [T3 Code installation](https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md).
