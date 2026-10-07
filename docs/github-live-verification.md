# Live GitHub read conformance

This command checks the real GitHub Markdown reader and product API against one explicitly selected repository, full commit and Markdown path. It uses an already-authorized GitHub CLI account, synthetic local human sessions, and a fresh schema in a disposable PostgreSQL database. It performs no GitHub writes, account changes, provider calls or deployments.

The first authorized target is the private `smithdak/coform` repository, ID `1362680927`, at commit `0ce20caa637ac839ebe95884ef1470cc05133612`, path `docs/team-onboarding.md`. The existing CLI account also has write/admin capabilities. Read-only operations in this rehearsal do **not** prove least-privilege credential provisioning.

## Reproduce

Run from a checkout containing that exact committed Git object, with dependencies installed, the already-authorized GitHub CLI credential store available, and explicit disposable PostgreSQL on `127.0.0.1`:

```sh
TEST_DATABASE_URL=<disposable-loopback-postgres-url> \
  node --import tsx scripts/verify-github-live.ts \
  --allow-live-github-read \
  --owner smithdak --repository coform --repository-id 1362680927 \
  --commit 0ce20caa637ac839ebe95884ef1470cc05133612 \
  --path docs/team-onboarding.md
```

The opt-in flag and all source identities are mandatory. Without the flag, the script exits before reading credentials or sending a request. It never loads `.env`, installed Coform data, an arbitrary source URL or a floating branch. `gh auth token --hostname github.com` reads only the already-authorized CLI credential store; inherited `GH_TOKEN`/`GITHUB_TOKEN` variables are not forwarded. The token stays in memory and enters only the product reader's credential callback. It is never written to an environment variable, file or report.

Every external request must be `GET` with manual redirects, an abort signal and an exact `https://api.github.com/repos/<selected-owner>/<selected-repository>` repository/commit/tree/blob path. The script caps requests at 60, applies a 120-second live-request deadline, retains the adapter's ten-second per-read deadline, and bounds PostgreSQL statements/locks at 15/five seconds. There are no automatic retries. The product sends `X-GitHub-Api-Version: 2026-03-10`, a [currently supported GitHub REST API version](https://docs.github.com/en/rest/about-the-rest-api/api-versions).

## Assertions and retained evidence

The script compares the actual reader's returned Git tree/blob identities and SHA-256 digest with bytes read privately using local `git cat-file` at the exact commit/path. It then imports the source through the real product API and checks current authorized retrieval, artifact retrieval, lexical search, same-command replay and a distinct duplicate command. Only one immutable source/artifact pair may exist.

An actor outside the configured source audience and a path outside the operator allowlist are denied before any GitHub request. One subsequent source read substitutes a generated invalid token and must observe a real GitHub `401`, while the API withholds the retained source. Restoring the original in-memory credential must restore authorized reading without creating a revocation record. This is **invalid-token substitution**, not real credential rotation, permission removal or account revocation.

Finally, a synthetic local administrator revokes the disposable imported reference. Old reads, artifact reads, search and both cached/new import commands lose access without contacting GitHub. Original source metadata and bytes remain retained until fixture cleanup. Importing the reference creates no execution or requirement-acceptance record.

The default report is `artifacts/github-live-verification.json`; `COFORM_GITHUB_LIVE_REPORT` selects a different path. It contains source hashes, repository/commit/tree/blob identities, digests, operation status codes, request classifications and scope limits. It excludes raw Markdown, search excerpts, cookies, tokens, CLI stdout/stderr and process-error objects. Both failures and success use coded outcomes. Cleanup drops only the invocation's random schema; failed database startup has a separate cleanup path for a schema created before migration failure. Cleanup failure is reported explicitly.

Real credential/Contents-permission revocation, provisioning a dedicated least-privilege credential, production account administration, actual OIDC onboarding and independent human/operator acceptance remain separate gates. The read-only connector has no GitHub webhook or external repository-write certification.

The October 7, 2026 live run passed all six assertions with 31 GitHub GET requests: 30 returned `200`, and the generated-invalid-token probe returned `401`. The exact 15,024-byte source matched Git blob `fd28043c32406a8b1cfde09b7e998d73bc59e9a5` and SHA-256 `031cfb40210b91259459a414a196db52ab70d0a2c700038421263c889d15bafe`. All measured source hashes stayed unchanged and owned-schema cleanup passed. The report retains these identities and status outcomes without retaining the private body or credential. Its SHA-256 is `1ea06ac49e694b06af245ab81eb1e4afc41521ce597c6453ca80f4c12b10bd76`, recorded at `2026-10-07T21:06:21.346Z`.
