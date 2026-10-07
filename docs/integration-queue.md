# Reviewed development integration queue

A human can authorize several independently verified candidates for one registered repository. Coform retains each exact decision as a delivery job and an immutable FIFO ticket. The queue accepts at most twenty pending integration decisions per scoped repository, subject to the engagement's existing runtime and concurrency allowances. Duplicate active decisions for one build are rejected.

Only the earliest eligible integration may claim execution. A running or dispatched repository operation, or an uncertain effect, blocks later integrations. Observation of an uncertain original operation can proceed through its separate reconciliation route. Queue order survives restart and unordered database reads; pre-upgrade queued decisions precede new tickets.

A human decision still expires after five minutes. Waiting does not extend its grant, change the candidate, renew the authorization, or consume a new engineering attempt. Runtime is charged on dispatch. A queued reservation occupies capacity; an unconfirmed running operation retains its hold until its fixed lifetime ends. To create room for an observer, withdraw an unused queued decision or wait for the original bounded lifetime to expire. Never discard an uncertain hold merely to make progress.

In **Engineering & builds → Development integration**, inspect a decision's ticket, source commits, expiry and outcome. A human can withdraw a queued decision with a reason. This records immutable cancellation evidence, revokes its grant and releases only unused allowance. Started or uncertain effects require observation; queue withdrawal cannot declare them harmless.

## Conflicting changes

Integration still uses Git compare-and-swap against the exact reviewed base and private candidate ref. It does not merge or rebase automatically. If the development branch advanced before dispatch, the protected local supervisor records its observed head, original base, candidate commit, source digest, changed paths on each side, overlapping paths and differing edits. Reads use the same bounded regular-file repository profile and recheck the head after inspection.

A differing-file conflict leaves the winning development head, both private candidates, the operator checkout and index intact. It does not dispatch a new Git intent. Even disjoint edits require a fresh candidate and independent verification against the changed base. A head change after dispatch remains an uncertain original operation requiring observation; it is never relabeled as a safe pre-dispatch conflict.

The recorded head is historical evidence, not a promise that it is still current. API conflict publication binds the exact repository revision, candidate receipt, base, source digest and observation fingerprint to the active supervisor attempt. Customer acceptance and staging authorization remain separate.

Routine human adoption of a confirmed Coform integration as a new engineering base, and the linked reviewed-rework action, are the next implementation slice. This queue/conflict slice preserves the current operator-pinned engineering base until that mechanism is available. Externally changed Git heads remain fail-closed.

## Verification

```sh
pnpm --filter @coform/delivery exec vitest run test/engineering-candidates.test.ts src/integration-queue.test.ts
pnpm --filter @coform/delivery-worker exec vitest run
TEST_DATABASE_URL=<disposable-postgresql-url> pnpm --filter @coform/api exec vitest run tests/engineering-delivery.test.ts tests/delivery.test.ts tests/source-ingestion.test.ts --maxWorkers=1 --testTimeout=20000
pnpm --filter @coform/web exec vitest run src/Delivery.test.tsx src/IntegrationReview.test.tsx
pnpm --filter @coform/web build
pnpm test:browser:ci e2e/integration-queue.spec.ts
```

The Git tests use actual isolated local repositories and preserve checkout/index bytes while two independently published candidates compete. API tests cover concurrent admission, FIFO claims, bounded uncertain-operation observation, immutable conflict binding, cancellation, fixed expiry and source authority. Browser tests use synthetic presentation/withdrawal responses to check desktop/mobile rendering, explicit keyboard submission, accessibility and overflow; they do not claim that a browser test ran a real Git integration. The API and Git boundaries are exercised separately.
