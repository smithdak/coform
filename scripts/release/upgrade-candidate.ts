import { readUpgradeRecord, writeUpgradeRecord as writeReceipt } from './upgrade-record.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { captureSourceInventory } from '../recovery/archive.js';
import { withRecoveryLocks } from '../recovery/authorize-targets.js';
import { ComposeContainerSchema, containerEnvironment, inspectComposeContainer } from '../recovery/inventory-compose.js';
import { bounded, command, digest, readRegular, writePrivate, type Limits } from './common.js';
import { verifyBuiltRelease } from './image.js';
import { assertUpgradeOriginalAuthority, captureUpgradeEntityContent, captureUpgradeSchema, captureUpgradeSourceDatabase, proveUpgradeSourceUnchanged, readUpgradeCheckpoint, readUpgradePlan, upgradeFileExists, upgradeSourceAdapter, type UpgradeOperationOptions } from './upgrade-checkpoint.js';
import { assertUpgradeForwardPreservation } from './upgrade-compatibility.js';
import { type UpgradePlan, upgradeInspection } from './upgrade-plan.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const intentPayload = z.strictObject({
  version: z.literal(1), operationId: z.uuid(), planDigest: hash, checkpointDigest: hash,
  name: z.string(), imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  environment: z.record(z.string(), z.string()), command: z.array(z.string()),
  mounts: z.array(z.strictObject({ source: z.string(), target: z.string(), writable: z.boolean() })),
  network: z.string(), port: z.number().int(), sourceContainerId: hash,
  temporaryStorage: z.literal('private-16MiB-noexec-tmpfs-at-/tmp'),
  rollback: z.literal('closed-until-complete-unchanged-state-proof'),
});
export const UpgradeCandidateIntentSchema = intentPayload.extend({ digest: hash }).superRefine((value, context) => { const { digest: expected, ...payload } = value; if (digest(payload) !== expected) context.addIssue({ code: 'custom', message: 'Candidate intent digest mismatch' }); });
export type UpgradeCandidateIntent = z.infer<typeof UpgradeCandidateIntentSchema>;

async function docker(directory: string, args: string[], limits: Limits) {
  const configuration = await mkdtemp(join(directory, '.docker-client-'));
  try { return await command('docker', ['--host', 'unix:///var/run/docker.sock', '--config', configuration, ...args], limits); }
  finally { await rm(configuration, { recursive: true }); }
}
async function readIntent(plan: UpgradePlan, limits: Limits): Promise<UpgradeCandidateIntent> {
  const intent = UpgradeCandidateIntentSchema.parse(JSON.parse((await readUpgradeRecord(join(plan.request.directory, 'CANDIDATE-STARTED.json'), 5_000_000, limits)).toString()));
  const checkpoint = await readUpgradeCheckpoint(plan, limits);
  if (intent.operationId !== plan.operationId || intent.planDigest !== plan.digest || intent.checkpointDigest !== checkpoint.digest || intent.name !== `coform-upgrade-${plan.operationId}` || intent.imageId !== plan.candidate.image.imageId || intent.port !== plan.request.candidateApiPort) throw new Error('Candidate intent belongs to another upgrade');
  return intent;
}
async function ownedCandidate(plan: UpgradePlan, intent: UpgradeCandidateIntent, limits: Limits) {
  const actual = await inspectComposeContainer(intent.name, limits), ports = actual.HostConfig.PortBindings['3001/tcp'];
  const createdFile = join(plan.request.directory, 'CANDIDATE-CREATED.json');
  if (await upgradeFileExists(createdFile)) {
    const created = z.strictObject({ version: z.literal(1), intentDigest: z.literal(intent.digest), containerId: hash }).parse(JSON.parse((await readUpgradeRecord(createdFile, 100_000, limits)).toString()));
    if (created.containerId !== actual.Id) throw new Error('The durably identified upgrade candidate was replaced');
  }
  if (actual.Name !== '/' + intent.name || actual.Image !== intent.imageId || actual.Config.Labels?.['coform.upgrade.operation'] !== plan.operationId || actual.Config.Labels?.['coform.upgrade.intent'] !== intent.digest || actual.Config.User !== 'node' || actual.Config.WorkingDir !== '/app' || actual.Config.Entrypoint?.length || digest(actual.Config.Cmd) !== digest(intent.command) || digest(containerEnvironment(actual)) !== digest(intent.environment) || actual.HostConfig.Privileged || actual.HostConfig.ReadonlyRootfs !== true || actual.HostConfig.NetworkMode !== intent.network || digest(actual.HostConfig.CapDrop) !== digest(['ALL']) || digest(actual.HostConfig.SecurityOpt) !== digest(['no-new-privileges']) || digest(actual.HostConfig.Tmpfs) !== digest({ '/tmp': 'rw,noexec,nosuid,nodev,size=16m,mode=1777' }) || ports?.length !== 1 || ports[0]!.HostIp !== '127.0.0.1' || ports[0]!.HostPort !== String(intent.port) || Object.keys(actual.HostConfig.PortBindings).length !== 1 || actual.Mounts.some(mount => mount.Type === 'tmpfs' && (mount.Destination !== '/tmp' || !mount.RW)) || digest(actual.Mounts.filter(mount => mount.Type !== 'tmpfs').map(mount => ({ source: mount.Source, target: mount.Destination, writable: mount.RW })).sort((a, b) => a.target.localeCompare(b.target))) !== digest(intent.mounts)) throw new Error('Candidate container differs from its immutable image, maintenance environment or exact private launch intent');
  return actual;
}

/** Starts only a separate loopback maintenance API. Original services remain
 * selected, stopped and untouched. Intent publication is the rollback boundary;
 * interruption never causes an automatic restart or uncertain intent replay. */
export async function startUpgradeCandidate(input: { directory: string; acceptedCheckpointDigest: string }, options: UpgradeOperationOptions & { afterCandidateCreated?: () => Promise<void> }) {
  const plan = await readUpgradePlan(input.directory, options.limits);
  return withRecoveryLocks([join(input.directory, 'upgrade.lock')], async held => {
    if (await upgradeFileExists(join(input.directory, 'CANDIDATE-STARTED.json'))) throw new Error('Candidate start already has an immutable intent; inspect or stop that candidate instead of replaying startup');
    const checkpoint = await readUpgradeCheckpoint(plan, options.limits);
    if (checkpoint.digest !== input.acceptedCheckpointDigest) throw new Error('Explicit acceptance of the complete pre-start checkpoint is required');
    if (digest(await verifyBuiltRelease(plan.request.candidatePackage, options.limits)) !== digest(plan.candidate.image)) throw new Error('Candidate release evidence changed');
    await proveUpgradeSourceUnchanged(plan, checkpoint, options);
    const inspection = await upgradeInspection(plan.sourceConfiguration, options.limits), source = ComposeContainerSchema.parse(JSON.parse((await readRegular(join(inspection.selection.directory, 'container-api.json'), 10_000_000, options.limits)).toString()));
    const environment: Record<string, string> = { ...containerEnvironment(source), COFORM_INSTALLATION_MAINTENANCE: 'true', TSX_DISABLE_CACHE: '1' };
    if (environment['API_HOST'] !== '0.0.0.0' || Number(environment['API_PORT'] ?? 3001) !== 3001 || source.HostConfig.PortBindings['3001/tcp']?.some(binding => Number(binding.HostPort) === plan.request.candidateApiPort) || Object.values(environment).some(value => /[\r\n\0]/.test(value))) throw new Error('Candidate requires the standard internal API listener, a separate review port, and single-line environment values');
    const mounts = source.Mounts.map(mount => {
      if (!['bind', 'volume'].includes(mount.Type) || /[,\r\n\0]/.test(mount.Source + mount.Destination)) throw new Error('Candidate cannot represent an original durable mount safely');
      return { source: mount.Source, target: mount.Destination, writable: mount.RW };
    }).sort((a, b) => a.target.localeCompare(b.target));
    const payload = intentPayload.parse({ version: 1, operationId: plan.operationId, planDigest: plan.digest, checkpointDigest: checkpoint.digest, name: `coform-upgrade-${plan.operationId}`, imageId: plan.candidate.image.imageId, environment, command: source.Config.Cmd, mounts, network: source.HostConfig.NetworkMode, port: plan.request.candidateApiPort, sourceContainerId: source.Id, temporaryStorage: 'private-16MiB-noexec-tmpfs-at-/tmp', rollback: 'closed-until-complete-unchanged-state-proof' });
    const intent = UpgradeCandidateIntentSchema.parse({ ...payload, digest: digest(payload) });
    const environmentFile = join(input.directory, 'candidate.environment');
    await writePrivate(environmentFile, Object.entries(environment).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}\n`).join(''));
    held(); bounded(options.limits); await writeReceipt(join(input.directory, 'CANDIDATE-STARTED.json'), intent);
    const args = ['create', '--pull', 'never', '--name', intent.name, '--label', `coform.upgrade.operation=${plan.operationId}`, '--label', `coform.upgrade.intent=${intent.digest}`, '--user', 'node', '--workdir', '/app', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--network', intent.network, '--publish', `127.0.0.1:${intent.port}:3001`, '--env-file', environmentFile];
    for (const mount of mounts) args.push('--mount', `type=bind,src=${mount.source},dst=${mount.target}${mount.writable ? '' : ',readonly'}`);
    args.push(intent.imageId, ...intent.command); held();
    const id = (await docker(input.directory, args, options.limits)).toString().trim();
    const candidate = await ownedCandidate(plan, intent, options.limits);
    if (candidate.Id !== id || candidate.State.Status !== 'created') throw new Error('Candidate creation identity or stopped state differs');
    await writeReceipt(join(input.directory, 'CANDIDATE-CREATED.json'), { version: 1, intentDigest: intent.digest, containerId: id });
    held(); await assertUpgradeOriginalAuthority(plan, options);
    await upgradeSourceAdapter(plan, options).checkQuiescence(plan.sourceConfiguration);
    // Deterministic interruption rehearsal hook; no production CLI flag exposes it.
    await options.afterCandidateCreated?.();
    held(); await docker(input.directory, ['start', id], options.limits);
    return { operationId: plan.operationId, containerId: id, endpoint: `http://127.0.0.1:${intent.port}`, status: 'maintenance-starting', rollback: intent.rollback };
  }, options.limits);
}

export async function inspectUpgradeCandidate(directory: string, limits: Limits) {
  const plan = await readUpgradePlan(directory, limits), intent = await readIntent(plan, limits), candidate = await ownedCandidate(plan, intent, limits);
  return { operationId: plan.operationId, containerId: candidate.Id, state: candidate.State.Status, endpoint: `http://127.0.0.1:${intent.port}`, rollback: intent.rollback };
}

/** An explicit stop targets only the exact upgrade-owned candidate, even when
 * the start command was interrupted after Docker creation. Never stops originals. */
export async function stopUpgradeCandidate(directory: string, limits: Limits) {
  const plan = await readUpgradePlan(directory, limits);
  return withRecoveryLocks([join(directory, 'upgrade.lock')], async held => {
    const intent = await readIntent(plan, limits); let candidate = await ownedCandidate(plan, intent, limits);
    if (!['created', 'exited', 'dead'].includes(candidate.State.Status)) { held(); await docker(directory, ['stop', '--time', '10', candidate.Id], limits); candidate = await ownedCandidate(plan, intent, limits); }
    if (!['created', 'exited', 'dead'].includes(candidate.State.Status)) throw new Error('Candidate did not stop; original-release recovery remains closed');
    const receipt = { version: 1, planDigest: plan.digest, intentDigest: intent.digest, containerId: candidate.Id, stopped: true };
    held(); await writeReceipt(join(directory, 'CANDIDATE-STOPPED.json'), receipt);
    return receipt;
  }, limits);
}

/** Healthy maintenance API plus unchanged authority/accounting/operations is a
 * forward-compatibility observation only. Stop the candidate before comparing
 * canonical data. Workers, traffic and original containers remain untouched. */
export async function verifyUpgradeCandidate(directory: string, options: UpgradeOperationOptions & { afterCandidateStopped?: () => Promise<void> }) {
  const plan = await readUpgradePlan(directory, options.limits), intent = await readIntent(plan, options.limits);
  const candidate = await ownedCandidate(plan, intent, options.limits);
  const endpoint = `http://127.0.0.1:${intent.port}`;
  const healthReceipt = { version: 1, planDigest: plan.digest, intentDigest: intent.digest, containerId: candidate.Id, protocol: 1, ready: false, authBusinessStreamingClosed: true };
  const healthPath = join(directory, 'CANDIDATE-HEALTH.json');
  if (await upgradeFileExists(healthPath)) {
    if (digest(JSON.parse((await readUpgradeRecord(healthPath, 100_000, options.limits)).toString())) !== digest(healthReceipt)) throw new Error('Retained maintenance health proof belongs to a different candidate');
  } else {
    if (candidate.State.Status !== 'running') throw new Error('Maintenance candidate must be running for its first health proof');
    const signal = AbortSignal.any([AbortSignal.timeout(Math.max(1, Math.min(5000, options.limits.deadline - Date.now()))), ...(options.limits.signal ? [options.limits.signal] : [])]);
    const health = await fetch(endpoint + '/api/health', { signal, redirect: 'error' });
    if (health.status !== 200 || digest(await health.json()) !== digest({ status: 'healthy', service: 'coform-api', maintenance: true, ready: false, maintenanceProtocol: 1 })) throw new Error('Candidate did not prove the explicit maintenance health protocol');
    for (const path of ['/api/auth/session', '/api/bootstrap', '/api/events']) {
      const response = await fetch(endpoint + path, { signal, redirect: 'error' });
      if (response.status !== 503 || (await response.json() as { error?: { code?: string } }).error?.code !== 'INSTALLATION_MAINTENANCE') throw new Error('Candidate exposed a business, authentication or streaming route during maintenance');
    }
    bounded(options.limits); await writeReceipt(healthPath, healthReceipt);
  }
  await stopUpgradeCandidate(directory, options.limits);
  await options.afterCandidateStopped?.(); // Deterministic fixture interruption; never exposed by the CLI.
  return withRecoveryLocks([join(directory, 'upgrade.lock')], async held => {
    const checkpoint = await readUpgradeCheckpoint(plan, options.limits); await assertUpgradeOriginalAuthority(plan, options);
    const adapter = upgradeSourceAdapter(plan, options); await adapter.checkQuiescence(plan.sourceConfiguration);
    const after = await captureUpgradeSourceDatabase(plan, options), entityContent = await captureUpgradeEntityContent(plan, options);
    if (digest(checkpoint.schema) !== digest(await captureUpgradeSchema(plan, options))) throw new Error('Candidate changed dumpable database schema; forward preservation review failed');
    assertUpgradeForwardPreservation(checkpoint.database, after, checkpoint.entityContentDigest, entityContent);
    if (digest(checkpoint.inventory) !== digest(await captureSourceInventory(plan.sourceConfiguration, options.limits))) throw new Error('Candidate changed captured operational files; forward review is required');
    const payload = { version: 1, planDigest: plan.digest, checkpointDigest: checkpoint.digest, intentDigest: intent.digest, containerId: candidate.Id, imageId: intent.imageId, health: 'maintenanceProtocol1-ready-false', routes: 'auth-business-streaming-closed', forwardPreservation: 'all-state-except-entity-updated-at-unchanged', postStateDigest: after.digest, originalRestoreBridge: after.digest === checkpoint.database.digest ? 'eligible-for-separate-proof' : 'refused-state-changed', reopening: 'requires-explicit-human-decision-and-reviewed-service-replacement' };
    const receipt = { ...payload, digest: digest(payload) };
    held(); await writeReceipt(join(directory, 'CANDIDATE-VERIFIED.json'), receipt); return receipt;
  }, options.limits);
}

export async function certifyOriginalReleaseRestore(directory: string, options: UpgradeOperationOptions) {
  const plan = await readUpgradePlan(directory, options.limits);
  return withRecoveryLocks([join(directory, 'upgrade.lock')], async held => {
    const intent = await readIntent(plan, options.limits), candidate = await ownedCandidate(plan, intent, options.limits);
    if (!['created', 'exited', 'dead'].includes(candidate.State.Status)) throw new Error('Stop the exact candidate before proving original-release restoration eligibility');
    if (await upgradeFileExists(join(directory, 'PROMOTION-APPROVED.json'))) throw new Error('Approval to replace original services permanently closes this pre-opening recovery bridge');
    const checkpoint = await readUpgradeCheckpoint(plan, options.limits); await proveUpgradeSourceUnchanged(plan, checkpoint, options);
    const payload = { version: 1, operationId: plan.operationId, planDigest: plan.digest, checkpointDigest: checkpoint.digest, intentDigest: intent.digest, candidateId: candidate.Id, attemptedImageId: intent.imageId, originalImageId: plan.current.image.imageId, archive: checkpoint.archive, archiveDigest: checkpoint.archiveDigest, originalRevision: plan.current.manifest.revision, databaseDigest: checkpoint.database.digest, inventoryDigest: digest(checkpoint.inventory), originalBinding: plan.sourceConfiguration.lifecycle!.binding, compatibility: 'complete-original-state-unchanged-before-reopening', next: 'original-release-full-restore-with-original-source-lineage; never-restart-old-image-against-mutated-state' };
    const receipt = { ...payload, digest: digest(payload) }; held(); await writeReceipt(join(directory, 'ORIGINAL-RELEASE-RESTORE.json'), receipt); return receipt;
  }, options.limits);
}
