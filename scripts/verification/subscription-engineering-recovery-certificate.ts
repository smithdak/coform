import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareSubscriptionWorker } from '../subscription-setup/prepare.js';
import { prepareSubscriptionRecoveryEngineering } from '../provider-setup/subscription-recovery-plan.js';
import { writeRetainedSubscriptionEngineeringRecords } from '../provider-setup/subscription-recovery-current-fixture.js';
import type { captureInstalledSubscriptionRecovery, prepareRestoredSubscriptionSelection } from './subscription-installation-recovery.js';
import type { prepareSubscriptionEngineeringRecoverySource } from './subscription-engineering-recovery-source.js';

/** Test-only conformance record construction after real stopped-source authority
 * validation. This never calls the account probe or publication command and
 * cannot establish live account capability, independent review or acceptance. */
export async function prepareSyntheticRecoveryEngineeringCertificate(input: {
  captured: Awaited<ReturnType<typeof captureInstalledSubscriptionRecovery>>;
  fresh: Awaited<ReturnType<typeof prepareRestoredSubscriptionSelection>>;
  source: Awaited<ReturnType<typeof prepareSubscriptionEngineeringRecoverySource>>;
}) {
  const { captured, fresh, source } = input, installation = captured.input;
  installation.progress('prepare-exact-restored-engineering-account-selection');
  const selectionFile = join(installation.base, 'restored-engineering-selection.json'), preparedDirectory = join(installation.base, 'restored-engineering-prepared');
  await writeFile(selectionFile, JSON.stringify({ version: 1, ownerId: installation.team.owner.id, scope: installation.team.scope, agentIds: [installation.team.agent.id] }), { mode: 0o600, flag: 'wx' });
  await prepareSubscriptionWorker({ auth: fresh.synthetic.auth, directory: captured.request.targetCredentialDirectory, connectionId: fresh.ready.connection.id,
    selectionFile, model: source.model, purposes: ['engineering'], output: preparedDirectory }, async () => [{ id: source.model, label: 'Synthetic recovery model' }]);
  const draft = join(installation.base, 'recovery-engineering-plan-review'), directory = join(installation.base, 'recovery-engineering-synthetic-certificate');
  const plan = await prepareSubscriptionRecoveryEngineering({ directory: draft, password: captured.password, limits: captured.limits(), inspectProcesses: captured.inspectProcesses,
    request: { version: 1, recovery: { directory: captured.request.directory, acceptedPlanDigest: captured.prepared.planDigest }, scope: installation.team.scope,
      ownerId: installation.team.owner.id, agentId: installation.team.agent.id, repositoryId: source.repositoryId, previousRuntimeId: source.runtimeId, runtimeId: `recovery-fresh-runtime-${randomUUID()}`,
      environmentFiles: { api: [join(installation.source.selection.directory, 'api.env')], engineering: [join(installation.source.selection.directory, 'engineering.env')] },
      preparedSubscriptionDirectory: preparedDirectory, conformanceAllowance: { attempts: 1, deadlineSeconds: 60, acknowledgement: 'consume-selected-chatgpt-plan-allowance' } } });
  assert.equal(plan.authorityObservation, 'actual-recovery'); assert.equal(plan.authority.contextDigest, fresh.context.contextDigest);
  assert.deepEqual(plan.provider.connection, fresh.ready.connection); assert.equal(plan.sourceWorker.repositories[0]!.baseCommit, source.baseCommit);
  // The production plan is checked as-is. Only test-owned account/protocol
  // records below are shaped; neither probe nor publication executes.
  await mkdir(directory, { mode: 0o700 });
  const retained = await writeRetainedSubscriptionEngineeringRecords(directory, plan);
  return { directory, plan, preparedDirectory, certificate: retained.assembled.certificate,
    evidence: { kind: 'test-only-shaped-conformance-not-publication', actualStoppedSourcePlan: true, foreignProcessInspectionInjected: true, planDigest: plan.digest,
      certificateDigest: retained.assembled.certificate.digest, contextDigest: plan.authority.contextDigest, sourceSnapshotDigest: plan.authority.sourceSnapshotDigest,
      previousRuntimeId: source.runtimeId, runtimeId: plan.request.runtimeId, realAccountCalls: 0, accountProbeExecuted: false, publicationExecuted: false, ordinaryConsentGranted: false } };
}
