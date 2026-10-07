# Application promotion and reopening rehearsal

The disposable original-Compose rehearsal passed on 7 October 2026 in 366.265
seconds (one test, zero skips). The [retained report](../artifacts/upgrade-promotion-verification.json)
records 303 measured source hashes, unchanged throughout the run, the exact image
receipts, output and limitations. Its SHA-256 is
`088bf0e5a84aede3f204492ffaf0f63ad27b925f4b823e6288a73865275cabd0`.

The original image came from `4e04280c1ae845ca0eeec3fffcb2cc095b1a843e` and the
candidate from `0ce20caa637ac839ebe95884ef1470cc05133612`. Both are independently
verified release packages. Tooling included the three working-tree files listed
in the report; its baseline revision is not a claim that those files were already
committed. Unselected successor-launch/inventory branches were explicitly
excluded from this source boundary.

The fixture follows the [manual upgrade procedure](application-upgrade.md):

1. Review the exact old/new image pair, take the stopped checkpoint, verify a
   maintenance candidate, and approve digest-bound Compose overrides.
2. Replace only the API in maintenance. Check closed authentication, business and
   streaming routes, unchanged stopped workers, full environment and execution
   policy, and exact physical mounts and service authority.
3. Record a separate synthetic reopening decision bound to that actual container.
   Replace the API again, verify ordinary health, anonymous denial and current
   service access. Compare complete SQL state, native schema and retained files
   after both API replacements; only expected entity metadata timestamps may
   change.
4. Start all four core services on the candidate image and verify readiness and
   unchanged service authority. Reject the stale inventory and active-writer
   backup preflight, then generate and refresh the current inventory while
   stopped. Capture, verify and stage a new PostgreSQL archive.

Cleanup must prove the recorded candidate IDs and all disposable project
containers absent before deleting fixture files. A cleanup failure retains the
private evidence and fails the test. A later [focused Docker cleanup check](../artifacts/fixture-cleanup-verification.json)
passed in 5.945 seconds, refusing renamed recorded IDs and reused names before
removing only an exact owned ID. It strengthens candidate cleanup after the
recorded full rehearsal; the two results have distinct source boundaries.

## Reproduce

Use Linux with UID/GID 1000, local Docker, two verified release packages and the
cached pinned Node, PostgreSQL and Temporal images. From the repository root:

```sh
COFORM_UPGRADE_PROMOTION_TEST=1 \
COFORM_UPGRADE_CURRENT_PACKAGE=/private/verified-original \
COFORM_UPGRADE_CANDIDATE_PACKAGE=/private/verified-candidate \
  node --import tsx --test scripts/release/upgrade.test.ts
```

The test creates its own Compose project and storage. It also retains the base
test's interrupted candidate/unchanged-state restore checks. Missing package
variables or a different numeric user cause a skip, which is not release evidence.

This is a schema-4 pair with identical migrations, injected foreign-process
inspection and a synthetic reopening decision. Opaque historical hold/revocation
records prove preservation, not domain accounting conformance. The fixture has
no optional engineering/delivery workers, paid provider, real identity tenant,
trusted TLS deployment or independent operator. The new archive is verified and
staged, not activated a second time. Installed upgrade acceptance remains open.
