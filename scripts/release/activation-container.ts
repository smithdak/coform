import { assertTemporalServiceLaunchAllowed } from '../recovery/temporal-operation-records.js';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { validatedActivatedService } from '../recovery/activation-service.js';
import { activationDigest } from '../recovery/activation-state.js';
import type { InstallationActivationPlan } from '../recovery/activation-plan.js';
import { restoredPath } from '../recovery/activation-inventory.js';
import { withRecoveryLocks } from '../recovery/authorize-targets.js';
import { containerEnvironment, inspectComposeContainer } from '../recovery/inventory-compose.js';
import { validateRecoveryInspection } from '../recovery/inventory.js';
import { assertNoOpenSourceFiles } from '../recovery/postgres.js';
import { bounded, canonical, command, digest, privateDirectory, readRegular, sha256, writePrivate, type Limits } from './common.js';
import { ReleaseImageReceiptSchema, verifyBuiltRelease } from './image.js';
import { ReleaseManifestSchema } from './package.js';
import { readUpgradeRecord, writeUpgradeRecord } from './upgrade-record.js';
import { ContainerExecutionSchema, ContainerVerificationSchema, ContainerRestartPlanSchema, ContainerRestartIntentSchema, ContainerRestartLaunchedSchema, ContainerRestartVerifiedSchema, containerEpochPath, readContainerExecutionHistory, timestampNanoseconds } from './activation-container-epochs.js';
import { ContainerStartGuardSchema, ContainerGuardProofSchema, assertGuardedStartProof, eventSince, guardPath, proveGuardedContainerStart, readContainerEventInterval, readRetainedContainerEventCursor, readContainerStartGuards, type ContainerGuardProof, type ContainerStartGuard } from './activation-container-guards.js';
import { assertSubscriptionActivationCurrent } from '../recovery/subscription-activation.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const absolute = z.string().refine(path => isAbsolute(path) && resolve(path) === path && path !== '/' && !/[,\x00-\x1f\x7f]/.test(path));
const serviceSchema = z.enum(['api', 'runner', 'realtime', 'workflow']);
const requestSchema = z.strictObject({ version: z.literal(1), service: serviceSchema, staged: absolute, releasePackage: absolute, directory: absolute, reviewer: z.string().trim().min(1).max(300) });
const mountSchema = z.strictObject({ source: absolute, target: absolute, writable: z.boolean(), identity: z.string(), mode: z.number().int(), uid: z.number().int() });
const planPayload = z.strictObject({
  version: z.literal(1), operationId: z.uuid(), request: requestSchema, service: serviceSchema, activationPlanDigest: hash, configurationDigest: hash,
  generationId: z.uuid(), release: ReleaseImageReceiptSchema, name: z.string(), environment: z.record(z.string(), z.string()),
  mounts: z.array(mountSchema).min(1).max(3), command: z.array(z.string()).length(4),
  endpoint: z.string().url().nullable(), network: z.literal('host'), temporaryStorage: z.literal('private-16MiB-noexec-tmpfs-at-/tmp'),
  runtimeDecision: z.literal('explicit-reviewed-image-runtime; host-recovery-runtime-remains-pinned'),
  scope: z.literal('core-container-launch; current-inventory-required-for-repeat-recovery'),
});
export const ContainerActivationPlanSchema = planPayload.extend({ digest: hash }).superRefine((value, context) => { const { digest: expected, ...payload } = value; if (digest(payload) !== expected) context.addIssue({ code: 'custom', message: 'Container activation plan digest mismatch' }); });
export type ContainerActivationPlan = z.infer<typeof ContainerActivationPlanSchema>;
export type ContainerActivationRequest = z.infer<typeof requestSchema>;
const launchedSchema = ContainerExecutionSchema;
export const ContainerActivationVerificationSchema = ContainerVerificationSchema;
type Options = { limits: Limits; inspectProcesses?: typeof assertNoOpenSourceFiles };
const tmpfs = { '/tmp': 'rw,noexec,nosuid,nodev,size=16m,mode=1777' };
const within = (parent: string, path: string) => path === parent || path.startsWith(parent + '/');
const selection = (plan: ContainerActivationPlan) => ({ version: 1, service: plan.service, activationPlanDigest: plan.activationPlanDigest, planDigest: plan.digest, directory: plan.request.directory });
const selectionPath = (plan: ContainerActivationPlan) => join(plan.request.staged, `CONTAINER-SELECTED-${plan.service}.json`);
function sourceInspectionOptions(activation: InstallationActivationPlan) {
  return { requireStopped: true, ...(activation.subscription ? { subscriptionRetirement: { operationId: activation.subscription.retirement.operationId, metadataDigest: activation.subscription.retirement.metadataDigest, destinationDirectory: activation.subscription.restoration.destination.directory } } : {}) };
}
async function assertSelected(plan: ContainerActivationPlan, limits: Limits) {
  if (digest(JSON.parse((await readUpgradeRecord(selectionPath(plan), 100_000, limits)).toString())) !== digest(selection(plan))) throw new Error('This generation selected a different container launch for the service');
}
async function exists(path: string) { try { await lstat(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; } }
async function docker(directory: string, args: string[], limits: Limits) {
  const config = await mkdtemp(join(directory, '.docker-client-'));
  try { return await command('docker', ['--host', 'unix:///var/run/docker.sock', '--config', config, ...args], limits); }
  finally { await rm(config, { recursive: true }); }
}
async function imageEnvironment(directory: string, image: string, limits: Limits) {
  const result = z.array(z.object({ Id: z.literal(image), Config: z.object({ Env: z.array(z.string()) }) })).length(1).parse(JSON.parse((await docker(directory, ['image', 'inspect', image], limits)).toString()));
  const entries = result[0]!.Config.Env.map(value => { const equals = value.indexOf('='); if (equals < 1) throw new Error('Image environment is malformed'); return [value.slice(0, equals), value.slice(equals + 1)] as const; });
  if (new Set(entries.map(([key]) => key)).size !== entries.length) throw new Error('Image environment repeats a key');
  return Object.fromEntries(entries);
}
async function mount(source: string, writable: boolean) {
  await canonical(source); const value = await lstat(source);
  if (!value.isDirectory() || value.uid !== process.getuid?.() || value.mode & 0o022) throw new Error('Container mount must be a canonical operator-owned directory without other writers');
  return { source, target: source, writable, identity: `${value.dev}:${value.ino}`, mode: value.mode, uid: value.uid };
}
async function hostWebDigest(directory: string, limits: Limits) {
  const entries: { path: string; bytes: number; sha256: string }[] = []; let total = 0, seen = 0;
  async function visit(path: string) {
    bounded(limits); await canonical(path); const value = await lstat(path);
    if (++seen > 10_000) throw new Error('Reviewed web output exceeds its entry bound');
    if (value.isDirectory()) for (const name of await readdir(path)) await visit(join(path, name));
    else { const bytes = await readRegular(path, 100_000_000 - total, limits); total += bytes.length; entries.push({ path: relative(directory, path), bytes: bytes.length, sha256: sha256(bytes) }); }
  }
  await visit(directory); return digest(entries.sort((a, b) => a.path.localeCompare(b.path)));
}
function assertEvidenceLocation(request: ContainerActivationRequest, plan: InstallationActivationPlan) {
  const forbidden = [...plan.sourceConfiguration.roots.map(root => root.path), ...plan.sourceConfiguration.roots.map(root => restoredPath(plan.sourceConfiguration, request.staged, root.path)), request.releasePackage, plan.sourceApplication.directory, plan.previous.controlDirectory, plan.application.webDistDirectory, ...(plan.subscription ? [plan.subscription.restoration.destination.directory, plan.subscription.retirement.source.directory, plan.subscription.recovery.directory, plan.subscription.runner.directory, ...(plan.subscription.engineering ? [plan.subscription.engineering.directory, plan.subscription.engineering.prepared.directory] : [])] : [])];
  if (forbidden.some(path => within(path, request.directory) || within(request.directory, path))) throw new Error('Container launch evidence must be separate from source, release, control and restored runtime roots');
}
async function expectedPlan(request: ContainerActivationRequest, operationId: string, limits: Limits) {
  bounded(limits);
  if (process.platform !== 'linux' || process.getuid?.() !== 1000 || process.getgid?.() !== 1000) throw new Error('Container successor launch currently requires the reviewed Linux UID/GID 1000 profile');
  const { plan, selected } = await validatedActivatedService(request.staged, request.service, limits);
  const release = await verifyBuiltRelease(request.releasePackage, limits);
  const manifest = ReleaseManifestSchema.parse(JSON.parse((await readRegular(join(request.releasePackage, 'SOURCE-MANIFEST.json'), 8_000_000, limits)).toString()));
  if (manifest.digest !== release.sourceDigest || manifest.lockfileDigest !== plan.application.lockfileDigest || manifest.sourceFiles.length !== plan.application.sourceFiles || manifest.sourceBytes !== plan.application.sourceBytes || release.verification.revision !== plan.application.revision || release.verification.webDigest !== await hostWebDigest(plan.application.webDistDirectory, limits)) throw new Error('Container release source, lockfile or built web differs from the activated application');
  const mounts = [await mount(plan.replacement.controlDirectory, false)];
  const dataKey = request.service === 'api' ? 'COFORM_ARTIFACT_DIR' : request.service === 'runner' ? 'COFORM_RUNNER_DATA_DIR' : undefined;
  if (dataKey) {
    const data = selected.environment[dataKey], component = request.service === 'api' ? 'artifacts' : 'runner';
    if (!data || !plan.sourceConfiguration.roots.some(root => root.components.includes(component) && within(restoredPath(plan.sourceConfiguration, request.staged, root.path), data))) throw new Error('Service data mount is outside its restored component binding');
    mounts.push(await mount(data, true));
  }
  if (request.service === 'api') mounts.push(await mount(plan.application.webDistDirectory, false));
  const credentialDirectory = selected.environment['COFORM_SUBSCRIPTION_DATA_DIR'];
  if (credentialDirectory || selected.environment['COFORM_SUBSCRIPTION_CONFIG']) {
    if (request.service !== 'runner' || !plan.subscription || credentialDirectory !== plan.subscription.restoration.destination.directory || activationDigest(JSON.parse(selected.environment['COFORM_SUBSCRIPTION_CONFIG'] ?? 'null')) !== activationDigest(plan.subscription.runner.configuration)) throw new Error('Container subscription authority differs from reviewed fresh owner selection');
    await assertSubscriptionActivationCurrent(plan.subscription, { ...limits, maxBytes: plan.request.maxDatabaseBytes, maxEntities: plan.request.maxDatabaseEntries });
    const privateStore = await mount(credentialDirectory, true);
    if (privateStore.mode & 0o077) throw new Error('Subscription credentials require a private operator-owned mount');
    mounts.push(privateStore);
  }
  for (const selected of mounts) if (mounts.some(other => other !== selected && (within(other.source, selected.source) || within(selected.source, other.source)))) throw new Error('Container runtime mounts overlap');
  assertEvidenceLocation(request, plan);
  const environment: Record<string, string> = { ...await imageEnvironment(request.directory, release.imageId, limits), ...selected.environment, TSX_DISABLE_CACHE: '1' };
  if (Object.entries(environment).some(([key, value]) => !/^[A-Z][A-Z0-9_]*$/.test(key) || /[\r\n\0]/.test(value)) || environment['COFORM_INSTALLATION_MAINTENANCE']) throw new Error('Container service requires exact single-line compiled authority without maintenance overrides');
  const listener = request.service === 'api' ? { host: 'API_HOST', port: 'API_PORT' } : request.service === 'runner' ? { host: 'COFORM_RUNNER_HOST', port: 'COFORM_RUNNER_PORT' } : request.service === 'realtime' ? { host: 'REALTIME_HOST', port: 'REALTIME_PORT' } : undefined;
  const endpoint = listener ? `http://127.0.0.1:${environment[listener.port]}` : null;
  if (listener && (environment[listener.host] !== '127.0.0.1' || endpoint !== plan.request.endpoints[request.service as 'api' | 'runner' | 'realtime'] || Number(environment[listener.port]) < 1024)) throw new Error('Container listener differs from reviewed activation');
  return planPayload.parse({ version: 1, operationId, request, service: request.service, activationPlanDigest: activationDigest(plan), configurationDigest: plan.configuration.digest, generationId: plan.replacement.generationId, release, name: `coform-recovered-${request.service}-${operationId}`, environment, mounts: mounts.sort((a, b) => a.target.localeCompare(b.target)), command: ['pnpm', '--filter', selected.packageName, 'start'], endpoint, network: 'host', temporaryStorage: 'private-16MiB-noexec-tmpfs-at-/tmp', runtimeDecision: 'explicit-reviewed-image-runtime; host-recovery-runtime-remains-pinned', scope: 'core-container-launch; current-inventory-required-for-repeat-recovery' });
}

/** A private review artifact only. It verifies both launch contracts separately;
 * the host recovery runtime is never replaced or reinterpreted as the image. */
export async function prepareContainerActivation(input: ContainerActivationRequest, limits: Limits) {
  const request = requestSchema.parse(input); bounded(limits);
  const activated = await validatedActivatedService(request.staged, request.service, limits); assertEvidenceLocation(request, activated.plan);
  await privateDirectory(dirname(request.directory));
  if (!await exists(request.directory)) await mkdir(request.directory, { mode: 0o700 });
  await privateDirectory(request.directory);
  return withRecoveryLocks([join(request.staged, `container-${request.service}.lock`), join(request.directory, 'container.lock')], async held => {
    const path = join(request.directory, 'CONTAINER-PLAN.json');
    if (await exists(path)) { const prior = await readContainerActivationPlan(request.directory, limits); if (digest(prior.request) !== digest(request)) throw new Error('Container launch directory belongs to another request'); await assertContainerActivationPlan(prior, limits); held(); await writeUpgradeRecord(selectionPath(prior), selection(prior)); return prior; }
    const payload = await expectedPlan(request, randomUUID(), limits), plan = ContainerActivationPlanSchema.parse({ ...payload, digest: digest(payload) });
    if (await exists(selectionPath(plan))) throw new Error('This generation already has a reviewed launch plan for the selected service; do not duplicate or replay it');
    held(); bounded(limits); await writeUpgradeRecord(path, plan); await writeUpgradeRecord(selectionPath(plan), selection(plan)); return plan;
  }, limits);
}
export async function readContainerActivationPlan(directory: string, limits: Limits) {
  await privateDirectory(directory);
  const plan = ContainerActivationPlanSchema.parse(JSON.parse((await readUpgradeRecord(join(directory, 'CONTAINER-PLAN.json'), 1_000_000, limits)).toString()));
  if (plan.request.directory !== directory) throw new Error('Container launch plan changed location'); return plan;
}
async function assertContainerActivationPlan(plan: ContainerActivationPlan, limits: Limits) {
  const expected = await expectedPlan(plan.request, plan.operationId, limits);
  if (digest(expected) !== plan.digest) throw new Error('Container source, runtime, lifecycle, authority or physical mounts changed after review');
}
const intent = (plan: ContainerActivationPlan) => ({ version: 1, planDigest: plan.digest, operationId: plan.operationId, name: plan.name, imageId: plan.release.imageId, action: 'start-once; no-automatic-replay' });
async function ownedContainer(plan: ContainerActivationPlan, limits: Limits, observeUncertainExecution = false) {
  await assertSelected(plan, limits);
  const started = JSON.parse((await readUpgradeRecord(join(plan.request.directory, 'CONTAINER-STARTED.json'), 100_000, limits)).toString());
  if (digest(started) !== digest(intent(plan))) throw new Error('Container start intent differs from its reviewed plan');
  const actual = await inspectComposeContainer(plan.name, limits), createdPath = join(plan.request.directory, 'CONTAINER-CREATED.json');
  if (await exists(createdPath)) {
    const created = z.strictObject({ version: z.literal(1), planDigest: z.literal(plan.digest), containerId: hash }).parse(JSON.parse((await readUpgradeRecord(createdPath, 100_000, limits)).toString()));
    if (actual.Id !== created.containerId) throw new Error('The recorded successor container was replaced');
  }
  if (actual.Name !== '/' + plan.name || actual.Image !== plan.release.imageId || actual.Config.Labels?.['coform.recovery.launch'] !== plan.digest || actual.Config.Labels?.['coform.recovery.operation'] !== plan.operationId || actual.Config.User !== 'node' || actual.Config.WorkingDir !== '/app' || actual.Config.Entrypoint?.length || digest(actual.Config.Cmd) !== digest(plan.command) || digest(containerEnvironment(actual)) !== digest(plan.environment) || actual.HostConfig.Privileged || actual.HostConfig.ReadonlyRootfs !== true || actual.HostConfig.NetworkMode !== 'host' || Object.keys(actual.HostConfig.PortBindings).length || digest(actual.HostConfig.RestartPolicy) !== digest({ Name: 'no', MaximumRetryCount: 0 }) || digest(actual.HostConfig.CapDrop) !== digest(['ALL']) || digest(actual.HostConfig.SecurityOpt) !== digest(['no-new-privileges']) || digest(actual.HostConfig.Tmpfs) !== digest(tmpfs) || actual.Mounts.some(mount => mount.Type === 'tmpfs' ? mount.Destination !== '/tmp' || !mount.RW : mount.Type !== 'bind') || digest(actual.Mounts.filter(mount => mount.Type !== 'tmpfs').map(mount => ({ source: mount.Source, target: mount.Destination, writable: mount.RW })).sort((a, b) => a.target.localeCompare(b.target))) !== digest(plan.mounts.map(({ source, target, writable }) => ({ source, target, writable })))) throw new Error('Successor container differs from its exact reviewed launch configuration');
  for (const expected of plan.mounts) if (digest(await mount(expected.source, expected.writable)) !== digest(expected)) throw new Error('Successor physical mount identity changed');
  if (!observeUncertainExecution && await exists(join(plan.request.directory, 'CONTAINER-LAUNCHED.json'))) {
    const launched = await readLaunched(plan, limits);
    if (launched.containerId !== actual.Id || launched.startedAt !== await observedStart(plan, actual.Id, limits)) throw new Error('The recorded successor container was restarted outside its recorded execution authority');
  }
  return actual;
}
async function observedStart(plan: ContainerActivationPlan, id: string, limits: Limits) {
  const records = z.array(z.object({ Id: z.literal(id), State: z.object({ StartedAt: z.string() }) })).length(1).parse(JSON.parse((await docker(plan.request.directory, ['inspect', '--type', 'container', id], limits)).toString()));
  return records[0]!.State.StartedAt;
}
async function readLaunched(plan: ContainerActivationPlan, limits: Limits) {
  return (await readContainerExecutionHistory(plan.request.directory, plan.digest, limits)).current;
}
async function listenerUnused(endpoint: string) {
  const server = createServer(); await new Promise<void>((resolve, reject) => { server.once('error', () => reject(new Error('Successor service listen port is already in use'))); server.listen(Number(new URL(endpoint).port), '127.0.0.1', resolve); });
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
async function assertNeverStarted(plan: ContainerActivationPlan, id: string, limits: Limits) {
  const records = z.array(z.object({ Id: z.literal(id), RestartCount: z.literal(0), State: z.object({ Status: z.literal('created'), Pid: z.literal(0), StartedAt: z.literal('0001-01-01T00:00:00Z') }) })).length(1);
  if (!records.safeParse(JSON.parse((await docker(plan.request.directory, ['inspect', '--type', 'container', id], limits)).toString())).success) throw new Error('Only the exact recorded never-started container can continue; exited or uncertain execution cannot replay');
}
export async function startContainerActivation(input: { directory: string; acceptedPlanDigest: string; continueCreated?: boolean }, options: Options & { afterCreated?: () => Promise<void>; afterStarted?: () => Promise<void> }) {
  const plan = await readContainerActivationPlan(input.directory, options.limits);
  return withRecoveryLocks([join(input.directory, 'container.lock')], async held => {
    if (input.acceptedPlanDigest !== plan.digest) throw new Error('Explicit acceptance of the exact container launch plan is required');
    await assertSelected(plan, options.limits);
    await assertTemporalServiceLaunchAllowed(plan.request.staged, options.limits);
    const started = await exists(join(input.directory, 'CONTAINER-STARTED.json'));
    let priorGuardProof: ContainerGuardProof | undefined;
    if (started && !input.continueCreated) throw new Error('Container start intent already exists; inspect or stop it without replaying startup');
    if (!started && input.continueCreated) throw new Error('Continue-created requires an existing recorded start intent');
    if (started) {
      if (!await exists(join(input.directory, 'CONTAINER-CREATED.json'))) throw new Error('An interrupted creation without a durable container ID permits observation and stop only');
      const recorded = await ownedContainer(plan, options.limits); await assertNeverStarted(plan, recorded.Id, options.limits);
      const guards = await startGuards(plan, recorded.Id, options.limits);
      if (guards.length) priorGuardProof = await observeGuard(plan, guards.at(-1)!, options.limits, 0);
    }
    for (const expected of plan.mounts) if (digest(await mount(expected.source, expected.writable)) !== digest(expected)) throw new Error('Container physical mounts changed after review');
    await assertContainerActivationPlan(plan, options.limits);
    const { plan: activation } = await validatedActivatedService(plan.request.staged, plan.service, options.limits);
    async function quiescent() {
      await validateRecoveryInspection(activation.sourceConfiguration, options.limits, sourceInspectionOptions(activation));
      await (options.inspectProcesses ?? assertNoOpenSourceFiles)(plan.mounts.filter(mount => mount.writable).map(mount => mount.source), options.limits);
      if (plan.endpoint) await listenerUnused(plan.endpoint);
    }
    await quiescent(); held(); bounded(options.limits);
    let id: string;
    if (started) {
      id = (await ownedContainer(plan, options.limits)).Id; await assertNeverStarted(plan, id, options.limits);
      held(); await writeUpgradeRecord(join(input.directory, 'CONTAINER-CONTINUED.json'), { version: 1, planDigest: plan.digest, containerId: id, decision: 'explicit-acceptance-of-exact-never-started-container' });
    } else {
      await writeUpgradeRecord(join(input.directory, 'CONTAINER-STARTED.json'), intent(plan));
      const environmentFile = join(input.directory, `environment-${randomUUID()}.private`);
      try {
        await writePrivate(environmentFile, Object.entries(plan.environment).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}\n`).join(''));
        const args = ['create', '--pull', 'never', '--name', plan.name, '--label', `coform.recovery.launch=${plan.digest}`, '--label', `coform.recovery.operation=${plan.operationId}`, '--user', 'node', '--workdir', '/app', '--read-only', '--tmpfs', '/tmp:' + tmpfs['/tmp'], '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--network', 'host', '--env-file', environmentFile];
        for (const mount of plan.mounts) args.push('--mount', `type=bind,src=${mount.source},dst=${mount.target}${mount.writable ? '' : ',readonly'}`);
        held(); id = (await docker(input.directory, [...args, plan.release.imageId, ...plan.command], options.limits)).toString().trim();
        const candidate = await ownedContainer(plan, options.limits); if (candidate.Id !== id || candidate.State.Status !== 'created') throw new Error('Successor creation identity or stopped state differs');
        held(); await writeUpgradeRecord(join(input.directory, 'CONTAINER-CREATED.json'), { version: 1, planDigest: plan.digest, containerId: id });
      } finally { await rm(environmentFile, { force: true }); }
      await options.afterCreated?.(); // Fixture-only crash boundary; no CLI hook.
    }
    await validatedActivatedService(plan.request.staged, plan.service, options.limits); await quiescent();
    const ready = await ownedContainer(plan, options.limits); if (ready.Id !== id) throw new Error('Successor changed before its one allowed start');
    await assertNeverStarted(plan, id, options.limits);
    const state = await executionState(plan, id, options.limits);
    const guard = await publishStartGuard(plan, state, options.limits, held, undefined, priorGuardProof);
    await assertNeverStarted(plan, id, options.limits); held(); bounded(options.limits); await docker(input.directory, ['start', id], options.limits);
    await options.afterStarted?.(); // Fixture-only lost response/publication boundary.
    const proof = await observeGuard(plan, guard, options.limits, 1);
    await ownedContainer(plan, options.limits, true);
    if (await observedStart(plan, id, options.limits) !== proof.startedAt) throw new Error('Container changed before its guarded start could be published');
    const launched = launchedSchema.parse({ version: 1, planDigest: plan.digest, containerId: id, startedAt: proof.startedAt, guardDigest: guard.digest });
    held(); await writeUpgradeRecord(join(input.directory, 'CONTAINER-OBSERVED.json'), { version: 1, planDigest: plan.digest, containerId: id, proof });
    held(); await writeUpgradeRecord(join(input.directory, 'CONTAINER-LAUNCHED.json'), launched);
    return { planDigest: plan.digest, containerId: id, endpoint: plan.endpoint, status: 'starting', scope: plan.scope };
  }, options.limits);
}
export async function inspectContainerActivation(directory: string, limits: Limits) {
  const plan = await readContainerActivationPlan(directory, limits);
  const history = await exists(join(directory, 'CONTAINER-LAUNCHED.json')) ? await readContainerExecutionHistory(directory, plan.digest, limits) : undefined;
  const uncertain = Boolean(history?.pending?.intent && !history.pending.launched), actual = await ownedContainer(plan, limits, uncertain);
  return { planDigest: plan.digest, containerId: actual.Id, state: actual.State.Status, endpoint: plan.endpoint, scope: plan.scope, ...(uncertain ? { execution: 'uncertain; observe-start-or-stop-only' } : {}) };
}
export async function stopContainerActivation(directory: string, limits: Limits) {
  const plan = await readContainerActivationPlan(directory, limits);
  return withRecoveryLocks([join(directory, 'container.lock')], async held => {
    const history = await exists(join(directory, 'CONTAINER-LAUNCHED.json')) ? await readContainerExecutionHistory(directory, plan.digest, limits) : undefined;
    const uncertain = Boolean(history?.pending?.intent && !history.pending.launched);
    let actual = await ownedContainer(plan, limits, uncertain);
    if (!['created', 'exited', 'dead'].includes(actual.State.Status)) { held(); await docker(directory, ['stop', '--time', plan.service === 'realtime' ? '20' : '10', actual.Id], limits); actual = await ownedContainer(plan, limits, uncertain); }
    if (!['created', 'exited', 'dead'].includes(actual.State.Status)) throw new Error('Successor service did not stop');
    const observed = await observedStart(plan, actual.Id, limits);
    const epoch = history?.epochs.findLast(item => item.launched || item.intent && observed !== item.plan.previousStartedAt);
    const receipt = { version: 1, planDigest: plan.digest, containerId: actual.Id, stopped: true };
    const path = epoch ? containerEpochPath(directory, epoch.plan.epoch, 'STOPPED') : join(directory, 'CONTAINER-STOPPED.json');
    // An uncertain stop remains historical truth after observation; do not
    // rewrite it as if its execution had been known at the time of stopping.
    held(); if (!await exists(path)) await writeUpgradeRecord(path, epoch ? { ...receipt, epochPlanDigest: epoch.plan.digest, startedAt: observed, execution: uncertain ? 'uncertain' : 'observed' } : receipt); return receipt;
  }, limits);
}
export async function verifyContainerActivation(directory: string, limits: Limits) {
  const plan = await readContainerActivationPlan(directory, limits);
  return withRecoveryLocks([join(directory, 'container.lock')], async held => {
    await assertContainerActivationPlan(plan, limits); const actual = await ownedContainer(plan, limits);
    const history = await readContainerExecutionHistory(directory, plan.digest, limits), launched = history.current;
    if (history.pending && !history.pending.launched) throw new Error('Container restart has no durable execution observation');
    if (launched.containerId !== actual.Id) throw new Error('Successor launch receipt belongs to another container');
    if (actual.State.Status !== 'running') throw new Error('Successor service must be running to prove readiness');
    const { plan: activation } = await validatedActivatedService(plan.request.staged, plan.service, limits);
    const signal = AbortSignal.any([AbortSignal.timeout(Math.max(1, Math.min(5000, limits.deadline - Date.now()))), ...(limits.signal ? [limits.signal] : [])]);
    let readiness: string;
    if (plan.service === 'api' || plan.service === 'runner') {
      const health = await fetch(plan.endpoint! + (plan.service === 'api' ? '/api/health' : '/health'), { signal, redirect: 'error' });
      const expected = plan.service === 'api' ? { status: 'healthy', service: 'coform-api' } : { status: 'healthy' };
      if (health.status !== 200 || digest(await health.json()) !== digest(expected)) throw new Error('Successor service did not prove normal active health');
      readiness = 'active-health-and-new-service-authority';
    } else {
      // Readiness logs come from the byte-verified application, not from image
      // verification authority. No provider or business job is run as a probe.
      const lines = (await docker(directory, ['logs', '--since', launched.startedAt, '--tail', '1000', actual.Id], limits)).toString().split('\n');
      const expected = plan.service === 'realtime' ? { event: 'realtime.ready', port: Number(new URL(plan.endpoint!).port) } : { event: 'workflow-worker.ready', taskQueue: activation.configuration.dispatcher.taskQueue, namespace: activation.configuration.dispatcher.namespace, consumerId: activation.configuration.dispatcher.consumerId };
      if (!lines.some(line => { try { return digest(JSON.parse(line)) === digest(expected); } catch { return false; } })) throw new Error('Successor service has not reported its exact activated readiness binding');
      readiness = 'bound-ready-event-and-new-service-authority';
    }
    const authority = await fetch(activation.request.endpoints.api + `/api/internal/dispatchers/${activation.configuration.dispatcher.consumerId}`, { signal, redirect: 'error', headers: { authorization: `Bearer ${plan.environment['COFORM_SERVICE_TOKEN']}` } });
    await authority.body?.cancel(); if (authority.status !== 200) throw new Error('Successor service did not recognize the exact activated service authority');
    const after = await ownedContainer(plan, limits); if (after.Id !== actual.Id || after.State.Status !== 'running') throw new Error('Successor service changed during readiness verification');
    await validatedActivatedService(plan.request.staged, plan.service, limits);
    const receipt = ContainerActivationVerificationSchema.parse({ version: 1, planDigest: plan.digest, containerId: actual.Id, imageId: plan.release.imageId, activationPlanDigest: plan.activationPlanDigest, activeGenerationId: plan.generationId, service: plan.service, startedAt: launched.startedAt, health: readiness, scope: plan.scope });
    const epoch = history.epochs.at(-1);
    held(); bounded(limits); await writeUpgradeRecord(epoch ? containerEpochPath(directory, epoch.plan.epoch, 'VERIFIED') : join(directory, 'CONTAINER-VERIFIED.json'), epoch ? ContainerRestartVerifiedSchema.parse({ version: 1, epochPlanDigest: epoch.plan.digest, verification: receipt }) : receipt); return receipt;
  }, limits);
}

/** Read-only current-source observation. It requires the durable Docker ID but
 * deliberately permits an already-retired generation for later offline backup. */
export async function inspectRecordedContainerActivation(directory: string, limits: Limits) {
  const plan = await readContainerActivationPlan(directory, limits);
  if (!await exists(join(directory, 'CONTAINER-CREATED.json'))) throw new Error('Current inventory requires a durably recorded successor container ID');
  const actual = await ownedContainer(plan, limits);
  if ((await readContainerExecutionHistory(directory, plan.digest, limits)).pending) throw new Error('Current inventory requires a fully verified latest container execution');
  return { plan, actual };
}

export async function readContainerActivationVerification(directory: string, limits: Limits) {
  const { plan, actual } = await inspectRecordedContainerActivation(directory, limits);
  const history = await readContainerExecutionHistory(directory, plan.digest, limits), launched = history.current;
  const receipt = history.verification;
  if (!receipt) throw new Error('Container execution has no readiness receipt');
  if (receipt.planDigest !== plan.digest || receipt.containerId !== actual.Id || receipt.containerId !== launched.containerId || receipt.startedAt !== launched.startedAt || receipt.imageId !== plan.release.imageId || receipt.activationPlanDigest !== plan.activationPlanDigest || receipt.activeGenerationId !== plan.generationId || receipt.service !== plan.service || receipt.scope !== plan.scope) throw new Error('Container readiness receipt differs from its recorded launch');
  return receipt;
}

async function executionState(plan: ContainerActivationPlan, id: string, limits: Limits) {
  const schema = z.array(z.object({ Id: z.literal(id), Created: z.string(), RestartCount: z.literal(0), State: z.object({ Status: z.string(), Running: z.boolean(), Paused: z.boolean(), Restarting: z.boolean(), Pid: z.number().int(), StartedAt: z.string(), FinishedAt: z.string() }).passthrough() })).length(1);
  return schema.parse(JSON.parse((await docker(plan.request.directory, ['inspect', '--type', 'container', id], limits)).toString()))[0]!;
}
function assertStoppedExecution(value: Awaited<ReturnType<typeof executionState>>) {
  if (value.State.Status !== 'exited' || value.State.Running || value.State.Paused || value.State.Restarting || value.State.Pid !== 0) throw new Error('A reviewed restart requires the exact previous process to be stopped');
}
type RestartPlan = z.infer<typeof ContainerRestartPlanSchema>;
const startGuards = (plan: ContainerActivationPlan, id: string, limits: Limits, epoch?: RestartPlan) => readContainerStartGuards(plan.request.directory, { planDigest: plan.digest, containerId: id, epochPlanDigest: epoch?.digest ?? null }, limits, epoch?.epoch);
async function observeGuard(plan: ContainerActivationPlan, guard: ContainerStartGuard, limits: Limits, starts: 0 | 1) {
  const before = await executionState(plan, guard.containerId, limits);
  if (before.Created !== guard.createdAt || starts === 0 && digest(before.State) !== guard.stateDigest) throw new Error('Container changed from its exact guarded state');
  const events = await readContainerEventInterval(args => docker(plan.request.directory, args, limits), eventSince(guard.cursor.timeNano));
  const proof = proveGuardedContainerStart(guard, before.State.StartedAt, events, starts);
  if (digest(await executionState(plan, guard.containerId, limits)) !== digest(before)) throw new Error('Container execution changed during lifecycle observation');
  return proof;
}
async function publishStartGuard(plan: ContainerActivationPlan, state: Awaited<ReturnType<typeof executionState>>, limits: Limits, held: () => void, epoch?: RestartPlan, previousProof?: ContainerGuardProof) {
  const guards = await startGuards(plan, state.Id, limits, epoch), previous = guards.at(-1);
  if (previous ? previousProof?.guardDigest !== previous.digest || previousProof.targetStarts.length !== 0 || previous.stateDigest !== digest(state.State) : previousProof) throw new Error('A new start guard requires exact immutable no-effect continuation proof');
  const cursor = await readRetainedContainerEventCursor(args => docker(plan.request.directory, args, limits));
  if (digest(await executionState(plan, state.Id, limits)) !== digest(state)) throw new Error('Container changed across pre-start cursor capture');
  const payload = { version: 1, sequence: guards.length + 1, planDigest: plan.digest, containerId: state.Id, epochPlanDigest: epoch?.digest ?? null, previousGuardDigest: previous?.digest ?? null, previousNoEffectProof: previousProof ?? null, stateDigest: digest(state.State), createdAt: state.Created, previousStartedAt: state.State.StartedAt, previousFinishedAt: state.State.FinishedAt, observedAt: new Date().toISOString(), cursor };
  const guard = ContainerStartGuardSchema.parse({ ...payload, digest: digest(payload) });
  held(); bounded(limits); await writeUpgradeRecord(guardPath(plan.request.directory, guard.sequence, epoch?.epoch), guard);
  if (digest(await executionState(plan, state.Id, limits)) !== digest(state)) throw new Error('Container changed immediately before the guarded start effect');
  return guard;
}
async function restartPreflight(plan: ContainerActivationPlan, options: Options) {
  await assertTemporalServiceLaunchAllowed(plan.request.staged, options.limits);
  await assertContainerActivationPlan(plan, options.limits);
  const { plan: activation } = await validatedActivatedService(plan.request.staged, plan.service, options.limits);
  await validateRecoveryInspection(activation.sourceConfiguration, options.limits, sourceInspectionOptions(activation));
  await (options.inspectProcesses ?? assertNoOpenSourceFiles)(plan.mounts.filter(mount => mount.writable).map(mount => mount.source), options.limits);
  if (plan.endpoint) await listenerUnused(plan.endpoint);
}

/** Planning never starts a process. Workers retain the original journal,
 * dispatcher and attempt authority; restarting cannot adopt old worker identity
 * or grant permission to replay an uncertain invocation. */
export async function prepareContainerRestart(input: { directory: string; reviewer: string }, options: Options) {
  const plan = await readContainerActivationPlan(input.directory, options.limits);
  return withRecoveryLocks([join(input.directory, 'container.lock')], async held => {
    await assertContainerActivationPlan(plan, options.limits);
    const actual = await ownedContainer(plan, options.limits), history = await readContainerExecutionHistory(input.directory, plan.digest, options.limits);
    if (history.pending) {
      if (history.pending.plan.reviewer !== input.reviewer) throw new Error('A different reviewed restart is already pending');
      return history.pending.plan;
    }
    await readContainerActivationVerification(input.directory, options.limits);
    const state = await executionState(plan, actual.Id, options.limits); assertStoppedExecution(state);
    await restartPreflight(plan, options);
    const after = await executionState(plan, actual.Id, options.limits); assertStoppedExecution(after);
    if (digest(state) !== digest(after)) throw new Error('Stopped container changed while preparing restart');
    const payload = { version: 1, epoch: history.epochs.length + 1, planDigest: plan.digest, containerId: actual.Id, service: plan.service, previousExecutionDigest: digest(history.current), previousVerificationDigest: digest(history.verification), previousStartedAt: history.current.startedAt, previousFinishedAt: state.State.FinishedAt, stoppedStateDigest: digest(state.State), reviewer: input.reviewer, decision: 'restart-exact-stopped-service; preserve-data-and-authority; no-worker-replay' };
    const result = ContainerRestartPlanSchema.parse({ ...payload, digest: digest(payload) });
    held(); bounded(options.limits); await writeUpgradeRecord(containerEpochPath(input.directory, result.epoch, 'PLAN'), result); return result;
  }, options.limits);
}

export async function restartContainerActivation(input: { directory: string; acceptedRestartDigest: string; continueUnstarted?: boolean }, options: Options & { afterIntent?: () => Promise<void>; afterStarted?: () => Promise<void> }) {
  const plan = await readContainerActivationPlan(input.directory, options.limits);
  return withRecoveryLocks([join(input.directory, 'container.lock')], async held => {
    const history = await readContainerExecutionHistory(input.directory, plan.digest, options.limits), epoch = history.pending;
    if (!epoch || epoch.plan.digest !== input.acceptedRestartDigest || epoch.launched) throw new Error('Explicit acceptance of the pending, unobserved restart plan is required');
    if (epoch.intent && !input.continueUnstarted) throw new Error('Restart intent already exists; observe its result without replay, or explicitly prove it never started');
    if (!epoch.intent && input.continueUnstarted) throw new Error('Continue-restart requires an existing accepted intent');
    let priorGuardProof: ContainerGuardProof | undefined;
    if (epoch.intent) {
      const guards = await startGuards(plan, epoch.plan.containerId, options.limits, epoch.plan);
      if (!guards.length) throw new Error('An interrupted restart without a pre-start guard cannot gain continuation authority');
      priorGuardProof = await observeGuard(plan, guards.at(-1)!, options.limits, 0);
    }
    await restartPreflight(plan, options);
    const actual = await ownedContainer(plan, options.limits), state = await executionState(plan, actual.Id, options.limits); assertStoppedExecution(state);
    if (actual.Id !== epoch.plan.containerId || digest(state.State) !== epoch.plan.stoppedStateDigest) throw new Error('Container stopped state differs from the reviewed restart');
    if (epoch.intent) {
      held(); await writeUpgradeRecord(containerEpochPath(input.directory, epoch.plan.epoch, 'CONTINUED'), { version: 1, epochPlanDigest: epoch.plan.digest, decision: 'explicit-complete-history-proof-of-no-start-effect' });
    } else {
      held(); await writeUpgradeRecord(containerEpochPath(input.directory, epoch.plan.epoch, 'INTENT'), ContainerRestartIntentSchema.parse({ version: 1, epochPlanDigest: epoch.plan.digest, acceptedAt: new Date().toISOString(), action: 'start-exact-container-once' }));
    }
    await restartPreflight(plan, options);
    const final = await ownedContainer(plan, options.limits), finalState = await executionState(plan, final.Id, options.limits); assertStoppedExecution(finalState);
    if (final.Id !== actual.Id || digest(finalState.State) !== epoch.plan.stoppedStateDigest) throw new Error('Container changed immediately before its accepted restart');
    const guard = await publishStartGuard(plan, finalState, options.limits, held, epoch.plan, priorGuardProof);
    await options.afterIntent?.(); // Fixture-only interruption after intent and guard, before the start effect.
    await ownedContainer(plan, options.limits);
    if (digest(await executionState(plan, actual.Id, options.limits)) !== digest(finalState)) throw new Error('Container changed immediately before the guarded restart effect');
    held(); bounded(options.limits); await docker(input.directory, ['start', actual.Id], options.limits); await options.afterStarted?.();
    const proof = await observeGuard(plan, guard, options.limits, 1);
    await ownedContainer(plan, options.limits, true);
    if (await observedStart(plan, actual.Id, options.limits) !== proof.startedAt) throw new Error('Container changed before its guarded restart could be published');
    const execution = launchedSchema.parse({ version: 1, planDigest: plan.digest, containerId: actual.Id, startedAt: proof.startedAt, guardDigest: guard.digest });
    if (timestampNanoseconds(execution.startedAt) <= timestampNanoseconds(epoch.plan.previousStartedAt)) throw new Error('Docker did not report a new restart execution');
    const receipt = ContainerRestartLaunchedSchema.parse({ version: 1, epochPlanDigest: epoch.plan.digest, execution });
    held(); await writeUpgradeRecord(containerEpochPath(input.directory, epoch.plan.epoch, 'OBSERVED'), { version: 1, planDigest: plan.digest, containerId: actual.Id, epochPlanDigest: epoch.plan.digest, proof });
    held(); await writeUpgradeRecord(containerEpochPath(input.directory, epoch.plan.epoch, 'LAUNCHED'), receipt);
    return { planDigest: plan.digest, restartDigest: epoch.plan.digest, epoch: epoch.plan.epoch, containerId: actual.Id, startedAt: execution.startedAt, status: 'starting' };
  }, options.limits);
}

/** Observe a lost Docker response/publication. This operation never calls
 * docker start and refuses when the exact guarded event interval is absent. */
export async function observeContainerStart(input: { directory: string; acceptedDigest: string }, limits: Limits, options: { afterObserved?: () => Promise<void> } = {}) {
  const plan = await readContainerActivationPlan(input.directory, limits);
  return withRecoveryLocks([join(input.directory, 'container.lock')], async held => {
    if (!await exists(join(input.directory, 'CONTAINER-CREATED.json'))) throw new Error('Start observation requires the original durable container ID');
    const actual = await ownedContainer(plan, limits, true);
    const history = await exists(join(input.directory, 'CONTAINER-LAUNCHED.json')) ? await readContainerExecutionHistory(input.directory, plan.digest, limits) : undefined;
    const epoch = history?.pending;
    if (history && (!epoch?.intent || epoch.launched) || input.acceptedDigest !== (epoch?.plan.digest ?? plan.digest)) throw new Error('Observation requires explicit acceptance of the exact pending start intent');
    const startedAt = await observedStart(plan, actual.Id, limits);
    if (epoch && (startedAt === epoch.plan.previousStartedAt || timestampNanoseconds(startedAt) < timestampNanoseconds(epoch.intent!.acceptedAt))) throw new Error('The pending restart has no provable new execution');
    const guards = await startGuards(plan, actual.Id, limits, epoch?.plan), guard = guards.at(-1);
    if (!guard) throw new Error('Old execution without a pre-start guard cannot gain observation authority');
    const execution = launchedSchema.parse({ version: 1, planDigest: plan.digest, containerId: actual.Id, startedAt, guardDigest: guard.digest });
    const observedPath = epoch ? containerEpochPath(input.directory, epoch.plan.epoch, 'OBSERVED') : join(input.directory, 'CONTAINER-OBSERVED.json');
    let proof: ContainerGuardProof;
    if (await exists(observedPath)) {
      const prior = z.strictObject({ version: z.literal(1), planDigest: z.literal(plan.digest), containerId: z.literal(actual.Id), ...(epoch ? { epochPlanDigest: z.literal(epoch.plan.digest) } : {}), proof: ContainerGuardProofSchema }).parse(JSON.parse((await readUpgradeRecord(observedPath, 100_000, limits)).toString()));
      proof = prior.proof;
      assertGuardedStartProof(guard, proof, startedAt);
    } else proof = await observeGuard(plan, guard, limits, 1);
    // Full image verification emits many Docker archive events. Capture proof
    // first, then certify only after all current authority/execution checks.
    await assertContainerActivationPlan(plan, limits);
    const { plan: activation } = await validatedActivatedService(plan.request.staged, plan.service, limits);
    await validateRecoveryInspection(activation.sourceConfiguration, limits, sourceInspectionOptions(activation));
    await ownedContainer(plan, limits, true);
    if (await observedStart(plan, actual.Id, limits) !== startedAt) throw new Error('Container changed before its observation could be published');
    const observed = { version: 1, planDigest: plan.digest, containerId: actual.Id, ...(epoch ? { epochPlanDigest: epoch.plan.digest } : {}), proof };
    held(); bounded(limits); await writeUpgradeRecord(epoch ? containerEpochPath(input.directory, epoch.plan.epoch, 'OBSERVED') : join(input.directory, 'CONTAINER-OBSERVED.json'), observed);
    await options.afterObserved?.(); // Fixture-only interrupted observation publication.
    held(); await writeUpgradeRecord(epoch ? containerEpochPath(input.directory, epoch.plan.epoch, 'LAUNCHED') : join(input.directory, 'CONTAINER-LAUNCHED.json'), epoch ? ContainerRestartLaunchedSchema.parse({ version: 1, epochPlanDigest: epoch.plan.digest, execution }) : execution);
    return { planDigest: plan.digest, containerId: actual.Id, startedAt, effect: 'observed-without-starting', epoch: epoch?.plan.epoch ?? 0 };
  }, limits);
}
