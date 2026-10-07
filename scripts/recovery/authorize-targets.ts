import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { z } from 'zod';
import { ScopeSchema } from '../../packages/contracts/src/index.js';
import { CandidatePublicationIntentSchema, DevelopmentIntegrationIntentSchema } from '../../packages/delivery/src/engineering-candidates.js';
import { physicalRepository } from '../../packages/delivery/src/engineering-git.js';
import { stagingOperationFingerprint } from '../../packages/delivery/src/staging.js';
import { digest, scopeDigest, syncDirectory } from '../../packages/delivery/src/shared.js';
import { createRestoreBindingAuthority, createRetiredTarget, gitRestoreAuthorityPath, gitRetirementPath, isRecoveryPublicationTemporary, readPrivateRecoveryRecord, readRestoreAuthority, recoverInterruptedRecoveryPublication, RestoreBindingAuthoritySchema, RetiredTargetSchema, stagingPhysicalLocation, stagingRestoreAuthorityPath, stagingRetirementPath, writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { assertRetiredGeneration, createInstallationGuard, InstallationBindingSchema } from '../../packages/installation/src/index.js';
import { canonical, RecoveryInventoryEntrySchema, verifyArchive } from './archive.js';
import type { RecoveryConfiguration, RecoveryInspectionLimits } from './archive.js';

export const SourceProgressionReviewSchema = z.strictObject({
  version: z.literal(1), operationId: z.string().uuid(), activationPlanDigest: z.string().regex(/^[a-f0-9]{64}$/),
  archiveDigest: z.string().regex(/^[a-f0-9]{64}$/), binding: InstallationBindingSchema,
  inventory: z.array(RecoveryInventoryEntrySchema).min(1).max(1_000_000), inventoryDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type SourceProgressionReview = z.infer<typeof SourceProgressionReviewSchema>;

const planSchema = z.strictObject({
  format: z.literal('coform-offline-cutover@1'), archiveDigest: z.string().regex(/^[a-f0-9]{64}$/), archiveId: z.string().uuid(), staged: z.string(),
  targets: z.array(z.strictObject({ lockPath: z.string(), fencePath: z.string(), authorityPath: z.string(), fence: RetiredTargetSchema, authority: RestoreBindingAuthoritySchema })).max(200),
  activation: z.strictObject({ format: z.literal('coform-target-cutover-committed@1'), archiveDigest: z.string(), archiveId: z.string(), staged: z.string(), authorizedAt: z.string(), operatorUid: z.number(), installationActivation: z.literal('pending') }),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  sourceReview: SourceProgressionReviewSchema.optional(),
});
type Plan = z.infer<typeof planSchema>;
const within = (parent: string, path: string) => path === parent || path.startsWith(parent + '/');
function ensure(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

function bounded(limits: RecoveryInspectionLimits) { limits.signal?.throwIfAborted(); ensure(Date.now() < (limits.deadline ?? Infinity), 'Target cutover deadline expired'); }

async function hashFile(path: string, maxBytes: number, limits: RecoveryInspectionLimits): Promise<string> {
  bounded(limits);
  await canonical(path, false); const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat(); ensure(before.size <= maxBytes, 'Cutover input exceeded its recorded bound');
    const hash = createHash('sha256'); let bytes = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) { bounded(limits); bytes += (chunk as Buffer).length; ensure(bytes <= maxBytes, 'Cutover input grew during verification'); hash.update(chunk); }
    const after = await file.stat(); ensure(bytes === before.size && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'Cutover input changed during verification');
    return hash.digest('hex');
  } finally { await file.close(); }
}

/** Hold the same kernel locks used by the original effectors until retirement is durable. */
export async function withRecoveryLocks<T>(paths: string[], action: (assertHeld: () => void, holderPids: number[]) => Promise<T>, limits: RecoveryInspectionLimits = {}): Promise<T> {
  const sorted = [...new Set(paths)].sort();
  const holders: ReturnType<typeof spawn>[] = []; let lost = false;
  const assertHeld = () => { bounded(limits); ensure(!lost && holders.every(holder => holder.exitCode === null && holder.signalCode === null), 'A source effect lock was lost; no cutover authority can be committed'); };
  async function acquire(index: number): Promise<T> {
    bounded(limits);
    const path = sorted[index]; if (!path) { assertHeld(); return action(assertHeld, holders.flatMap(holder => holder.pid ? [holder.pid] : [])); }
    await canonical(dirname(path), true);
    const handle = await open(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    try { const info = await handle.stat(); ensure(info.isFile() && info.nlink === 1 && info.uid === process.getuid?.() && (info.mode & 0o022) === 0, 'Source effect lock must be operator-owned and not writable by others'); } finally { await handle.close(); }
    const child = spawn('flock', ['--exclusive', '--timeout', '30', path, process.execPath, '-e', "process.stdout.write('locked\\n');process.stdin.resume()"], { cwd: dirname(path), stdio: ['pipe', 'pipe', 'ignore'] });
    holders.push(child); let releasing = false;
    const cancel = () => { lost = true; child.kill('SIGKILL'); };
    limits.signal?.addEventListener('abort', cancel, { once: true });
    const deadline = limits.deadline ? setTimeout(cancel, Math.max(1, limits.deadline - Date.now())) : undefined;
    child.once('exit', () => { if (!releasing) lost = true; });
    const closed = new Promise<void>(resolve => child.once('close', () => resolve())); child.stdin.on('error', () => {});
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Source effect lock acquisition timed out')), Math.min(35_000, Math.max(1, (limits.deadline ?? Infinity) - Date.now()))); let output = '';
        child.once('error', () => { clearTimeout(timer); reject(new Error('Source effect lock could not start')); });
        child.once('exit', () => { clearTimeout(timer); reject(new Error('Source effect lock ended before acquisition')); });
        child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); if (output.includes('locked\n')) { clearTimeout(timer); resolve(); } });
      });
      return await acquire(index + 1);
    } finally { if (deadline) clearTimeout(deadline); limits.signal?.removeEventListener('abort', cancel); releasing = true; child.stdin.end(); if (child.exitCode === null) child.kill('SIGTERM'); await closed; }
  }
  return acquire(0);
}

/** Operator-only data-target authorization. Does not activate API, Temporal or provider workers. */
export async function authorizeOfflineTargets(input: { archive: string; manifestSha256: string; staged: string; quiesced: boolean; checkQuiescence: (configuration: RecoveryConfiguration) => Promise<void>; sourceReview?: SourceProgressionReview; prepareOnly?: boolean; limits?: RecoveryInspectionLimits; afterRetirement?: (holderPids: number[]) => Promise<void> }): Promise<{ targets: number; planFingerprint: string; installationActivation: 'pending' }> {
  const limits = input.limits ?? {}; bounded(limits);
  ensure(input.quiesced, 'Offline target cutover requires explicit stopped-writer attestation');
  const manifest = await verifyArchive(input.archive, input.manifestSha256, limits); await canonical(input.staged, true);
  const sourceReview = input.sourceReview ? SourceProgressionReviewSchema.parse(input.sourceReview) : undefined;
  async function retiredSource() {
    if (!sourceReview) return;
    ensure(sourceReview.archiveDigest === input.manifestSha256 && JSON.stringify(sourceReview.binding) === JSON.stringify(manifest.configuration.lifecycle?.binding) && digest(JSON.stringify(sourceReview.inventory)) === sourceReview.inventoryDigest, 'Source progression review differs from the original installation and archive');
    const names = new Set(sourceReview.inventory.map(entry => entry.path));
    ensure(names.size === sourceReview.inventory.length && manifest.configuration.roots.every(root => names.has(`roots/${root.id}`)), 'Reviewed source inventory omits a captured root or duplicates state');
    for (const entry of sourceReview.inventory) ensure(manifest.configuration.roots.some(root => within(`roots/${root.id}`, entry.path)), 'Reviewed source inventory contains an unknown root');
    if (input.prepareOnly) await createInstallationGuard(sourceReview.binding).assertActive();
    else await assertRetiredGeneration(sourceReview.binding, { version: 1, operationId: sourceReview.operationId, evidenceDigest: sourceReview.activationPlanDigest });
  }
  await retiredSource();
  const stagedInfo = await lstat(input.staged); ensure(stagedInfo.uid === process.getuid?.() && (stagedInfo.mode & 0o077) === 0, 'Staged restore must remain private to its operator');
  const marker = JSON.parse(await readFile(join(input.staged, 'RESTORE-NOT-ACTIVATED.json'), 'utf8')) as { archiveId?: string; manifestSha256?: string };
  ensure(marker.archiveId === manifest.archiveId && marker.manifestSha256 === input.manifestSha256, 'Staged restore belongs to another archive');
  const mapped = (path: string, base: string) => {
    const root = manifest.configuration.roots.find(root => within(root.path, path)); ensure(root, 'Cutover path is outside the captured roots');
    return join(base, 'roots', root.id, relative(root.path, path));
  };
  const restored = (path: string) => mapped(path, input.staged);
  const archived = (path: string) => mapped(path, input.archive);
  const planPath = join(input.staged, 'CUTOVER-PLAN.json');
  await recoverInterruptedRecoveryPublication(planPath);
  const prior = await readPrivateRecoveryRecord(planPath);
  let plan: Plan;
  if (prior) {
    plan = planSchema.parse(JSON.parse(prior.toString('utf8'))); const { fingerprint, ...payload } = plan;
    ensure(digest(JSON.stringify(payload)) === fingerprint && plan.archiveDigest === input.manifestSha256 && plan.archiveId === manifest.archiveId && plan.staged === input.staged, 'Existing cutover plan has changed');
    ensure(JSON.stringify(plan.sourceReview) === JSON.stringify(sourceReview), 'Retry requires the exact reviewed source-progression decision');
  } else {
    await input.checkQuiescence(manifest.configuration);
    const targets: Plan['targets'] = []; const seen = new Set<string>(); const now = new Date().toISOString(); const operatorUid = process.getuid!();
    const activation: Plan['activation'] = { format: 'coform-target-cutover-committed@1', archiveDigest: input.manifestSha256, archiveId: manifest.archiveId, staged: input.staged, authorizedAt: now, operatorUid, installationActivation: 'pending' };
    const activationRecord = { path: join(input.staged, 'DATA-TARGETS-AUTHORIZED.json'), sha256: digest(JSON.stringify(activation) + '\n') };
    const engineering = await Promise.all(manifest.configuration.configuration.engineering.map(async path => EngineeringWorkerConfigSchema.parse(JSON.parse(await readFile(archived(path), 'utf8')))));
    const delivery = await Promise.all(manifest.configuration.configuration.delivery.map(async path => DeliveryWorkerConfigSchema.parse(JSON.parse(await readFile(archived(path), 'utf8')))));
    const journals = [...new Set([...engineering.map(config => config.candidateJournalRoot), ...delivery.flatMap(config => config.engineeringJournalRoot ? [config.engineeringJournalRoot] : [])])];
    for (const binding of [...engineering.flatMap(config => config.repositories), ...delivery.flatMap(config => config.repositories)].filter(binding => binding.effectLockPath)) {
      const key = `git:${binding.rootPath}`;
      if (seen.has(key)) {
        const previous = targets.find(target => target.authority.source.kind === 'git' && target.authority.source.location.rootPath === binding.rootPath)!;
        ensure(previous.authority.source.kind === 'git' && previous.authority.targetId === binding.id && previous.authority.revision === binding.revision && previous.authority.scopeDigest === scopeDigest(binding.scope) && previous.authority.source.location.configuredRef === binding.ref && previous.authority.source.location.effectLockPath === binding.effectLockPath, 'Shared physical repository has conflicting operator bindings');
        continue;
      }
      seen.add(key);
      const source = { kind: 'git' as const, location: await physicalRepository({ ...binding, effectLockPath: binding.effectLockPath! }) };
      const targetBinding = { ...binding, rootPath: restored(binding.rootPath), effectLockPath: restored(binding.effectLockPath!) };
      const targetRoot = await lstat(targetBinding.rootPath), targetGit = await lstat(restored(source.location.gitDirectory)), targetLock = await lstat(targetBinding.effectLockPath);
      const target = { kind: 'git' as const, location: { ...source.location, rootPath: targetBinding.rootPath, rootIdentity: `${targetRoot.dev}:${targetRoot.ino}`, gitDirectory: restored(source.location.gitDirectory), gitIdentity: `${targetGit.dev}:${targetGit.ino}`, effectLockPath: targetBinding.effectLockPath, effectLockIdentity: `${targetLock.dev}:${targetLock.ino}` } };
      const operations: { operationId: string; intentFingerprint: string }[] = [];
      for (const journal of journals) {
        const prefix = mapped(join(journal, scopeDigest(binding.scope), digest(binding.id)), input.archive) + '/';
        for (const entry of manifest.entries.filter(entry => entry.type === 'file' && join(input.archive, entry.path).startsWith(prefix))) {
          ensure(entry.size <= 2_000_000, 'Git intent exceeds its durable record bound');
          const record = JSON.parse(await readFile(join(input.archive, entry.path), 'utf8')) as { intent?: { kind?: string } };
          ensure(record.intent, 'A Git operation record is missing its original intent');
          const intent = record.intent.kind === 'candidate-publication' ? CandidatePublicationIntentSchema.parse(record.intent) : DevelopmentIntegrationIntentSchema.parse(record.intent);
          const { fingerprint, ...payload } = intent;
          ensure(digest(JSON.stringify(payload)) === fingerprint && intent.repositoryId === binding.id && intent.repositoryRevision === binding.revision && scopeDigest(intent.scope) === scopeDigest(binding.scope) && JSON.stringify(intent.location) === JSON.stringify(source.location), 'Git intent does not match the original physical source');
          const existing = operations.find(operation => operation.operationId === intent.operationId);
          ensure(!existing || existing.intentFingerprint === fingerprint, 'Durable Git intent copies disagree');
          if (!existing) operations.push({ operationId: intent.operationId, intentFingerprint: fingerprint });
        }
      }
      const fence = createRetiredTarget({ format: 'coform-retired-target@1', archiveDigest: input.manifestSha256, source, targetId: binding.id, scopeDigest: scopeDigest(binding.scope), retiredAt: now, operatorUid });
      const fencePath = gitRetirementPath(binding.effectLockPath!);
      const authority = createRestoreBindingAuthority({ format: 'coform-restore-binding@1', archiveDigest: input.manifestSha256, source, target, targetId: binding.id, revision: binding.revision, scopeDigest: scopeDigest(binding.scope), sourceFence: { path: fencePath, sha256: digest(JSON.stringify(fence) + '\n') }, activationRecord, operations, authorizedAt: now, operatorUid });
      targets.push({ lockPath: binding.effectLockPath!, fencePath, authorityPath: gitRestoreAuthorityPath(targetBinding.effectLockPath), fence, authority });
    }
    for (const worker of delivery) for (const binding of worker.environments) {
      const key = `staging:${binding.rootPath}`; ensure(!seen.has(key), 'Each restored staging environment must have a distinct root'); seen.add(key);
      const source = { kind: 'staging' as const, location: await stagingPhysicalLocation(binding.rootPath) };
      const target = { kind: 'staging' as const, location: await stagingPhysicalLocation(restored(binding.rootPath)) };
      const prefix = mapped(join(binding.rootPath, scopeDigest(binding.scope), digest(binding.id), 'operations'), input.archive) + '/';
      const operations: { operationId: string; intentFingerprint: string }[] = [];
      for (const entry of manifest.entries.filter(entry => entry.type === 'file' && join(input.archive, entry.path).startsWith(prefix))) {
        ensure(entry.size <= 2_000_000, 'Staging intent exceeds its durable record bound');
        const operation = JSON.parse(await readFile(join(input.archive, entry.path), 'utf8')) as Parameters<typeof stagingOperationFingerprint>[0];
        ensure(typeof operation.id === 'string' && operation.environmentId === binding.id && operation.environmentRevision === binding.revision && scopeDigest(ScopeSchema.parse(operation.scope)) === scopeDigest(binding.scope) && (!operation.location || JSON.stringify(operation.location) === JSON.stringify(source.location)), 'Staging intent does not match its original target');
        operations.push({ operationId: operation.id, intentFingerprint: stagingOperationFingerprint(operation) });
      }
      const fence = createRetiredTarget({ format: 'coform-retired-target@1', archiveDigest: input.manifestSha256, source, targetId: binding.id, scopeDigest: scopeDigest(binding.scope), retiredAt: now, operatorUid });
      const fencePath = stagingRetirementPath(binding.rootPath);
      const authority = createRestoreBindingAuthority({ format: 'coform-restore-binding@1', archiveDigest: input.manifestSha256, source, target, targetId: binding.id, revision: binding.revision, scopeDigest: scopeDigest(binding.scope), sourceFence: { path: fencePath, sha256: digest(JSON.stringify(fence) + '\n') }, activationRecord, operations, authorizedAt: now, operatorUid });
      targets.push({ lockPath: join(worker.dataRoot, 'locks', `${digest(`${scopeDigest(binding.scope)}:${binding.id}`)}.lock`), fencePath, authorityPath: stagingRestoreAuthorityPath(target.location.rootPath), fence, authority });
    }
    ensure(targets.length > 0, 'This archive contains no supported Git or staging targets');
    const payload = { format: 'coform-offline-cutover@1' as const, archiveDigest: input.manifestSha256, archiveId: manifest.archiveId, staged: input.staged, targets, activation, ...(sourceReview ? { sourceReview } : {}) };
    plan = { ...payload, fingerprint: digest(JSON.stringify(payload)) };
    await writeImmutableRecoveryRecord(planPath, plan);
  }
  for (const target of plan.targets) { await recoverInterruptedRecoveryPublication(target.fencePath); await recoverInterruptedRecoveryPublication(target.authorityPath); }
  await recoverInterruptedRecoveryPublication(join(input.staged, 'DATA-TARGETS-AUTHORIZED.json'));
  async function unchanged() {
    await retiredSource();
    const sourceAllowed = new Set(plan.targets.flatMap(target => [target.fencePath, target.lockPath]));
    const targetAllowed = new Set(plan.targets.map(target => target.authorityPath));
    const sourceExpected = new Set<string>(), targetExpected = new Set<string>();
    for (const entry of manifest.entries) {
      bounded(limits);
      if (entry.path === 'postgres.dump') continue;
      const root = manifest.configuration.roots.find(root => within(`roots/${root.id}`, entry.path)); ensure(root, 'Archive entry has no source root');
      const source = join(root.path, relative(`roots/${root.id}`, entry.path)); const target = join(input.staged, entry.path);
      targetExpected.add(target);
      await canonical(target, entry.type === 'directory');
      if (entry.type === 'file') ensure(await hashFile(target, entry.size, limits) === entry.sha256, 'Original or restored bytes changed after the offline snapshot');
      if (!sourceReview) {
        sourceExpected.add(source); await canonical(source, entry.type === 'directory');
        if (entry.type === 'file') ensure(await hashFile(source, entry.size, limits) === entry.sha256, 'Original or restored bytes changed after the offline snapshot');
      }
    }
    for (const entry of sourceReview?.inventory ?? []) {
      const root = manifest.configuration.roots.find(root => within(`roots/${root.id}`, entry.path))!;
      const source = join(root.path, relative(`roots/${root.id}`, entry.path)); sourceExpected.add(source);
      await canonical(source, entry.type === 'directory');
      ensure(((await lstat(source)).mode & 0o777) === entry.mode, 'Reviewed source permissions changed');
      if (entry.type === 'file') ensure(await hashFile(source, entry.size, limits) === entry.sha256, 'Current source changed after explicit progression review');
    }
    async function extras(path: string, expected: Set<string>, allowed: Set<string>) {
      for (const name of await readdir(path)) {
        bounded(limits);
        const child = join(path, name); ensure(expected.has(child) || allowed.has(child) || [...allowed].some(final => isRecoveryPublicationTemporary(child, final)), 'Unrecorded state appeared after the snapshot'); await canonical(child);
        if ((await lstat(child)).isDirectory()) await extras(child, expected, allowed);
      }
    }
    for (const root of manifest.configuration.roots) { if ((await lstat(root.path)).isDirectory()) await extras(root.path, sourceExpected, sourceAllowed); if ((await lstat(restored(root.path))).isDirectory()) await extras(restored(root.path), targetExpected, targetAllowed); }
    for (const target of plan.targets) for (const identity of [target.authority.source, target.authority.target]) {
      const info = await lstat(identity.location.rootPath); ensure(`${info.dev}:${info.ino}` === identity.location.rootIdentity, 'A source or restored root was replaced after planning');
      if (identity.kind === 'git') {
        const git = await lstat(identity.location.gitDirectory), lock = await lstat(identity.location.effectLockPath);
        ensure(`${git.dev}:${git.ino}` === identity.location.gitIdentity && `${lock.dev}:${lock.ino}` === identity.location.effectLockIdentity, 'Git metadata or effect-lock identity changed after planning');
      }
    }
  }
  await unchanged(); await input.checkQuiescence(manifest.configuration);
  if (input.prepareOnly) { ensure(sourceReview, 'Preparation without retirement requires a complete installation review plan'); return { targets: plan.targets.length, planFingerprint: plan.fingerprint, installationActivation: 'pending' }; }
  // Existing source profiles create their lock directories before effects. Never invent an absent root.
  for (const target of plan.targets) await canonical(dirname(target.lockPath), true);
  await withRecoveryLocks(plan.targets.map(target => target.lockPath), async (assertHeld, holderPids) => {
    await unchanged();
    for (const target of plan.targets) { assertHeld(); await writeImmutableRecoveryRecord(target.fencePath, target.fence); }
    await input.afterRetirement?.(holderPids); assertHeld();
    for (const target of plan.targets) { assertHeld(); await writeImmutableRecoveryRecord(target.authorityPath, target.authority); }
    const configurations: { sourcePath: string; kind: 'engineering' | 'delivery'; configuration: unknown }[] = [];
    for (const sourcePath of manifest.configuration.configuration.engineering) {
      const original = EngineeringWorkerConfigSchema.parse(JSON.parse(await readFile(archived(sourcePath), 'utf8')));
      const configuration = EngineeringWorkerConfigSchema.parse({ ...original, dataRoot: restored(original.dataRoot), candidateJournalRoot: restored(original.candidateJournalRoot), repositories: original.repositories.map(repository => ({ ...repository, rootPath: restored(repository.rootPath), effectLockPath: restored(repository.effectLockPath) })) });
      configurations.push({ sourcePath, kind: 'engineering', configuration });
    }
    for (const sourcePath of manifest.configuration.configuration.delivery) {
      const original = DeliveryWorkerConfigSchema.parse(JSON.parse(await readFile(archived(sourcePath), 'utf8')));
      const configuration = DeliveryWorkerConfigSchema.parse({ ...original, dataRoot: restored(original.dataRoot), ...(original.engineeringJournalRoot ? { engineeringJournalRoot: restored(original.engineeringJournalRoot) } : {}), repositories: original.repositories.map(repository => ({ ...repository, rootPath: restored(repository.rootPath), ...(repository.effectLockPath ? { effectLockPath: restored(repository.effectLockPath) } : {}) })), environments: original.environments.map(environment => ({ ...environment, rootPath: restored(environment.rootPath) })) });
      configurations.push({ sourcePath, kind: 'delivery', configuration });
    }
    const configurationDirectory = join(input.staged, 'restored-configuration');
    try { await mkdir(configurationDirectory, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    await canonical(configurationDirectory, true); const configurationInfo = await lstat(configurationDirectory);
    ensure(configurationInfo.uid === process.getuid?.() && (configurationInfo.mode & 0o077) === 0, 'Restored worker configuration directory must remain private');
    for (const [index, entry] of configurations.entries()) await writeImmutableRecoveryRecord(join(configurationDirectory, `${entry.kind}-${index}.json`), entry.configuration);
    await syncDirectory(configurationDirectory);
    await writeImmutableRecoveryRecord(join(input.staged, 'RESTORED-WORKER-CONFIGURATIONS.json'), { planFingerprint: plan.fingerprint, configurations });
    assertHeld();
    await writeImmutableRecoveryRecord(join(input.staged, 'DATA-TARGETS-AUTHORIZED.json'), plan.activation, { afterTemporarySync: async () => assertHeld() });
    assertHeld();
  }, limits);
  await syncDirectory(input.staged);
  return { targets: plan.targets.length, planFingerprint: plan.fingerprint, installationActivation: 'pending' };
}

/** Read-only verification after Temporal has started. Original payload bytes are
 * separately pinned by the activation coordinator; these records bind effects. */
export async function inspectCommittedTargets(staged: string, sourceReview: SourceProgressionReview, limits: RecoveryInspectionLimits = {}): Promise<{ targets: number; planFingerprint: string; sourceAdditions: string[]; targetAdditions: string[] } | undefined> {
  const path = join(staged, 'CUTOVER-PLAN.json'); await recoverInterruptedRecoveryPublication(path);
  const bytes = await readPrivateRecoveryRecord(path); if (!bytes) return undefined;
  const plan = planSchema.parse(JSON.parse(bytes.toString('utf8'))), { fingerprint, ...payload } = plan;
  ensure(plan.staged === staged && digest(JSON.stringify(payload)) === fingerprint && JSON.stringify(plan.sourceReview) === JSON.stringify(sourceReview), 'Cutover phase belongs to another immutable activation plan');
  for (const target of plan.targets) {
    bounded(limits);
    const authority = await readRestoreAuthority(target.authorityPath);
    ensure(authority && JSON.stringify(authority) === JSON.stringify(target.authority), 'Committed physical target authority changed');
    for (const identity of [authority.source, authority.target]) {
      await canonical(identity.location.rootPath, true);
      const root = await lstat(identity.location.rootPath); ensure(`${root.dev}:${root.ino}` === identity.location.rootIdentity, 'Committed target physical root was replaced');
      if (identity.kind === 'git') {
        for (const [path, expected] of [[identity.location.gitDirectory, identity.location.gitIdentity], [identity.location.effectLockPath, identity.location.effectLockIdentity]]) {
          await canonical(path!); const info = await lstat(path!); ensure(`${info.dev}:${info.ino}` === expected, 'Committed Git or effect-lock physical identity changed');
        }
      }
    }
  }
  return { targets: plan.targets.length, planFingerprint: fingerprint, sourceAdditions: plan.targets.flatMap(target => [target.fencePath, target.lockPath]), targetAdditions: plan.targets.map(target => target.authorityPath) };
}
