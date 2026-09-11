# Reviewed dependency plans

[Documentation](README.md) · [Current status](implementation-status.md)

This profile lets humans order existing work and inspect the exact accepted outcomes before starting a dependent task. Implementation and verification status are recorded in [ADR 0009](adr/0009-reviewed-dependency-plans.md) and [implementation status](implementation-status.md).

## Propose and review ordering

Create work and select its accepted business conditions first. For engineering or a direct build, select the accepted requirements input when creating the work. The current interface does not edit an existing work item's selected sources.

1. From **Tasks**, open **Dependency plans**, then **Propose dependency change**.
2. Choose the affected work and its prerequisites, explain the ordering, and review the complete proposed change before submitting.
3. Another human can open the recorded revision and accept or reject it with a reason. The proposer may also record a separate decision if their current permissions permit it.

### What accepting a plan changes

The proposal is immutable. Acceptance checks every listed work revision, its accepted conditions, current source permissions, and the complete reachable scheduling graph, then applies all changes in one transaction. A stale or invalid change applies nothing. Plan acceptance preserves the selected business conditions and advances each affected work's plan revision. It does not make work Ready or begin execution.

### Supported graph size

The supported profile changes at most 32 work items, allows eight direct prerequisites per work item, and checks a reachable graph of at most 256 nodes and eight edges of depth. Only proposed, blocked, or rework items can change their plan; live or unresolved execution prevents a change.

## Start from an exact accepted outcome

A prerequisite becomes ready only after its exact deliverable has independent evidence and an explicit customer acceptance decision. Saving a document, applying a suggestion, passing a build, integrating a branch, or staging a release does not satisfy that condition.

Open a dependent work item to inspect readiness. Before making it Ready or In progress, review the exact prerequisite selection. Expand an accepted outcome to inspect its deliverable, the human decision, selected evidence, and accepted conditions. Confirming the start records an immutable prerequisite receipt. Work further down the graph stays waiting until its own predecessors have accepted outcomes.

### Receipt and context boundaries

Engineering, direct builds, document suggestions, and human candidate publication require the same explicit review. The original receipt follows the execution context, artifacts, engineering candidate, build, and subsequent integration and staging authorizations. An unchanged accepted selection reuses its original receipt. Prerequisite deliverable bodies are not automatically added to model context; context still uses explicitly selected sources.

Removing the final prerequisite still leaves a reviewed plan. Starting that work requires confirmation of the exact empty prerequisite selection. Legacy work that never had a dependency plan keeps its existing empty-dependency behavior.

## Changes and retained history

When selected conditions or ordering change, obtain a new plan decision and review the resulting start selection. If the ordering stays the same, select the affected work and check **Reaffirm this ordering for the current accepted business conditions**, explain why, then submit and separately accept the new revision. A prior candidate cannot satisfy a new plan merely because its content looks reusable. Publishing a new human version is an explicit resubmission with current provenance; evidence and customer acceptance remain separate.

Historical receipts retain the original source and decision identities. Reading them requires current permission to those original sources. A newer private plan does not replace an older artifact's provenance. Revoked access prevents fresh execution, dispatch, and publication even when an intent or cached command receipt already exists.

The local verification profile uses synthetic human examples, actual persistence and browser services, and the existing deterministic engineering runtime. Provider configuration and spending policy remain separate prerequisites for any model invocation. There is no automatic decomposition, automatic start, or recursive agent delegation in this profile.
