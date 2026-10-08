import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readPrivateRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { assertRetiredGeneration, createInstallationGuard } from '../../packages/installation/src/index.js';
import { inspectRecoveryApplication } from './activation-application.js';
import { readActivationPlan, type InstallationActivationPlan } from './activation-plan.js';
import { activationDigest } from './activation-state.js';
import { VerifiedReceiptSchema } from './activation.js';
import type { RecoveryInspectionLimits } from './archive.js';
import { superviseActivatedProcess } from './activation-service-process.js';
import { withRecoveryLocks } from './authorize-targets.js';
import { assertTemporalServiceLaunchAllowed } from './temporal-operation-records.js';
import { assertSubscriptionActivationCurrent } from './subscription-activation.js';

/** No fallback to the launcher's environment or old .env authority. The service
 * still performs its own production lifecycle guard before opening listeners. */
export async function validatedActivationAuthority(staged: string, callerLimits: RecoveryInspectionLimits = {}, options: { requireActive?: boolean } = {}) {
  const bounded = () => { callerLimits.signal?.throwIfAborted(); if (Date.now() >= (callerLimits.deadline ?? Infinity)) throw new Error('Activated service verification deadline expired'); };
  bounded();
  const plan = await readActivationPlan(staged);
  bounded();
  if (!plan || plan.request.staged !== staged) throw new Error('An immutable activated installation plan is required');
  const evidence = await readPrivateRecoveryRecord(join(staged, 'ACTIVATION-VERIFIED.json'));
  if (!evidence) throw new Error('Installation verification has not completed');
  const parsed = VerifiedReceiptSchema.parse(JSON.parse(evidence.toString('utf8')));
  const planDigest = activationDigest(plan);
  if (parsed.planDigest !== planDigest || parsed.configurationDigest !== plan.configuration.digest) throw new Error('Installation verification differs from its plan');
  const active = await readPrivateRecoveryRecord(join(plan.replacement.controlDirectory, 'generations', plan.replacement.generationId, 'active.json'));
  if (!active || activationDigest(JSON.parse(active.toString('utf8'))) !== activationDigest({ version: 1, operationId: plan.operationId, evidenceDigest: activationDigest(parsed) })) throw new Error('Replacement generation has not activated this exact verification');
  await assertRetiredGeneration(plan.previous, { version: 1, operationId: plan.operationId, evidenceDigest: planDigest });
  if (options.requireActive !== false) await createInstallationGuard(plan.replacement).assertActive();
  const limits = { maxEntities: plan.request.maxDatabaseEntries, maxBytes: plan.request.maxDatabaseBytes, deadline: Math.min(callerLimits.deadline ?? Infinity, Date.now() + Math.min(plan.request.timeoutMs, 60_000)), ...(callerLimits.signal ? { signal: callerLimits.signal } : {}) };
  if (activationDigest(await inspectRecoveryApplication({ directory: plan.application.directory, webDistDirectory: plan.application.webDistDirectory, limits })) !== activationDigest(plan.application)) throw new Error('Reviewed application release changed before service start');
  for (const file of plan.configuration.files) {
    bounded();
    const bytes = await readPrivateRecoveryRecord(join(staged, 'activation-configuration', file.relativePath));
    if (!bytes || activationDigest(JSON.parse(bytes.toString('utf8'))) !== activationDigest(JSON.parse(file.content))) throw new Error('Published service credentials or bindings changed');
  }
  bounded();
  return { plan, planDigest, evidence: parsed };
}

export async function validatedActivatedService(staged: string, name: string, callerLimits: RecoveryInspectionLimits = {}) {
  const { plan } = await validatedActivationAuthority(staged, callerLimits);
  const selected = plan.configuration.services.find(service => service.name === name);
  const directories: Record<string, string> = { api: 'api', runner: 'runner', workflow: 'workflow-worker', realtime: 'realtime', harness: 'harness', engineering: 'engineering-worker', delivery: 'delivery-worker' };
  if (!selected || !directories[name] || selected.packageName !== `@coform/${directories[name]}`) throw new Error('Service is not installed in this reviewed recovery profile');
  if (selected.environment['COFORM_SUBSCRIPTION_CONFIG'] || selected.environment['COFORM_SUBSCRIPTION_DATA_DIR']) {
    const authority = name === 'runner' ? plan.subscription?.runner : name === 'engineering' ? plan.subscription?.engineering?.prepared : undefined;
    if (!plan.subscription || !authority || selected.environment['COFORM_SUBSCRIPTION_DATA_DIR'] !== plan.subscription.restoration.destination.directory || activationDigest(JSON.parse(selected.environment['COFORM_SUBSCRIPTION_CONFIG'] ?? 'null')) !== activationDigest(authority.configuration)) throw new Error('Activated host subscription authority differs from its reviewed configuration');
    await assertSubscriptionActivationCurrent(plan.subscription, { maxEntities: plan.request.maxDatabaseEntries, maxBytes: plan.request.maxDatabaseBytes, deadline: Math.min(callerLimits.deadline ?? Infinity, Date.now() + Math.min(plan.request.timeoutMs, 60_000)), ...(callerLimits.signal ? { signal: callerLimits.signal } : {}) });
  }
  return { plan, selected, entrypoint: join(plan.application.directory, 'apps', directories[name]!, 'src', 'server.ts') };
}

export async function activatedService(staged: string, name: string): Promise<{ plan: InstallationActivationPlan; entrypoint: string; loader: string; environment: NodeJS.ProcessEnv }> {
  const { plan, selected, entrypoint } = await validatedActivatedService(staged, name);
  const require = createRequire(join(plan.application.directory, 'package.json'));
  return { plan, entrypoint, loader: require.resolve('tsx'), environment: { PATH: process.env['PATH'], LANG: 'C', ...selected.environment } };
}

export async function runActivatedService(staged: string, name: string): Promise<void> {
  await superviseActivatedProcess(async register => {
    // Serialize validation/spawn, not service lifetime. After spawn, the exact
    // cwd is visible to the Temporal controller's complete /proc writer check.
    await withRecoveryLocks([join(staged, '.temporal-operations.lock')], async held => {
      const service = await activatedService(staged, name);
      await assertTemporalServiceLaunchAllowed(staged, { deadline: Date.now() + 30_000 }); held();
      const child = spawn(service.plan.application.runtime.path, ['--import', service.loader, service.entrypoint], { cwd: service.plan.application.directory, env: service.environment, shell: false, stdio: 'inherit' });
      register(child, service.plan.replacement.shutdownTimeoutMs);
      await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', () => reject(new Error('Activated service could not start'))); });
    });
  });
}
