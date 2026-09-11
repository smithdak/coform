# Captured execution inputs and the delivery boundary

[Decision index](README.md) · [Operator guide](../local-delivery.md) · [Current status](../implementation-status.md)

<details>
<summary><strong>On this page</strong></summary>

- [Implemented document path](#implemented-document-path)
- [Implemented local delivery boundary](#implemented-local-delivery-boundary)
- [Verification scope and remaining work](#verification-scope-and-remaining-work)

</details>

> [!NOTE]
> **Recorded status:** accepted for the implemented document execution and local workspace delivery boundaries. The complete engagement gate remains unfinished.

The shared workspace is the source of authority and durable records. Execution must consume explicit, versioned inputs and publish results through those same rules. A runtime's access to a service or repository does not grant permission to broaden an audience or accept its own output.

## Implemented document path

Humans select immutable accepted document versions or currently accepted work output when creating work. A conversation reference retains the exact accepted message revision. Dispatch validates the accountable owner and assigned agent against every source, including sources omitted by the context budget. The publication audience must fit every input's audience. Joining a room does not attach its other messages.

The API persists an immutable context manifest with the objective, source identifiers, revisions, content digests, retrieval configuration, and explicit whole-source omissions. A run binds the manifest's identifier and digest. The API and model adapter verify the digest before exposing or using these inputs; checkpoints recheck source authority. The model adapter receives source bodies as untrusted material and has no external tools.

### Drafts, candidates, and independent review

Successful document preparation creates two linked records: the exact immutable generated artifact and an editable shared draft attributed to the agent. Human edits preserve the original output and accumulate contributor attribution. Accepting a draft creates a document snapshot. Submitting that accepted draft for work review is a separate, version-checked command that replaces the work candidate and invalidates older decisions.

Every recorded contributor is excluded from independent verification. Synchronizing unchanged initial CRDT content does not make its viewer an author. Legacy documents without complete attribution remain incomplete through edits and snapshots; a later edit cannot establish missing historical authorship.

## Implemented local delivery boundary

The API now connects workspace work to a separate local delivery supervisor, the repository/build/verification adapters, and a versioned filesystem staging target. The Code and Releases views use durable workspace jobs. This is a bounded offline Node/static-site profile, not a general engineering runtime or production deployment connector.

### Configuration and exact build inputs

Operator configuration supplies scoped repository and environment identifiers, revisions, exact protected check configuration, and a separate preview origin. Host paths, Git refs, Docker image identities, and staging roots remain supervisor installation configuration. Browser commands cannot choose host paths, Docker arguments, verifier code, credentials, or arbitrary destinations. The API verifies that the declared protected profile matches its configuration digest.

A human build request pins complete base/candidate commit identifiers, an accepted requirements artifact and its digest, the current work revision, and the selected protected profile. Required work dependencies must be complete. Adding a requirements input is validated against the proposed transactional dependency graph, so a work item cannot consume its own accepted output through a document lineage cycle. Accepted requirements are captured context: passing the configured heading, navigation, and served-file checks does not establish every statement in arbitrary requirements prose.

### Dispatch and service authority

The API commits jobs, narrow grants, worker leases, fencing generations, command receipts, and outbox events. Claims, renewals, effect preflight, and result publication recheck current requester authority, source access, work revision, and binding configuration. Work handoffs fence prior execution. Candidate/build/verification records are immutable, and the API checks their scopes, digests, exact commit bindings, declared checks, and protected verifier identity before accepting a successful checkpoint. Job queries, events, and previews also enforce the produced artifact's audience.

The supervisor authenticates with `COFORM_DELIVERY_SERVICE_TOKEN`. The general document runner's `COFORM_SERVICE_TOKEN` cannot claim delivery work, publish protected evidence, authorize a release effect, or validate a preview. Startup rejects equal credentials. The supervisor alone invokes Docker; the API and model runner have no Docker socket. Candidate code receives no control-plane token or writable host output directory. The supported driver uses an unprivileged candidate process, bounded tmpfs storage, and an independent deadline.

### Staging and uncertain effects

Staging authorization is a separate immutable human record bound to the exact source, output, verification, requirements, plan, policy, target revision, and prior release pointer. The release job records dispatch before the external effect. The supervisor holds the environment lock and checks current effect authority immediately before promotion. A confirmed deployment receipt records what was staged. It does **not** create a generic accepted work decision, complete the work, or set customer acceptance; those require the separate work-review command.

An uncertain promotion blocks another release to that target until reconciliation inspects the original operation. Reconciliation cannot dispatch a new promotion. It may record historical deployment truth after work inputs change, while still requiring current access to the work and original artifacts. Failed or expired reconciliation attempts do not permanently block later conclusive inspection. The original repository/environment/profile binding must still match: after operator reconfiguration, restore the exact historical root, ref, and revision before reconciling.

The system does not inspect a different empty target and infer that the old effect never happened. Historical target-binding storage and broader migration recovery remain unfinished.

### Preview access

Staged HTML and JavaScript are served on a separate hostname, normally `127.0.0.2:3004`, rather than the Coform origin. A short-lived opaque ticket is issued only after workspace authorization; the preview host uses its own cookie and revalidates authority on every asset request. No human workspace session or supervisor token is passed to candidate content. A stale pointer, expired ticket, revoked membership, or lost artifact access prevents subsequent reads.

## Verification scope and remaining work

The API protocol suite uses explicitly synthetic authenticated supervisor result fixtures to test authorization, persistence, fencing, integrity checks, and reconciliation. Those fixtures do not prove a build ran. Separately, adapter tests execute real Git commits, the cached Docker image, HTTP verification, filesystem promotion, and crash recovery using synthetic campaign content. The final delivery-enabled workspace/browser acceptance run is tracked in [implementation status](../implementation-status.md); adapter tests alone do not complete it.

General build profiles, native coding runtimes, provider conformance, cumulative execution budgets, GitHub/Azure DevOps synchronization, Windows/CMS capabilities, production deployment operations, OIDC onboarding, and complete backup/restore procedures remain separate unfinished requirements. This local path does not establish the complete architecture's engagement or commercial release gates.
