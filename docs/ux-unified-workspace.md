# Unified workspace refinement

[Documentation](README.md) · [UX history](README.md#ux-and-verification-records) · [Current status](implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Task details and deliverable reading](#task-details-and-deliverable-reading)
- [Individual work and shared progress](#individual-work-and-shared-progress)
- [Verification state](#verification-state)
- [Installed update](#installed-update)

</details>

> [!NOTE]
> **Historical checkpoint.** Results and authorization notes apply to the source and installation recorded here. See [current status](implementation-status.md) for later changes.

The user's follow-up requests one workspace, a special place for individual sessions, clearer attention actions, polished modals, and readable deliverables. This refinement replaces the Team/Work switch and persistent session sidebar with a built-in private **My work** channel and a searchable session chooser. The client rail remains the client selector; shared destinations remain in the same sidebar.

## Task details and deliverable reading

Task details now lead with one state-specific action that opens its relevant form directly. The task objective is immediately expanded from Inbox, which retains its route, list, filter, and close-focus behavior. Context and task settings are folded below the review content. White panel content, a neutral header, and a clear divider replace the earlier sage treatment.

Common modals share readable spacing, header and action placement, initial focus, and opener restoration. Deliverables render known prose, condition definitions, recorded file changes, and build inventories. Build inventories explain that their records do not contain file contents. Unknown formats keep an honest explanation and exact original source/download; structured JSON is no longer the default reader.

## Individual work and shared progress

A person can link a new or existing session to an authorized task. Linking shares fixed turn phases automatically. Sharing final responses is a separate explicit choice, initially off. Changes apply to future turns; prior updates remain on their captured task. A task reader sees Session updates and may open the shared final response in a reading modal. Closing the owner's page is not required for publication and does not prevent it.

### Privacy and publication authority

The API owns each link, captures its exact revision and source permissions per attempt, and projects only the public update fields. Current task permissions and captured source permissions both remain required. Private session titles, prompts, reasoning, tool data, and raw traces are not separate shared fields. A final response can itself quote content from the prompt: choosing to share a response shares its text. Child-agent responses and provider commentary are excluded from final-response selection. Markdown images and embedded HTML cannot trigger automatic remote resource loads.

Turn completion is not task completion, evidence qualification, integration, staging, or customer acceptance. Those existing decisions remain explicit. Progress reports are durable and retry independently from execution. Final publication requires the exact confirmed stopped receipt, original attempt/turn/deadline, current link authority, and a monotonic sequence. Retry cannot replay the native turn or rewrite a previously published final result.

## Verification state

The full source gate passes: 829 package tests plus 3 script checks, with 7 environment-dependent skips, and strict checks/builds across 16 packages. The subsequent final web gate also passes all 138 tests and the strict frontend build, covering the sharing-consent correction. The first full source run retained one obsolete exact-markup assertion in the dependency-plan modal title test; its diagnostic is [recorded separately](../artifacts/ux-unified-workspace-source-initial-failure.json).

Correction preserves the test's unique accessible-title requirement while allowing the new focus attribute. A later durability regression (local file: `artifacts/ux-unified-workspace-source-durability-failure.log`) exposed reporting that still delayed a linked next turn; persistence and asynchronous reporting are now separated and the held-acknowledgement cases pass. The [verification index](../artifacts/ux-unified-workspace-verification.json) binds the frozen source, installed image, and current evidence. The final mobile control-size correction changed only CSS; the subsequent strict frontend build and installed browser inspection cover that change.

The initial reader build also exposed a runtime-only import of a Node-dependent package barrel. The reader now imports the exact pure delivery contract module; [reconstructed diagnostic metadata](../artifacts/ux-unified-navigation-import-failure.json) records that the original report was empty and its raw output could not be recovered. It makes no test-count claim and remains separate from successful browser checks.

### Browser and bridge results

Latest unique browser results cover navigation/reader (5), accessibility/naming (8), session lifecycle/chooser/link recovery (10), task review/direct actions (4), automatic sharing (1), and stale-consent recovery (1): 29 passing scenarios. Initial selector/setup failures remain in their original reports; these are combined latest results, not one clean full-suite invocation. The automatic sharing journey also passed: a teammate observed the approval wait and received the final response through SSE after the owner closed the page.

A final reader confirmation passed at desktop and mobile sizes. The bridge durability correction passes the full 71-test harness suite; the final sharing and consent fixture checks also pass with the corrected bridge and final frontend.

The isolated fixture uses the real API, authorization, persistence, realtime, and bridge with deterministic injected providers. It reads no installed native account and spends no installed allowance. Passing this fixture does not prove a live Codex or Claude subscription turn. The previously recorded account and configured-execution approval gates remain separate from this UI implementation.

## Installed update

Image `sha256:ea69210a7dd47cb62d8971b196305a962e0ce97005dc76575f0f4304ce233c2c` is installed. Its [386-file manifest](../artifacts/ux-unified-workspace-source-manifest.json) has fingerprint `e0f550bb6edf8084fd0e5a5b5a1abd131557daf61a4fa07b8026a25d2f8ce576`; [385 image files](../artifacts/ux-unified-workspace-image-source.json) match, with the existing environment-template exclusion. All [27 served assets](../artifacts/ux-unified-workspace-served-assets.json) match.

The [installation comparison](../artifacts/ux-unified-workspace-installation-verification.json) preserves canonical content, accepted artifact, ten configuration hashes, engineering/delivery jobs, active releases, and the exact revision-166 allowance: 480 seconds, one attempt, zero active reservations. Only the API/frontend container was replaced; five other services remained unchanged. The idle host bridge had one intended restart to load the tested source, with unchanged configuration and provider states. The [pre-existing sign-in](../artifacts/ux-unified-workspace-session-continuity.json) survived and its temporary verification session was revoked.

### Installed browser flows

All [six installed flows](../artifacts/ux-unified-workspace-installed.json) pass across desktop and mobile, with 18 final captures. They cover shared navigation, the session chooser and unsubmitted session form, Inbox task actions, readable deliverables, and focus restoration. Mobile session selects now meet the 44px target with 16px text. Capture dimensions are checked against the actual viewport. Root inspection of the final desktop Inbox, mobile deliverable, and mobile chooser found no blocking visual issue.

The helper denies domain mutations and provider actions; it recorded no blocked requests, HTTP errors, or page errors. Before/after records and allowance hashes match. Temporary authentication was revoked and the browser and isolated fixture were closed. Earlier task-sharing proof uses the real isolated API/bridge/SSE pipeline with injected providers; no installed provider turn or policy edit occurred.

### Historical capture correction

Historical screenshot filenames were reused by inherited browser tests before this was detected. Current captures have been preserved under distinct unified-workspace names and the test paths corrected. Affected earlier screenshot bytes cannot be claimed as preserved; the [overwrite record](../artifacts/ux-unified-historical-evidence-overwrite.json) identifies the scope. The rendered-contrast artifact was regenerated byte-identically. Unaffected historical source, test, installation, and panel/Inbox milestone records keep their original boundaries.
