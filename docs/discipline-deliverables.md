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

Each profile has four ordered sections. Classify each claim as a source-backed observation, assumption, proposal, or missing evidence. An observation needs a citation with the exact supplied source ID, revision and digest. Missing sources cannot be cited, and a label does not prove that a claim follows from its source: the independent human reviewer must check that relationship.

Human authors use the structured editor in the task's **Deliverable** section. Incomplete writing remains editable, including an invalid structured draft; publishing requires the selected profile and complete sections. New publications are immutable candidates. The renderer treats all claim text as text and executes no authored HTML, scripts or external actions. The exact JSON can be inspected and downloaded.

Agent preparation uses the existing configured OpenAI runtime and provider reservation. It makes at most one SDK generation step, with no external tools, no automatic provider retry and at most 4,096 output tokens, within the existing fixed execution deadline. Source bodies and the objective are untrusted input. Structured output is validated again by the runner and API. Truncated, substituted-profile or unsupported-citation results cannot be published. Unknown monetary cost remains an unknown hold; reported tokens do not invent a billed amount.

A retained complete result can be published after a restart without calling the provider again. An uncertain or invalid retained result remains blocked and needs explicit reconciliation or a new authorized attempt. Classified output is reviewed in the task; it is not converted into an editable generic shared document that could discard its profile.

## Review and carry work forward

A human independent of the author, contributors and assignee must review the exact candidate against the selected accepted business condition. For a discipline task, that evidence also records all four profile criteria, a result for each and substantive review notes. Passing evidence requires every criterion to pass. Unsupported claims, unresolved material assumptions, or missing evidence should receive failed or inconclusive findings where appropriate.

Evidence is not customer acceptance. An authorized human must still make the existing explicit decision. Accepted discipline deliverables can become inputs and reviewed prerequisites for subsequent work; the retained prerequisite proof includes their profile and independently reviewed evidence. Replacing a candidate, reselection of conditions and stale work revisions retain the existing review safeguards.

New human publications retain every authorized publication source version, including the original business condition sources and explicit inputs, even when their prose has no explicit citations. Every artifact, evidence and decision read still checks current authority to those retained sources. Changing a task's later condition selection cannot restore access to an earlier private source or a derived artifact. Runtime output retains its captured context. Existing historical human artifacts without this new provenance field remain subject to their pre-existing source graph; no source lineage is invented retroactively.

## Reproducible evidence and limits

```sh
pnpm --filter @coform/contracts exec vitest run src/disciplines.test.ts
pnpm --filter @coform/runtime-api test
pnpm --filter @coform/runner test
TEST_DATABASE_URL=<disposable-postgresql-url> pnpm --filter @coform/api exec vitest run tests/disciplines.test.ts tests/requirements.test.ts tests/dependency-plans.test.ts --maxWorkers=1 --testTimeout=20000
pnpm --filter @coform/web exec vitest run src/Discipline.test.tsx src/ArtifactPreview.test.tsx
pnpm --filter @coform/web build
pnpm exec playwright test --config playwright.onboarding.config.ts e2e/disciplines.spec.ts
```

Runtime tests use the real AI SDK with an injected synthetic model and make no paid provider request. PostgreSQL tests exercise all four profiles, independent review, exact context, source revocation after condition reselection and reviewed prerequisite propagation. Desktop/mobile browser journeys use a fresh workspace and two signed test identities to create a task, author and read a classified draft, and record independent rubric evidence. Scoped axe checks cover creation, authoring, reading and review; screenshots are inspected separately. These tests do not establish live provider quality, professional correctness, production usability or stakeholder acceptance. Those remain release verification work.
