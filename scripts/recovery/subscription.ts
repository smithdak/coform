import { lstat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { SubscriptionConnectionRefSchema, type SubscriptionConnectionRef } from '../../packages/contracts/src/index.js';
import { createSubscriptionAuth, RegistrationRecoveryMetadataSchema, SubscriptionRetirementReceiptSchema, type RegistrationRecoveryMetadata } from '../../packages/subscription-auth/src/index.js';
import { readHost } from '../../packages/subscription-auth/src/records.js';
import { privateDirectory, readPrivate } from '../../packages/subscription-auth/src/store.js';
import { SubscriptionWorkerConfigurationSchema } from '../../packages/subscription-worker/src/index.js';
import type { RecoveryInspectionLimits } from './archive.js';

const absolute = z.string().max(4096).refine(value => isAbsolute(value) && resolve(value) === value && value !== '/');
/** Deliberately separate from captured roots: rotating credentials are never archive payload. */
export const SubscriptionRecoverySourceSchema = z.strictObject({
  version: z.literal(1), mode: z.literal('registration-only'), credentialDirectory: absolute, metadataFile: absolute,
});
export type SubscriptionRecoverySource = z.infer<typeof SubscriptionRecoverySourceSchema>;
const within = (parent: string, child: string) => parent === child || child.startsWith(`${parent}/`);
function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const value = schema.safeParse(raw); if (!value.success) throw new Error('Subscription recovery configuration is invalid'); return value.data;
}
function json(text: string): unknown { try { return JSON.parse(text); } catch { throw new Error('Subscription recovery metadata is invalid'); } }
function operation(limits: RecoveryInspectionLimits): { signal: AbortSignal; check(): void } {
  limits.signal?.throwIfAborted(); const remaining = Math.min(30_000, (limits.deadline ?? Infinity) - Date.now());
  if (remaining <= 0) throw new Error('Subscription recovery inspection deadline expired');
  const timeout = AbortSignal.timeout(Math.max(1, Math.floor(remaining))), signal = limits.signal ? AbortSignal.any([limits.signal, timeout]) : timeout;
  return { signal, check() { signal.throwIfAborted(); } };
}
export function assertSubscriptionCaptureLayout(raw: SubscriptionRecoverySource, roots: readonly { path: string; components: readonly string[] }[]): void {
  const source = parse(SubscriptionRecoverySourceSchema, raw);
  for (const root of roots) parse(absolute, root.path);
  if (within(source.credentialDirectory, source.metadataFile) || within(source.metadataFile, source.credentialDirectory)) throw new Error('Registration metadata must be separate from the credential store');
  if (roots.some(root => within(root.path, source.credentialDirectory) || within(source.credentialDirectory, root.path))) throw new Error('A captured root overlaps excluded subscription credentials');
  if (!roots.some(root => root.components.includes('configuration') && within(root.path, source.metadataFile))) throw new Error('Subscription registration metadata is not captured as private configuration');
}
/** Callers select service-specific effective environments; no ambient environment is consulted. */
export function selectedSubscriptionConnections(environments: readonly Record<string, string | undefined>[]): { credentialDirectory: string; connections: SubscriptionConnectionRef[] } | undefined {
  let credentialDirectory: string | undefined; const connections = new Map<string, SubscriptionConnectionRef>();
  for (const environment of environments) {
    const text = environment.COFORM_SUBSCRIPTION_CONFIG, path = environment.COFORM_SUBSCRIPTION_DATA_DIR;
    if (!text && !path) continue;
    if (!text || !path) throw new Error('Subscription recovery requires both the selected declaration and credential directory');
    parse(absolute, path); const declaration = parse(SubscriptionWorkerConfigurationSchema, json(text));
    if (credentialDirectory && credentialDirectory !== path) throw new Error('This recovery profile supports one shared subscription credential store');
    credentialDirectory = path;
    for (const entry of declaration.connections) {
      const key = JSON.stringify([entry.connection.ownerId, entry.connection.id]), previous = connections.get(key);
      if (previous && JSON.stringify(previous) !== JSON.stringify(entry.connection)) throw new Error('Selected subscription workers disagree on connection authority');
      connections.set(key, entry.connection);
    }
  }
  return credentialDirectory ? { credentialDirectory, connections: [...connections.values()] } : undefined;
}
export function assertSubscriptionMetadataConnections(metadata: RegistrationRecoveryMetadata, refs: readonly SubscriptionConnectionRef[]): void {
  const current = parse(RegistrationRecoveryMetadataSchema, metadata);
  for (const raw of refs) {
    const expected = parse(SubscriptionConnectionRefSchema, raw), registration = current.registrations.find(entry => entry.connection.id === expected.id && entry.connection.ownerId === expected.ownerId);
    if (!registration || registration.connection.revision < expected.revision || registration.connection.revision === expected.revision && registration.connection.digest !== expected.digest) throw new Error('Subscription registration metadata is older than, or disagrees with, declared authority');
  }
}
/** Returns private token-free bytes for the inventory publisher's existing atomic snapshot protocol. */
export async function captureSubscriptionMetadata(input: { credentialDirectory: string; connections: readonly SubscriptionConnectionRef[]; assertActive?: () => Promise<void> }, limits: RecoveryInspectionLimits = {}) {
  parse(absolute, input.credentialDirectory); const bounded = operation(limits);
  const metadata = await createSubscriptionAuth({ directory: input.credentialDirectory, ...(input.assertActive ? { assertActive: input.assertActive } : {}) }).captureRecoveryMetadata({ signal: bounded.signal });
  assertSubscriptionMetadataConnections(metadata, input.connections); bounded.check();
  return { metadata, bytes: `${JSON.stringify(metadata)}\n` };
}
export type SubscriptionRetirementInspection = { operationId: string; destinationDirectory: string; metadataDigest: string; allowPending?: true };
/** Supports current authority or an exact reviewed source-available retirement.
 * Pending intent is only for the retirement coordinator's stopped-writer retry;
 * it never certifies completed redaction or usable replacement authority. */
export async function inspectSubscriptionRecoverySource(input: {
  source: SubscriptionRecoverySource; roots: readonly { path: string; components: readonly string[] }[]; connections: readonly SubscriptionConnectionRef[];
  retirement?: SubscriptionRetirementInspection; assertActive?: () => Promise<void>;
}, limits: RecoveryInspectionLimits = {}): Promise<RegistrationRecoveryMetadata> {
  const source = parse(SubscriptionRecoverySourceSchema, input.source); assertSubscriptionCaptureLayout(source, input.roots); const bounded = operation(limits);
  await privateDirectory(dirname(source.metadataFile)); bounded.check();
  const bytes = await readPrivate(source.metadataFile), metadata = parse(RegistrationRecoveryMetadataSchema, json(bytes)); bounded.check();
  if (metadata.source.directory !== source.credentialDirectory) throw new Error('Subscription metadata belongs to another credential store');
  assertSubscriptionMetadataConnections(metadata, input.connections);
  const auth = createSubscriptionAuth({ directory: source.credentialDirectory, ...(input.assertActive ? { assertActive: input.assertActive } : {}) });
  if (input.retirement) {
    let receipt = await auth.inspectRecoveryRetirement({ signal: bounded.signal });
    if (!receipt && input.retirement.allowPending) {
      receipt = parse(SubscriptionRetirementReceiptSchema, json(await readPrivate(join(source.credentialDirectory, 'retirement-intent.json'))));
      const stat = await lstat(source.credentialDirectory, { bigint: true });
      if (String(stat.dev) !== metadata.source.device || String(stat.ino) !== metadata.source.inode || await readHost(source.credentialDirectory) !== metadata.source.hostId || JSON.stringify(receipt.source) !== JSON.stringify(metadata.source)) throw new Error('Pending subscription retirement belongs to a changed source store');
    }
    if (!receipt || receipt.metadataDigest !== metadata.digest || receipt.metadataDigest !== input.retirement.metadataDigest || receipt.operationId !== input.retirement.operationId || receipt.destinationDirectory !== input.retirement.destinationDirectory) throw new Error('Subscription store retirement differs from the reviewed recovery operation');
  } else if ((await auth.captureRecoveryMetadata({ signal: bounded.signal })).digest !== metadata.digest) throw new Error('Current subscription registration changed; refresh the explicit recovery inventory');
  if (await readPrivate(source.metadataFile) !== bytes) throw new Error('Subscription recovery metadata changed during inspection');
  bounded.check(); return metadata;
}
