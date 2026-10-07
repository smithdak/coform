# Reviewed development integration queue

A human can authorize several independently verified candidates for one registered repository. Coform retains each exact decision as a delivery job and an immutable FIFO ticket. The queue accepts at most twenty pending integration decisions per scoped repository, subject to the engagement's existing runtime and concurrency allowances. Duplicate active decisions for one build are rejected.

Only the earliest eligible integration may claim execution. A running or dispatched repository operation, or an uncertain effect, blocks later integrations. Observation of an uncertain original operation can proceed through its separate reconciliation route. Queue order survives restart and unordered database reads; pre-upgrade queued decisions precede new tickets.

A human decision still expires after five minutes. Waiting does not extend its grant, change the candidate, renew the authorization, or consume a new engineering attempt. Runtime is charged on dispatch. A queued reservation occupies capacity; an unconfirmed running operation retains its hold until its fixed lifetime ends. To create room for an observer, withdraw an unused queued decision or wait for the original bounded lifetime to expire. Never discard an uncertain hold merely to make progress.

In **Engineering & builds → Development integration**, inspect a decision's ticket, source commits, expiry and outcome. A human can withdraw a queued decision with a reason. This records immutable cancellation evidence, revokes its grant and releases only unused allowance. Started or uncertain effects require observation; queue withdrawal cannot declare them harmless.

## Conflicting changes

Integration still uses Git compare-and-swap against the exact reviewed base and private candidate ref. It does not merge or rebase automatically. If the development branch advanced before dispatch, the protected local supervisor records its observed head, original base, candidate commit, source digest, changed paths on each side, overlapping paths and differing edits. Reads use the same bounded regular-file repository profile and recheck the head after inspection.

A differing-file conflict leaves the winning development head, both private candidates, the operator checkout and index intact. It does not dispatch a new Git intent. Even disjoint edits require a fresh candidate and independent verification against the changed base. A head change after dispatch remains an uncertain original operation requiring observation; it is never relabeled as a safe pre-dispatch conflict.

The recorded head is historical evidence, not a promise that it is still current. API conflict publication binds the exact repository revision, candidate receipt, base, source digest and observation fingerprint to the active supervisor attempt. Customer acceptance and staging authorization remain separate.

## Review the next base and request rework

Open a confirmed development integration and choose **Review as next engineering base**. Inspect the full candidate commit and record a reason. **Adopt confirmed integration** records a separate human decision and advances a compare-and-swap pointer only if the integration starts from the current reviewed base. It does not start execution or accept the business outcome. Concurrent or stale reviews cannot replace that pointer.

The repository's operator identity, revision, branch, physical location, credentials and path permissions stay pinned. Adoption contains the complete integration receipt fingerprint, original operator base, previous adoption reference, human actor and review reason. New engineering specifications, attempts, broker requests, checkpoints and candidate receipts retain the exact adoption reference. Existing jobs retain their original base, grants and expiry; they are never rebased or restarted.

The engineering supervisor checks the complete adoption chain against its protected, confirmed local Git integration journals and physical repository binding. It reads the actual branch head before invoking a provider. An external branch change, missing journal, changed receipt, transplanted scope or altered repository revision blocks execution. A base adoption is a review of confirmed historical integration, not a claim that the branch cannot have changed since. The initial bounded profile permits 256 adoptions per operator repository revision; after that, resolve all pending effects and have the operator register a reviewed new revision. No configuration change is required after each ordinary integration.

For the conflicting candidate, choose **Review conflict rework** after adopting the current confirmed base. Describe the revised objective and your reason. **Record conflict rework** creates an immutable link from the conflict fingerprint and old build to a new work revision and the reviewed base. It preserves both old candidates and leaves customer acceptance pending. **Prepare a fresh engineering candidate** opens a new explicit engineering request; a new build, independent checks and human integration decision are required afterward. Uncertain operations must be observed before rework can be requested.

Source and audience access are checked for the reviewing human and, before execution, the task owner and assigned agent across the retained base lineage. Revoking access prevents a cached command receipt from restoring it. Externally changed Git heads remain fail-closed; this profile does not automatically merge, fetch or adopt external changes.

## Verification

```sh
pnpm --filter @coform/delivery exec vitest run test/engineering-candidates.test.ts src/integration-queue.test.ts
pnpm --filter @coform/delivery exec vitest run src/engineering-base.test.ts
pnpm --filter @coform/engineering-worker exec vitest run
pnpm --filter @coform/delivery-worker exec vitest run
TEST_DATABASE_URL=<disposable-postgresql-url> pnpm --filter @coform/api exec vitest run tests/engineering-delivery.test.ts tests/delivery.test.ts tests/source-ingestion.test.ts --maxWorkers=1 --testTimeout=20000
pnpm --filter @coform/web exec vitest run src/Delivery.test.tsx src/IntegrationReview.test.tsx
pnpm --filter @coform/web build
pnpm test:browser:ci e2e/integration-queue.spec.ts
```

The Git tests use actual isolated local repositories and preserve checkout/index bytes while two independently published candidates compete. An injected-provider supervisor regression exercises a confirmed real local integration, reviewed adoption and fresh private candidate from that adopted base, preserving the first candidate and development head. Its build and account records are explicitly synthetic protocol fixtures; it does not certify a live provider account or execute the independent build itself.

API tests cover concurrent admission, FIFO claims, bounded uncertain-operation observation, immutable conflict binding, cancellation, fixed expiry, base-pointer compare-and-swap, retained historical jobs, fresh rework and source authority. Browser tests use synthetic presentation, withdrawal and rework responses to check desktop/mobile rendering, explicit keyboard submission, accessibility and overflow; they do not claim that a browser test ran a real Git integration. The API and Git boundaries are exercised separately.
