import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { createSubscriptionAuth, RegistrationRecoveryMetadataSchema, type SubscriptionDecommissionReceipt } from '../../packages/subscription-auth/src/index.js';
import { assertRetiredGeneration } from '../../packages/installation/src/index.js';
import { canonical, type RecoveryConfiguration } from './archive.js';
import { activationDigest, type ActivationLimits } from './activation-state.js';
import { assertSubscriptionCaptureLayout, inspectSubscriptionRecoverySource } from './subscription.js';
import { disposalBounded, disposalEnsure, inside } from './disposal-state.js';

const identity = z.string().regex(/^\d+:\d+:\d+(?:\.\d+)?$/);
export const DisposalSubscriptionSchema = z.strictObject({
  purpose: z.literal('decommission'), metadata: RegistrationRecoveryMetadataSchema,
  identity, parentIdentity: identity,
});
export type DisposalSubscription = z.infer<typeof DisposalSubscriptionSchema>;
type Context = { request: { configuration: RecoveryConfiguration; directory: string }; operationId: string; subscription?: DisposalSubscription | undefined };
const overlaps = (a: string, b: string) => inside(a, b) || inside(b, a);
const physical = (value: { dev: number; ino: number; birthtimeMs: number }) => {
  disposalEnsure(Number.isFinite(value.birthtimeMs) && value.birthtimeMs > 0, 'Credential retirement requires filesystem creation-time identity');
  return `${value.dev}:${value.ino}:${value.birthtimeMs}`;
};
function signal(limits: ActivationLimits) {
  disposalBounded(limits);
  const timeout = AbortSignal.timeout(Math.max(1, Math.min(30_000, Math.floor(limits.deadline - Date.now()))));
  return limits.signal ? AbortSignal.any([limits.signal, timeout]) : timeout;
}
/** The permanent redacted credential store is deliberately not a deletion target. */
export function assertDisposalSubscriptionLayout(configuration: RecoveryConfiguration, directory: string, quarantines: string[] = []) {
  if (!configuration.subscription) return;
  assertSubscriptionCaptureLayout(configuration.subscription, configuration.roots);
  const credential = configuration.subscription.credentialDirectory;
  disposalEnsure(configuration.lifecycle && ![directory, configuration.lifecycle.binding.controlDirectory, ...quarantines].some(path => overlaps(credential, path)), 'Credential tombstones must be separate from retention, lifecycle authority and every quarantine');
}
async function identities(directory: string) {
  for (const path of [dirname(directory), directory]) {
    await canonical(path, true); const stat = await lstat(path);
    disposalEnsure(stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0, 'Credential retirement requires private operator-owned root and parent');
  }
  return { identity: physical(await lstat(directory)), parentIdentity: physical(await lstat(dirname(directory))) };
}
export async function captureDisposalSubscription(configuration: RecoveryConfiguration, directory: string, limits: ActivationLimits): Promise<DisposalSubscription | undefined> {
  if (!configuration.subscription) return;
  assertDisposalSubscriptionLayout(configuration, directory);
  const before = await identities(configuration.subscription.credentialDirectory);
  const metadata = await inspectSubscriptionRecoverySource({ source: configuration.subscription, roots: configuration.roots, connections: [] }, limits);
  disposalEnsure(activationDigest(before) === activationDigest(await identities(configuration.subscription.credentialDirectory)), 'Credential root changed during decommission inspection');
  return DisposalSubscriptionSchema.parse({ purpose: 'decommission', metadata, ...before });
}
export function assertDisposalSubscriptionRelation(plan: Context, quarantines: string[] = []) {
  const config = plan.request.configuration;
  disposalEnsure(Boolean(plan.subscription) === Boolean(config.subscription), 'Decommission plan omitted or invented subscription retirement authority');
  assertDisposalSubscriptionLayout(config, plan.request.directory, quarantines);
  if (plan.subscription) disposalEnsure(plan.subscription.metadata.source.directory === config.subscription!.credentialDirectory, 'Credential retirement metadata belongs to another source');
}
export async function assertDisposalSubscriptionIdentity(plan: Context, limits: ActivationLimits) {
  if (!plan.subscription) return;
  assertDisposalSubscriptionRelation(plan); disposalBounded(limits);
  const current = await identities(plan.subscription.metadata.source.directory);
  disposalEnsure(current.identity === plan.subscription.identity && current.parentIdentity === plan.subscription.parentIdentity, 'Retained credential root or parent was replaced');
}
export async function assertDisposalSubscriptionCurrent(plan: Context, limits: ActivationLimits) {
  if (!plan.subscription) return;
  await assertDisposalSubscriptionIdentity(plan, limits);
  const current = await captureDisposalSubscription(plan.request.configuration, plan.request.directory, limits);
  disposalEnsure(activationDigest(current) === activationDigest(plan.subscription), 'Subscription authority changed after decommission review');
}
export async function inspectDisposalSubscriptionRetirement(plan: Context, planDigest: string, limits: ActivationLimits): Promise<SubscriptionDecommissionReceipt | undefined> {
  if (!plan.subscription) return;
  await assertDisposalSubscriptionIdentity(plan, limits);
  const receipt = await createSubscriptionAuth({ directory: plan.subscription.metadata.source.directory }).inspectDecommissionRetirement({ signal: signal(limits) });
  if (receipt) disposalEnsure(receipt.operationId === plan.operationId && receipt.planDigest === planDigest && receipt.retentionDirectory === plan.request.directory && receipt.metadataDigest === plan.subscription.metadata.digest && activationDigest(receipt.source) === activationDigest(plan.subscription.metadata.source), 'Credential decommission receipt differs from the accepted plan');
  return receipt;
}
/** No ordinary recovery receipt is created, so this permanent fence cannot authorize a restored account. */
export async function retireDisposalSubscription(plan: Context, planDigest: string, limits: ActivationLimits, hooks: { afterIntent?: () => Promise<void>; afterRedaction?: (index: number) => Promise<void> } = {}) {
  if (!plan.subscription) return;
  await assertDisposalSubscriptionIdentity(plan, limits);
  const lifecycle = { version: 1 as const, operationId: plan.operationId, evidenceDigest: planDigest };
  const assertRetired = () => assertRetiredGeneration(plan.request.configuration.lifecycle!.binding, lifecycle);
  await assertRetired();
  const auth = createSubscriptionAuth({ directory: plan.subscription.metadata.source.directory, assertActive: assertRetired });
  const receipt = await auth.retireForDecommission({ metadata: plan.subscription.metadata, acceptedMetadataDigest: plan.subscription.metadata.digest,
    operationId: plan.operationId, retentionDirectory: plan.request.directory, planDigest, signal: signal(limits) }, hooks);
  await assertRetired();
  disposalEnsure((await inspectDisposalSubscriptionRetirement(plan, planDigest, limits))?.digest === receipt.digest, 'Credential retirement did not complete its retained redaction proof');
  return receipt;
}
