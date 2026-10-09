# Discipline deliverables and independent review

Document tasks can select a versioned deliverable profile at creation. The profile stays fixed for that task and is included in the captured execution context and prerequisite acceptance proof. General documents remain supported. Engineering tasks use the separate repository execution profile.

| Profile | Required content | Independent review |
| --- | --- | --- |
| `discovery@1` | Stakeholder outcomes, current process, requirements and acceptance examples, constraints and open questions | Source traceability, stakeholder coverage, concrete acceptance examples, practical uncertainty follow-up |
| `strategy@1` | Audience and baseline, options and priorities, hypotheses and experiments, measurement and risks | Supported baseline claims, credible alternatives, falsifiable experiments, actionable measures and risks |
| `architecture@1` | System context and boundaries, alternatives and proposed decision, interfaces and data, migration and recovery | Supported constraints, justified alternatives, explicit contracts and permissions, practical verification and recovery |
| `delivery-plan@1` | Outcomes and scope, sequence and dependencies, capacity and forecast, risks and decisions | Supported capacity and scope, feasible dependencies, honest forecasts, ownership and risk responses |

These are bounded document preparation capabilities. They do not perform external research, modify accepted conditions, assign people, change dependency plans, implement software, or authorize delivery. A delivery plan's proposed assignments and dates require separate human decisions.

## Prepare a draft

In **Tasks → Add task**, choose **Document preparation** and a **Deliverable profile**. Select accepted business conditions and authorized input versions. An agent assignment alone does not start work; normal readiness, execution allowance and dispatch rules apply.

Each profile has four ordered sections. Classify each claim as a source-backed observation, assumption, proposal, or missing evidence. An observation needs a citation with the exact supplied source ID, revision and digest. Missing sources cannot be cited, and a label does not prove that a claim follows from its source: a reviewer permitted by the task’s [selected review policy](review-policy.md) must check that relationship. New tasks allow an independent agent or person by default. Agent review requires its own explicit assignment and budgeted start.

Human authors use the structured editor in the task's **Deliverable** section. Incomplete writing remains editable, including an invalid structured draft; publishing requires the selected profile and complete sections. New publications are immutable candidates. The renderer treats all claim text as text and executes no authored HTML, scripts or external actions. The exact JSON can be inspected and downloaded.

Agent preparation uses the existing configured OpenAI runtime and provider reservation. It makes at most one SDK generation step, with no external tools, no automatic provider retry and at most 4,096 output tokens, within the existing fixed execution deadline. Source bodies and the objective are untrusted input. Structured output is validated again by the runner and API. Truncated, substituted-profile or unsupported-citation results cannot be published. Unknown monetary cost remains an unknown hold; reported tokens do not invent a billed amount.

A retained complete result can be published after a restart without calling the provider again. An uncertain or invalid retained result remains blocked and needs explicit reconciliation or a new authorized attempt. Classified output is reviewed in the task; it is not converted into an editable generic shared document that could discard its profile.

## Review and carry work forward

A human independent of the author, contributors and assignee must review the exact candidate against the selected accepted business condition. For a discipline task, that evidence also records all four profile criteria, a result for each and substantive review notes. Passing evidence requires every criterion to pass. Unsupported claims, unresolved material assumptions, or missing evidence should receive failed or inconclusive findings where appropriate.

Evidence is not customer acceptance. An authorized human must still make the existing explicit decision. Accepted discipline deliverables can become inputs and reviewed prerequisites for subsequent work; the retained prerequisite proof includes their profile and independently reviewed evidence. Replacing a candidate, reselection of conditions and stale work revisions retain the existing review safeguards.

New human publications retain every authorized publication source version, including the original business condition sources and explicit inputs, even when their prose has no explicit citations. Every artifact, evidence and decision read still checks current authority to those retained sources. Changing a task's later condition selection cannot restore access to an earlier private source or a derived artifact. Runtime output retains its captured context. Existing historical human artifacts without this new provenance field remain subject to their pre-existing source graph; no source lineage is invented retroactively.

In **Read deliverable** or either version-comparison pane, expand a claim's source
citations and choose **Open cited source**. The reader checks current access to
both the deliverable and source, then displays the exact cited revision and
verified bytes. A later message edit or document draft does not replace those
bytes. The heading uses the currently authorized document, task, channel or
repository label; it does not claim to preserve a historical title. Expand
**Exact citation & original source** to inspect the full identity and bytes,
then use **Back to deliverable** to return to the claim. Reading a source never
accepts the claim or publishes new content.

Retained publication/context provenance must support the citation. Missing,
changed or corrupted records fail closed; the reader does not infer a source
from a matching title or substitute a current message. Workspace events,
periodic checks and **Check source access again** revalidate authority. Cached
source text and labels are hidden while a new check is pending or access is
denied. Repository outages remain visible failures; they do not grant access to
retained private bytes.

## Reproducible evidence and limits

```sh
pnpm --filter @coform/contracts exec vitest run src/disciplines.test.ts
pnpm --filter @coform/runtime-api test
pnpm --filter @coform/runner test
TEST_DATABASE_URL=<disposable-postgresql-url> pnpm --filter @coform/api exec vitest run tests/disciplines.test.ts tests/requirements.test.ts tests/dependency-plans.test.ts --maxWorkers=1 --testTimeout=20000
TEST_DATABASE_URL=<disposable-postgresql-url> pnpm --filter @coform/api exec vitest run tests/discipline-citations.test.ts
pnpm --filter @coform/web exec vitest run src/Discipline.test.tsx src/DisciplineCitationReader.test.tsx src/ArtifactPreview.test.tsx src/ArtifactComparison.test.tsx src/workspace-updates.test.ts
pnpm --filter @coform/web build
pnpm exec playwright test --config playwright.onboarding.config.ts e2e/disciplines.spec.ts
pnpm exec playwright test --config playwright.onboarding.config.ts e2e/discipline-citations.spec.ts
```

Runtime tests use the real AI SDK with an injected synthetic model and make no paid provider request. PostgreSQL tests exercise all four profiles, independent review, exact context, source revocation after condition reselection and reviewed prerequisite propagation. Desktop/mobile browser journeys use a fresh workspace and two signed test identities to create a task, author and read a classified draft, and record independent rubric evidence. Scoped axe checks cover creation, authoring, reading and review; screenshots are inspected separately. These tests do not establish live provider quality, professional correctness, production usability or stakeholder acceptance. Those remain release verification work.

The additional citation checks passed on 2026-10-08 UTC: six authority tests on
PGlite and PostgreSQL, all seven existing discipline API regressions on
PostgreSQL, and 43 reader/workspace-update tests. They cover changed document
drafts and message edits, immutable source corruption, audience/channel
revocation, exact parent/source identity, an expired final session, hidden stale
cached content, and independent event-driven rechecks.
The [citation verification record](../artifacts/discipline-citation-verification.json)
records those counts, replay commands and the desktop/mobile citation rehearsal,
which
passed 2/2 with no skips in 7.8 seconds using actual disposable PostgreSQL,
signed synthetic OIDC and injected GitHub HTTP transport. Keyboard navigation,
scoped axe, control bounds and actual source revocation passed; both screenshots
were inspected. The verification record SHA-256 is
`71f829d51143857bf3a576938d61389b634d24c9ff1928ece0909d96d2f40c0a`.
Its selected source hashes were captured after the passing runs; no before-run
hash pair was recorded, so it does not claim a measured unchanged source closure.
The final browser report and screenshots have separate retained hashes.
No live account, paid provider, Docker operation or human acceptance was used by
this citation rehearsal.
