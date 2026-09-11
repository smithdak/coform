# Local repository delivery adapter

[Documentation](../../docs/README.md) · [Operator guide](../../docs/local-delivery.md) · [Architecture decisions](../../docs/adr/README.md)

<details>
<summary><strong>On this page</strong></summary>

- [Trusted configuration](#trusted-configuration)
- [Build isolation and supported output](#build-isolation-and-supported-output)
- [Staging and recovery](#staging-and-recovery)
- [Verification](#verification)
- [Engineering candidate plumbing](#engineering-candidate-plumbing)

</details>

This package implements one offline Node build profile for a configured local Git repository. It snapshots complete base/candidate commits, executes the committed `build.mjs` in a pinned cached Docker image, independently verifies a static website through HTTP, and promotes exact verified bytes into a versioned filesystem staging environment.

The source patch and build are real. The fixture does not require a model account, fetch dependencies, push Git changes, or deploy to an external client. It does not establish autonomous engineering, browser/accessibility certification, or the complete architecture's released-engagement gate.

## Trusted configuration

Repository paths, Git refs, image identities, verifier profiles, environment paths, and lock implementations are trusted installation configuration. API users supply binding identifiers and immutable record references. The control plane must perform actor membership, grants, budget reservations, fencing, and authenticated verifier attribution before calling these adapters. Plain contract objects are not signatures or credentials.

## Build isolation and supported output

The Docker supervisor runs outside the existing model runner. The candidate receives scoped read-only source, a 16 MiB scratch tmpfs, and an 8 MiB output tmpfs at `COFORM_OUTPUT_DIR=/output`; no writable host directory, Docker socket, credentials, or network is passed in. A separate read-only driver runs as root PID 1 with only SETUID, SETGID, and KILL capabilities.

It starts the actual `node build.mjs` as UID/GID 1000 with no effective or permitted capabilities, enforces its own deadline even if the host supervisor dies, stops remaining candidate processes, then collects at most 5 MB/256 regular UTF-8 files. The host validates the bounded serialized output independently. Docker daemon logging is disabled, child logs are capped at 250 KB, and CPU, memory, and process limits apply. The driver supplies build bytes, never verification evidence.

This Linux profile is currently certified only with the cached Node 24 image and candidate UID/GID 1000. The operator must make immutable snapshot files and directories readable by that user; snapshots created by this adapter use mode 0644/0755. Source executable bits are not preserved because the supported entry command is `node build.mjs`. Broader UID mappings and hostile multi-tenant isolation require separate qualification. A host crash can leave a stopped container record for operator cleanup; the independent deadline bounds its running process lifetime and tmpfs allocation.

Outputs currently support UTF-8 HTML, CSS, and JavaScript assets. Binary assets, package installation, arbitrary build commands, release rollback, deployment HTTP serving, and production connector certification require additional profiles. The independent verifier establishes HTTP content delivery and protected text/navigation checks; it does not claim browser rendering or keyboard behavior.

## Staging and recovery

`createFilesystemStaging` requires an environment lock supplied by the application, normally its PostgreSQL transaction/advisory lock. Use one shared lock across processes. It also requires an authoritative current-candidate check. Release authorization binds the protected verifier's full configuration digest, exact source and output digests, evidence, target, policy, and requirements. An installation clock checks expiry inside the acquired lock and immediately before pointer replacement; request timestamps confer no authority.

Files and each directory ancestor are fsynced before promotion on a local filesystem supporting directory fsync. A dispatched operation whose outcome is unknown cannot be blindly retried or bypassed by a new operation. `reconcile` inspects the actual pointer and immutable files, recording a receipt or a not-promoted result. Filesystem-integrity health does not claim an externally reachable deployment.

The product supervisor additionally holds a real Linux `flock` and checks its dedicated API lease before effects. Reconciliation keeps the original registered target revision and protected configuration binding. If an operator changes the repository or staging path/configuration while an operation is uncertain, restore the exact historical path, ref, and registered revision before inspecting it. This profile does not yet retain a historical registry of physical target bindings.

An absent journal can establish not-promoted only under that same target binding and an unchanged expected previous pointer; inspecting a newly configured empty root is not evidence about an old target.

## Verification

Run deterministic tests with `pnpm --filter @coform/delivery test`. The real Docker/HTTP/release fixture additionally requires an existing pinned image and local daemon access:

```sh
COFORM_DELIVERY_DOCKER_IMAGE=sha256:<cached-node-image-id> pnpm --filter @coform/delivery test
```

The fixture creates and removes its own Git repository, build output, and staging target under the operating system temporary directory. Docker uses `--pull never`; the command does not download an image.

## Engineering candidate plumbing

`createEngineeringCandidateStore` publishes an attributed immutable workspace checkpoint as a real Git commit under a supervisor-derived `refs/coform/candidates/<hash>` reference. It writes objects through bounded Git plumbing without a checkout, index, hooks, filters, signing, inherited `GIT_*` settings, or operator working-tree edits. UTF-8 bytes, executable source modes, parent, contributor manifest, complete execution binding, and trusted author/committer metadata are pinned in a durable intent before an atomic base-verification/private-ref transaction.

The trusted `recordIntent` callback must persist that full private intent externally before CAS; it is not a public client DTO. Confirmed receipts are reconstructed against that intent before replay, receipt use, or recovery.

### Repository and lock bindings

The supported engineering binding is an explicit direct `refs/heads/...` branch in a regular repository or bare repository. Linked worktrees, symbolic storage aliases, hardlinked Git metadata, protected source paths, submodules, and binary source are rejected. The operator owns the repository and must not mutate its physical metadata concurrently with the adapter. Each registered repository also requires one stable private `effectLockPath` outside the checkout, shared by publication, snapshots, integration, and observation.

Its path and inode, repository directory identities, configured ref, and revision are pinned in the intent. This remains a Linux trusted-operator profile, not a hostile host-user containment claim.

### Process lifetime and effect locks

The caller supplies a cross-process repository lock. Every engineering Git command additionally inherits an independent `flock` descriptor and deadline monitor; the Git process keeps the lock if its supervisor dies. The monitor checks its deadline after lock acquisition and caps execution to the shorter of ten seconds, the reservation's `executionDeadlineAt`, and the CAS authorization deadline.

Ref inspection waits for an orphan Git effect to finish or fails; a lock timeout is never interpreted as an absent ref. Real regression tests interrupt the supervisor before dispatch, after publication, and while Git is actually waiting to update its ref.

### Recover an uncertain candidate

`reconcile` performs observation only. It requires the original durable intent and exact historical physical binding; a missing local journal and newly empty root do not prove nonpublication. Restoring a lost local intent from the control plane, or its control-plane copy from a verified local journal, must occur under current bounded observation authority. A changed path, inode, ref, revision, or protected integration policy requires restoration of the historical binding before observation. An execution timeout and an uncertain Git outcome remain separate facts.

### Integrate a verified candidate

`createLocalRepositoryStore` retains its original strict registered-ref behavior. Pre-integration snapshots additionally require a trusted `validateCandidateReceipt` callback, the exact private candidate ref, and an unchanged registered base. `integrate` separately verifies actual build bytes, independent protected verification, and exact human development authorization before a CAS of the registered branch. It does not authorize staging promotion or customer acceptance.

The integration record tests use explicit synthetic build/evidence protocol fixtures around real Git operations; the existing optional Docker suite proves its own build and HTTP behavior separately. Native account execution, paid model usage, and an autonomous engineering release are not established by these adapter tests.
