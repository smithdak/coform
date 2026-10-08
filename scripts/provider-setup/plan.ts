import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { ActorSchema, EngineeringCommitSchema, EngineeringConfigurationSchema, EngineeringOpaqueRefSchema, EngineeringPathPolicySchema, EngineeringApiKeyProviderSchema as EngineeringProviderSchema, MembershipSchema, RuntimeRegistrationSchema, ScopeSchema } from '../../packages/contracts/src/index.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { loadEngineeringRepositoryBase } from '../../packages/delivery/src/engineering-candidates.js';
import { physicalRepository } from '../../packages/delivery/src/engineering-git.js';
import { providerEngineeringCapabilities } from '../../packages/runtime-engineering/src/provider.js';
import { privateDirectory, readPrivate, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { engineeringSourceFingerprint } from '../engineering-proof.js';
import { inspectProviderInstallation, ProviderInstallationProofSchema } from './installation.js';
import type { InventoryDependencies } from '../recovery/inventory-profile.js';

export const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export const digest = (value: unknown) => hash(JSON.stringify(value));
export const sha = z.string().regex(/^[a-f0-9]{64}$/);
const path = z.string().min(1).refine(value => resolve(value) === value, 'Canonical absolute paths are required');
export const ProviderSetupRequestSchema = z.strictObject({
  version: z.literal(1), apiOrigin: z.url().refine(value => {
    const url = new URL(value); return url.origin === value && !url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname));
  }, 'Use the exact HTTPS product origin (loopback HTTP only for local rehearsal)'),
  scope: ScopeSchema, ownerId: EngineeringOpaqueRefSchema, agentId: EngineeringOpaqueRefSchema,
  recoveryInventoryFile: path,
  repository: z.strictObject({ id: EngineeringOpaqueRefSchema, name: z.string().min(1).max(200), rootPath: path, ref: z.string().regex(/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9/._-]*$/), baseCommit: EngineeringCommitSchema, effectLockPath: path, pathPolicy: EngineeringPathPolicySchema }),
  runtimeId: EngineeringOpaqueRefSchema, provider: EngineeringProviderSchema.refine(value => value.maxSteps >= 3, 'This conformance task needs at least three steps'),
  worker: z.strictObject({ installationId: EngineeringWorkerConfigSchema.shape.installationId, dataRoot: path, candidateJournalRoot: path, committer: EngineeringWorkerConfigSchema.shape.committer }),
  conformanceAllowance: z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), reservedMinor: z.number().int().positive().max(1_000_000), accountLimitAcknowledgement: z.literal('separately-authorized-provider-account-limit-required'), deadlineSeconds: z.number().int().min(30).max(120) }),
});
export type ProviderSetupRequest = z.infer<typeof ProviderSetupRequestSchema>;
const authoritySchema = z.strictObject({ owner: MembershipSchema, agent: MembershipSchema });
const planBody = z.strictObject({ version: z.literal(1), operationId: z.uuid(), createdAt: z.iso.datetime(), expiresAt: z.iso.datetime(), request: ProviderSetupRequestSchema, authority: authoritySchema, installation: ProviderInstallationProofSchema, sourceFingerprint: sha, repositoryIdentityDigest: sha, repositoryManifestDigest: sha });
export const ProviderSetupPlanSchema = planBody.extend({ digest: sha }).refine(value => { const { digest: expected, ...body } = value; return digest(body) === expected; }, 'Plan digest mismatch');
export type ProviderSetupPlan = z.infer<typeof ProviderSetupPlanSchema>;
export type ProductTransport = (url: string, init: RequestInit) => Promise<Response>;
export async function boundedResponse(response: Response, limit: number) {
  if (!response.body) throw new Error('Expected a bounded response body');
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  try { while (true) { const next = await reader.read(); if (next.done) break; length += next.value.byteLength; if (length > limit) throw new Error('Response exceeded its byte allowance'); chunks.push(next.value); } }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  return Buffer.concat(chunks);
}

/** The cookie remains only in the caller and request headers, never in a plan. */
export async function currentAuthority(request: Pick<ProviderSetupRequest, 'apiOrigin' | 'scope' | 'ownerId' | 'agentId' | 'repository' | 'runtimeId'>, cookie: string, transport: ProductTransport = fetch) {
  if (!/^coform_session=[A-Za-z0-9_-]{16,256}$/.test(cookie)) throw new Error('A single current product session cookie is required');
  const get = async (suffix: string) => {
    const response = await transport(`${request.apiOrigin}${suffix}`, { method: 'GET', headers: { Cookie: cookie, Origin: request.apiOrigin }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (response.status !== 200) throw new Error('Current product authorization could not be verified');
    const bytes = await boundedResponse(response, 1_000_000);
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)) as unknown;
  };
  const session = z.object({ actor: ActorSchema, memberships: z.array(MembershipSchema) }).parse(await get('/api/session'));
  const settings = z.object({ scope: ScopeSchema, agents: z.array(z.object({ actor: ActorSchema, membership: MembershipSchema })), repositories: z.array(z.object({ id: z.string() })), runtimes: z.array(z.object({ id: z.string() })) }).parse(await get(`/api/engagements/${encodeURIComponent(request.scope.engagementId)}/agent-configuration`));
  if (session.actor.id !== request.ownerId || session.actor.kind !== 'human' || digest(settings.scope) !== digest(request.scope)) throw new Error('Product identity or complete scope differs from the operator request');
  const owner = session.memberships.find(entry => entry.actorId === request.ownerId && entry.role === 'admin' && !entry.revokedAt && digest(entry.scope) === digest(request.scope));
  const agent = settings.agents.find(entry => entry.actor.id === request.agentId && entry.actor.kind === 'agent' && entry.membership.actorId === request.agentId && entry.membership.role === 'agent' && !entry.membership.revokedAt && digest(entry.membership.scope) === digest(request.scope))?.membership;
  if (!owner || !agent || !agent.channelIds.length || !agent.channelIds.some(id => owner.channelIds.includes(id))) throw new Error('A current administrator and scoped agent sharing a channel are required');
  if (settings.repositories.some(entry => entry.id === request.repository.id) || settings.runtimes.some(entry => entry.id === request.runtimeId)) throw new Error('This first registration cannot replace an existing repository or runtime');
  return authoritySchema.parse({ owner, agent });
}
export async function providerSetupSourceFingerprint() {
  const files: string[] = ['package.json', 'pnpm-workspace.yaml', 'vitest.config.ts', 'tsconfig.base.json', 'scripts/engineering-proof.ts', 'scripts/engineering-fixture.ts', 'scripts/installation-setup.ts'];
  for (const directory of ['scripts/provider-setup', 'packages/runtime-api/src', 'packages/installation/src', 'scripts/recovery']) for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile()) throw new Error('Provider setup source must contain ordinary files');
    files.push(join(directory, entry.name));
  }
  for (const directory of ['packages/runtime-api', 'packages/domain', 'packages/runtime-engineering', 'packages/delivery', 'apps/engineering-worker', 'packages/contracts', 'packages/installation']) for (const file of ['package.json', 'tsconfig.json']) files.push(join(directory, file));
  const sum = createHash('sha256').update(await engineeringSourceFingerprint());
  for (const file of files.sort()) sum.update(file).update('\0').update(await readFile(file)).update('\0');
  return sum.digest('hex');
}
export function registration(request: ProviderSetupRequest, conformanceId: string, enabled = false) {
  const repository = { id: request.repository.id, name: request.repository.name, scope: request.scope, revision: 1, baseCommit: request.repository.baseCommit, pathPolicy: request.repository.pathPolicy };
  const runtime = RuntimeRegistrationSchema.parse({ id: request.runtimeId, scope: request.scope, revision: 1, adapterId: 'openai-brokered-files', adapterVersion: 'openai-brokered-files@1', mode: 'provider', enabled, capabilities: providerEngineeringCapabilities, conformanceId, profileVersion: 'brokered-files@1', provider: request.provider });
  const worker = EngineeringWorkerConfigSchema.parse({ version: 1, ...request.worker, repositories: [{ id: repository.id, scope: request.scope, revision: 1, rootPath: request.repository.rootPath, ref: request.repository.ref, baseCommit: repository.baseCommit, effectLockPath: request.repository.effectLockPath }], fixtures: [], providers: [{ runtimeId: runtime.id, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion, repositoryId: repository.id, provider: request.provider }] });
  return { repository, runtime, worker };
}
export async function repositoryProof(request: Pick<ProviderSetupRequest, 'repository' | 'scope'>) {
  const binding = { ...request.repository, scope: request.scope, revision: 1, deadlineAt: new Date(Date.now() + 20_000).toISOString() };
  const signal = AbortSignal.timeout(20_000), before = await physicalRepository(binding, signal);
  const base = await loadEngineeringRepositoryBase(binding, request.repository.baseCommit, signal);
  if (digest(before) !== digest(await physicalRepository(binding, signal))) throw new Error('Repository identity changed during inspection');
  return { repositoryIdentityDigest: digest(before), repositoryManifestDigest: digest(base.files.map(file => ({ path: file.path, digest: hash(file.body) }))) };
}
export async function prepareProviderSetup(input: { request: unknown; directory: string; cookie: string; transport?: ProductTransport; inventoryDependencies?: InventoryDependencies }) {
  const request = ProviderSetupRequestSchema.parse(input.request);
  const installation = await inspectProviderInstallation({ ...request, installationId: request.worker.installationId }, input.inventoryDependencies);
  const authority = await currentAuthority(request, input.cookie, input.transport), proof = await repositoryProof(request);
  const operationId = randomUUID(), createdAt = new Date().toISOString();
  const body = planBody.parse({ version: 1, operationId, createdAt, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), request, authority, installation, sourceFingerprint: await providerSetupSourceFingerprint(), ...proof });
  const plan = ProviderSetupPlanSchema.parse({ ...body, digest: digest(body) });
  const pending = registration(request, `conformance-${operationId}`);
  // This is a new review directory, never a mutation of installed configuration.
  await privateDirectory(dirname(input.directory), false); await mkdir(input.directory, { mode: 0o700 }); await privateDirectory(input.directory, false);
  await writePrivate(join(input.directory, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  await writePrivate(join(input.directory, 'pending-api.json'), JSON.stringify(EngineeringConfigurationSchema.parse({ repositories: [pending.repository], runtimes: [pending.runtime], conformance: [] }), null, 2) + '\n');
  await writePrivate(join(input.directory, 'pending-worker.json'), JSON.stringify(pending.worker, null, 2) + '\n');
  return plan;
}
export async function readPlan(directory: string) {
  await privateDirectory(directory, false);
  const plan = ProviderSetupPlanSchema.parse(JSON.parse(await readPrivate(join(directory, 'plan.json'), 100_000)));
  if (Date.parse(plan.expiresAt) <= Date.now() || plan.sourceFingerprint !== await providerSetupSourceFingerprint()) throw new Error('Provider plan expired or source changed; prepare a fresh review');
  return plan;
}
export async function recheckPlan(plan: ProviderSetupPlan, cookie: string, transport?: ProductTransport, inventoryDependencies?: InventoryDependencies) {
  if (digest(await inspectProviderInstallation({ ...plan.request, installationId: plan.request.worker.installationId }, inventoryDependencies)) !== digest(plan.installation)) throw new Error('Effective installation authority changed after preparation');
  if (digest(await currentAuthority(plan.request, cookie, transport)) !== digest(plan.authority)) throw new Error('Current owner or agent permissions changed after preparation');
  const proof = await repositoryProof(plan.request);
  if (proof.repositoryIdentityDigest !== plan.repositoryIdentityDigest || proof.repositoryManifestDigest !== plan.repositoryManifestDigest) throw new Error('Repository identity or exact source changed after preparation');
}
