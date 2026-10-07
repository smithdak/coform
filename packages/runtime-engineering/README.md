# Engineering file broker

[Documentation](../../docs/README.md) · [Operator guide](../../docs/local-engineering.md) · [Architecture decisions](../../docs/adr/README.md)

<details>
<summary><strong>On this page</strong></summary>

- [Integrate the broker](#integrate-the-broker)
- [Storage and replay](#storage-and-replay)
- [Supported profile](#supported-profile)
- [Publication authority](#publication-authority)
- [Isolation and verification limits](#isolation-and-verification-limits)

</details>

This package implements `brokered-files@1`: a trusted supervisor offers three bounded operations to an explicitly registered engineering attempt. `repository.readFiles` returns only exact allowed paths, `workspace.applyChanges` validates prior file digests, and `workspace.checkpoint` records an attributed immutable manifest and patch. It launches no model, shell, native harness, or provider process. `runDeterministicEngineeringFixture` applies an operator-specified change to actual source to exercise this protocol; its outputs remain labeled `fixture`.

`runProviderEngineering` also accepts a supervisor-supplied provider callback. It binds every callback file operation to the admitted provider attempt, requires the previous read digest before editing, and creates the final checkpoint only after successful completion with changed source. Provider networking lives in `runtime-api`; checkpoint/Git authority remains in the engineering supervisor. The fixture and provider modes have separate conformance records and monetary semantics.

## Integrate the broker

Construct `createEngineeringWorkspaceStore` in the supervisor with a private absolute storage root, a cross-process workspace lock, a fresh authoritative API loader, and a trusted repository adapter that reads the exact pinned base commit. Every tool call validates the full current work/context/runtime/conformance/grant/reservation/worker/fence/deadline record through the domain rules. The runtime receives only the store's `execute` method. `exportCheckpoint` is a separate supervisor method for supplying complete validated source to Git publication.

The loader must report `toolEffectsAllowed`. Once the API freezes a checkpoint for publication, new operations fail while authorized cached receipts remain readable. The escaped patch artifact must fit the API's separate 5 MB publication limit.

## Storage and replay

Storage contains hashed scope/workspace directories, an immutable identity bound to its initial source digest, immutable source generations, and a current-state pointer. The journal binds each operation ID to its exact request before writing an edit generation or advancing the pointer. A retry reconciles that same transition; an unrelated operation cannot bypass an unfinished one. Cached receipts retain their original identity and content while current authorization is checked again before returning data. Checkpoint replay never rewinds the control plane's checkpoint.

## Supported profile

The initial profile supports at most 256 regular UTF-8 files totaling 5 MB, 32 journaled tool operations, and 64 MB of workspace storage, including abandoned data. Absolute/traversal/protected metadata paths, links, stale anchors, invalid UTF-8, and unexpected filesystem entries fail closed. Read validation does not recreate missing storage. An incomplete initial workspace remains blocked for explicit recovery or a new authorized attempt; it cannot create repeated uncounted initialization directories.

## Publication authority

Successful local checkpoints and patch artifacts are durable filesystem receipts. The API must still authorize and persist their publication, advance the authoritative attempt checkpoint, and separately accept the trusted Git candidate receipt. Local persistence alone grants no build, integration, staging, or customer acceptance authority.

## Isolation and verification limits

Filesystem cancellation is cooperative. A lock already acquired remains held through durable cleanup, and publication rechecks the fixed deadline. This package requires a supervisor-only OS identity/storage boundary; a native process sharing its writable filesystem or bypassing these tools is incompatible. Fixture protocol tests and local crash tests do not certify native account isolation, process termination, network control, or provider usage.
