# Interactive design review

[Documentation](README.md) · [Release backlog](release-program.json)

Design alternatives use the same immutable artifacts, independent evidence, accepted conditions, and human decisions as other deliverables. A preview interaction does not send data, start execution, or approve work.

## Create and compare alternatives

1. Create a task and select its accepted business conditions. Describe the intended audience, outcome, and review criteria.
2. In **Deliverable → Add**, choose **Interactive design prototype**. An empty draft receives a starter request flow. Set its title, rationale, and accessibility notes; expand the screen editors to change wording, fields, actions, and destinations.
3. Publish the version, then choose **Read deliverable** to exercise navigation, required-field errors, summaries, and success feedback with example information. Inputs stay in the mounted preview and clear when it closes or restarts.
4. Publish another alternative on the same task. Choose **Compare versions** to load the two exact recorded artifacts. The panes retain original authorship, fingerprints, and review history. On a narrow screen they stack vertically.
5. To review an earlier alternative, choose its version, explain the choice, and confirm the exact bytes. **Select version for review** changes the current candidate and starts a new review. It preserves the original artifact and does not accept, integrate, or release it.
6. An independent reviewer records evidence against the chosen artifact and each selected condition. A human then records acceptance or requests changes. The artifact's original author cannot become its independent verifier merely by selecting it again.
7. Create implementation work with the accepted design as an input. This pins the accepted artifact ID and digest; the unaccepted alternative cannot replace it. Use a reviewed dependency plan when execution must wait for that accepted prerequisite.

If another reviewer changes the task during comparison, selection stops until the current revision is reviewed. Competing commands use the expected revision, so one person's choice cannot silently overwrite the other's. Revoked access or changed bytes hide the affected pane and prevent selection. A failed save uses the existing command-recovery flow to resolve the original request.

## Supported prototype format

The media type is `application/vnd.coform.design-prototype+json`, with `schemaVersion: 1`. [The contract](../packages/contracts/src/design.ts) defines the exact strict JSON shape and starter example.

| Feature | Supported bound |
| --- | --- |
| Screens and content | Up to 8 screens, 24 blocks per screen, 120,000 body characters |
| Fields | Up to 40 unique fields; text, email, textarea, select, checkbox |
| Blocks | Text, callout, field, field summary, action buttons |
| Actions | Navigate, submit with current-screen validation, local notice, reset |
| Appearance | Coform's trusted responsive controls and fixed styles |

The guided editor changes metadata, screen wording, field types and labels, required fields, button labels, destinations, and feedback. Add or remove screens and blocks through **Edit prototype JSON**. Changing formats preserves the draft content. Clear an existing JSON draft explicitly before choosing a replacement starter.

Prototype content cannot supply JavaScript, HTML, styles, assets, network requests, external navigation, or provider actions. Newly published invalid prototypes are rejected before changing the task. An invalid historical artifact remains readable as its original source. The preview is a review aid; it does not certify the usability or implementation of a production application.

## Reproduce the checks

Use the repository's supported Node/pnpm setup and a disposable PostgreSQL database for integration tests. Never point these fixtures at an installed workspace.

```sh
pnpm --filter @coform/contracts test -- src/design.test.ts
pnpm --filter @coform/web test -- src/DesignPrototype.test.tsx src/ArtifactComparison.test.tsx
TEST_DATABASE_URL=<disposable-postgresql-url> pnpm --filter @coform/api test -- tests/design-prototype.test.ts tests/artifact-review.test.ts
pnpm --filter @coform/web build
pnpm test:browser:ci e2e/artifact-comparison.spec.ts
pnpm test:browser:onboarding e2e/design-prototype.spec.ts
```

The database checks cover immutable publication, malformed content, competing reviewers, stale evidence, original author attribution, accepted implementation inputs, tampering, and revoked access on command replay. Browser checks exercise desktop and mobile publication/interaction/comparison, a second authenticated reviewer changing the task, keyboard focus, reflow, and scoped axe checks for WCAG A/AA rules through 2.2. These checks do not substitute for live client or independent operator acceptance.
