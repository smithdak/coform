import { join } from 'node:path';
import { ArtifactVersionSchema, RuntimeConformanceEvidenceSchema, RuntimeConformanceSchema, RuntimeRegistrationSchema, SubscriptionConnectionObservationSchema, runtimeConformanceCheckIds } from '../../packages/contracts/src/index.js';
import { privateDirectory, readPrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { SubscriptionWorkerConfigurationSchema, type SubscriptionWorkerConfiguration } from '../../packages/subscription-worker/src/index.js';
import { readOperatorFile, readPreparedSubscription } from '../subscription-setup/prepare.js';
import { parseInventoryEnvironment } from '../recovery/inventory-common.js';
import type { ActivationLimits } from '../recovery/activation-state.js';
import { digest, hash } from './plan.js';
import { finalProbeText } from './probe.js';
import { SubscriptionAccountReportSchema } from './subscription-probe.js';
import { readRetainedSubscriptionProtocol, readSubscriptionProtocolForPlan, type SubscriptionProtocolSchema } from './subscription-protocol.js';
import { readSubscriptionRecoveryEngineeringPlan, recheckSubscriptionRecoveryEngineeringPlan, type RecoveryEngineeringOptions } from './subscription-recovery-plan.js';
import { subscriptionRecoveryAccountIntent } from './subscription-recovery-probe.js';
import { applySubscriptionRecoveryEngineeringCertificate, SubscriptionRecoveryEngineeringCertificateBodySchema, SubscriptionRecoveryEngineeringCertificateSchema, SubscriptionRecoveryEngineeringPlanSchema, type SubscriptionRecoveryEngineeringCertificate, type SubscriptionRecoveryEngineeringPlan } from './subscription-recovery-schema.js';
import type { z } from 'zod';

/** Formatting only, for explicit synthetic schema/domain tests too. It cannot
 * publish a certificate or authorize ordinary work without the gates below. */
export function assembleSubscriptionRecoveryEngineeringCertificate(plan: SubscriptionRecoveryEngineeringPlan, account: z.infer<typeof SubscriptionAccountReportSchema>, protocol: { digest: string }) {
  const previous = plan.sourceConfiguration.runtimes.find(value => value.id === plan.request.previousRuntimeId)!;
  const conformanceId = `conformance-${plan.operationId}`;
  const runtime = RuntimeRegistrationSchema.parse({ ...previous, id: plan.request.runtimeId, revision: 1, enabled: true, conformanceId, provider: plan.provider });
  const checks = runtimeConformanceCheckIds.map(id => ({ id, result: 'passed' as const }));
  const attribution = { version: 1, accountDigest: account.digest, protocolDigest: protocol.digest, contextDigest: plan.authority.contextDigest,
    previousRuntimeId: previous.id, freshRuntimeId: runtime.id, localProbeId: account.localProbeId, providerResponseIds: account.providerResponseIds,
    account: 'Fresh exact connection catalog and completed memory-only namespaced read/edit; observed tokens, monetary price and plan allowance unreported',
    protocol: 'Source-bound protected broker, permission, cancellation, unknown usage, durable recovery and supervisor checks; synthetic transport where stated',
    limitations: ['No live cancellation or continuation rehearsal', 'No client source submitted to the conformance probe', 'No source base adoption, business acceptance or ordinary consent', 'Old runtime evidence and execution records remain unchanged; old runtime is disabled for new admission'] };
  const body = JSON.stringify(RuntimeConformanceEvidenceSchema.parse({ runtimeId: runtime.id, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', profileVersion: runtime.profileVersion,
    provider: plan.provider, executionSource: 'actual-provider-session', sessionRef: `subscription-responses-${account.responseIdsDigest}`, checks }));
  const evidence = ArtifactVersionSchema.parse({ id: `${conformanceId}-evidence`, scope: plan.request.scope, revision: 1, sourceRevision: 1, digest: hash(body), body,
    mediaType: 'application/vnd.coform.runtime-conformance+json', createdBy: { id: plan.request.ownerId, kind: 'human' }, createdAt: account.observedAt, audience: [plan.request.ownerId, plan.request.agentId], durable: true });
  const record = RuntimeConformanceSchema.parse({ id: conformanceId, scope: plan.request.scope, runtimeId: runtime.id, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', profileVersion: runtime.profileVersion,
    provider: plan.provider, testedCapabilities: runtime.capabilities, checks, evidenceArtifactIds: [evidence.id], observedAt: account.observedAt, expiresAt: new Date(Date.parse(account.observedAt) + 7 * 86_400_000).toISOString(), recordedBy: evidence.createdBy });
  const certificateBody = SubscriptionRecoveryEngineeringCertificateBodySchema.parse({ version: 1, kind: 'subscription-recovery-engineering-certificate', operationId: plan.operationId, planDigest: plan.digest,
    contextDigest: plan.authority.contextDigest, sourceSnapshotDigest: plan.authority.sourceSnapshotDigest, sourceFingerprint: plan.sourceFingerprint,
    sourceConfigurationDigest: digest(plan.sourceConfiguration), sourceWorkerDigest: digest(plan.sourceWorker), repositoryId: plan.request.repositoryId, previousRuntimeId: previous.id,
    prepared: plan.prepared, repository: plan.repository, accountDigest: account.digest, protocolDigest: protocol.digest, attributionDigest: digest(attribution), provider: plan.provider,
    runtime, conformance: { record, evidence: [evidence] }, allowance: 'unreported', costMinor: null, ordinaryConsent: 'fresh-owner-consent-required' });
  const certificate = SubscriptionRecoveryEngineeringCertificateSchema.parse({ ...certificateBody, digest: digest(certificateBody) });
  const configured = applySubscriptionRecoveryEngineeringCertificate({ certificate, configuration: plan.sourceConfiguration, worker: plan.sourceWorker });
  return { certificate, attribution, ...configured };
}
async function reviewedEvidence(directory: string, plan: SubscriptionRecoveryEngineeringPlan, retainedProtocol?: z.infer<typeof SubscriptionProtocolSchema>, check: () => void = () => {}) {
  const read = async (path: string, limit: number) => { check(); const value = await readPrivate(path, limit); check(); return value; };
  const protocol = retainedProtocol ?? await readSubscriptionProtocolForPlan(directory, plan);
  const account = SubscriptionAccountReportSchema.parse(JSON.parse(await read(join(directory, 'account-report.json'), 100_000)));
  if (plan.authorityObservation !== 'actual-recovery' || account.kind !== 'actual-subscription-account' || account.planDigest !== plan.digest || account.protocolDigest !== protocol.digest
    || account.sourceFingerprint !== plan.sourceFingerprint || account.localProbeId !== `subscription-probe-${plan.operationId}` || digest(account.connection) !== digest(plan.provider.connection)
    || account.requests > plan.provider.maxSteps || account.sourceDigest !== hash(finalProbeText)) throw new Error('Exact actual recovered-account capability evidence is required');
  const intent = JSON.parse(await read(join(directory, 'ACCOUNT-INTENT.json'), 100_000)) as unknown;
  if (digest(intent) !== digest(subscriptionRecoveryAccountIntent(plan, protocol.digest, 'actual-subscription-account'))) throw new Error('Recovered account probe intent changed');
  let inputTokens = 0, outputTokens = 0;
  for (const [index, responseId] of account.providerResponseIds.entries()) {
    const sequence = index + 1;
    const request = JSON.parse(await read(join(directory, `REQUEST-${sequence}.json`), 10_000)) as unknown;
    const started = JSON.parse(await read(join(directory, `OBSERVATION-${sequence}-started.json`), 10_000)) as unknown;
    const completed = JSON.parse(await read(join(directory, `OBSERVATION-${sequence}-completed.json`), 10_000)) as { inputTokens?: number; outputTokens?: number };
    if (digest(request) !== digest({ version: 1, planDigest: plan.digest, sequence, localProbeId: account.localProbeId })
      || digest(started) !== digest({ version: 1, planDigest: plan.digest, requestIndex: sequence, responseId, status: 'started', costMinor: null })
      || !Number.isSafeInteger(completed.inputTokens) || !Number.isSafeInteger(completed.outputTokens) || completed.inputTokens! < 0 || completed.outputTokens! < 0
      || digest(completed) !== digest({ version: 1, planDigest: plan.digest, requestIndex: sequence, responseId, status: 'completed', inputTokens: completed.inputTokens, outputTokens: completed.outputTokens, costMinor: null })) throw new Error('Retained recovery probe response provenance changed');
    inputTokens += completed.inputTokens!; outputTokens += completed.outputTokens!;
  }
  if (inputTokens !== account.inputTokens || outputTokens !== account.outputTokens) throw new Error('Recovered account tokens differ from retained exact responses');
  return { account, protocol };
}
export async function publishSubscriptionRecoveryEngineering(input: RecoveryEngineeringOptions & { directory: string; acceptedPlanDigest: string; acceptedAccountDigest: string }) {
  const plan = await readSubscriptionRecoveryEngineeringPlan(input.directory), { account, protocol } = await reviewedEvidence(input.directory, plan);
  if (input.acceptedPlanDigest !== plan.digest || input.acceptedAccountDigest !== account.digest) throw new Error('Review the exact recovery engineering plan and account report');
  await recheckSubscriptionRecoveryEngineeringPlan(plan, input);
  const assembled = assembleSubscriptionRecoveryEngineeringCertificate(plan, account, protocol);
  await writeImmutableRecoveryRecord(join(input.directory, 'recovery-engineering-attribution.json'), assembled.attribution);
  await writeImmutableRecoveryRecord(join(input.directory, 'recovery-engineering-certificate.json'), assembled.certificate);
  return assembled.certificate;
}
/** Final activation consumes reviewed additive metadata, never a mutable env
 * overlay. Current recovery/account authority is checked again at consumption. */
export async function readSubscriptionRecoveryEngineeringCertificate(input: RecoveryEngineeringOptions & { directory: string; acceptedCertificateDigest: string; expectedContextDigest: string; expectedSourceSnapshotDigest: string }) {
  const plan = await readSubscriptionRecoveryEngineeringPlan(input.directory), { account, protocol } = await reviewedEvidence(input.directory, plan);
  const certificate = SubscriptionRecoveryEngineeringCertificateSchema.parse(JSON.parse(await readPrivate(join(input.directory, 'recovery-engineering-certificate.json'), 5_000_000)));
  if (certificate.digest !== input.acceptedCertificateDigest || certificate.contextDigest !== input.expectedContextDigest || certificate.sourceSnapshotDigest !== input.expectedSourceSnapshotDigest) throw new Error('Engineering certificate differs from the exact activation recovery context');
  await recheckSubscriptionRecoveryEngineeringPlan(plan, input);
  const expected = assembleSubscriptionRecoveryEngineeringCertificate(plan, account, protocol);
  const attribution = JSON.parse(await readPrivate(join(input.directory, 'recovery-engineering-attribution.json'), 100_000)) as unknown;
  if (digest(certificate) !== digest(expected.certificate) || digest(attribution) !== certificate.attributionDigest) throw new Error('Engineering certificate or its evidence attribution changed');
  if (Date.parse(certificate.conformance.record.expiresAt) <= Date.now()) throw new Error('Recovered engineering account conformance expired');
  const preparedConfiguration = await readPreparedSubscription(plan.request.preparedSubscriptionDirectory);
  return { plan, ...expected, preparedConfiguration };
}

export type SubscriptionRecoveryEngineeringCurrentInput = {
  directory: string; acceptedCertificateDigest: string; expectedContextDigest: string; expectedSourceSnapshotDigest: string;
  expectedCertificate: SubscriptionRecoveryEngineeringCertificate; expectedPreparedConfiguration: SubscriptionWorkerConfiguration; expectedCredentialDirectory: string;
};
/** Check the exact accepted historical certificate after activation changes the
 * quarantine. This grants no new consent, conformance or effect authority. The
 * coordinator must independently validate its lifecycle, physical auth host,
 * retirement lineage and current source snapshot. Ordinary admission still
 * enforces conformance expiry and current human/source permissions. v1 reads
 * at most 56 distinct proof/preparation files, under 40 MB total by fixed
 * per-file bounds (separate from the SQL snapshot maxBytes limit). Local file
 * operations check cancellation/deadline between bounded reads; auth locking
 * receives the remaining deadline as an AbortSignal. */
export async function assertSubscriptionRecoveryEngineeringCurrent(input: SubscriptionRecoveryEngineeringCurrentInput, options: { limits: ActivationLimits }) {
  const check = () => { options.limits.signal?.throwIfAborted(); if (Date.now() >= options.limits.deadline) throw new Error('Retained engineering authority check exceeded its deadline'); };
  const read = async (path: string, limit: number) => { check(); const value = await readPrivate(path, limit); check(); return value; };
  check(); await privateDirectory(input.directory, false);
  const accepted = SubscriptionRecoveryEngineeringCertificateSchema.parse(input.expectedCertificate);
  if (accepted.digest !== input.acceptedCertificateDigest || accepted.contextDigest !== input.expectedContextDigest || accepted.sourceSnapshotDigest !== input.expectedSourceSnapshotDigest
    || accepted.prepared.credentialDirectory !== input.expectedCredentialDirectory) throw new Error('Retained engineering certificate differs from the accepted activation authority');
  // No operational expiry, checkout fingerprint or pristine-filesystem check:
  // those were required before the accepted activation plan was published.
  const plan = SubscriptionRecoveryEngineeringPlanSchema.parse(JSON.parse(await read(join(input.directory, 'recovery-engineering-plan.json'), 5_000_000)));
  const certificate = SubscriptionRecoveryEngineeringCertificateSchema.parse(JSON.parse(await read(join(input.directory, 'recovery-engineering-certificate.json'), 5_000_000)));
  if (digest(certificate) !== digest(accepted) || plan.digest !== certificate.planDigest) throw new Error('Retained engineering plan or certificate changed');
  check();
  const retained = await readRetainedSubscriptionProtocol(input.directory, plan, certificate.protocolDigest, check);
  const { account, protocol } = await reviewedEvidence(input.directory, plan, retained.proof, check);
  const expected = assembleSubscriptionRecoveryEngineeringCertificate(plan, account, protocol);
  const attribution = JSON.parse(await read(join(input.directory, 'recovery-engineering-attribution.json'), 100_000)) as unknown;
  if (digest(certificate) !== digest(expected.certificate) || digest(attribution) !== certificate.attributionDigest) throw new Error('Retained engineering certificate attribution or exact account evidence changed');
  check();
  const preparedConfiguration = await readPreparedSubscription(plan.request.preparedSubscriptionDirectory);
  check();
  const selected = SubscriptionWorkerConfigurationSchema.parse(input.expectedPreparedConfiguration);
  const manifest = await readOperatorFile(join(plan.request.preparedSubscriptionDirectory, 'PREPARED.json'), true);
  const environment = parseInventoryEnvironment(await readOperatorFile(join(plan.request.preparedSubscriptionDirectory, 'engineering.env'), true));
  check();
  if (digest(preparedConfiguration) !== digest(selected) || digest(preparedConfiguration) !== certificate.prepared.configurationDigest || digest(manifest) !== certificate.prepared.manifestDigest
    || Object.keys(environment).length !== 2 || environment.COFORM_SUBSCRIPTION_DATA_DIR !== input.expectedCredentialDirectory
    || digest(JSON.parse(environment.COFORM_SUBSCRIPTION_CONFIG ?? 'null')) !== digest(preparedConfiguration)) throw new Error('Retained engineering preparation or credential path changed');
  const entry = preparedConfiguration.connections.find(value => digest(value.connection) === digest(certificate.provider.connection));
  if (!entry?.bindings.some(binding => digest(binding.scope) === digest(plan.request.scope) && binding.agentIds.includes(plan.request.agentId) && binding.purposes.includes('engineering') && binding.models.includes(certificate.provider.model))) throw new Error('Retained engineering preparation lost its exact account, scope or model');
  check();
  const signal = AbortSignal.any([AbortSignal.timeout(Math.max(1, Math.floor(options.limits.deadline - Date.now()))), ...(options.limits.signal ? [options.limits.signal] : [])]);
  const current = SubscriptionConnectionObservationSchema.parse(await createSubscriptionAuth({ directory: input.expectedCredentialDirectory }).observe({ ownerId: certificate.provider.connection.ownerId, connectionId: certificate.provider.connection.id }, { signal }));
  if (current.status !== 'ready' || !current.planUsageEnabled || digest(current.connection) !== digest(certificate.provider.connection)) throw new Error('Retained engineering account is no longer ready at its accepted authority');
  check();
  const files = ['recovery-engineering-plan.json', 'recovery-engineering-certificate.json', 'recovery-engineering-attribution.json', 'account-report.json', 'ACCOUNT-INTENT.json'];
  for (let sequence = 1; sequence <= account.requests; sequence++) files.push(`REQUEST-${sequence}.json`, `OBSERVATION-${sequence}-started.json`, `OBSERVATION-${sequence}-completed.json`);
  const preparedFiles = ['PREPARED.json', 'configuration.json', 'runner.env', 'engineering.env', 'compose.subscription.json'].map(file => join(plan.request.preparedSubscriptionDirectory, file));
  return { plan, ...expected, preparedConfiguration, evidenceFiles: [...files.map(file => join(input.directory, file)), ...retained.evidenceFiles, ...preparedFiles] };
}
