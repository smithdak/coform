import { IntegrationConflictError, observeIntegrationConflict } from './integration-conflict.js';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { dirname, join, parse, resolve } from 'node:path';
import { z } from 'zod';
import {
  ActorRefSchema, BusinessBindingSchema, DigestSchema, EngineeringFileSchema, EngineeringOpaqueRefSchema, PrerequisiteAcceptanceBindingRefSchema, RepositoryCandidateReceiptSchema,
  ScopeSchema, TimestampSchema, WorkspaceCheckpointSchema, engineeringCheckpointPayload, engineeringManifestPayload,
  type ActorRef, type EngineeringFile, type RepositoryCandidateReceipt, type Scope, type WorkspaceCheckpoint,
} from '@coform/contracts';
import { BuildRecordSchema, CandidateSchema, VerificationRecordSchema, type BuildOutput, type Candidate, type RepositoryBinding, type VerificationRecord } from './contracts.js';
import { assertScope, atomicJson, digest, manifest, manifestDigest, requireCondition, scopeDigest, syncDirectory } from './shared.js';
import { assertDirectRef, engineeringGit, gitRef, physicalRepository, readCommitFiles, syncGitObjects, syncGitReference, type EngineeringGitBinding } from './engineering-git.js';
import type { EnvironmentLock } from './staging.js';
import { assertRestoredGitLocation, GitPhysicalLocationSchema } from './restore-authority.js';

const identifier = EngineeringOpaqueRefSchema;
const revision = z.number().int().positive();
export const EngineeringCommitMetadataSchema = z.strictObject({
  authorName: z.string().trim().min(1).max(200).regex(/^[^<>\r\n\0]+$/), authorEmail: z.string().min(1).max(200).regex(/^[^<>\s\0]+@[^<>\s\0]+$/),
  committerName: z.string().trim().min(1).max(200).regex(/^[^<>\r\n\0]+$/), committerEmail: z.string().min(1).max(200).regex(/^[^<>\s\0]+@[^<>\s\0]+$/),
  message: z.string().min(1).max(10_000).refine((value) => !value.includes('\0')), timestamp: TimestampSchema,
});
export type EngineeringCommitMetadata = z.infer<typeof EngineeringCommitMetadataSchema>;
export const DevelopmentIntegrationAuthorizationSchema = z.strictObject({
  id: identifier, scope: ScopeSchema, actor: ActorRefSchema.refine((actor) => actor.kind === 'human', 'Development integration requires human authority'),
  authorityKind: z.enum(['human-decision', 'development-mandate']), mandateId: identifier.optional(),
  repositoryId: identifier, repositoryRevision: revision, candidateReceiptId: identifier,
  baseCommit: RepositoryCandidateReceiptSchema.shape.baseCommit, candidateCommit: RepositoryCandidateReceiptSchema.shape.candidateCommit,
  checkpointDigest: DigestSchema, sourceDigest: DigestSchema, buildId: identifier, artifactDigest: DigestSchema,
  verificationId: identifier, verificationProfileDigest: DigestSchema, requirementVersions: z.array(z.string().min(1)).min(1).max(256),
  planRevision: revision, policyVersion: z.string().min(1).max(200), expiresAt: TimestampSchema,
  // Keep absent historical fields absent when validating original intent hashes.
  businessBinding: BusinessBindingSchema.optional(), workItemId: identifier.optional(), reviewedWorkRevision: revision.optional(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
}).refine((value) => value.authorityKind === 'development-mandate' ? Boolean(value.mandateId) : !value.mandateId, 'Mandate authority must name its recorded human development mandate');
export type DevelopmentIntegrationAuthorization = z.infer<typeof DevelopmentIntegrationAuthorizationSchema>;
export type DevelopmentIntegrationPolicy = { verificationProfileDigest: string; requirementVersions: readonly string[]; planRevision: number; policyVersion: string };
export type EngineeringRepositoryBinding = EngineeringGitBinding & { revision: number; effectLockPath: string; integrationPolicy?: DevelopmentIntegrationPolicy };
export const DevelopmentIntegrationReceiptSchema = z.strictObject({
  id: identifier, operationId: identifier, scope: ScopeSchema, repositoryId: identifier, repositoryRevision: revision,
  baseCommit: RepositoryCandidateReceiptSchema.shape.baseCommit, candidateCommit: RepositoryCandidateReceiptSchema.shape.candidateCommit,
  candidateReceiptId: identifier, checkpointDigest: DigestSchema, sourceDigest: DigestSchema,
  authorizationId: identifier, buildId: identifier, verificationId: identifier, artifactDigest: DigestSchema,
  status: z.literal('confirmed'), observedAt: TimestampSchema,
});
export type DevelopmentIntegrationReceipt = z.infer<typeof DevelopmentIntegrationReceiptSchema>;
const locationSchema = GitPhysicalLocationSchema;
const publicationPayload = z.strictObject({
  kind: z.literal('candidate-publication'), operationId: identifier, scope: ScopeSchema, repositoryId: identifier, repositoryRevision: revision,
  location: locationSchema, checkpoint: WorkspaceCheckpointSchema, commit: EngineeringCommitMetadataSchema,
  candidateCommit: RepositoryCandidateReceiptSchema.shape.candidateCommit, candidateRefId: identifier,
  createdBy: ActorRefSchema.refine((actor) => actor.kind === 'service'),
});
export const CandidatePublicationIntentSchema = publicationPayload.extend({ fingerprint: DigestSchema });
export type CandidatePublicationIntent = z.infer<typeof CandidatePublicationIntentSchema>;
const integrationPayload = z.strictObject({
  kind: z.literal('development-integration'), operationId: identifier, scope: ScopeSchema, repositoryId: identifier, repositoryRevision: revision,
  location: locationSchema, candidateReceipt: RepositoryCandidateReceiptSchema, candidate: CandidateSchema, build: BuildRecordSchema,
  verification: VerificationRecordSchema, authorization: DevelopmentIntegrationAuthorizationSchema,
});
export const DevelopmentIntegrationIntentSchema = integrationPayload.extend({ fingerprint: DigestSchema });
export type DevelopmentIntegrationIntent = z.infer<typeof DevelopmentIntegrationIntentSchema>;
export type EngineeringGitIntent = CandidatePublicationIntent | DevelopmentIntegrationIntent;
type Receipt = RepositoryCandidateReceipt | DevelopmentIntegrationReceipt;
const operationSchema = z.strictObject({ intent: z.union([CandidatePublicationIntentSchema, DevelopmentIntegrationIntentSchema]), status: z.enum(['dispatched', 'confirmed', 'not-published']), receipt: z.union([RepositoryCandidateReceiptSchema, DevelopmentIntegrationReceiptSchema]).optional() });
type Operation = z.infer<typeof operationSchema>;
export type PublishEngineeringCandidate = { operationId: string; checkpoint: WorkspaceCheckpoint; files: readonly EngineeringFile[]; commit: EngineeringCommitMetadata };
export type IntegrateEngineeringCandidate = { operationId: string; candidateReceipt: RepositoryCandidateReceipt; candidate: Candidate; output: BuildOutput; verification: VerificationRecord; authorization: DevelopmentIntegrationAuthorization };
export const engineeringCandidateRefId = (checkpoint: Pick<WorkspaceCheckpoint, 'scope' | 'repositoryId' | 'repositoryRevision' | 'attemptId'>) => digest(JSON.stringify([scopeDigest(checkpoint.scope), checkpoint.repositoryId, checkpoint.repositoryRevision, checkpoint.attemptId]));
export const engineeringCandidateRef = (receipt: Pick<RepositoryCandidateReceipt, 'candidateRefId'>) => `refs/coform/candidates/${receipt.candidateRefId}`;

/** Trusted broker base loader: exact registered immutable tree, without checkout/index/filter execution. */
export async function loadEngineeringRepositoryBase(binding: EngineeringRepositoryBinding, baseCommit: string, signal?: AbortSignal): Promise<{ baseCommit: string; files: EngineeringFile[] }> {
  RepositoryCandidateReceiptSchema.shape.baseCommit.parse(baseCommit);
  await physicalRepository(binding, signal);
  requireCondition(await gitRef(binding, binding.ref, signal) === baseCommit, 'STALE_HEAD', 'The registered engineering base changed');
  const files = z.array(EngineeringFileSchema).min(1).max(256).parse((await readCommitFiles(binding, baseCommit, signal)).files.map((file) => ({ ...file, kind: 'regular' })));
  await physicalRepository(binding, signal);
  requireCondition(await gitRef(binding, binding.ref, signal) === baseCommit, 'STALE_HEAD', 'The registered engineering base changed during its read');
  signal?.throwIfAborted(); return { baseCommit, files };
}

/** Cooperative operator-owned storage; neither a runtime child nor API input chooses these paths. */
async function directory(path: string) {
  const absolute = resolve(path); let current = parse(absolute).root;
  for (const segment of absolute.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, segment);
    try { await mkdir(current, { mode: 0o700 }); await syncDirectory(dirname(current)); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error; }
    const info = await lstat(current);
    requireCondition(info.isDirectory() && !info.isSymbolicLink(), 'UNSAFE_PATH', 'Git operation storage cannot traverse symbolic links or non-directories');
  }
  requireCondition(await realpath(absolute) === absolute, 'UNSAFE_PATH', 'Git operation storage escaped its configured directory');
}
async function readOperation(path: string): Promise<Operation | undefined> {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined; throw error; }
  try { const info = await handle.stat(); requireCondition(info.isFile() && info.nlink === 1 && info.size <= 2_000_000, 'UNSAFE_PATH', 'The Git operation journal is invalid'); return operationSchema.parse(JSON.parse(await handle.readFile('utf8'))); }
  finally { await handle.close(); }
}
function verifyIntent(value: EngineeringGitIntent): EngineeringGitIntent {
  const intent = value.kind === 'candidate-publication' ? CandidatePublicationIntentSchema.parse(value) : DevelopmentIntegrationIntentSchema.parse(value);
  const { fingerprint, ...raw } = intent;
  const payload = intent.kind === 'candidate-publication' ? publicationPayload.parse(raw) : integrationPayload.parse(raw);
  requireCondition(digest(JSON.stringify(payload)) === fingerprint, 'INTEGRITY_FAILURE', 'The original Git operation intent changed');
  if (intent.kind === 'candidate-publication') requireCondition(digest(engineeringCheckpointPayload(intent.checkpoint)) === intent.checkpoint.digest, 'INTEGRITY_FAILURE', 'The checkpoint digest does not match its immutable bindings');
  return intent;
}

/** Verify the exact committed bytes and private namespace; callers also load current trusted receipt authority. */
export async function assertEngineeringCandidateAtBase(binding: EngineeringGitBinding & { revision?: number }, receipt: RepositoryCandidateReceipt, signal?: AbortSignal) {
  const value = RepositoryCandidateReceiptSchema.parse(receipt);
  assertScope(binding.scope, value.scope);
  requireCondition(binding.id === value.repositoryId && binding.revision === value.repositoryRevision, 'STALE_CONFIGURATION', 'The candidate requires its original registered repository revision');
  requireCondition(value.candidateRefId === engineeringCandidateRefId(value), 'INTEGRITY_FAILURE', 'The private candidate reference does not belong to this scoped attempt');
  await physicalRepository(binding, signal);
  await assertDirectRef(binding, engineeringCandidateRef(value), signal);
  requireCondition(await gitRef(binding, binding.ref, signal) === value.baseCommit && await gitRef(binding, engineeringCandidateRef(value), signal) === value.candidateCommit, 'STALE_HEAD', 'The registered base or private candidate reference changed');
  const parents = (await engineeringGit(binding, ['rev-list', '--parents', '-n', '1', value.candidateCommit], undefined, signal)).trim().split(' ');
  requireCondition(parents.length === 2 && parents[1] === value.baseCommit, 'INTEGRITY_FAILURE', 'Engineering candidates must have exactly the registered base as their parent');
  const entries = manifest((await readCommitFiles(binding, value.candidateCommit, signal)).files);
  requireCondition(digest(engineeringManifestPayload(entries)) === value.sourceDigest && engineeringManifestPayload(entries) === engineeringManifestPayload(value.files), 'INTEGRITY_FAILURE', 'The private candidate bytes differ from the durable checkpoint manifest');
}
export function createEngineeringCandidateStore(config: {
  root: string; bindings: readonly EngineeringRepositoryBinding[]; withRepositoryLock: EnvironmentLock; publisher: ActorRef;
  /** Must revalidate current control-plane records; a request-supplied receipt is not authority. */
  authorize: (operation: { kind: 'publish'; input: PublishEngineeringCandidate } | { kind: 'integrate'; input: IntegrateEngineeringCandidate } | { kind: 'reconcile'; intent: EngineeringGitIntent } | { kind: 'candidate-read'; receipt: RepositoryCandidateReceipt }) => Promise<void>;
  /** Persist this original private intent in the supervisor/control plane before CAS. */
  recordIntent: (intent: EngineeringGitIntent) => Promise<void>;
  clock?: () => Date; signal?: AbortSignal; executionDeadlineAt?: string;
  /** Trusted crash injection only; never configure from runtime/API input. */
  afterDispatch?: (intent: EngineeringGitIntent) => Promise<void>;
  afterRefUpdate?: (intent: EngineeringGitIntent) => Promise<void>;
}) {
  const clock = config.clock ?? (() => new Date());
  requireCondition(config.publisher.kind === 'service', 'AUTHORITY_REQUIRED', 'Candidate publication requires a trusted supervisor actor');
  requireCondition(new Set(config.bindings.map((binding) => binding.id)).size === config.bindings.length && new Set(config.bindings.map((binding) => resolve(binding.rootPath))).size === config.bindings.length, 'INVALID_CONFIGURATION', 'Engineering bindings must have unique IDs and separate physical repository paths');
  function binding(scope: Scope, id: string, expectedRevision: number) {
    const found = config.bindings.find((entry) => entry.id === id);
    requireCondition(found, 'UNKNOWN_REPOSITORY', 'This engineering repository is not registered'); assertScope(found.scope, scope);
    requireCondition(found.revision === expectedRevision, 'STALE_CONFIGURATION', 'Restore the exact historical repository revision before inspecting this operation'); return { ...found, ...(config.executionDeadlineAt ? { executionDeadlineAt: config.executionDeadlineAt } : {}) };
  }
  const lockId = (target: EngineeringRepositoryBinding) => `${scopeDigest(target.scope)}:${target.id}`;
  async function pathFor(scope: Scope, repositoryId: string, operationId: string) {
    identifier.parse(operationId);
    const folder = join(config.root, scopeDigest(scope), digest(repositoryId)); await directory(folder);
    return join(folder, `${digest(operationId)}.json`);
  }
  async function locationMatches(target: EngineeringRepositoryBinding, intent: EngineeringGitIntent) {
    const current = await physicalRepository(target, config.signal);
    if (JSON.stringify(current) !== JSON.stringify(intent.location)) await assertRestoredGitLocation({ current, original: intent.location, scopeDigest: scopeDigest(target.scope), repositoryId: target.id, revision: target.revision, operationId: intent.operationId, intentFingerprint: intent.fingerprint });
  }
  async function commitTree(target: EngineeringRepositoryBinding, input: PublishEngineeringCandidate, gitDirectory: string) {
    const { modes, files: baseFiles } = await readCommitFiles(target, input.checkpoint.baseCommit, config.signal);
    z.array(EngineeringFileSchema).parse(baseFiles.map((file) => ({ ...file, kind: 'regular' })));
    type Tree = { files: Map<string, { oid: string; mode: string }>; trees: Map<string, Tree> };
    const root: Tree = { files: new Map(), trees: new Map() }; const objects: string[] = [];
    for (const file of [...input.files].sort((a, b) => a.path < b.path ? -1 : 1)) {
      const oid = (await engineeringGit(target, ['hash-object', '-w', '--stdin'], file.body, config.signal)).trim(); objects.push(oid);
      const segments = file.path.split('/'); const name = segments.pop()!; let tree = root;
      for (const segment of segments) { requireCondition(!tree.files.has(segment), 'INVALID_BUNDLE', 'A source path cannot be both a file and a directory'); if (!tree.trees.has(segment)) tree.trees.set(segment, { files: new Map(), trees: new Map() }); tree = tree.trees.get(segment)!; }
      requireCondition(!tree.trees.has(name), 'INVALID_BUNDLE', 'A source path cannot replace a directory with overlapping files'); tree.files.set(name, { oid, mode: modes.get(file.path) ?? '100644' });
    }
    async function treeObject(tree: Tree): Promise<string> {
      const entries: string[] = [];
      for (const [name, child] of tree.trees) entries.push(`040000 tree ${await treeObject(child)}\t${name}\0`);
      for (const [name, file] of tree.files) entries.push(`${file.mode} blob ${file.oid}\t${name}\0`);
      const oid = (await engineeringGit(target, ['mktree', '-z'], entries.join(''), config.signal)).trim(); objects.push(oid); return oid;
    }
    const tree = await treeObject(root);
    const metadata = input.commit;
    const oid = (await engineeringGit(target, ['commit-tree', tree, '-p', input.checkpoint.baseCommit], metadata.message.endsWith('\n') ? metadata.message : `${metadata.message}\n`, config.signal, { GIT_AUTHOR_NAME: metadata.authorName, GIT_AUTHOR_EMAIL: metadata.authorEmail, GIT_COMMITTER_NAME: metadata.committerName, GIT_COMMITTER_EMAIL: metadata.committerEmail, GIT_AUTHOR_DATE: metadata.timestamp, GIT_COMMITTER_DATE: metadata.timestamp })).trim();
    objects.push(oid); await syncGitObjects(gitDirectory, objects); return oid;
  }
  function publicationReceipt(intent: CandidatePublicationIntent): RepositoryCandidateReceipt {
    const inherited = Object.fromEntries(Object.entries(intent.checkpoint).filter(([key]) => key in RepositoryCandidateReceiptSchema.shape));
    return RepositoryCandidateReceiptSchema.parse({ ...inherited, id: `candidate-${intent.fingerprint}`, operationId: intent.operationId, checkpointId: intent.checkpoint.id, checkpointDigest: intent.checkpoint.digest, candidateCommit: intent.candidateCommit, candidateRefId: intent.candidateRefId, status: 'confirmed', createdBy: intent.createdBy, observedAt: clock().toISOString() });
  }
  function integrationReceipt(intent: DevelopmentIntegrationIntent): DevelopmentIntegrationReceipt {
    return DevelopmentIntegrationReceiptSchema.parse({ id: `integration-${intent.fingerprint}`, operationId: intent.operationId, scope: intent.scope, repositoryId: intent.repositoryId, repositoryRevision: intent.repositoryRevision, baseCommit: intent.candidate.baseCommit, candidateCommit: intent.candidate.candidateCommit, candidateReceiptId: intent.candidateReceipt.id, checkpointDigest: intent.candidateReceipt.checkpointDigest, sourceDigest: intent.candidate.sourceDigest, authorizationId: intent.authorization.id, buildId: intent.build.id, verificationId: intent.verification.id, artifactDigest: intent.build.artifactDigest, status: 'confirmed', observedAt: clock().toISOString() });
  }
  function checkedOperation(value: Operation | undefined): Operation | undefined {
    if (!value) return undefined;
    const intent = verifyIntent(value.intent);
    requireCondition(value.status === 'confirmed' ? Boolean(value.receipt) : !value.receipt, 'INTEGRITY_FAILURE', 'The Git operation status and receipt disagree');
    if (value.receipt) {
      const expected = intent.kind === 'candidate-publication' ? publicationReceipt(intent) : integrationReceipt(intent);
      expected.observedAt = value.receipt.observedAt;
      requireCondition(JSON.stringify(expected) === JSON.stringify(value.receipt), 'INTEGRITY_FAILURE', 'The Git receipt provenance differs from its immutable operation intent');
    }
    return value;
  }
  async function receiptAuthority(target: EngineeringRepositoryBinding, receipt: RepositoryCandidateReceipt) {
    await config.authorize({ kind: 'candidate-read', receipt });
    const path = await pathFor(receipt.scope, receipt.repositoryId, receipt.operationId); const previous = checkedOperation(await readOperation(path));
    requireCondition(previous?.status === 'confirmed' && previous.intent.kind === 'candidate-publication' && previous.receipt, 'UNCERTAIN_OPERATION', 'Restore or reconcile the original candidate journal before using its receipt');
    const intent = verifyIntent(previous.intent); await locationMatches(target, intent);
    requireCondition(JSON.stringify(RepositoryCandidateReceiptSchema.parse(previous.receipt)) === JSON.stringify(RepositoryCandidateReceiptSchema.parse(receipt)), 'INTEGRITY_FAILURE', 'The candidate receipt differs from its durable supervisor record');
  }
  function integrationPolicy(target: EngineeringRepositoryBinding, input: IntegrateEngineeringCandidate) {
    const receipt = RepositoryCandidateReceiptSchema.parse(input.candidateReceipt); const candidate = CandidateSchema.parse(input.candidate);
    requireCondition(manifestDigest(candidate.files) === candidate.sourceDigest && engineeringManifestPayload(candidate.files) === engineeringManifestPayload(receipt.files), 'INTEGRITY_FAILURE', 'The build candidate manifest differs from its recorded source');
    const build = BuildRecordSchema.parse(input.output.record); const verification = VerificationRecordSchema.parse(input.verification);
    const authorization = DevelopmentIntegrationAuthorizationSchema.parse(input.authorization); const policy = target.integrationPolicy;
    requireCondition(authorization.businessBinding && authorization.workItemId === receipt.workItemId && authorization.reviewedWorkRevision,
      'BUSINESS_BINDING_REQUIRED', 'New development integration requires the accepted business conditions and human-reviewed work revision for this candidate');
    requireCondition(policy, 'AUTHORITY_REQUIRED', 'A protected development integration policy must be configured');
    for (const item of [receipt, candidate, build, verification, authorization]) assertScope(target.scope, item.scope);
    requireCondition(Date.parse(authorization.expiresAt) > clock().getTime(), 'AUTHORITY_EXPIRED', 'Development integration authorization expired');
    requireCondition(receipt.repositoryId === target.id && receipt.repositoryRevision === target.revision && authorization.repositoryId === target.id && authorization.repositoryRevision === target.revision && candidate.repositoryId === target.id && candidate.baseCommit === receipt.baseCommit && candidate.candidateCommit === receipt.candidateCommit && candidate.sourceDigest === receipt.sourceDigest && authorization.candidateReceiptId === receipt.id && authorization.baseCommit === receipt.baseCommit && authorization.candidateCommit === receipt.candidateCommit && authorization.checkpointDigest === receipt.checkpointDigest && authorization.sourceDigest === receipt.sourceDigest, 'STALE_AUTHORIZATION', 'Development authority must bind the exact recorded checkpoint and candidate');
    requireCondition(build.candidateId === candidate.id && build.sourceDigest === candidate.sourceDigest && verification.buildId === build.id && verification.candidateId === candidate.id && verification.sourceDigest === candidate.sourceDigest && verification.artifactDigest === build.artifactDigest && authorization.buildId === build.id && authorization.verificationId === verification.id && authorization.artifactDigest === build.artifactDigest && authorization.verificationProfileDigest === verification.profileDigest && verification.profileDigest === policy.verificationProfileDigest && authorization.planRevision === policy.planRevision && authorization.policyVersion === policy.policyVersion, 'STALE_AUTHORIZATION', 'Development integration requires this candidate’s exact independent build and protected evidence');
    requireCondition(verification.verifier.kind === 'service' && verification.verifier.id !== receipt.createdBy.id && !receipt.contributors.some((actor) => actor.id === verification.verifier.id), 'INDEPENDENCE_REQUIRED', 'The candidate producer cannot certify its own integration checks');
    requireCondition(new Set(authorization.requirementVersions).size === policy.requirementVersions.length && policy.requirementVersions.every((item) => authorization.requirementVersions.includes(item) && verification.checks.some((check) => check.requirementVersion === item && check.result === 'passed')), 'EVIDENCE_REQUIRED', 'Every protected development check requires passing version-bound evidence');
    requireCondition(manifestDigest(manifest(input.output.files)) === build.artifactDigest && manifestDigest(build.files) === build.artifactDigest && digest(input.output.log) === build.logDigest, 'INTEGRITY_FAILURE', 'The actual build files or log differ from the verified result');
  }
  return {
    async readIntent(input: { scope: Scope; repositoryId: string; repositoryRevision: number; operationId: string }): Promise<EngineeringGitIntent | undefined> {
      const target = binding(input.scope, input.repositoryId, input.repositoryRevision);
      return config.withRepositoryLock(lockId(target), async () => {
        const previous = checkedOperation(await readOperation(await pathFor(input.scope, target.id, input.operationId)));
        if (!previous) return undefined;
        const intent = verifyIntent(previous.intent);
        assertScope(input.scope, intent.scope);
        requireCondition(intent.repositoryId === target.id && intent.repositoryRevision === target.revision && intent.operationId === input.operationId, 'IDEMPOTENCY_CONFLICT', 'The stored Git intent names another operation');
        await config.authorize({ kind: 'reconcile', intent }); await locationMatches(target, intent);
        return intent;
      });
    },
    async assertReceipt(receipt: RepositoryCandidateReceipt) {
      const value = RepositoryCandidateReceiptSchema.parse(receipt); const target = binding(value.scope, value.repositoryId, value.repositoryRevision);
      await config.withRepositoryLock(lockId(target), async () => { await receiptAuthority(target, value); });
    },
    async assertIntegrationReceipt(receipt: DevelopmentIntegrationReceipt) {
      const value = DevelopmentIntegrationReceiptSchema.parse(receipt); const target = binding(value.scope, value.repositoryId, value.repositoryRevision);
      await config.withRepositoryLock(lockId(target), async () => {
        const previous = checkedOperation(await readOperation(await pathFor(value.scope, value.repositoryId, value.operationId)));
        requireCondition(previous?.status === 'confirmed' && previous.intent.kind === 'development-integration' && previous.receipt,
          'BASE_PROOF_REQUIRED', 'The adopted base requires its original confirmed local integration journal');
        requireCondition(JSON.stringify(DevelopmentIntegrationReceiptSchema.parse(previous.receipt)) === JSON.stringify(value),
          'INTEGRITY_FAILURE', 'The adopted integration receipt differs from the protected supervisor journal');
        await config.authorize({ kind: 'reconcile', intent: previous.intent });
        await locationMatches(target, previous.intent);
      });
    },
    async publish(raw: PublishEngineeringCandidate): Promise<RepositoryCandidateReceipt> {
      const checkpoint = WorkspaceCheckpointSchema.parse(raw.checkpoint); const commit = EngineeringCommitMetadataSchema.parse(raw.commit); const files = z.array(EngineeringFileSchema).min(1).max(256).parse(raw.files);
      const input = { operationId: identifier.parse(raw.operationId), checkpoint, commit, files };
      requireCondition(digest(engineeringCheckpointPayload(checkpoint)) === checkpoint.digest && digest(engineeringManifestPayload(manifest(files))) === checkpoint.sourceDigest && engineeringManifestPayload(manifest(files)) === engineeringManifestPayload(checkpoint.files), 'INTEGRITY_FAILURE', 'The immutable checkpoint does not match the supplied bounded source bundle');
      const target = binding(checkpoint.scope, checkpoint.repositoryId, checkpoint.repositoryRevision);
      return config.withRepositoryLock(lockId(target), async () => {
        const current = () => { config.signal?.throwIfAborted(); requireCondition(clock().getTime() < Date.parse(checkpoint.deadlineAt) && (!config.executionDeadlineAt || clock().getTime() < Date.parse(config.executionDeadlineAt)), 'AUTHORITY_EXPIRED', 'Engineering publication exceeded its fixed deadline'); };
        const authorize = async () => { current(); await config.authorize({ kind: 'publish', input }); current(); };
        await authorize();
        const location = await physicalRepository(target, config.signal); const path = await pathFor(checkpoint.scope, target.id, input.operationId);
        const previous = checkedOperation(await readOperation(path));
        if (previous) {
          const prior = verifyIntent(previous.intent);
          requireCondition(prior.kind === 'candidate-publication' && prior.checkpoint.digest === checkpoint.digest && JSON.stringify(prior.commit) === JSON.stringify(commit), 'IDEMPOTENCY_CONFLICT', 'This operation identifier was already used for another checkpoint or commit');
          await locationMatches(target, prior);
          requireCondition(previous.status === 'confirmed' && previous.receipt, 'UNCERTAIN_OPERATION', 'Reconcile the prior candidate publication; never repeat its ref effect');
          const receipt = RepositoryCandidateReceiptSchema.parse(previous.receipt); await assertEngineeringCandidateAtBase(target, receipt, config.signal); await authorize(); return receipt;
        }
        const candidateRefId = engineeringCandidateRefId(checkpoint); const candidateRef = engineeringCandidateRef({ candidateRefId });
        await assertDirectRef(target, candidateRef, config.signal);
        requireCondition(await gitRef(target, target.ref, config.signal) === checkpoint.baseCommit && await gitRef(target, candidateRef, config.signal) === null, 'STALE_HEAD', 'The base changed or this attempt already owns a private candidate');
        const candidateCommit = await commitTree(target, input, location.gitDirectory);
        const payload = publicationPayload.parse({ kind: 'candidate-publication', operationId: input.operationId, scope: checkpoint.scope, repositoryId: target.id, repositoryRevision: target.revision, location, checkpoint, commit, candidateCommit, candidateRefId, createdBy: config.publisher });
        const intent = CandidatePublicationIntentSchema.parse({ ...payload, fingerprint: digest(JSON.stringify(payload)) });
        await atomicJson(path, { intent, status: 'dispatched' }); await config.recordIntent(intent); await config.afterDispatch?.(intent);
        await authorize(); await locationMatches(target, intent);
        requireCondition(await gitRef(target, target.ref, config.signal) === checkpoint.baseCommit, 'STALE_HEAD', 'The integration base advanced before candidate publication');
        await assertDirectRef(target, candidateRef, config.signal);
        current();
        await engineeringGit(target, ['update-ref', '--no-deref', '--stdin'], `start\nverify ${location.integrationRef} ${checkpoint.baseCommit}\ncreate ${candidateRef} ${candidateCommit}\nprepare\ncommit\n`, config.signal, undefined, Date.now() + Date.parse(checkpoint.deadlineAt) - clock().getTime());
        await syncGitReference(location.gitDirectory, candidateRef); await config.afterRefUpdate?.(intent);
        const receipt = publicationReceipt(intent); await assertEngineeringCandidateAtBase(target, receipt, config.signal);
        await atomicJson(path, { intent, status: 'confirmed', receipt }); return receipt;
      });
    },
    async integrate(input: IntegrateEngineeringCandidate): Promise<DevelopmentIntegrationReceipt> {
      identifier.parse(input.operationId);
      const receipt = RepositoryCandidateReceiptSchema.parse(input.candidateReceipt); const target = binding(receipt.scope, receipt.repositoryId, receipt.repositoryRevision);
      return config.withRepositoryLock(lockId(target), async () => {
        const current = () => { config.signal?.throwIfAborted(); requireCondition(clock().getTime() < Date.parse(input.authorization.expiresAt) && (!config.executionDeadlineAt || clock().getTime() < Date.parse(config.executionDeadlineAt)), 'AUTHORITY_EXPIRED', 'Development integration authorization or execution reservation expired'); };
        const authorize = async () => { current(); integrationPolicy(target, input); await config.authorize({ kind: 'integrate', input }); current(); };
        await authorize(); await receiptAuthority(target, receipt);
        const location = await physicalRepository(target, config.signal); const path = await pathFor(receipt.scope, target.id, input.operationId);
        const payload = integrationPayload.parse({ kind: 'development-integration', operationId: input.operationId, scope: receipt.scope, repositoryId: target.id, repositoryRevision: target.revision, location, candidateReceipt: receipt, candidate: input.candidate, build: input.output.record, verification: input.verification, authorization: input.authorization });
        const intent = DevelopmentIntegrationIntentSchema.parse({ ...payload, fingerprint: digest(JSON.stringify(payload)) }); const previous = checkedOperation(await readOperation(path));
        if (previous) {
          const prior = verifyIntent(previous.intent); requireCondition(prior.fingerprint === intent.fingerprint, 'IDEMPOTENCY_CONFLICT', 'The integration operation was reused for different source or authority');
          requireCondition(previous.status === 'confirmed' && previous.receipt, 'UNCERTAIN_OPERATION', 'Reconcile the prior development ref effect before continuing');
          requireCondition(await gitRef(target, location.integrationRef, config.signal) === receipt.candidateCommit, 'STALE_HEAD', 'The integrated candidate is no longer the current development ref'); return DevelopmentIntegrationReceiptSchema.parse(previous.receipt);
        }
        const conflict = await observeIntegrationConflict(target, receipt, clock().toISOString(), config.signal);
        if (conflict) throw new IntegrationConflictError(conflict);
        await assertEngineeringCandidateAtBase(target, receipt, config.signal);
        await atomicJson(path, { intent, status: 'dispatched' }); await config.recordIntent(intent); await config.afterDispatch?.(intent);
        await authorize(); await locationMatches(target, intent); await assertEngineeringCandidateAtBase(target, receipt, config.signal);
        current();
        await engineeringGit(target, ['update-ref', '--no-deref', '--stdin'], `start\nverify ${engineeringCandidateRef(receipt)} ${receipt.candidateCommit}\nupdate ${location.integrationRef} ${receipt.candidateCommit} ${receipt.baseCommit}\nprepare\ncommit\n`, config.signal, undefined, Date.now() + Date.parse(input.authorization.expiresAt) - clock().getTime());
        await syncGitReference(location.gitDirectory, location.integrationRef); await config.afterRefUpdate?.(intent);
        const result = integrationReceipt(intent); await atomicJson(path, { intent, status: 'confirmed', receipt: result }); return result;
      });
    },
    async reconcile(input: { scope: Scope; repositoryId: string; repositoryRevision: number; operationId: string; originalIntent?: EngineeringGitIntent }): Promise<{ status: 'confirmed'; receipt: Receipt } | { status: 'not-published' }> {
      const target = binding(input.scope, input.repositoryId, input.repositoryRevision);
      return config.withRepositoryLock(lockId(target), async () => {
        config.signal?.throwIfAborted();
        const path = await pathFor(input.scope, target.id, input.operationId); const previous = checkedOperation(await readOperation(path));
        requireCondition(previous || input.originalIntent, 'UNCERTAIN_OPERATION', 'An absent journal requires the original durable operation intent; do not infer nonpublication from a new empty location');
        const intent = verifyIntent(previous?.intent ?? input.originalIntent!);
        assertScope(input.scope, intent.scope);
        requireCondition(intent.operationId === input.operationId && intent.repositoryId === target.id && intent.repositoryRevision === target.revision && (!input.originalIntent || verifyIntent(input.originalIntent).fingerprint === intent.fingerprint), 'IDEMPOTENCY_CONFLICT', 'The reconciliation request does not name the original durable intent');
        await config.authorize({ kind: 'reconcile', intent }); await locationMatches(target, intent);
        if (intent.kind === 'development-integration') {
          const policy = target.integrationPolicy; const authority = intent.authorization;
          requireCondition(policy && policy.verificationProfileDigest === authority.verificationProfileDigest && policy.planRevision === authority.planRevision && policy.policyVersion === authority.policyVersion && JSON.stringify([...policy.requirementVersions].sort()) === JSON.stringify([...authority.requirementVersions].sort()), 'STALE_CONFIGURATION', 'Restore the original protected development policy before reconciling its ref operation');
        }
        const ref = intent.kind === 'candidate-publication' ? engineeringCandidateRef(intent) : intent.location.integrationRef;
        const expectedOld = intent.kind === 'candidate-publication' ? null : intent.candidateReceipt.baseCommit;
        const expectedNew = intent.kind === 'candidate-publication' ? intent.candidateCommit : intent.candidateReceipt.candidateCommit;
        await assertDirectRef(target, ref, config.signal);
        const current = await gitRef(target, ref, config.signal);
        if (current === expectedNew) {
          const candidate = intent.kind === 'candidate-publication' ? publicationReceipt(intent) : intent.candidateReceipt;
          const actual = manifest((await readCommitFiles(target, expectedNew, config.signal)).files);
          requireCondition(digest(engineeringManifestPayload(actual)) === candidate.sourceDigest, 'INTEGRITY_FAILURE', 'The observed candidate bytes differ from the original checkpoint');
          if (intent.kind === 'candidate-publication') requireCondition(await gitRef(target, intent.location.integrationRef, config.signal) === intent.checkpoint.baseCommit, 'STALE_HEAD', 'The historical integration base changed before publication could be reconciled');
          requireCondition(previous?.status !== 'not-published', 'UNCERTAIN_OPERATION', 'The retired operation reference changed after a conclusive inspection');
          const receipt = previous?.status === 'confirmed' && previous.receipt ? previous.receipt : intent.kind === 'candidate-publication' ? candidate : integrationReceipt(intent);
          await atomicJson(path, { intent, status: 'confirmed', receipt }); return { status: 'confirmed', receipt };
        }
        requireCondition(current === expectedOld && previous?.status !== 'confirmed', 'UNCERTAIN_OPERATION', 'The current reference does not match the original effect or expected prior state');
        if (intent.kind === 'candidate-publication') requireCondition(await gitRef(target, intent.location.integrationRef, config.signal) === intent.checkpoint.baseCommit, 'STALE_HEAD', 'Restore the original base before reconciling candidate nonpublication');
        await atomicJson(path, { intent, status: 'not-published' }); return { status: 'not-published' };
      });
    },
  };
}
