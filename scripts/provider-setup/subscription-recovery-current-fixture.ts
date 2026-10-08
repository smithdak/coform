import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EngineeringConfigurationSchema, EngineeringSubscriptionProviderSchema } from '../../packages/contracts/src/index.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { engineeringFixture } from '../../packages/domain/src/engineering-fixture.js';
import { providerEngineeringCapabilities } from '../../packages/runtime-engineering/src/provider.js';
import { prepareSubscriptionWorker, readPreparedSubscription } from '../subscription-setup/prepare.js';
import { syntheticSubscriptionAuth } from '../verification/subscription-fixture-auth.js';
import { digest, hash } from './plan.js';
import { finalProbeText } from './probe.js';
import { SubscriptionAccountReportSchema } from './subscription-probe.js';
import { SubscriptionProtocolSchema, subscriptionProtocolSuites } from './subscription-protocol.js';
import { SubscriptionRecoveryEngineeringPlanBodySchema, SubscriptionRecoveryEngineeringPlanSchema, type SubscriptionRecoveryEngineeringPlan } from './subscription-recovery-schema.js';
import { subscriptionRecoveryAccountIntent } from './subscription-recovery-probe.js';
import { assembleSubscriptionRecoveryEngineeringCertificate, type SubscriptionRecoveryEngineeringCurrentInput } from './subscription-recovery-publish.js';

/** Test-only retained bytes; no publisher/account was invoked. Callers must
 * supply their own exact plan and private empty directory, and retain this
 * synthetic-evidence boundary in every report that uses the helper. */
export async function writeRetainedSubscriptionEngineeringRecords(directory: string, plan: SubscriptionRecoveryEngineeringPlan, date = plan.createdAt) {
  const owners = ['packages/runtime-api', 'packages/domain', 'packages/runtime-engineering', 'packages/delivery', 'apps/engineering-worker', 'packages/runtime-subscription', 'packages/subscription-auth', 'packages/subscription-worker'];
  const reports = owners.map(owner => ({ fixture: 'synthetic-retained-record-only', owner }));
  const protocolBody = { version: 1, kind: 'injected-subscription-protocol-only', planDigest: plan.digest, sourceFingerprint: plan.sourceFingerprint, checkedAt: date, suites: [...subscriptionProtocolSuites], passedTests: 226, testReportDigest: digest(reports), accountCalls: 0 };
  const protocol = SubscriptionProtocolSchema.parse({ ...protocolBody, digest: digest(protocolBody) });
  const ids = ['resp_retained_synthetic_1', 'resp_retained_synthetic_2', 'resp_retained_synthetic_3'];
  const accountBody = { version: 1, kind: 'actual-subscription-account', planDigest: plan.digest, protocolDigest: protocol.digest, sourceFingerprint: plan.sourceFingerprint, localProbeId: `subscription-probe-${plan.operationId}`, observedAt: date,
    status: 'passed', connection: plan.provider.connection, requests: 3, providerResponseIds: ids, responseIdsDigest: digest(ids), steps: 3, inputTokens: 36, outputTokens: 24, costMinor: null, planAllowance: 'unreported', sourceDigest: hash(finalProbeText),
    observations: ['exact-memory-read-edit', 'namespaced-broker-tools-only', 'completed-stream-required', 'subscription-price-unmeasured'] };
  const account = SubscriptionAccountReportSchema.parse({ ...accountBody, digest: digest(accountBody) });
  const assembled = assembleSubscriptionRecoveryEngineeringCertificate(plan, account, protocol);
  const files: Record<string, unknown> = { 'recovery-engineering-plan.json': plan, 'recovery-engineering-certificate.json': assembled.certificate, 'recovery-engineering-attribution.json': assembled.attribution,
    'protocol.json': protocol, 'protocol-tests.json': reports, 'account-report.json': account, 'ACCOUNT-INTENT.json': subscriptionRecoveryAccountIntent(plan, protocol.digest, 'actual-subscription-account') };
  for (const [index, owner] of owners.entries()) files[`protocol-${owner.replaceAll('/', '-')}.json`] = reports[index];
  for (const [index, responseId] of ids.entries()) {
    const sequence = index + 1;
    files[`REQUEST-${sequence}.json`] = { version: 1, planDigest: plan.digest, sequence, localProbeId: account.localProbeId };
    files[`OBSERVATION-${sequence}-started.json`] = { version: 1, planDigest: plan.digest, requestIndex: sequence, responseId, status: 'started', costMinor: null };
    files[`OBSERVATION-${sequence}-completed.json`] = { version: 1, planDigest: plan.digest, requestIndex: sequence, responseId, status: 'completed', inputTokens: 12, outputTokens: 8, costMinor: null };
  }
  for (const [name, value] of Object.entries(files)) await writeFile(join(directory, name), JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  return { assembled, files, account, protocol };
}

/** Only a retained-record validation fixture. The locally constructed
 * actual-kind records were never emitted by publication or a real account and
 * cannot establish conformance evidence outside this temporary test directory. */
export async function retainedSubscriptionEngineeringFixture() {
  const base = await mkdtemp(join(tmpdir(), 'coform-retained-engineering-')), directory = join(base, 'certificate'), prepared = join(base, 'prepared'), credentials = join(base, 'credentials');
  await mkdir(directory, { mode: 0o700 });
  try {
    const f = await engineeringFixture(new Date().toISOString()), model = 'synthetic-retained-model';
    const ownerId = f.spec.work.accountableOwner.id, agentId = f.spec.work.assignee.id;
    const local = syntheticSubscriptionAuth(credentials, { ownerId, connectionId: 'synthetic-retained-owner' }), current = await local.connect();
    assert.ok(current.connection.revision > 1);
    const provider = EngineeringSubscriptionProviderSchema.parse({ provider: 'openai', authentication: 'chatgpt-plan', model, connection: current.connection, maxSteps: 4, maxResponseBytes: 100_000 });
    const oldProvider = { ...provider, connection: { ...provider.connection, revision: provider.connection.revision - 1, digest: 'a'.repeat(64) } };
    const oldRuntime = { ...f.runtime, id: 'old-account-runtime', mode: 'provider', adapterId: 'openai-chatgpt-plan-brokered-files', adapterVersion: 'openai-chatgpt-plan-brokered-files@1', capabilities: providerEngineeringCapabilities, provider: oldProvider };
    const configuration = EngineeringConfigurationSchema.parse({ repositories: [{ ...f.repository, name: 'Synthetic retained repository' }], runtimes: [oldRuntime], conformance: [{ record: f.conformance, evidence: f.conformanceEvidence }] });
    const sourceWorker = EngineeringWorkerConfigSchema.parse({ version: 1, installationId: randomUUID(), dataRoot: join(base, 'source-worker'), candidateJournalRoot: join(base, 'source-journal'), committer: { committerName: 'Synthetic operator', committerEmail: 'operator@example.invalid' },
      repositories: [{ id: f.repository.id, scope: f.spec.scope, rootPath: join(base, 'missing-pristine-repository'), ref: 'refs/heads/main', revision: 1, baseCommit: f.repository.baseCommit, effectLockPath: join(base, 'missing-pristine-lock') }], fixtures: [],
      providers: [{ runtimeId: oldRuntime.id, runtimeRevision: 1, adapterVersion: oldRuntime.adapterVersion, repositoryId: f.repository.id, provider: oldProvider }],
    });
    const selectionFile = join(base, 'selection.json');
    await writeFile(selectionFile, JSON.stringify({ version: 1, ownerId, scope: f.spec.scope, agentIds: [agentId] }), { mode: 0o600 });
    await prepareSubscriptionWorker({ auth: local.auth, directory: credentials, connectionId: current.connection.id, selectionFile, model, purposes: ['engineering'], output: prepared }, async () => [{ id: model, label: 'Synthetic model' }]);
    const preparedConfiguration = await readPreparedSubscription(prepared), date = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const planBody = SubscriptionRecoveryEngineeringPlanBodySchema.parse({ version: 1, kind: 'subscription-recovery-engineering', operationId: randomUUID(), createdAt: date, expiresAt: new Date(Date.parse(date) + 86_400_000).toISOString(),
      request: { version: 1, recovery: { directory: join(base, 'missing-retired-prelude'), acceptedPlanDigest: '1'.repeat(64) }, scope: f.spec.scope, ownerId, agentId, repositoryId: f.repository.id, previousRuntimeId: oldRuntime.id, runtimeId: 'fresh-account-runtime', environmentFiles: { api: [join(base, 'missing-source-api.env')], engineering: [join(base, 'missing-source-engineering.env')] }, preparedSubscriptionDirectory: prepared,
        conformanceAllowance: { attempts: 1, deadlineSeconds: 60, acknowledgement: 'consume-selected-chatgpt-plan-allowance' } },
      authority: { contextDigest: '2'.repeat(64), sourceSnapshotDigest: '3'.repeat(64), owner: f.memberships[0], agent: f.memberships[1] }, prepared: { configurationDigest: digest(preparedConfiguration), manifestDigest: digest(await readFile(join(prepared, 'PREPARED.json'), 'utf8')), credentialDirectory: credentials },
      provider, sourceConfiguration: configuration, sourceWorker, sourceEnvironmentDigest: '4'.repeat(64), repository: { sourceIdentityDigest: '5'.repeat(64), restoredIdentityDigest: '6'.repeat(64), configurationDigest: '7'.repeat(64), pristineInventoryDigest: '8'.repeat(64) }, sourceFingerprint: '9'.repeat(64), authorityObservation: 'actual-recovery' });
    const plan = SubscriptionRecoveryEngineeringPlanSchema.parse({ ...planBody, digest: digest(planBody) });
    const { assembled, files, account, protocol } = await writeRetainedSubscriptionEngineeringRecords(directory, plan, date);
    const input: SubscriptionRecoveryEngineeringCurrentInput = { directory, acceptedCertificateDigest: assembled.certificate.digest, expectedContextDigest: plan.authority.contextDigest, expectedSourceSnapshotDigest: plan.authority.sourceSnapshotDigest,
      expectedCertificate: assembled.certificate, expectedPreparedConfiguration: preparedConfiguration, expectedCredentialDirectory: credentials };
    return { base, directory, prepared, local, plan, account, protocol, files, f, assembled, input };
  } catch (error) { await rm(base, { recursive: true, force: true }); throw error; }
}
