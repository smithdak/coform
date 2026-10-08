import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SubscriptionExecutionBindingSchema, engineeringSpecPayload } from '../../packages/contracts/src/index.js';
import { assertEngineeringEligibility, engineeringDigest } from '../../packages/domain/src/engineering.js';
import { digest } from './plan.js';
import { SubscriptionAccountReportSchema } from './subscription-probe.js';
import { readSubscriptionProtocolForPlan } from './subscription-protocol.js';
import { readSubscriptionRecoveryEngineeringPlan } from './subscription-recovery-plan.js';
import { assembleSubscriptionRecoveryEngineeringCertificate, assertSubscriptionRecoveryEngineeringCurrent } from './subscription-recovery-publish.js';
import { retainedSubscriptionEngineeringFixture } from './subscription-recovery-current-fixture.js';

const options = () => ({ limits: { maxEntities: 100_000, maxBytes: 8_000_000, deadline: Date.now() + 20_000 } });

test('phase-aware engineering validation pins retained synthetic shapes without reusing pristine or account execution authority', { timeout: 30_000 }, async t => {
  const f = await retainedSubscriptionEngineeringFixture(), originalFetch = globalThis.fetch; let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error('No network access belongs in retained certificate checks'); };
  try {
    await t.test('expired operational proof and absent old roots remain readable, while ordinary conformance admission stays expired', async () => {
      await assert.rejects(readSubscriptionRecoveryEngineeringPlan(f.directory), /expired or source changed/);
      await assert.rejects(readSubscriptionProtocolForPlan(f.directory, f.plan), /Current source-bound/);
      const actual = await assertSubscriptionRecoveryEngineeringCurrent(f.input, options());
      assert.equal(actual.certificate.digest, f.assembled.certificate.digest); assert.equal(actual.configuration.runtimes[0]!.enabled, false);
      assert.deepEqual(actual.preparedConfiguration, f.input.expectedPreparedConfiguration);
      assert.equal(new Set(actual.evidenceFiles).size, 29); assert.ok(actual.evidenceFiles.every(path => path.startsWith(f.directory + '/') || path.startsWith(f.prepared + '/')));
      for (const path of actual.evidenceFiles) assert.ok((await readFile(path)).length > 0);
      f.f.runtime = actual.certificate.runtime; f.f.conformance = actual.certificate.conformance.record; f.f.conformanceEvidence = actual.certificate.conformance.evidence;
      f.f.spec.runtimeId = f.f.runtime.id; f.f.spec.requiredCapabilities = f.f.runtime.capabilities; f.f.spec.digest = await engineeringDigest(engineeringSpecPayload(f.f.spec));
      f.f.reservation.subscription = SubscriptionExecutionBindingSchema.parse({ version: 1, provider: 'openai', authentication: 'chatgpt-plan', connection: f.plan.provider.connection, consentId: 'synthetic-consent', consentRevision: 1, consentDigest: 'a'.repeat(64), scope: f.f.spec.scope, agentId: f.f.spec.work.assignee.id, purpose: 'engineering', model: f.plan.provider.model,
        limits: { runtimeSeconds: 60, attempts: 1, concurrency: 1 }, expiresAt: new Date(Date.now() + 60_000).toISOString() });
      await assert.rejects(assertEngineeringEligibility(f.f), /Required runtime conformance/);
    });
    await t.test('activation context, accepted certificate and entire prepared declaration must match', async () => {
      for (const input of [
        { ...f.input, acceptedCertificateDigest: 'f'.repeat(64) }, { ...f.input, expectedContextDigest: 'f'.repeat(64) }, { ...f.input, expectedSourceSnapshotDigest: 'f'.repeat(64) },
        { ...f.input, expectedCredentialDirectory: join(f.base, 'other-credentials') }, { ...f.input, expectedPreparedConfiguration: { ...f.input.expectedPreparedConfiguration, connections: [] } },
      ]) await assert.rejects(assertSubscriptionRecoveryEngineeringCurrent(input, options()));
    });
    await t.test('changed historical plan, attribution, intent, request or response bytes refuse', async () => {
      for (const name of ['recovery-engineering-plan.json', 'recovery-engineering-certificate.json', 'recovery-engineering-attribution.json', 'ACCOUNT-INTENT.json', 'REQUEST-2.json', 'OBSERVATION-2-started.json', 'OBSERVATION-3-completed.json', 'account-report.json']) {
        const path = join(f.directory, name), original = await readFile(path);
        try { await writeFile(path, JSON.stringify({ ...f.files[name] as Record<string, unknown>, changed: true })); await assert.rejects(assertSubscriptionRecoveryEngineeringCurrent(f.input, options()), name); }
        finally { await writeFile(path, original); }
      }
    });
    await t.test('changed aggregate and individual protocol reports cannot be captured as accepted evidence', async () => {
      for (const name of ['protocol.json', 'protocol-tests.json', 'protocol-packages-runtime-subscription.json']) {
        const path = join(f.directory, name), original = await readFile(path);
        try { await writeFile(path, '{}'); await assert.rejects(assertSubscriptionRecoveryEngineeringCurrent(f.input, options())); }
        finally { await writeFile(path, original); }
      }
    });
    await t.test('injected evidence remains refused even with a newly supplied matching synthetic certificate', async () => {
      const { digest: _old, ...body } = f.account, next = { ...body, kind: 'injected-subscription-protocol-only' };
      const account = SubscriptionAccountReportSchema.parse({ ...next, digest: digest(next) }), assembled = assembleSubscriptionRecoveryEngineeringCertificate(f.plan, account, f.protocol);
      const changed = { 'account-report.json': account, 'recovery-engineering-certificate.json': assembled.certificate, 'recovery-engineering-attribution.json': assembled.attribution };
      try { for (const [name, value] of Object.entries(changed)) await writeFile(join(f.directory, name), JSON.stringify(value));
        await assert.rejects(assertSubscriptionRecoveryEngineeringCurrent({ ...f.input, expectedCertificate: assembled.certificate, acceptedCertificateDigest: assembled.certificate.digest }, options()), /actual recovered-account/);
      } finally { for (const name of Object.keys(changed)) await writeFile(join(f.directory, name), JSON.stringify(f.files[name])); }
    });
    await t.test('prepared files and their original manifest stay exact', async () => {
      for (const name of ['engineering.env', 'configuration.json', 'PREPARED.json']) {
        const path = join(f.prepared, name), original = await readFile(path);
        try { await writeFile(path, '{}'); await assert.rejects(assertSubscriptionRecoveryEngineeringCurrent(f.input, options())); }
        finally { await writeFile(path, original); }
      }
    });
    await t.test('deadline or cancellation cannot turn an incomplete authority read into success', async () => {
      await assert.rejects(assertSubscriptionRecoveryEngineeringCurrent(f.input, { limits: { ...options().limits, deadline: Date.now() - 1 } }), /deadline/);
      await assert.rejects(assertSubscriptionRecoveryEngineeringCurrent(f.input, { limits: { ...options().limits, signal: AbortSignal.abort() } }));
    });
    await t.test('disconnect and later fresh sign-in both refuse the old accepted account reference without token refresh', async () => {
      const before = f.local.counts();
      await f.local.auth.disconnect({ ownerId: f.plan.provider.connection.ownerId, connectionId: f.plan.provider.connection.id });
      await assert.rejects(assertSubscriptionRecoveryEngineeringCurrent(f.input, options()), /no longer ready/);
      await f.local.connect(); await assert.rejects(assertSubscriptionRecoveryEngineeringCurrent(f.input, options()), /no longer ready/);
      assert.equal(f.local.counts().syntheticRefreshes, before.syntheticRefreshes); assert.equal(networkCalls, 0);
    });
  } finally { globalThis.fetch = originalFetch; await rm(f.base, { recursive: true, force: true }); }
});
