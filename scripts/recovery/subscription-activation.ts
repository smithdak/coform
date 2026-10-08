import { join } from 'node:path';
import type { assertNoOpenSourceFiles } from './postgres.js';
import { z } from 'zod';
import { createSubscriptionAuth, RegistrationRecoveryMetadataSchema, SubscriptionRestoreReceiptSchema, SubscriptionRetirementReceiptSchema } from '../../packages/subscription-auth/src/index.js';
import { readPrivate } from '../../packages/subscription-auth/src/store.js';
import { SubscriptionWorkerConfigurationSchema, type SubscriptionWorkerConfiguration } from '../../packages/subscription-worker/src/index.js';
import { readPrivateRecoveryRecord, recoverInterruptedRecoveryPublication } from '../../packages/delivery/src/restore-authority.js';
import { readOperatorFile, readPreparedSubscription } from '../subscription-setup/prepare.js';
import { canonical } from './archive.js';
import { activationDigest, type ActivationLimits } from './activation-state.js';
import { parseInventoryEnvironment } from './inventory-common.js';
import { readSubscriptionRecoveryPlan, type SubscriptionRecoveryContext } from './subscription-recovery.js';
import { SubscriptionRecoveryEngineeringCertificateSchema } from '../provider-setup/subscription-recovery-schema.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/), path = z.string().startsWith('/').max(4096);
const prepared = z.strictObject({ directory: path, manifestDigest: hash, configuration: SubscriptionWorkerConfigurationSchema });
const payload = z.strictObject({
  version: z.literal(1), profile: z.literal('fresh-owner-runner@1'),
  recovery: z.strictObject({ directory: path, acceptedPlanDigest: hash }), contextDigest: hash,
  retirement: SubscriptionRetirementReceiptSchema, restoration: SubscriptionRestoreReceiptSchema,
  targetMetadata: RegistrationRecoveryMetadataSchema,
  runner: prepared,
  engineering: z.strictObject({ directory: path, certificate: SubscriptionRecoveryEngineeringCertificateSchema, prepared }).optional(),
});
export const SubscriptionActivationEvidenceSchema = payload.extend({ digest: hash }).refine(value => {
  const { digest, ...body } = value; return digest === activationDigest(payload.parse(body));
}, 'Fresh subscription selection digest differs');
export type SubscriptionActivationEvidence = z.infer<typeof SubscriptionActivationEvidenceSchema>;
const equal = (a: unknown, b: unknown) => activationDigest(a) === activationDigest(b);
function signal(limits: ActivationLimits) {
  limits.signal?.throwIfAborted(); const remaining = limits.deadline - Date.now();
  if (remaining <= 0) throw new Error('Fresh subscription selection exceeded its deadline');
  const timeout = AbortSignal.timeout(Math.max(1, Math.floor(remaining)));
  return limits.signal ? AbortSignal.any([limits.signal, timeout]) : timeout;
}
async function readPrepared(directory: string, credentialDirectory: string, limits: ActivationLimits) {
  signal(limits); await canonical(directory, true);
  const configuration = await readPreparedSubscription(directory);
  const environment = parseInventoryEnvironment(await readOperatorFile(join(directory, 'runner.env'), true));
  if (Object.keys(environment).length !== 2 || environment.COFORM_SUBSCRIPTION_DATA_DIR !== credentialDirectory || !environment.COFORM_SUBSCRIPTION_CONFIG || !equal(JSON.parse(environment.COFORM_SUBSCRIPTION_CONFIG), configuration)) throw new Error('Fresh runner preparation must name the exact restored credential store');
  const manifestDigest = activationDigest(await readOperatorFile(join(directory, 'PREPARED.json'), true)); signal(limits);
  return { directory, manifestDigest, configuration };
}
/** Operator preparation may narrow an old worker declaration. Recovery does not
 * introduce another owner/account, scope, agent, purpose or model. API consent
 * remains disabled and must subsequently be created by the current owner. */
export function assertSubscriptionRunnerNarrowing(source: SubscriptionWorkerConfiguration, target: SubscriptionWorkerConfiguration) {
  assertSubscriptionNarrowing(source, target, false);
}
export function assertSubscriptionEngineeringNarrowing(source: SubscriptionWorkerConfiguration, target: SubscriptionWorkerConfiguration, certificate: z.infer<typeof SubscriptionRecoveryEngineeringCertificateSchema>) {
  assertSubscriptionNarrowing(source, target, true);
  if (target.connections.length !== 1 || !equal(target.connections[0]!.connection, certificate.provider.connection)
    || target.connections[0]!.bindings.some(binding => !equal(binding.scope, certificate.runtime.scope) || binding.purposes.some(purpose => purpose !== 'engineering') || binding.models.some(model => model !== certificate.provider.model))) throw new Error('Engineering recovery selection must retain only the exact certified account, scope, purpose and model');
}
function assertSubscriptionNarrowing(source: SubscriptionWorkerConfiguration, target: SubscriptionWorkerConfiguration, engineering: boolean) {
  for (const current of target.connections) {
    const prior = source.connections.find(entry => entry.connection.id === current.connection.id && entry.connection.ownerId === current.connection.ownerId);
    if (!prior || current.connection.revision <= prior.connection.revision) throw new Error('Fresh runner preparation must retain its owner/account and advance authority');
    for (const binding of current.bindings) {
      if (!engineering && binding.purposes.includes('engineering')) throw new Error('Engineering recovery requires its separately reviewed fresh conformance certificate');
      // Each retained binding must itself authorize the whole selected tuple;
      // disjoint old declarations cannot be combined into broader authority.
      if (!prior.bindings.some(old => equal(old.scope, binding.scope) && binding.agentIds.every(id => old.agentIds.includes(id)) && binding.purposes.every(purpose => old.purposes.includes(purpose)) && binding.models.every(model => old.models.includes(model)))) throw new Error('Fresh runner preparation broadens retained worker authority');
    }
  }
}
async function assertReady(evidence: SubscriptionActivationEvidence, limits: ActivationLimits) {
  const auth = createSubscriptionAuth({ directory: evidence.restoration.destination.directory });
  for (const entry of [...evidence.runner.configuration.connections, ...(evidence.engineering?.prepared.configuration.connections ?? [])]) {
    const current = await auth.observe({ ownerId: entry.connection.ownerId, connectionId: entry.connection.id }, { signal: signal(limits) });
    if (current.status !== 'ready' || !current.planUsageEnabled || !equal(current.connection, entry.connection)) throw new Error('Fresh subscription selection is stale or owner sign-in is incomplete');
  }
}
/** Called only after the complete pristine prelude context has been checked.
 * The returned bytes belong in the separately reviewed immutable activation
 * plan. This function publishes no configuration or service authority. */
export async function prepareSubscriptionActivation(context: SubscriptionRecoveryContext, input: { runnerPreparedDirectory: string; sourceRunner: SubscriptionWorkerConfiguration; engineeringCertificate?: { directory: string; acceptedCertificateDigest: string }; sourceEngineering?: SubscriptionWorkerConfiguration; password?: string; inspectProcesses?: typeof assertNoOpenSourceFiles; limits: ActivationLimits }): Promise<SubscriptionActivationEvidence> {
  const runner = await readPrepared(input.runnerPreparedDirectory, context.plan.request.targetCredentialDirectory, input.limits);
  assertSubscriptionRunnerNarrowing(input.sourceRunner, runner.configuration);
  let engineering: SubscriptionActivationEvidence['engineering'];
  if (input.engineeringCertificate) {
    if (input.password === undefined || !input.sourceEngineering) throw new Error('Engineering recovery requires its explicit source declaration and current database authority');
    const { readSubscriptionRecoveryEngineeringCertificate } = await import('../provider-setup/subscription-recovery-publish.js');
    const observed = await readSubscriptionRecoveryEngineeringCertificate({ ...input.engineeringCertificate, expectedContextDigest: context.contextDigest, expectedSourceSnapshotDigest: context.plan.sourceSnapshotDigest, password: input.password, limits: input.limits, ...(input.inspectProcesses ? { inspectProcesses: input.inspectProcesses } : {}) });
    const selection = await readPrepared(observed.plan.request.preparedSubscriptionDirectory, context.plan.request.targetCredentialDirectory, input.limits);
    assertSubscriptionEngineeringNarrowing(input.sourceEngineering, selection.configuration, observed.certificate);
    if (selection.manifestDigest !== observed.certificate.prepared.manifestDigest || !equal(selection.configuration, await readPreparedSubscription(selection.directory))) throw new Error('Engineering preparation changed during certificate consumption');
    engineering = { directory: input.engineeringCertificate.directory, certificate: observed.certificate, prepared: selection };
  } else if (input.sourceEngineering) throw new Error('Subscription engineering recovery requires its separately reviewed fresh conformance certificate');
  const targetMetadata = await createSubscriptionAuth({ directory: context.plan.request.targetCredentialDirectory }).captureRecoveryMetadata({ signal: signal(input.limits) });
  if (!equal(targetMetadata.source, context.restoration.destination)) throw new Error('Fresh subscription selection changed its restored physical host');
  const body = payload.parse({ version: 1, profile: 'fresh-owner-runner@1', recovery: { directory: context.plan.request.directory, acceptedPlanDigest: context.planDigest }, contextDigest: context.contextDigest, retirement: context.retirement, restoration: context.restoration, targetMetadata, runner, ...(engineering ? { engineering } : {}) });
  const evidence = SubscriptionActivationEvidenceSchema.parse({ ...body, digest: activationDigest(body) });
  await assertSubscriptionActivationCurrent(evidence, input.limits); return evidence;
}
/** Phase-aware credential check after the pristine context has been pinned.
 * It deliberately does not inspect mutable restored DB/Temporal files or waive
 * lifecycle/source checks: the installation coordinator still owns those. */
export async function assertSubscriptionActivationCurrent(raw: SubscriptionActivationEvidence, limits: ActivationLimits): Promise<void> {
  const evidence = SubscriptionActivationEvidenceSchema.parse(raw), { plan, planDigest } = await readSubscriptionRecoveryPlan(evidence.recovery);
  if (evidence.contextDigest !== activationDigest({ planDigest, retirementDigest: evidence.retirement.digest, restorationDigest: evidence.restoration.digest }) || evidence.retirement.operationId !== plan.operationId || evidence.retirement.metadataDigest !== plan.metadata.digest || evidence.restoration.operationId !== plan.operationId || evidence.restoration.metadataDigest !== plan.metadata.digest || evidence.restoration.destination.directory !== plan.request.targetCredentialDirectory || !equal(evidence.retirement.source, plan.metadata.source) || !equal(evidence.restoration.source, plan.metadata.source)) throw new Error('Fresh subscription selection lost its exact reviewed recovery lineage');
  for (const [file, expected] of [['SUBSCRIPTION-RETIRED.json', evidence.retirement], ['SUBSCRIPTION-RESTORED.json', evidence.restoration]] as const) {
    const path = join(plan.request.directory, file); await recoverInterruptedRecoveryPublication(path);
    const bytes = await readPrivateRecoveryRecord(path);
    if (!bytes || !equal(JSON.parse(bytes.toString('utf8')), expected)) throw new Error('Fresh subscription recovery receipt changed');
  }
  const sourceRetirement = await createSubscriptionAuth({ directory: plan.metadata.source.directory }).inspectRecoveryRetirement({ signal: signal(limits) });
  if (!equal(sourceRetirement, evidence.retirement)) throw new Error('Original subscription credential retirement changed');
  const origin = SubscriptionRestoreReceiptSchema.parse(JSON.parse(await readPrivate(join(plan.request.targetCredentialDirectory, 'recovery-origin.json'))));
  if (!equal(origin, evidence.restoration) || !equal(evidence.targetMetadata.source, origin.destination)) throw new Error('Fresh subscription restoration origin changed');
  const current = await createSubscriptionAuth({ directory: plan.request.targetCredentialDirectory }).captureRecoveryMetadata({ signal: signal(limits) });
  if (!equal(current, evidence.targetMetadata)) throw new Error('Fresh subscription selection changed after review');
  if (current.registrations.length !== origin.registrations.length) throw new Error('Fresh subscription registration set changed');
  for (const restored of origin.registrations) {
    const entry = current.registrations.find(value => value.connection.id === restored.connection.id && value.connection.ownerId === restored.connection.ownerId);
    if (!entry || entry.bindingNonce !== restored.bindingNonce || entry.connection.revision < restored.connection.revision || restored.clientId && entry.clientId !== restored.clientId || restored.identity && !equal(entry.identity, restored.identity)) throw new Error('Fresh subscription selection changed its restored account identity');
  }
  if (!equal(await readPrepared(evidence.runner.directory, plan.request.targetCredentialDirectory, limits), evidence.runner)) throw new Error('Fresh runner preparation changed after review');
  if (evidence.engineering) {
    const selected = evidence.engineering;
    if (!equal(await readPrepared(selected.prepared.directory, plan.request.targetCredentialDirectory, limits), selected.prepared)) throw new Error('Fresh engineering preparation changed after review');
    const { assertSubscriptionRecoveryEngineeringCurrent } = await import('../provider-setup/subscription-recovery-publish.js');
    const current = await assertSubscriptionRecoveryEngineeringCurrent({ directory: selected.directory, acceptedCertificateDigest: selected.certificate.digest, expectedCertificate: selected.certificate, expectedPreparedConfiguration: selected.prepared.configuration, expectedCredentialDirectory: plan.request.targetCredentialDirectory, expectedContextDigest: evidence.contextDigest, expectedSourceSnapshotDigest: plan.sourceSnapshotDigest }, { limits });
    if (current.plan.request.preparedSubscriptionDirectory !== selected.prepared.directory || !equal(current.plan.request.recovery, evidence.recovery)) throw new Error('Engineering certificate moved away from its exact accepted preparation or recovery lineage');
  }
  await assertReady(evidence, limits); signal(limits);
}
