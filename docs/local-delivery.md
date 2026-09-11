# Local repository delivery

[Documentation](README.md) · [Current status](implementation-status.md)

The optional local delivery profile connects an operator-registered Git repository to an offline Node build, protected static verification, and private filesystem staging. It uses synthetic campaign content for installation acceptance. Git commits, container execution, verification, and promotion are real; setup does not record approvals or claim a client outcome.

## Start the profile

Use the documented private installation first, with Node 24, Docker, and local access configured. The host supervisor additionally requires Git and Linux `flock`. The pinned Node image used by `deploy/Dockerfile` must already be cached; builds use `--pull never` and cannot fetch dependencies.

```sh
pnpm setup:delivery
pnpm private:delivery
pnpm delivery:worker
```

### Generated configuration and running services

`setup:delivery` creates a new repository with two commits and an actual `build.mjs`, plus operator configuration under `data/delivery`. Existing configuration is preserved. The application runs at `http://localhost:3001`; keep the host delivery supervisor running in a separate terminal. Its jobs outlive browser requests.

### Supervisor and credential boundaries

The supervisor runs on the host because it must invoke the local Docker daemon and mount the registered source snapshot using the host's absolute path. Docker access is privileged installation authority. The API and model runner have no Docker socket. The supervisor passes the candidate only its immutable source, bounded scratch/output filesystems, and a fixed build command.

`data/delivery/api.env` contains public binding metadata and a dedicated delivery service token. The optional Compose override loads that file only into the API. `worker.env` supplies the same scoped service credential to the supervisor. These files, the operator paths, and local access tokens are excluded from source control. The general document-runner service token cannot certify a build or release.

## Exercise the workspace path

1. Sign in to Northstar. Create and accept a requirements document. `data/delivery/fixture.json` contains the sample requirements text and exact base/candidate commits.
2. Create a task for the campaign change. In **Engineering & builds**, select the task, accepted requirements version, registered repository, exact commits, and registered staging environment. Review the protected checks before requesting the build.
3. Wait for the actual build and verification records. The supported profile checks the built file digests through HTTP, the configured heading text, and the configured local navigation link. Those checks do not establish every possible requirement in the document.
4. In **Releases**, review the exact candidate, requirements version, build digest, and independent evidence. Record the explicit human release authorization for that version and target.
5. Open the staged result after promotion is confirmed. Follow the details link and use **Check the preview** to exercise the built JavaScript. Source and build records retain the digests of the bytes that were promoted.

Staging authorization does not accept the customer deliverable. Work remains in verification with customer acceptance pending until a human records the separate version-bound acceptance decision in **Tasks**.

### Open the authorized preview

The preview listener uses `http://127.0.0.2:3004`, separate from the workspace origin and its cookies. It requires a short-lived ticket issued after workspace authorization, and checks current access for each asset request. The preview process does not receive human workspace session tokens. Candidate content is never rendered as application HTML under the Coform origin.

## Recovery and boundaries

A release operation is recorded before changing the staging pointer. If the supervisor loses confirmation after promotion, the operation becomes uncertain. Reconciliation inspects the existing immutable release and pointer; it does not repeat an unknown external action. A changed source commit, expired authority, revoked access, stale work revision, or changed environment prevents a new promotion.

### Configuration changes

Registered roots and verification profiles are operator configuration, outside the candidate repository. Changing the intended repository, checks, or environment requires updating that configuration and its revision, followed by a fresh candidate/verification/decision. Application requests cannot select arbitrary host paths, Docker arguments, or deployment destinations.

Resolve outstanding promotions before rotating a target binding. Reconciliation currently requires the exact historical root, ref, and configuration revision. If they have changed, restore that original operator configuration for inspection; automated historical target migration recovery is not implemented.

### Supported output

This profile supports UTF-8 static HTML, CSS, and JavaScript generated by the committed `build.mjs` without dependency installation. It does not provide native autonomous coding, binary assets, external hosting, Windows/CMS platform certification, rollback, or a general production deployment connector. The complete architecture gate remains broader than this local path.
