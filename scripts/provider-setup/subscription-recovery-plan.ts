import { randomUUID } from 'node:crypto';
import { lstat, mkdir } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { ActorSchema, ChannelSchema, EngineeringConfigurationSchema, MembershipSchema, SubscriptionConnectionObservationSchema } from '../../packages/contracts/src/index.js';
import { createSubscriptionAuth, type SubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { OidcConfigurationSchema } from '../../apps/api/src/auth.js';
import { privateDirectory, readPrivate, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { canonical } from '../recovery/archive.js';
import { parseInventoryEnvironment, readInventoryFile } from '../recovery/inventory-common.js';
import { restoredPath } from '../recovery/activation-inventory.js';
import { activationDigest, type ActivationLimits } from '../recovery/activation-state.js';
import { inspectSubscriptionRecoveryContext, type SubscriptionRecoveryContext } from '../recovery/subscription-recovery.js';
import { readOperatorFile, readPreparedSubscription } from '../subscription-setup/prepare.js';
import { digest } from './plan.js';
import { subscriptionSetupSourceFingerprint } from './subscription-plan.js';
import { SubscriptionRecoveryEngineeringAuthoritySchema, SubscriptionRecoveryEngineeringPlanBodySchema, SubscriptionRecoveryEngineeringPlanSchema, SubscriptionRecoveryEngineeringRequestSchema, type SubscriptionRecoveryEngineeringPlan, type SubscriptionRecoveryEngineeringRequest } from './subscription-recovery-schema.js';

export type RecoveryEngineeringOptions = { password: string; limits: ActivationLimits; inspectProcesses?: NonNullable<Parameters<typeof inspectSubscriptionRecoveryContext>[1]['inspectProcesses']> };
/** Explicit test-only seams are retained as injected in every resulting plan. */
export type RecoveryEngineeringDependencies = {
  inspectContext?: typeof inspectSubscriptionRecoveryContext;
  auth?: Pick<SubscriptionAuth, 'observe' | 'accessToken'>;
};
const within = (parent: string, child: string) => child === parent || child.startsWith(`${parent}/`);
function check(options: RecoveryEngineeringOptions) { options.limits.signal?.throwIfAborted(); if (Date.now() >= options.limits.deadline) throw new Error('Recovered engineering preparation deadline expired'); }
function sourcePath(context: SubscriptionRecoveryContext, path: string) {
  const source = context.plan.sourceConfiguration, mount = source.mounts.find(value => within(value.runtimePath, path));
  const mapped = mount ? join(mount.hostPath, relative(mount.runtimePath, path)) : path;
  if (source.roots.some(root => within(root.path, path)) && mapped !== path) throw new Error('Ambiguous source engineering path');
  if (!source.roots.some(root => within(root.path, mapped))) throw new Error('Engineering source path is outside captured authority');
  return mapped;
}
async function sourceEnvironments(context: SubscriptionRecoveryContext, request: SubscriptionRecoveryEngineeringRequest, options: RecoveryEngineeringOptions) {
  const result: Record<'api' | 'engineering', Record<string, string | undefined>> = { api: {}, engineering: {} };
  const identities: Array<{ path: string; bytesDigest: string }> = []; let bytes = 0;
  for (const role of ['api', 'engineering'] as const) for (const path of request.environmentFiles[role]) {
    check(options);
    if (!context.plan.sourceConfiguration.configuration.environment.includes(path)) throw new Error('Selected engineering environment was not declared in source capture');
    const current = await readInventoryFile(sourcePath(context, path), options.limits);
    const archived = await readInventoryFile(restoredPath(context.plan.sourceConfiguration, context.plan.request.staged, path), options.limits);
    if ((bytes += Buffer.byteLength(current) + Buffer.byteLength(archived)) > 10_000_000) throw new Error('Selected engineering configuration exceeds its byte bound');
    const values = parseInventoryEnvironment(current), prior = parseInventoryEnvironment(archived);
    // The final compiler independently handles allowed service credential/path
    // translation. A changed engineering declaration needs another recovery.
    for (const key of ['COFORM_ENGINEERING_CONFIG', 'COFORM_SUBSCRIPTION_CONFIG', 'COFORM_SUBSCRIPTION_DATA_DIR']) {
      if (values[key] !== prior[key]) throw new Error('Current engineering declaration differs from the captured environment');
    }
    for (const [key, value] of Object.entries(values)) {
      if (result[role][key] !== undefined && result[role][key] !== value) throw new Error('Conflicting selected engineering environment values');
      result[role][key] = value;
    }
    identities.push({ path, bytesDigest: digest(current) });
  }
  return { values: result, digest: digest(identities) };
}
function currentMembers(context: SubscriptionRecoveryContext, request: SubscriptionRecoveryEngineeringRequest, issuer: string) {
  const entities = context.sourceSnapshot.entities;
  const ownerActor = entities.find(value => value.kind === 'actor' && value.id === request.ownerId), agentActor = entities.find(value => value.kind === 'actor' && value.id === request.agentId);
  if (!ownerActor || ActorSchema.parse(ownerActor.body).kind !== 'human' || !agentActor || ActorSchema.parse(agentActor.body).kind !== 'agent'
    || !context.sourceSnapshot.identities.some(value => value.actorId === request.ownerId && value.issuer === issuer)) throw new Error('Recovered engineering requires the current owner identity and scoped agent');
  const members = entities.filter(value => value.kind === 'membership').map(value => MembershipSchema.parse(value.body));
  const owner = members.find(value => value.actorId === request.ownerId && value.role === 'admin' && !value.revokedAt && digest(value.scope) === digest(request.scope));
  const agent = members.find(value => value.actorId === request.agentId && value.role === 'agent' && !value.revokedAt && digest(value.scope) === digest(request.scope));
  const channels = entities.filter(value => value.kind === 'channel').map(value => ChannelSchema.parse(value.body));
  if (!owner || !agent || !channels.some(value => !value.archivedAt && digest(value.scope) === digest(request.scope)
    && owner.channelIds.includes(value.id) && agent.channelIds.includes(value.id) && value.memberIds.includes(owner.actorId) && value.memberIds.includes(agent.actorId))) throw new Error('Recovered engineering owner and agent must share a current authorized channel');
  return SubscriptionRecoveryEngineeringAuthoritySchema.parse({ contextDigest: context.contextDigest, sourceSnapshotDigest: activationDigest(context.sourceSnapshot), owner, agent });
}
/** Re-reads actual stopped-source authority; never accepts a hash in lieu of
 * current memberships, identity, channel access or lifecycle verification. */
export async function readSubscriptionRecoveryAuthority(request: SubscriptionRecoveryEngineeringRequest, options: RecoveryEngineeringOptions, dependencies: RecoveryEngineeringDependencies = {}) {
  check(options);
  const context = await (dependencies.inspectContext ?? inspectSubscriptionRecoveryContext)(request.recovery, options);
  const environments = await sourceEnvironments(context, request, options);
  const oidc = OidcConfigurationSchema.parse(JSON.parse(environments.values.api.COFORM_OIDC_CONFIG ?? 'null'));
  const authority = currentMembers(context, request, oidc.issuer); check(options);
  return { context, environments, authority };
}
export function recoveryEngineeringAuth(plan: Pick<SubscriptionRecoveryEngineeringPlan, 'prepared'>, dependencies: RecoveryEngineeringDependencies = {}) {
  return dependencies.auth ?? createSubscriptionAuth({ directory: plan.prepared.credentialDirectory });
}
async function preparedSelection(request: SubscriptionRecoveryEngineeringRequest, context: SubscriptionRecoveryContext, dependencies: RecoveryEngineeringDependencies) {
  const configuration = await readPreparedSubscription(request.preparedSubscriptionDirectory);
  const environment = parseInventoryEnvironment(await readOperatorFile(join(request.preparedSubscriptionDirectory, 'engineering.env'), true));
  if (environment.COFORM_SUBSCRIPTION_DATA_DIR !== context.plan.request.targetCredentialDirectory || digest(JSON.parse(environment.COFORM_SUBSCRIPTION_CONFIG ?? 'null')) !== digest(configuration)) throw new Error('Engineering preparation must select the exact restored credential store');
  const selected = configuration.connections.filter(value => value.connection.ownerId === request.ownerId && value.bindings.some(binding => digest(binding.scope) === digest(request.scope) && binding.agentIds.includes(request.agentId) && binding.purposes.includes('engineering')));
  if (selected.length !== 1) throw new Error('Select exactly one fresh engineering account for this owner and scope');
  const connection = selected[0]!;
  const auth = dependencies.auth ?? createSubscriptionAuth({ directory: context.plan.request.targetCredentialDirectory });
  const current = SubscriptionConnectionObservationSchema.parse(await auth.observe({ ownerId: request.ownerId, connectionId: connection.connection.id }));
  if (current.status !== 'ready' || !current.planUsageEnabled || digest(current.connection) !== digest(connection.connection)) throw new Error('The recovered owner must complete fresh sign-in before engineering conformance');
  return { selected: connection, prepared: { configurationDigest: digest(configuration), manifestDigest: digest(await readOperatorFile(join(request.preparedSubscriptionDirectory, 'PREPARED.json'), true)), credentialDirectory: context.plan.request.targetCredentialDirectory } };
}
async function repositoryIdentity(rootPath: string, effectLockPath: string) {
  const paths = [rootPath, join(rootPath, '.git'), effectLockPath]; const identities = [];
  for (const [index, path] of paths.entries()) {
    await canonical(path, index < 2); const value = await lstat(path);
    if (value.uid !== process.getuid?.() || value.isSymbolicLink() || index === 2 && (!value.isFile() || value.nlink !== 1 || value.mode & 0o077)) throw new Error('Recovery repository physical authority changed');
    identities.push({ path, identity: `${value.dev}:${value.ino}` });
  }
  return digest(identities);
}
async function observedPlan(request: SubscriptionRecoveryEngineeringRequest, options: RecoveryEngineeringOptions, dependencies: RecoveryEngineeringDependencies) {
  const { context, environments, authority } = await readSubscriptionRecoveryAuthority(request, options, dependencies);
  const source = context.plan.sourceConfiguration;
  const configuration = EngineeringConfigurationSchema.parse(JSON.parse(environments.values.api.COFORM_ENGINEERING_CONFIG ?? 'null'));
  const workerPath = environments.values.engineering.COFORM_ENGINEERING_CONFIG;
  if (!workerPath || !source.configuration.engineering.includes(workerPath)) throw new Error('The exact captured engineering worker must be selected');
  const worker = EngineeringWorkerConfigSchema.parse(JSON.parse(await readInventoryFile(sourcePath(context, workerPath), options.limits)));
  const archived = EngineeringWorkerConfigSchema.parse(JSON.parse(await readInventoryFile(restoredPath(source, context.plan.request.staged, workerPath), options.limits)));
  if (digest(worker) !== digest(archived) || worker.installationId !== source.installationId) throw new Error('Current engineering worker differs from its captured identity');
  const repository = configuration.repositories.find(value => value.id === request.repositoryId), physical = worker.repositories.find(value => value.id === request.repositoryId);
  const previous = configuration.runtimes.find(value => value.id === request.previousRuntimeId), bound = worker.providers?.find(value => value.repositoryId === request.repositoryId && value.runtimeId === request.previousRuntimeId);
  if (!repository || !physical || !previous || !bound || digest(repository.scope) !== digest(request.scope) || digest(physical.scope) !== digest(request.scope) || digest(previous.scope) !== digest(request.scope)
    || repository.revision !== physical.revision || repository.baseCommit !== physical.baseCommit || previous.revision !== bound.runtimeRevision || previous.adapterVersion !== bound.adapterVersion
    || previous.adapterVersion !== 'openai-chatgpt-plan-brokered-files@1' || previous.profileVersion !== 'brokered-files@1'
    || !previous.provider || !('authentication' in previous.provider) || previous.provider.maxSteps < 3 || digest(previous.provider) !== digest(bound.provider)
    || previous.provider.connection.ownerId !== request.ownerId || worker.providers!.filter(value => value.runtimeId === previous.id).length !== 1
    || configuration.runtimes.some(value => value.id === request.runtimeId)) throw new Error('Recovery requires the exact existing subscription repository and one runtime binding, plus a fresh runtime identity');
  const { selected, prepared } = await preparedSelection(request, context, dependencies);
  if (selected.connection.id !== previous.provider.connection.id || selected.connection.revision <= previous.provider.connection.revision
    || !selected.bindings.some(value => digest(value.scope) === digest(request.scope) && value.agentIds.includes(request.agentId) && value.purposes.includes('engineering') && value.models.includes(previous.provider!.model))) throw new Error('Fresh engineering preparation must advance the captured account without broadening its scope or model');
  const provider = { ...previous.provider, connection: selected.connection };
  const repositoryProof = {
    sourceIdentityDigest: await repositoryIdentity(sourcePath(context, physical.rootPath), sourcePath(context, physical.effectLockPath)),
    restoredIdentityDigest: await repositoryIdentity(restoredPath(source, context.plan.request.staged, physical.rootPath), restoredPath(source, context.plan.request.staged, physical.effectLockPath)),
    configurationDigest: digest({ repository, physical }), pristineInventoryDigest: context.plan.pristine.inventoryDigest,
  };
  check(options);
  return { context, authority, prepared, provider, sourceConfiguration: configuration, sourceWorker: worker, sourceEnvironmentDigest: environments.digest, repository: repositoryProof };
}
export async function prepareSubscriptionRecoveryEngineering(input: { request: unknown; directory: string } & RecoveryEngineeringOptions, dependencies: RecoveryEngineeringDependencies = {}) {
  const request = SubscriptionRecoveryEngineeringRequestSchema.parse(input.request);
  const { context, ...observed } = await observedPlan(request, input, dependencies);
  const protectedPaths = [context.plan.request.archive, context.plan.request.staged, context.plan.request.directory, context.plan.request.sourceApplicationDirectory, context.plan.request.sourceWebDistDirectory,
    context.plan.request.targetCredentialDirectory, context.plan.sourceConfiguration.lifecycle!.binding.controlDirectory, context.plan.metadata.source.directory, request.preparedSubscriptionDirectory, ...context.plan.sourceConfiguration.roots.map(value => value.path)];
  if (resolve(input.directory) !== input.directory || input.directory === '/' || protectedPaths.some(path => within(path, input.directory) || within(input.directory, path))) throw new Error('Engineering certificate review must stay separate from protected recovery, credentials and configuration');
  const body = SubscriptionRecoveryEngineeringPlanBodySchema.parse({ version: 1, kind: 'subscription-recovery-engineering', operationId: randomUUID(), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    request, ...observed, sourceFingerprint: await subscriptionSetupSourceFingerprint(), authorityObservation: dependencies.inspectContext || dependencies.auth ? 'injected-recovery' : 'actual-recovery' });
  const plan = SubscriptionRecoveryEngineeringPlanSchema.parse({ ...body, digest: digest(body) });
  await privateDirectory(dirname(input.directory), false); await mkdir(input.directory, { mode: 0o700 }); await privateDirectory(input.directory, false);
  await writePrivate(join(input.directory, 'recovery-engineering-plan.json'), JSON.stringify(plan, null, 2) + '\n'); return plan;
}
export async function readSubscriptionRecoveryEngineeringPlan(directory: string) {
  await privateDirectory(directory, false);
  const plan = SubscriptionRecoveryEngineeringPlanSchema.parse(JSON.parse(await readPrivate(join(directory, 'recovery-engineering-plan.json'), 5_000_000)));
  if (Date.parse(plan.expiresAt) <= Date.now() || plan.sourceFingerprint !== await subscriptionSetupSourceFingerprint()) throw new Error('Recovered engineering plan expired or source changed');
  return plan;
}
export async function recheckSubscriptionRecoveryEngineeringPlan(plan: SubscriptionRecoveryEngineeringPlan, options: RecoveryEngineeringOptions, dependencies: RecoveryEngineeringDependencies = {}) {
  const observed = await observedPlan(plan.request, options, dependencies);
  for (const key of ['authority', 'prepared', 'provider', 'sourceConfiguration', 'sourceWorker', 'sourceEnvironmentDigest', 'repository'] as const) if (digest(observed[key]) !== digest(plan[key])) throw new Error('Reviewed engineering recovery authority changed');
  return observed;
}
