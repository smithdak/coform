# Reviewed specialist delegation

A human can delegate one shared parent task to 1–4 document specialists. The parent must have an agent assignee and accepted business conditions. The first supported child profiles are discovery, strategy, architecture, and delivery planning. Recursive delegation, automatic provider-authored plans, and private session contents are outside this release profile.

Open the parent task and expand **Delegate specialist work**. Propose each child's title, objective, agent, and document profile, then choose the shared money, runtime, attempt, and concurrency limits and an expiry within the next hour. The server captures the exact parent revision, accepted conditions, source versions and digests. Saving a proposal does not create child work or reserve execution capacity.

Review the stored proposal, its sources and limits; record a reason and explicitly approve it. Approval creates proposed child tasks and an immutable human mandate. Open each child and explicitly start it through the ordinary work controls. Each admission still requires a configured document provider, current source access, unchanged reviewed terms, and available engagement allowance. Approval is not a reservation of future global capacity.

The parent cap is enforced atomically alongside ordinary leaf execution reservations. It does not create a second engagement hold. Every dispatched child consumes its full admitted runtime and one attempt. The initial profile allows one dispatched attempt per child; further work requires a new reviewed mandate. A reservation released before dispatch can be retried under the original unexpired mandate. Parent money usage includes at least the full admitted amount, reported overages, and unknown monetary holds. A low reported charge does not restore the parent's already admitted allowance. Displayed runtime is admitted allowance, not measured wall time.

Each child grant is a subset of the human-approved root grant: shared environment, document preparation only, exact child work identity, bounded cost/runtime, one-level depth, and an expiry no later than the parent. Sources, revisions, original provenance, revocation and allocation accounting are checked again at admission, dispatch, heartbeat and result publication. A changed agent, objective, profile, condition or source selection requires a fresh review. Outputs retain their parent source graph even if the mutable task later changes.

**Stop all delegated execution** records an immutable stop receipt, fences active descendant runs and blocks unstarted children. Changing the parent status or assignee in Task settings also stops its current mandate. Completed outputs remain in history. Unused reservations are released; dispatched or uncertain execution retains consumed runtime and unresolved money under the existing recovery rules. The dedicated stop API remains usable with local parent-container access even when an original remote source is unavailable. If the source cannot be read, its proposal and output bodies remain unavailable.

Delegation does not accept the resulting deliverables. Each output still needs independent evidence against the selected business conditions and an explicit human acceptance decision. Private agent sessions receive no new access or publication authority from the mandate.

## API and replay boundaries

- `GET /api/work-items/:id/delegations` returns source-authorized proposal/decision/usage records. For a child, it returns its original parent mandate.
- `POST /api/work-items/:id/delegations` captures a proposal at `expectedParentRevision`.
- `POST /api/delegations/:id/decision` accepts or rejects the exact `expectedDigest` with a human reason.
- `POST /api/delegation-mandates/:id/revoke` stops the exact `expectedDigest` with a human reason.

Commands use ordinary engagement-scoped idempotency receipts and replay-time authorization. The browser retains unresolved requests in session memory with their original body and key. A lost response must be resolved before another change; logout clears private form memory. Approval never starts a worker.

## Reproducible evidence

`pnpm --filter @coform/domain exec vitest run test/delegation.test.ts test/budget.test.ts` covers aggregate reservation caps, grant subsets, measured overage, unknown holds, retry limits, source selection and expiry. `pnpm --filter @coform/api exec vitest run tests/delegation.test.ts` exercises the admission/dispatch/checkpoint path using injected protocol results, concurrent PostgreSQL transactions, source revocation, takeover, cached admission and corrupt source-cycle refusal. Set `TEST_DATABASE_URL` only to a disposable test PostgreSQL database; the test uses its own schema.

After `pnpm --filter @coform/web build`, run `pnpm test:browser:onboarding delegation.spec.ts`. This uses a fresh isolated team with signed synthetic OIDC, explicit browser review/start/stop, retained request identity after a lost response, scoped accessibility and narrow-screen checks, and removal of cached detail/form bodies after an authorization refetch fails. It does not call a live coding or document provider and is not live-account certification.
