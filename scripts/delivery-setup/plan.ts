import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { ActorSchema, EngineeringConfigurationSchema, MembershipSchema, ScopeSchema } from '../../packages/contracts/src/index.js';
import { physicalRepository } from '../../packages/delivery/src/engineering-git.js';
import { loadEngineeringRepositoryBase } from '../../packages/delivery/src/engineering-candidates.js';
import { privateDirectory, readPrivate, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { boundedResponse, type ProductTransport } from '../provider-setup/plan.js';
import { engineeringSourceFingerprint } from '../engineering-proof.js';
import type { InventoryDependencies } from '../recovery/inventory-profile.js';
import { InventoryPathSchema } from '../recovery/inventory-common.js';
import { inspectDeliveryInstallation } from './installation.js';
import { AuthoritySchema, DeliverySetupPlanSchema, DeliverySetupRequestSchema, PhysicalSchema, ProductSessionSchema, digest, type DeliverySetupPlan, type DeliverySetupRequest } from './schema.js';
import { assembleDeliveryConfiguration } from './publication.js';

export async function currentDeliveryAuthority(request: DeliverySetupRequest, installation: DeliverySetupPlan['installation'], cookie: string, transport: ProductTransport = fetch) {
  if (!/^coform_session=[A-Za-z0-9_-]{16,256}$/.test(cookie)) throw new Error('A current signed-in product session is required');
  const get = async (suffix: string) => {
    const response = await transport(`${request.apiOrigin}${suffix}`, { method: 'GET', headers: { Cookie: cookie, Origin: request.apiOrigin }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (response.status !== 200) throw new Error('Current product authorization could not be established');
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(await boundedResponse(response, 1_000_000))) as unknown;
  };
  const session = ProductSessionSchema.parse(await get('/api/session'));
  const settings = z.object({ scope: ScopeSchema, agents: z.array(z.object({ actor: ActorSchema, membership: MembershipSchema })), repositories: EngineeringConfigurationSchema.shape.repositories, runtimes: EngineeringConfigurationSchema.shape.runtimes }).parse(await get(`/api/engagements/${encodeURIComponent(request.scope.engagementId)}/agent-configuration`));
  if (session.actor.id !== request.ownerId || session.actor.kind !== 'human' || digest(settings.scope) !== digest(request.scope)) throw new Error('The current human and full engagement scope differ');
  const owner = session.memberships.find(row => row.actorId === request.ownerId && row.role === 'admin' && !row.revokedAt && digest(row.scope) === digest(request.scope));
  const agent = settings.agents.find(row => row.actor.id === request.agentId && row.actor.kind === 'agent' && row.membership.actorId === request.agentId && row.membership.role === 'agent' && !row.membership.revokedAt && digest(row.membership.scope) === digest(request.scope))?.membership;
  if (!owner || !agent || !agent.channelIds.some(id => owner.channelIds.includes(id))) throw new Error('Current administrator and agent must share authorized engagement channels');
  if (digest(settings.repositories.find(row => row.id === request.repositoryId)) !== digest(installation.repository) || digest(settings.runtimes.find(row => row.id === request.runtimeId)) !== digest(installation.runtime)) throw new Error('Current product registration differs from the inspected installed configuration');
  const delivery = z.object({ repositories: z.array(z.unknown()), environments: z.array(z.unknown()) }).parse(await get(`/api/engagements/${encodeURIComponent(request.scope.engagementId)}/delivery`));
  if (delivery.repositories.length || delivery.environments.length) throw new Error('First registration requires an unconfigured delivery engagement');
  return AuthoritySchema.parse({ owner, agent });
}

const overlaps = (a: string, b: string) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
export function separatePaths(paths: string[], protectedPaths: string[]) {
  for (const [index, path] of paths.entries()) {
    InventoryPathSchema.parse(path);
    if ([...paths.slice(0, index), ...protectedPaths].some(other => overlaps(path, other))) throw new Error('New delivery state, staging and publication paths must be disjoint from existing authority and each other');
  }
}
async function directoryIdentity(path: string, empty = false) {
  await privateDirectory(path, false);
  if (empty && (await readdir(path)).length) throw new Error('First registration requires empty private delivery and staging directories');
  const info = await lstat(path); return `${info.dev}:${info.ino}`;
}
export async function deliveryPhysicalProof(request: DeliverySetupRequest, installation: DeliverySetupPlan['installation'], protectedPaths: string[]) {
  separatePaths([request.worker.dataRoot, request.environment.rootPath], protectedPaths);
  const binding = { ...installation.workerRepository, deadlineAt: new Date(Date.now() + 20_000).toISOString() };
  const signal = AbortSignal.timeout(20_000), before = await physicalRepository(binding, signal);
  const base = await loadEngineeringRepositoryBase(binding, installation.repository.baseCommit, signal);
  if (digest(before) !== digest(await physicalRepository(binding, signal))) throw new Error('Physical repository identity changed during inspection');
  return PhysicalSchema.parse({ repositoryIdentityDigest: digest(before), repositoryManifestDigest: digest(base.files.map(file => ({ path: file.path, digest: createHash('sha256').update(file.body).digest('hex') }))), dataRootIdentity: await directoryIdentity(request.worker.dataRoot, true), stagingRootIdentity: await directoryIdentity(request.environment.rootPath, true), journalIdentity: await directoryIdentity(installation.engineeringJournalRoot) });
}
export async function deliverySetupSourceFingerprint() {
  const files = ['package.json', 'tsconfig.base.json', 'scripts/tsconfig.delivery-setup.json', 'scripts/engineering-proof.ts', 'scripts/installation-setup.ts'];
  async function walk(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path); else if (entry.isFile()) files.push(path); else throw new Error('Setup source cannot contain filesystem aliases');
    }
  }
  for (const directory of ['scripts/delivery-setup', 'scripts/provider-setup', 'scripts/recovery', 'packages/installation/src', 'packages/persistence/src', 'packages/runtime-api/src', 'apps/api/src', 'apps/delivery-worker/src']) await walk(directory);
  const hash = createHash('sha256').update(await engineeringSourceFingerprint());
  for (const path of files.sort()) hash.update(path).update('\0').update(await readFile(path)).update('\0');
  return hash.digest('hex');
}
export async function prepareDeliverySetup(input: { request: unknown; directory: string; cookie: string; transport?: ProductTransport; inventoryDependencies?: InventoryDependencies }) {
  const request = DeliverySetupRequestSchema.parse(input.request), installed = await inspectDeliveryInstallation(request, input.inventoryDependencies);
  separatePaths([input.directory, request.worker.dataRoot, request.environment.rootPath], installed.protectedPaths);
  const authority = await currentDeliveryAuthority(request, installed.proof, input.cookie, input.transport), physical = await deliveryPhysicalProof(request, installed.proof, installed.protectedPaths);
  const body = { version: 1 as const, operationId: randomUUID(), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), request, authority, installation: installed.proof, physical, sourceFingerprint: await deliverySetupSourceFingerprint() };
  const plan = DeliverySetupPlanSchema.parse({ ...body, digest: digest(body) });
  await privateDirectory(dirname(input.directory), false); await mkdir(input.directory, { mode: 0o700 });
  await writePrivate(join(input.directory, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  const preview = assembleDeliveryConfiguration(plan);
  await writePrivate(join(input.directory, 'review-api.json'), JSON.stringify(preview.configuration, null, 2) + '\n');
  await writePrivate(join(input.directory, 'review-worker.json'), JSON.stringify(preview.worker, null, 2) + '\n');
  return plan;
}
export async function readDeliveryPlan(directory: string) {
  await privateDirectory(directory, false);
  const plan = DeliverySetupPlanSchema.parse(JSON.parse(await readPrivate(join(directory, 'plan.json'), 1_000_000)));
  if (Date.parse(plan.expiresAt) <= Date.now() || plan.sourceFingerprint !== await deliverySetupSourceFingerprint()) throw new Error('Setup plan expired or source changed; prepare a fresh review');
  return plan;
}
export async function recheckDeliveryPlan(plan: DeliverySetupPlan, cookie: string, transport?: ProductTransport, inventoryDependencies?: InventoryDependencies) {
  const installed = await inspectDeliveryInstallation(plan.request, inventoryDependencies);
  if (digest(installed.proof) !== digest(plan.installation) || digest(await currentDeliveryAuthority(plan.request, installed.proof, cookie, transport)) !== digest(plan.authority) || digest(await deliveryPhysicalProof(plan.request, installed.proof, installed.protectedPaths)) !== digest(plan.physical)) throw new Error('Installation, permissions or physical source/staging authority changed after review');
  return installed;
}
