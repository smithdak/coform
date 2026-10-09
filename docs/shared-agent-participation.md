# Shared agent participation

An engagement administrator can enable an agent to answer human mentions and task assignments in selected internal channels. This feature produces a bounded discussion reply. It does not run the assigned task, edit documents or files, verify an artifact, or make a delivery decision. Private Work sessions are never included.

## Enable a channel policy

1. Create the agent in **Settings → Agency team** and give it a responsibility and channel membership.
2. In **Settings → Channel participation → Shared agent replies**, select an internal channel and the agent. Enable automatic replies and choose human mentions, channel task assignments, or both. Save the policy.
3. Use the composer’s **Mention a person or agent** control to ask the agent a question. Typing a name without selecting a mention does not trigger a response. For assignments, create or hand off a task linked to a human message in the opted-in channel.
4. Open the source message’s thread to read the attributed response. Waiting or blocked replies appear in the conversation. The requesting person or an administrator can cancel a pending reply.

Policies are off by default. Client-visible channels, agent-triggered replies, ambient event subscriptions, and unrestricted agent delegation are outside this initial profile. Changing any policy cancels its existing pending attempts; saving the same human request again cannot reset its one-response allowance.

## Configure the worker and allowance

The existing runner uses its explicit `OPENAI_API_KEY` and `OPENAI_MODEL`. It makes a single text-only SDK request, with no tools, no SDK retry, a 2048-token output maximum, and a 60-second execution allowance. It shares the runner’s single-process capacity with document preparation and suggestions. It polls durable API jobs using the installation’s `COFORM_SERVICE_TOKEN`; no new external service or native subscription fallback is used.

The API must report the provider configured and have a positive `COFORM_EXECUTION_LIMITS.providerReservationMinor`. The engagement account must have a positive monetary allowance plus available runtime, generation, and concurrency capacity. Each dispatch charges one attempt and the full 60-second runtime allowance, and reserves the configured potential provider charge. Tokens are reported when available; provider monetary cost remains unknown. The existing usage-reconciliation flow must settle that unknown charge before another paid request can dispatch. The reservation is an admission policy, not a guarantee about the provider’s final bill.

The provider sees the agent’s recorded name and responsibility, at most twelve messages from the same thread, and a linked assignment’s title/objective when applicable. The serialized context is capped at 48,000 characters and omissions are explicit. Oversized context blocks the agent response while preserving the original human message or task. Source revisions, original author and requester access, the agent’s current membership, channel state, and the policy revision are rechecked before invocation and publication. An assignment cannot move restricted work into a broader channel: every current authorized channel reader must also be able to read that task’s source lineage.

## Cancellation and recovery

The API authorizes one immutable attempt per agent and human trigger. Duplicate message commands, API transport retries, process restarts, and policy changes cannot create another invocation for that attempt. A retained runner result can retry publication after a transport failure without asking the provider again. A lost result or ambiguous dispatch blocks automatic repetition and retains unknown provider usage.

The runner checks authority before invoking and publishing, rechecks it during generation, and aborts on cancellation or the fixed deadline. A canceled or uncertain attempt keeps its capacity until the worker confirms stop or the deadline expires. Deadline reconciliation releases capacity while preserving the charged attempt/runtime and unresolved monetary hold. A new human request is required to try again after reviewing the blocker and reconciling any provider charge.

Keep participation policies and jobs with the database and runner journals in installation backups. A restore must fence queued/running jobs from the prior installation generation; it must never automatically repeat a previously dispatched provider call. The installation recovery gate remains responsible for that activation procedure.

## Reproduce verification

```sh
pnpm --filter @coform/api exec vitest run tests/participation.test.ts
TEST_DATABASE_URL=postgres://USER:PASSWORD@localhost/coform_test pnpm --filter @coform/api exec vitest run tests/participation.test.ts
pnpm --filter @coform/runtime-api exec vitest run src/participation.test.ts
pnpm --filter @coform/runner exec vitest run src/participation.test.ts
pnpm --filter @coform/web build
pnpm test:browser:onboarding
```

The API suite checks opt-in, duplicate and competing dispatch, scoped publication, positive monetary admission, revocation, policy/source changes, cancellation, assignment handoff, effective audiences, private-context exclusion, oversized messages, and interrupted deadline recovery. Runtime tests use the real SDK with an injected model; worker tests inject transport/journal boundaries. The browser suite starts a disposable signed-OIDC fixture and a synthetic response worker, exercises the actual UI/API/ledger/runner path on desktop and mobile, and verifies a second waiting request can be canceled without a second provider invocation. These are protocol and local integration checks. No real provider account has been called by these checks; live-account evidence remains a release dependency.
