# GitHub Markdown references

Coform can import an explicitly selected Markdown file from an operator-approved GitHub repository. Each import retains its repository ID, full commit, path, root tree, Git blob, byte length, SHA-256 fingerprint, importer, audience, and artifact version. It is reference material: importing does not accept a business condition, attribute external authorship, or run instructions in the document.

## Private installation configuration

Use a repository-scoped GitHub credential with read-only **Contents** permission and access to the chosen repository. Keep the token in the API's private environment. Never send it to the browser or an agent worker. Configure `COFORM_GITHUB_SOURCES` as a JSON object:

```json
{
  "bindings": [{
    "id": "project-reference",
    "name": "Project requirements",
    "scope": {
      "organizationId": "your-organization-id",
      "workspaceId": "your-workspace-id",
      "clientId": "your-client-id",
      "clientSpaceId": "your-client-space-id",
      "engagementId": "your-engagement-id"
    },
    "revision": 1,
    "owner": "your-github-organization",
    "repository": "your-repository",
    "repositoryId": 123456,
    "paths": ["docs/requirements.md"],
    "audience": ["your-human-actor-id", "your-agent-actor-id"],
    "credentialEnv": "COFORM_GITHUB_TOKEN_PROJECT_REFERENCE",
    "enabled": true
  }]
}
```

Replace every example identity and the numeric repository ID with the real installation/repository values. Set `COFORM_GITHUB_TOKEN_PROJECT_REFERENCE` separately to the private token; restart the API after reviewing the changed configuration. The environment reference must begin with `COFORM_GITHUB_TOKEN_`. Do not put GitHub tokens in the shared `.env`, which is also inherited by workers.

For a verified Compose release, keep both `.env.sources` and an API-only override outside the immutable release package. Make both files operator-owned and mode `0600`. For example, `/private/new-team/compose.sources.yaml` contains:

```yaml
services:
  api:
    env_file: !override
      - /private/new-team/.env
      - /private/new-team/.env.sources
```

`.env.sources` contains the single-quoted JSON configuration and a separately quoted private credential assignment. Use the dotenv escaping rules for the actual secret; do not paste it into a shell command or public example. Retain all normal Compose inputs, in this order: base `source/deploy/compose.yaml`, verified `compose.release.yaml`, optional `.coform-team-storage.yaml`, then this external `compose.sources.yaml`. Render configuration privately and confirm that only the API receives the GitHub values and that all four application services still select the receipt's immutable image ID. Do not use the repository-relative `deploy/compose.sources.yaml` with an external release environment: its relative `.env.sources` path selects the source checkout instead.

Local API operators should similarly pass these values only to the API process. With the [inventory generator](recovery-inventory.md), explicitly select the raw `.env.sources` and external overlay in `operatorConfigurationFiles`. The actual inspected API environment becomes `api.env`; the raw files are retained as standalone configuration roots and checked for later changes. Do not hand-edit generated recovery snapshots or merge the API credential into other service selections. After any authorized configuration or container replacement, explicitly refresh the inventory before capture or activation.

Repository metadata and Git Contents access are both checked. Repository transfers, renames, credential redirects, or a mismatched numeric ID are denied; review the operator configuration explicitly.

Only current non-guest members in the configured audience may import or read. Include an agent only when that agent should be able to use this source. At import, Coform captures the intersection of the operator audience and current engagement membership. Adding a member later does not widen an existing artifact's audience. Increase the binding revision and explicitly import the chosen version to establish a new import under changed configuration; older records remain retained and inaccessible through the changed binding.

In **Settings → Sources**, select the approved repository and path, then enter the full lowercase 40-character commit ID. Branches, tags, arbitrary URLs and browser-supplied credentials or audiences are rejected. Read the exact source, inspect its fingerprints, or search currently authorized references. Imported references are available as exact task inputs; business conditions and human delivery decisions remain separate.

## Authorization and revocation

Every read or use checks current scope, membership, source audience, operator binding, local revocation, retained provenance and current GitHub Contents access to the exact commit. A request may deduplicate identical checks within its own lifetime. Mutations check external authority again immediately before publishing their durable result. Event streams do not retain source-access decisions between events.

Source access follows the existing immutable context graph. If an imported source becomes unavailable, derived artifacts and execution contexts that depend on it also require renewed source access. An already downloaded document cannot be recalled, but subsequent API retrieval and publication are denied.

A current human administrator can revoke one imported version or the entire configured binding revision in Settings. Revocation preserves immutable history. Replaying the original import request cannot restore access. There is no browser un-revoke operation. An operator may explicitly configure a new binding revision for a separately reviewed import.

GitHub outages, expired credentials, rate limits and unavailable Contents permission fail closed. They do **not** create permanent revocation records. Lists and search omit references whose access cannot currently be verified, so an empty result does not establish that no retained import exists. Direct reads explain unavailable access; retry after the dependency is restored. This initial connector cannot support offline source-backed work. It does not synchronize changed documents automatically or search GitHub remotely.

## Bounds and retained data

- GitHub.com REST only; fixed `https://api.github.com` origin, manual redirects, no redirect following, retries or arbitrary download URLs.
- API version `2026-03-10`; at most four active remote sessions, eleven GET requests and ten seconds per session, within a twenty-second API source-request allowance.
- Individual non-recursive Git trees, at most eight path segments and 5,000 entries per tree. Truncated trees, symlinks and submodules are rejected.
- UTF-8 Markdown, 1–128,000 bytes, no NUL bytes. Responses are streamed with a 1 MB JSON limit. Git blob SHA-1 and artifact SHA-256 are verified against the retained bytes.
- At most 100 operator bindings, 100 paths and 100 configured audience identities per binding, and 200 immutable imports per engagement.
- Local lexical search, up to eight query terms, ten authorized results and 400-character excerpts. Authorization precedes matching, excerpts and result counts. Markdown previews sanitize embedded HTML and remote images.

Imports, revocations and provenance live in PostgreSQL and the configured artifact store. Existing backup/recovery inventory includes those stores and the full private configuration environment. Tokens remain secret archive bytes and must not be included in shareable evidence. There is no additional connector cache directory to restore. See [installation recovery](local-recovery.md) for the installation fencing and restore workflow.

## Reproducible verification

```sh
pnpm --filter @coform/api exec vitest run tests/github-source.test.ts tests/source-ingestion.test.ts
# Set TEST_DATABASE_URL to a disposable PostgreSQL database to repeat the same checks there.
pnpm --filter @coform/web exec vitest run src/Sources.test.tsx
pnpm --filter @coform/web build
pnpm exec playwright test --config playwright.onboarding.config.ts sources.spec.ts
```

Protocol tests use injected HTTP responses with valid Git blob hashes. They exercise exact import identity, concurrent/replayed imports, source-context binding, scope/audience denial, revocation of derived artifacts, final-publication races, an open event stream after remote revocation, redirect refusal, response/concurrency limits and malformed or symlinked content. Browser checks bootstrap a fresh team with signed synthetic OIDC identities, use the real API and immutable artifact storage, then import/read/search/revoke on desktop and mobile with accessibility checks. GitHub HTTP responses remain simulated; these tests do not establish live-account interoperability or independent operator acceptance.

Live-account verification requires an explicitly authorized private test repository, its numeric ID, a bounded Markdown allowlist, a read-only credential, and named source audience. Run the documented engagement and revoke/recovery workflow against that account before treating the connector as independently verified.

Primary protocol references: [GitHub API versions](https://docs.github.com/en/rest/about-the-rest-api/api-versions), [Git commits](https://docs.github.com/en/rest/git/commits#get-a-commit-object), [Git trees](https://docs.github.com/en/rest/git/trees#get-a-tree), [Git blobs](https://docs.github.com/en/rest/git/blobs#get-a-blob), and [REST best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api). The adapter uses trees/blobs because the [Contents API](https://docs.github.com/en/rest/repos/contents?apiVersion=2022-11-28) may follow symlinks.
