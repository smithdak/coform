# Reviewed container restart follow-on

This records the restart protocol and remaining worker evidence. The API/realtime implementation and operator commands are described in [container-recovery-launch.md](./container-recovery-launch.md). Execution-worker restart support remains a separate follow-on. An API crash does not imply a database restore or a new installation generation.

## Authority and history

Keep the original launch plan, selection, intent, container ID, first-start observation, and verification receipt immutable. A restart targets the same Docker ID, verified image, command, environment, physical mounts, and active installation generation. It must retain the separate host application/runtime attestation and image/runtime attestation. A changed image or configuration is an upgrade or a separately reviewed replacement, not a restart.

Use append-only numbered restart epochs in the existing private launch directory. Each reviewed epoch binds the original plan, exact prior start timestamp and stopped state, previous epoch digest, explicit human acceptance, and service role. Publish the accepted intent before issuing the effect. Serialize all effects with the existing service lock; reject gaps, forks, conflicting records, and loss of the held lock. Docker's automatic restart policy remains disabled.

A start result binds the same ID and newly observed start timestamp. A verification receipt binds that result and current lifecycle/configuration checks. The current inventory selects the latest verified epoch while retaining every earlier record. Existing verification receipts are never rewritten to make a restarted object look like its original first start. New record names must be explicitly classified by the successor inventory; arbitrary files cannot become accepted authority.

Readiness events must be restricted to the new epoch's start timestamp. Scanning the same container's retained log tail can find an earlier successful start and falsely certify a newly stuck process. Keep log observation bounded and retain the exact epoch timestamp in verification evidence.

## Interrupted Docker response

An explicit observe/reconcile operation must never call `docker start`. The operator selects the existing accepted intent and exact durably recorded container ID. Observation is insufficient when it cannot distinguish the requested first start from another execution.

After full image, source, lifecycle, configuration and stopped-state validation, publish an immutable pre-start guard. It binds the exact never-started or stopped state, original plan and accepted epoch, plus the latest retained global Docker container-event cursor. Inspect state across cursor capture and immediately before the effect. The cursor includes only an action name, container ID and nanosecond timestamp; no command arguments or actor attributes are retained. Initial records are `CONTAINER-GUARD-NNNN.json`; epoch records are `CONTAINER-EPOCH-NNNN-GUARD-NNNN.json`. Each execution supports at most 64 guards.

Both ordinary successful starts and interrupted-response observation require that exact global cursor still occur in the bounded engine interval, followed by exactly one start for the target ID. The cursor proves that Docker's bounded global buffer has not omitted earlier target events. Multiple starts, missing cursor, daemon-history loss, inconsistent ordering or ambiguous timestamps refuse certification. Capture this read-only interval before expensive image verification, then recheck current authority and execution before publishing accepted observation. Image verification itself performs enough archive reads to evict old engine events; collecting proof afterward would destroy the evidence needed to reconcile a lost response.

An explicit unstarted continuation must first prove zero effects after its previous guard and the exact unchanged stopped state. After full validation it appends a new guard carrying that prior no-effect proof and digest; no guard is replaced. Already published observation can survive subsequent history eviction because it binds the exact guard and execution. Original receipts without guards cannot gain interrupted-start observation authority. Preserve uncertainty for explicit repair; an absent receipt never proves that no effect happened.

The interruption test must stop after Docker accepted startup but before publishing its start observation. Reconciliation then records the effect without starting another process. A separate manual-restart case must refuse adoption of an unrelated execution.

## Service-specific boundaries

API and realtime are the first restart targets. Check current lifecycle and exact authority before starting and again before readiness certification. Preserve database state, sessions, memberships, revocations, operation receipts, and budget holds. API readiness uses health and the current service-authorized read. Realtime readiness must additionally show that a reconnected client is authorized against current permissions and can load durable document state.

Runner and workflow need a separate audit and causal rehearsal before restart is supported. Their existing journal, dispatcher, Temporal activity, attempt, reservation, fencing-generation, and fixed-deadline contracts must prevent a process restart from repeating an uncertain provider request or delivery effect. Unknown monetary holds remain unknown; restart cannot release them, reset deadlines, or allocate a new attempt to escape prior uncertainty. Rehearse an interrupted provider dispatch and lease takeover using local protocol fixtures before enabling these roles. An empty queue after initial restoration alone does not prove ordinary worker restart safety.

The read-only implementation audit found that runner deliberately creates a new worker identity on process startup. Document execution refuses old-worker authority before journal access, and shared-response polling does not adopt another worker's running job. Preserve that behavior. A locally confirmed result whose API publication was interrupted is not automatically recoverable by a new runner process; old dispatched work waits for its fixed deadline and reconciliation while its money remains unknown. Temporal activity retry must keep the same run, attempt, and fencing authority and cannot authorize another model invocation by itself.

## Required evidence

The follow-on should cover exact-object restart after a healthy API exits, current authority/configuration drift refusal, changed mounts and image refusal, simultaneous operator requests, lost start response, stale readiness receipt rejection, old epoch rejection, and current inventory refresh followed by stopped-service backup. Worker evidence must additionally prove retained unknown holds and no repeated dispatch after interruption. Foreign-host process visibility, external issuer/provider access, installed acceptance, and another full restored generation remain separately identified evidence boundaries.

The worker fixture cases are process death after dispatch but before local claim, during an injected provider invocation, after local confirmation but before API result publication, and after a committed result whose response was lost. Count provider calls and retained artifacts/messages/accounting rather than treating a clean exit as evidence. Shared-response tests must distinguish queued jobs from old-worker running jobs and exercise current policy/channel revocation and deadline reaping. Restart a Temporal worker during the execute HTTP request and prove that retry retains the same run/fence and the same live runner deduplicates it. These checks use local protocol fixtures; they do not require a paid provider call.
