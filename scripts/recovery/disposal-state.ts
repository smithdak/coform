import { lstat, readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { BudgetReservationSchema, BudgetSchema, DocumentRunSchema, EngineeringAttemptSchema, EngineeringJobSchema, EngineeringObservationSchema, ParticipationJobSchema, SharedDocumentSchema, WorkItemSchema } from '../../packages/contracts/src/index.js';
import { DeliveryJobSchema } from '../../packages/delivery/src/jobs.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { CandidatePublicationIntentSchema, DevelopmentIntegrationIntentSchema } from '../../packages/delivery/src/engineering-candidates.js';
import { physicalRepository } from '../../packages/delivery/src/engineering-git.js';
import { gitRetirementPath, stagingRetirementPath, stagingPhysicalLocation, type RetiredTarget } from '../../packages/delivery/src/restore-authority.js';
import { createRetiredTarget } from '../../packages/delivery/src/restore-authority.js';
import { digest, scopeDigest } from '../../packages/delivery/src/shared.js';
import { canonical, type RecoveryConfiguration, type RecoveryInventoryEntrySchema } from './archive.js';
import { activationDigest, ActivationSnapshotSchema, validateSubscriptionHistory, type ActivationSnapshot, type ActivationLimits } from './activation-state.js';
import type { Database } from '../../packages/persistence/src/index.js';
import { validatePluginHistory } from './plugin-state.js';
import { currentReviewState, reviewKinds, validateReviewHistory } from './review-state.js';

export const inside = (parent: string, child: string) => child === parent || child.startsWith(`${parent}/`);
export function disposalBounded(limits: ActivationLimits) { limits.signal?.throwIfAborted(); if (Date.now() >= limits.deadline) throw new Error('Decommission inspection exceeded its deadline'); }
export function disposalEnsure(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
export type DisposalInventory = z.infer<typeof RecoveryInventoryEntrySchema>[];
// Deliberately explicit. New persisted kinds need a retention review before this
// profile can remove an installation containing them.
const knownKinds = new Set(`actor amendment artifact budget-ledger-entry budget-legacy-hold budget-provider-receipt budget-reservation channel client context-bundle decision delegation-allocation delegation-decision delegation-execution delegation-mandate delegation-parent delegation-proposal delegation-revocation delivery-active delivery-authorization delivery-grant delivery-integration-authorization delivery-integration-cancellation delivery-integration-conflict delivery-integration-intent delivery-integration-queue delivery-integration-receipt delivery-job delivery-preview-ticket delivery-receipt dependency-plan dependency-plan-decision dependency-plan-head document document-acceptance document-proposal document-proposal-application document-proposal-decision document-suggestion-execution document-suggestion-target effort effort-revision engagement engineering-attempt engineering-base-adoption engineering-base-pointer engineering-candidate engineering-candidate-intent engineering-candidate-observation engineering-checkpoint engineering-grant engineering-job engineering-observation engineering-observation-grant engineering-publication-grant engineering-rework engineering-spec evidence execution-budget grant handoff installation membership message message-revision organization participation-job participation-policy personal-attention plugin-installation plugin-version prerequisite-binding requirement-acceptance requirement-version run source-binding-revocation source-import source-revocation subscription-connection subscription-consent subscription-consent-version subscription-admission work workspace`.split(' '));

/** No time allowance, deadline, cancellation request or terminal task label is
 * accepted as proof that provider/effect accounting has settled. */
export function classifyDisposalSnapshot(raw: ActivationSnapshot): { entities: number; accountingDigest: string; approvalDigest: string } {
  const snapshot = ActivationSnapshotSchema.parse(raw);
  validateSubscriptionHistory(snapshot.entities);
  validatePluginHistory(snapshot.entities);
  validateReviewHistory(snapshot.entities);
  const candidates = new Set(snapshot.entities.filter(value => value.kind === 'engineering-job' && ['confirmed', 'not-published'].includes(String(value.body['candidateOutcome']))).map(value => value.body['candidateOperationId']));
  const integrations = new Set(snapshot.entities.filter(value => value.kind === 'delivery-job' && (value.body['reconciliation'] === 'not-integrated' || value.body['status'] === 'succeeded' && value.body['integrationReceipt'])).map(value => value.body['operationId']));
  const unresolved = () => { throw new Error('Unresolved execution, effect or monetary state must be reconciled before decommissioning'); };
  for (const { kind, body } of snapshot.entities) {
    disposalEnsure(knownKinds.has(kind) || reviewKinds.has(kind), 'Unclassified retained entity state prevents decommissioning');
    try {
      if (kind === 'execution-budget') { const value = BudgetSchema.parse(body); if (value.unknownUsage || value.reservedMinor || value.activeReservations || value.reservedGenerations || value.reservedRuntimeSeconds) unresolved(); }
      if (kind === 'budget-reservation') { const value = BudgetReservationSchema.parse(body); if (!['reconciled', 'released'].includes(value.status) || !['reported', 'not-applicable'].includes(value.moneyStatus)) unresolved(); }
      if (kind === 'budget-legacy-hold') unresolved();
      if (kind === 'document') { const document = SharedDocumentSchema.parse(body); if (document.revision !== document.durableRevision) unresolved(); }
      if (kind === 'work' && ['ready', 'running'].includes(WorkItemSchema.parse(body).status)) unresolved();
      if (kind === 'run' && DocumentRunSchema.parse(body).status === 'running') unresolved();
      if (kind === 'engineering-job') { const value = EngineeringJobSchema.parse(body); if (['queued', 'running'].includes(value.status) || value.candidateOperationId && !value.candidateOutcome) unresolved(); }
      if (kind === 'engineering-attempt' && EngineeringAttemptSchema.parse(body).status !== 'stopped') unresolved();
      if (kind === 'engineering-observation' && EngineeringObservationSchema.parse(body).status === 'running') unresolved();
      if (kind === 'delivery-job' && ['queued', 'running', 'dispatched', 'uncertain'].includes(DeliveryJobSchema.parse(body).status)) unresolved();
      if (kind === 'participation-job' && ['queued', 'running'].includes(ParticipationJobSchema.parse(body).status)) unresolved();
      if (kind === 'engineering-candidate-intent') {
        const operation = body['id'];
        if (!candidates.has(operation)) unresolved();
      }
      if (kind === 'delivery-integration-intent') {
        const operation = body['id'];
        if (!integrations.has(operation)) unresolved();
      }
    } catch (error) { if (error instanceof z.ZodError) throw new Error('Unclassified or malformed execution state prevents decommissioning'); throw error; }
  }
  const accounting = snapshot.entities.filter(value => value.kind.startsWith('budget-') || value.kind === 'execution-budget' || value.kind.startsWith('delegation-') || value.kind === 'subscription-admission');
  const review = new Set(currentReviewState(snapshot.entities));
  const approvals = snapshot.entities.filter(value => review.has(value) || /decision|acceptance|authorization|receipt|revocation|candidate-intent|integration-intent/.test(value.kind) || value.kind.startsWith('subscription-'));
  return { entities: snapshot.entities.length, accountingDigest: activationDigest(accounting), approvalDigest: activationDigest(approvals) };
}

export async function assertClassifiedDisposalTables(database: Database): Promise<void> {
  const allowed = new Set(['entities', 'schema_migrations', 'sessions', 'login_transactions', 'identities', 'invitations', 'outbox', 'command_receipts', 'document_updates', 'operation_journal', 'dispatcher_consumers', 'dispatcher_pending_work']);
  const tables = await database.query<{ schema: string; name: string; kind: string }>("SELECT n.nspname AS schema,c.relname AS name,c.relkind::text AS kind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','f','S') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' ORDER BY n.nspname,c.relname");
  disposalEnsure(tables.length === allowed.size + 1 && tables.every(table => table.schema === 'public' && (table.kind === 'r' && allowed.has(table.name) || table.kind === 'S' && table.name === 'outbox_sequence_seq')), 'Unclassified database relations prevent decommissioning');
  disposalEnsure(!(await database.query("SELECT id FROM operation_journal WHERE state NOT IN ('succeeded','failed') OR receipt IS NULL LIMIT 1")).length, 'Unresolved durable operation journal prevents decommissioning');
}

function hostPath(configuration: RecoveryConfiguration, path: string): string {
  const mount = configuration.mounts.find(value => inside(value.runtimePath, path));
  const mapped = mount ? join(mount.hostPath, relative(mount.runtimePath, path)) : path;
  disposalEnsure(mapped === path || !configuration.roots.some(root => inside(root.path, path)), 'Ambiguous retained host/runtime path prevents decommissioning');
  disposalEnsure(configuration.roots.some(root => inside(root.path, mapped)), 'Configured store is outside the complete inventory'); return mapped;
}
export type DisposalEffect = { lockPath: string; fencePath: string; fence: RetiredTarget };
export type DisposalStorage = { retainedRoots: string[]; effects: DisposalEffect[]; journalDigest: string };

/** Inspect exact supported local journal layouts; never infer a confirmed
 * outcome from file age, a missing process or an expired execution lease. */
export async function classifyDisposalStorage(input: { configuration: RecoveryConfiguration; inventory: DisposalInventory; snapshot: ActivationSnapshot; archiveDigest: string; retiredAt: string; limits: ActivationLimits }): Promise<DisposalStorage> {
  const { configuration: config, inventory, snapshot, limits } = input;
  disposalEnsure(!config.configuration.harness.length && !config.roots.some(root => root.components.includes('harness')), 'Native private-session decommissioning requires a dedicated physical identity profile');
  const retained = new Set<string>(), effects: DisposalEffect[] = [], classified = new Set<string>(), journals: { path: string; digest: string }[] = [];
  const entries = inventory.map(entry => { const root = config.roots.find(root => inside(`roots/${root.id}`, entry.path)); disposalEnsure(root, 'Inventory entry has no classified root'); return { ...entry, absolute: join(root.path, relative(`roots/${root.id}`, entry.path)) }; });
  const entryByPath = new Map(entries.map(entry => [entry.absolute, entry]));
  const files = (path: string) => entries.filter(entry => entry.type === 'file' && inside(path, entry.absolute));
  // Full mount inventories include structural parents of the configured store.
  // Classify only those directories, never their otherwise unknown siblings.
  const structure = (path: string) => { let current = path; for (;;) { if (entryByPath.get(current)?.type === 'directory') classified.add(current); const parent = dirname(current); if (parent === current) return; current = parent; } };
  const mark = (path: string) => { structure(path); for (const entry of entries.filter(value => inside(path, value.absolute))) classified.add(entry.absolute); };
  const keep = (path: string) => { const root = config.roots.find(root => inside(root.path, path)); disposalEnsure(root, 'Retained effect target lies outside the complete inventory'); retained.add(root.id); mark(root.path); };
  async function json(path: string): Promise<Record<string, unknown>> { disposalBounded(limits); const entry = entryByPath.get(path); disposalEnsure(entry?.type === 'file' && entry.size <= 8_000_000, 'Journal exceeds its retained inspection bound'); const bytes = await readFile(path); disposalEnsure(digest(bytes) === entry.sha256, 'Journal changed during decommission inspection'); let body: unknown; try { body = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Unclassified journal encoding prevents decommissioning'); } disposalEnsure(body && typeof body === 'object' && !Array.isArray(body), 'Unclassified journal shape prevents decommissioning'); journals.push({ path, digest: entry.sha256! }); structure(path); classified.add(path); return body as Record<string, unknown>; }
  const environments: Record<string, string | undefined>[] = [];
  for (const file of config.configuration.environment) { const path = hostPath(config, file); const bytes = await readFile(path); disposalEnsure(bytes.length <= 2_000_000, 'Environment snapshot exceeds its private inspection bound'); environments.push(parseEnv(bytes.toString('utf8'))); }
  const configured = (key: string): string => { const values = [...new Set(environments.flatMap(environment => environment[key] ? [hostPath(config, environment[key]!)] : []))]; disposalEnsure(values.length === 1, 'Exactly one explicit configured core store is required for decommissioning'); return values[0]!; };
  const artifacts = configured('COFORM_ARTIFACT_DIR'), runner = configured('COFORM_RUNNER_DATA_DIR');
  mark(artifacts); structure(runner);
  for (const entry of files(runner)) { disposalEnsure(/^[a-f0-9]{64}\.json$/.test(relative(runner, entry.absolute)), 'Unclassified runner journal prevents decommissioning'); const value = await json(entry.absolute); disposalEnsure(value['state'] === 'confirmed' && Object.hasOwn(value, 'result') && Object.keys(value).every(key => ['state', 'result'].includes(key)), 'Unresolved runner journal prevents decommissioning'); }
  for (const entry of entries.filter(value => inside(runner, value.absolute) && value.type === 'directory')) classified.add(entry.absolute);
  const temporal = hostPath(config, config.temporal.directory); for (const entry of files(temporal)) disposalEnsure(['temporal.db', 'temporal.db-wal', 'temporal.db-shm'].includes(relative(temporal, entry.absolute)), 'Unclassified Temporal storage prevents decommissioning'); mark(temporal);
  for (const root of config.roots.filter(root => root.components.length === 1 && root.components[0] === 'configuration')) mark(root.path);
  const engineering = [];
  for (const path of config.configuration.engineering) { const value = EngineeringWorkerConfigSchema.safeParse(await json(hostPath(config, path))); disposalEnsure(value.success, 'Unsupported engineering worker configuration'); engineering.push(value.data); }
  const delivery = [];
  for (const path of config.configuration.delivery) { const value = DeliveryWorkerConfigSchema.safeParse(await json(hostPath(config, path))); disposalEnsure(value.success, 'Unsupported delivery worker configuration'); delivery.push(value.data); }
  const lock = (path: string) => { const actual = entries.find(entry => entry.absolute === path); disposalEnsure(actual?.type === 'file' && actual.size === 0, 'Unclassified worker lock prevents decommissioning'); classified.add(path); };
  for (const worker of engineering) {
    const root = hostPath(config, worker.dataRoot); structure(root);
    for (const entry of files(root)) {
      const path = relative(root, entry.absolute);
      if (/^(attempt-locks|workspace-locks)\/[a-f0-9]{64}\.lock$/.test(path)) { lock(entry.absolute); continue; }
      if (/^attempts\/[a-f0-9]{64}\.json$/.test(path)) {
        const value = await json(entry.absolute); const job = snapshot.entities.find(entity => entity.kind === 'engineering-job' && entity.id === value['jobId']);
        disposalEnsure(job && job.body['attemptId'] === value['attemptId'], 'Engineering journal lost its original execution binding');
        disposalEnsure(['settled', 'admission-rejected'].includes(String(value['stage'])) || value['stage'] === 'uncertain' && value['candidateOperationId'] === job.body['candidateOperationId'] && ['confirmed', 'not-published'].includes(String(job.body['candidateOutcome'])), 'Unresolved engineering attempt journal prevents decommissioning'); continue;
      }
      if (/^workspaces\/[a-f0-9]{64}\/(identity|current)\.json$/.test(path)) { await json(entry.absolute); continue; }
      if (/^workspaces\/[a-f0-9]{64}\/operations\/[a-f0-9]{64}\.json$/.test(path)) { const value = await json(entry.absolute); disposalEnsure(value['status'] === 'confirmed' && value['version'] === 1 && value['before'] && value['after'] && value['result'], 'Unresolved engineering broker journal prevents decommissioning'); continue; }
      if (/^workspaces\/[a-f0-9]{64}\/generations\/[a-f0-9]{64}\/(manifest\.json|files\/.+)$/.test(path)) { classified.add(entry.absolute); continue; }
      throw new Error('Unclassified engineering worker storage prevents decommissioning');
    }
    for (const entry of entries.filter(value => inside(root, value.absolute) && value.type === 'directory')) { disposalEnsure(!relative(root, entry.absolute).split('/').some(segment => segment.startsWith('.pending')), 'Interrupted engineering storage prevents decommissioning'); classified.add(entry.absolute); }
  }
  const candidateRoots = [...new Set([...engineering.map(worker => worker.candidateJournalRoot), ...delivery.flatMap(worker => worker.engineeringJournalRoot ? [worker.engineeringJournalRoot] : [])].map(path => hostPath(config, path)))];
  for (const root of candidateRoots) {
    structure(root);
    for (const entry of files(root)) { const path = relative(root, entry.absolute); if (/^\.repository-locks\/[a-f0-9]{64}\.lock$/.test(path)) { lock(entry.absolute); continue; }
      disposalEnsure(/^[a-f0-9]{64}\/[a-f0-9]{64}\/[a-f0-9]{64}\.json$/.test(path), 'Unclassified Git effect journal prevents decommissioning'); const value = await json(entry.absolute);
      const parsed = z.union([CandidatePublicationIntentSchema, DevelopmentIntegrationIntentSchema]).safeParse(value['intent']); disposalEnsure(parsed.success, 'Unclassified Git effect intent prevents decommissioning'); const { fingerprint, ...intent } = parsed.data;
      disposalEnsure(digest(JSON.stringify(intent)) === fingerprint && ['confirmed', 'not-published'].includes(String(value['status'])) && (value['status'] !== 'confirmed' || value['receipt']), 'Unresolved Git effect journal prevents decommissioning');
    }
    for (const entry of entries.filter(value => inside(root, value.absolute) && value.type === 'directory')) classified.add(entry.absolute);
  }
  for (const worker of delivery) {
    const root = hostPath(config, worker.dataRoot); structure(root);
    for (const entry of entries.filter(value => inside(root, value.absolute))) {
      const path = relative(root, entry.absolute); if (!path) { classified.add(entry.absolute); continue; }
      disposalEnsure(/^(snapshots|builds|browser-verification)(\/|$)/.test(path) || /^locks(\/[a-f0-9]{64}\.lock)?$/.test(path), 'Unclassified delivery worker storage prevents decommissioning');
      if (entry.type === 'file' && path.startsWith('locks/')) lock(entry.absolute); else classified.add(entry.absolute);
    }
  }
  const seen = new Set<string>();
  for (const binding of [...engineering.flatMap(worker => worker.repositories), ...delivery.flatMap(worker => worker.repositories)]) {
    disposalEnsure(binding.effectLockPath, 'Every retained repository requires its permanent effect-lock identity');
    const rootPath = hostPath(config, binding.rootPath), effectLockPath = hostPath(config, binding.effectLockPath); keep(rootPath); keep(dirname(effectLockPath));
    const source = { kind: 'git' as const, location: await physicalRepository({ ...binding, rootPath, effectLockPath }, limits.signal) };
    const fence = createRetiredTarget({ format: 'coform-retired-target@1', archiveDigest: input.archiveDigest, source, targetId: binding.id, scopeDigest: scopeDigest(binding.scope), retiredAt: input.retiredAt, operatorUid: process.getuid!() });
    const fencePath = gitRetirementPath(effectLockPath); const previous = effects.find(effect => effect.fencePath === fencePath); disposalEnsure(!previous || activationDigest(previous.fence) === activationDigest(fence), 'Conflicting retained repository bindings prevent decommissioning');
    if (!previous) effects.push({ lockPath: effectLockPath, fencePath, fence }); seen.add(rootPath);
  }
  for (const worker of delivery) for (const binding of worker.environments) {
    const rootPath = hostPath(config, binding.rootPath); disposalEnsure(!seen.has(rootPath), 'Conflicting retained delivery target roots'); seen.add(rootPath); keep(rootPath);
    const source = { kind: 'staging' as const, location: await stagingPhysicalLocation(rootPath) };
    const prefix = join(rootPath, scopeDigest(binding.scope), digest(binding.id));
    for (const entry of files(join(prefix, 'operations'))) { const value = await json(entry.absolute); disposalEnsure(value['environmentId'] === binding.id && value['environmentRevision'] === binding.revision && ['confirmed', 'not-promoted'].includes(String(value['status'])), 'Unresolved staging effect prevents decommissioning'); }
    for (const entry of entries.filter(value => inside(rootPath, value.absolute))) disposalEnsure(!relative(rootPath, entry.absolute).split('/').some(segment => segment.startsWith('.staging')), 'Interrupted staging promotion prevents decommissioning');
    const fence = createRetiredTarget({ format: 'coform-retired-target@1', archiveDigest: input.archiveDigest, source, targetId: binding.id, scopeDigest: scopeDigest(binding.scope), retiredAt: input.retiredAt, operatorUid: process.getuid!() });
    const lockPath = join(hostPath(config, worker.dataRoot), 'locks', `${digest(`${scopeDigest(binding.scope)}:${binding.id}`)}.lock`);
    await canonical(lockPath, false); effects.push({ lockPath, fencePath: stagingRetirementPath(rootPath), fence });
  }
  for (const root of config.roots) { if (retained.has(root.id)) {
    disposalEnsure(![artifacts, runner, temporal, ...engineering.flatMap(worker => [hostPath(config, worker.dataRoot), hostPath(config, worker.candidateJournalRoot)]), ...delivery.map(worker => hostPath(config, worker.dataRoot))].some(path => inside(root.path, path)), 'Retained delivery targets and removable stores require separate capture roots');
  } else { const info = await lstat(dirname(root.path)); disposalEnsure(info.uid === process.getuid?.() && (info.mode & 0o077) === 0, 'Removal targets require private operator-owned canonical parents'); } }
  disposalEnsure(entries.every(entry => classified.has(entry.absolute)), 'Unclassified durable files or directories prevent decommissioning');
  disposalBounded(limits); return { retainedRoots: [...retained].sort(), effects, journalDigest: activationDigest(journals.sort((a, b) => a.path.localeCompare(b.path))) };
}
