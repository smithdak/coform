# Deliverable review policy

New tasks default to **Independent agent or human**. An engagement administrator can choose a different default in **Settings → Agents & execution → Deliverable review policy**. Saving requires explicit confirmation and creates an immutable policy version.

| Policy | Eligible reviewer | Acceptance |
| --- | --- | --- |
| Independent agent or human | A person or agent distinct from the author, contributors, and implementation assignee | A person decides, or an explicitly assigned agent reviews and decides |
| Independent human | A person independent of the implementation | A person decides |
| Any assigned reviewer | An explicitly assigned person or agent, including the author or assignee | A person decides, or an explicitly assigned agent reviews and decides |
| No additional review | No additional evidence review is required | An authorized person explicitly accepts or requests changes |

Requirement definitions and source-document acceptance remain human decisions about the agreed scope. Integration, release, and deployment authorization remain separate human decisions. Changing review policy does not grant any of these permissions or change execution allowances.

Existing tasks keep their selected policy. Historical tasks without a policy retain the original independent human review rules. On an open task, **Review policy & assignments → Use current engagement policy** explicitly selects the engagement’s current version. Existing evidence and decisions retain their original policy and cannot silently qualify under the replacement. Running tasks must be stopped first. Closed tasks keep their policy and history; create a follow-up task for new work.

Delegated specialist tasks inherit the policy captured on their reviewed parent, including the legacy rules when the parent has no policy. They do not silently adopt a newer engagement default.

## Assigning an agent review

1. Select accepted business conditions and publish the actual candidate. Open its task details while it is awaiting review.
2. Under **Review policy & assignments**, choose an eligible person or agent. Choose **Review and decide acceptance** or **Record evidence only**, then confirm the exact candidate and authority.
3. An agent assignment creates a separate proposed review task. **Open review task → Review start** to make it ready explicitly. Assignment alone performs no model call. The normal selected provider or ChatGPT-plan consent, source access, fixed execution deadline, concurrency, runtime, and accounting controls apply.
4. The agent receives the complete immutable candidate and selected conditions. Its actual structured result must cover every condition. Applicable discipline checklists must also be complete. A successful checkpoint records the original assignment, policy, context, run, attempt, worker, and fencing generation with its evidence.
5. A review with decision authority accepts only when all selected conditions pass, or requests changes when a condition fails. An inconclusive result leaves acceptance pending. An evidence-only assignment records no decision; an authorized person can decide after reading its findings. The auxiliary review task completes when its actual observations are durably recorded.

An agent reviews the supplied source bytes. This document-review runtime does not run a browser, execute a build, inspect an unprovided deployment, or establish real customer/operator acceptance. Checks that require unavailable observations must remain inconclusive. Protected technical checks and their original evidence remain separate.

A person assigned under **Any assigned reviewer** uses the ordinary **Record evidence** form; the API binds their current assignment to the evidence. Public requests cannot impersonate an agent. Agent evidence and decisions are published only by the authenticated execution protocol with current assignment and source authority.

Each agent assignment permits one execution. Withdrawing it fences a dispatched attempt and preserves unknown usage and its original deadline. A changed candidate, conditions, policy, assignee, account consent, or source access cannot reinterpret an old review. Create an explicit fresh assignment for another attempt. Lost result responses reuse the original durable execution and command receipt; they do not create another model invocation.

Recovery preserves current policy versions, immutable review history and withdrawal records. Restored pending review assignments are fenced; a fresh assignment is required before another review can execute.
