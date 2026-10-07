import { createHash } from 'node:crypto';
import { lstat, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import type { EngineeringBaseProof } from '@coform/delivery';
import {
  ArtifactVersionSchema, DigestSchema, EngineeringAttemptSchema, EngineeringBrokerActionSchema,
  EngineeringBrokerRequestSchema, EngineeringFileSchema, EngineeringManifestSchema, WorkspaceCheckpointSchema,
  engineeringCheckpointPayload, engineeringManifestPayload,
  type EngineeringAttempt, type EngineeringBrokerAction, type EngineeringBrokerRequest, type EngineeringFile,
} from '@coform/contracts';
import {
  assertEngineeringAttemptAuthority, assertEngineeringCheckpoint, engineeringFileManifest, validateEngineeringEdits,
  type EngineeringAuthorityInput,
} from '@coform/domain';
import {
  atomicPrivateJson, isMissing, privateDirectory, readPrivate, requireStorage, storageBytes, syncDirectory, writePrivate,
} from './filesystem.js';

export type EngineeringAuthoritySnapshot = Omit<EngineeringAuthorityInput, 'request' | 'action' | 'now'> & { toolEffectsAllowed: boolean; baseProof?: EngineeringBaseProof };
export type EngineeringWorkspaceLock = <T>(key: string, action: () => Promise<T>) => Promise<T>;
export interface EngineeringWorkspaceConfig {
  /** Private supervisor storage. This path and these callbacks never enter the runtime tool interface. */
  root: string;
  withWorkspaceLock: EngineeringWorkspaceLock;
  loadAuthority: (request: EngineeringBrokerRequest, action: EngineeringBrokerAction) => Promise<EngineeringAuthoritySnapshot>;
  /** Trusted repository adapter must resolve the pinned base, never an arbitrary runtime path or ref. */
  loadBase: (attempt: EngineeringAttempt, signal?: AbortSignal) => Promise<{ baseCommit: string; files: EngineeringFile[] }>;
  now?: () => string;
  /** Trusted diagnostics/fault injection; an exception leaves the durable operation recoverable. */
  observeDurableBoundary?: (boundary: 'generation' | 'prepared' | 'published') => Promise<void>;
}
const hash = (body: string) => createHash('sha256').update(body).digest('hex');
const StateSchema = z.strictObject({
  version: z.literal(1), identityDigest: DigestSchema, baseSourceDigest: DigestSchema, sourceDigest: DigestSchema,
  checkpointDigest: DigestSchema.nullable(), checkpointId: z.string().nullable(), sequence: z.number().int().min(0).max(32),
});
type State = z.infer<typeof StateSchema>;
const ResultSchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('repository.readFiles'), sourceDigest: DigestSchema, checkpointDigest: DigestSchema.nullable(),
    files: z.array(z.strictObject({ path: z.string(), digest: DigestSchema.nullable(), content: z.string().nullable() })).max(256) }),
  z.strictObject({ operation: z.literal('workspace.applyChanges'), sourceDigest: DigestSchema, checkpointDigest: DigestSchema.nullable(), files: EngineeringManifestSchema }),
  z.strictObject({ operation: z.literal('workspace.checkpoint'), checkpoint: WorkspaceCheckpointSchema, patchArtifact: ArtifactVersionSchema }),
]);
export type EngineeringBrokerResult = z.infer<typeof ResultSchema>;
const JournalSchema = z.strictObject({
  version: z.literal(1), requestDigest: DigestSchema, identityDigest: DigestSchema,
  before: StateSchema, after: StateSchema, result: ResultSchema, status: z.enum(['prepared', 'confirmed']),
});
type Journal = z.infer<typeof JournalSchema>;
function identity(attempt: EngineeringAttempt): string {
  const { id: _id, status: _status, sessionRef: _session, checkpointId: _checkpoint, checkpointDigest: _digest, ...binding } = EngineeringAttemptSchema.parse(attempt);
  return JSON.stringify(binding);
}
const sameState = (left: State, right: State): boolean => JSON.stringify(left) === JSON.stringify(right);
const json = async (path: string): Promise<unknown> => JSON.parse(await readPrivate(path));
async function exists(path: string): Promise<boolean> { try { await lstat(path); return true; } catch (error) { if (isMissing(error)) return false; throw error; } }
/** These names are unpublished atomic replacements, never receipts. Caller holds the workspace lock and verified the canonical record. */
async function cleanupAtomicTemps(path: string): Promise<void> {
  const parent = dirname(path); await privateDirectory(parent, false);
  const prefix = `${basename(path)}.pending-`;
  for (const name of await readdir(parent)) {
    if (!name.startsWith(prefix)) continue;
    requireStorage(/^[a-f0-9-]{36}$/.test(name.slice(prefix.length)), 'UNSAFE_STORAGE', 'Unexpected atomic replacement name');
    const info = await lstat(join(parent, name));
    requireStorage(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.uid === process.getuid?.() && (info.mode & 0o077) === 0 && info.size <= 40_000_000,
      'UNSAFE_STORAGE', 'An interrupted replacement is not private regular storage');
    await rm(join(parent, name));
  }
  await syncDirectory(parent);
}
function storageKey(attempt: EngineeringAttempt): string {
  const scope = attempt.scope;
  return hash(JSON.stringify([scope.organizationId, scope.workspaceId, scope.clientId, scope.clientSpaceId, scope.engagementId, attempt.workspaceId]));
}
function patchBody(files: EngineeringFile[], baseFiles: EngineeringFile[], attempt: EngineeringAttempt, sourceDigest: string): string {
  return JSON.stringify({ version: 1, mode: attempt.mode, baseCommit: attempt.baseCommit, sourceDigest,
    changes: files.filter((file) => baseFiles.find((base) => base.path === file.path)?.body !== file.body).map((file) => {
      const base = baseFiles.find((base) => base.path === file.path);
      return { path: file.path, expectedDigest: base ? hash(base.body) : null, content: file.body };
    }) });
}

/** Bounded file tools, immutable local artifacts, and crash-safe command receipts. No process/native model is launched here. */
export async function createEngineeringWorkspaceStore(config: EngineeringWorkspaceConfig) {
  const root = resolve(config.root);
  requireStorage(root === config.root, 'UNSAFE_STORAGE', 'Engineering storage requires an absolute canonical path');
  await privateDirectory(root);
  const now = config.now ?? (() => new Date().toISOString());

  async function authority(request: EngineeringBrokerRequest, action: EngineeringBrokerAction, signal?: AbortSignal, replayRead = false): Promise<EngineeringAuthorityInput & { toolEffectsAllowed: boolean }> {
    signal?.throwIfAborted();
    const snapshot = structuredClone(await config.loadAuthority(request, action));
    const input = { ...snapshot, request: replayRead ? { ...request, expectedCheckpointDigest: snapshot.attempt.checkpointDigest ?? null } : request, action, now: now() };
    await assertEngineeringAttemptAuthority(input);
    if (!replayRead) requireStorage(input.toolEffectsAllowed === true, 'CHECKPOINT_FROZEN', 'The final checkpoint is frozen for repository publication; only existing receipts may be read');
    signal?.throwIfAborted();
    requireStorage(Date.parse(input.attempt.deadlineAt) > Date.parse(now()), 'EXECUTION_DEADLINE', 'The engineering execution deadline has elapsed');
    return input;
  }
  async function readGeneration(directory: string, sourceDigest: string, signal?: AbortSignal): Promise<EngineeringFile[]> {
    const generation = join(directory, 'generations', sourceDigest.replace(/^sha256:/, ''));
    requireStorage(await exists(generation), 'INCOMPLETE_WORKSPACE', 'The durable generation is missing');
    await privateDirectory(generation, false);
    const entries = EngineeringManifestSchema.parse(await json(join(generation, 'manifest.json')));
    requireStorage(hash(engineeringManifestPayload(entries)) === sourceDigest.replace(/^sha256:/, ''), 'INTEGRITY_FAILURE', 'The source manifest changed');
    const files: EngineeringFile[] = [];
    const expectedPaths = new Set(entries.map((entry) => entry.path));
    const discovered = new Set<string>();
    async function walk(path: string, prefix = ''): Promise<void> {
      signal?.throwIfAborted(); await privateDirectory(path, false);
      for (const entry of await readdir(path, { withFileTypes: true })) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        requireStorage(!entry.isSymbolicLink(), 'UNSAFE_STORAGE', 'Workspace generations cannot contain links');
        if (entry.isDirectory()) {
          requireStorage(entries.some((file) => file.path.startsWith(`${relative}/`)), 'INTEGRITY_FAILURE', 'Unexpected generation directory');
          await walk(join(path, entry.name), relative);
        } else {
          requireStorage(entry.isFile() && expectedPaths.has(relative), 'INTEGRITY_FAILURE', 'Unexpected generation file');
          discovered.add(relative);
        }
      }
    }
    await walk(join(generation, 'files'));
    requireStorage(discovered.size === entries.length, 'INCOMPLETE_WORKSPACE', 'A source file is missing from the generation');
    for (const entry of entries) {
      signal?.throwIfAborted();
      const body = await readPrivate(join(generation, 'files', entry.path), 5_000_000);
      requireStorage(hash(body) === entry.digest.replace(/^sha256:/, '') && Buffer.byteLength(body) === entry.byteLength, 'INTEGRITY_FAILURE', 'A workspace source file changed');
      files.push(EngineeringFileSchema.parse({ path: entry.path, kind: 'regular', body }));
    }
    return files;
  }
  async function writeGeneration(directory: string, files: EngineeringFile[], signal?: AbortSignal): Promise<string> {
    const entries = await engineeringFileManifest(files); const sourceDigest = hash(engineeringManifestPayload(entries));
    const destination = join(directory, 'generations', sourceDigest);
    if (await exists(destination)) { await readGeneration(directory, sourceDigest, signal); return sourceDigest; }
    const staging = join(directory, 'generations', `.pending-${sourceDigest}`);
    if (await exists(staging)) {
      await storageBytes(staging); // Validate ownership/no links before discarding only this unpublished generation.
      await rm(staging, { recursive: true }); await syncDirectory(dirname(staging));
    }
    await privateDirectory(staging); await privateDirectory(join(staging, 'files'));
    try {
      for (const file of files) {
        signal?.throwIfAborted();
        await privateDirectory(dirname(join(staging, 'files', file.path)));
        await writePrivate(join(staging, 'files', file.path), file.body);
      }
      await writePrivate(join(staging, 'manifest.json'), JSON.stringify(entries));
      await syncDirectory(staging); await rename(staging, destination); await syncDirectory(dirname(destination));
    } finally { await rm(staging, { recursive: true, force: true }); }
    return sourceDigest;
  }
  async function initialize(directory: string, input: EngineeringAuthorityInput, signal?: AbortSignal): Promise<void> {
    const staging = `${directory}.pending`;
    requireStorage(!await exists(staging), 'INCOMPLETE_WORKSPACE', 'An interrupted workspace initialization requires recovery or a new authorized attempt');
    const base = await config.loadBase(input.attempt, signal);
    requireStorage(base.baseCommit === input.attempt.baseCommit, 'STALE_BASE', 'The repository adapter returned a different base commit');
    await engineeringFileManifest(base.files);
    await authority(input.request, input.action, signal);
    await privateDirectory(staging); await privateDirectory(join(staging, 'generations')); await privateDirectory(join(staging, 'operations'));
    try {
      const sourceDigest = await writeGeneration(staging, base.files, signal);
      const identityBody = JSON.stringify({ binding: identity(input.attempt), baseSourceDigest: sourceDigest });
      await writePrivate(join(staging, 'identity.json'), identityBody);
      const initial: State = { version: 1, identityDigest: hash(identityBody), baseSourceDigest: sourceDigest, sourceDigest, checkpointDigest: null, checkpointId: null, sequence: 0 };
      await writePrivate(join(staging, 'current.json'), JSON.stringify(initial));
      await authority(input.request, input.action, signal);
      requireStorage(!input.attempt.checkpointDigest, 'INCOMPLETE_WORKSPACE', 'A prior checkpoint cannot be recovered from a fresh empty workspace');
      await rename(staging, directory); await syncDirectory(root);
    } finally { await rm(staging, { recursive: true, force: true }); }
  }
  async function state(directory: string, attempt: EngineeringAttempt): Promise<State> {
    await privateDirectory(directory, false);
    const identityBody = await readPrivate(join(directory, 'identity.json'), 16_000);
    const storedIdentity = z.strictObject({ binding: z.string(), baseSourceDigest: DigestSchema }).parse(JSON.parse(identityBody));
    requireStorage(storedIdentity.binding === identity(attempt), 'WORKSPACE_BINDING', 'The workspace belongs to a different attempt, actor, scope, or configuration');
    const current = StateSchema.parse(await json(join(directory, 'current.json')));
    requireStorage(current.identityDigest === hash(identityBody) && current.baseSourceDigest === storedIdentity.baseSourceDigest, 'INTEGRITY_FAILURE', 'The workspace pointer lost its immutable identity or base');
    return current;
  }
  async function previousCheckpoint(directory: string, id: string | null) {
    if (id === null) return undefined;
    const names = await readdir(join(directory, 'operations'));
    requireStorage(names.length <= 32, 'STORAGE_LIMIT', 'The checkpoint history exceeded the operation limit');
    for (const name of names) {
      requireStorage(/^[a-f0-9]{64}\.json$/.test(name), 'UNCERTAIN_OPERATION', 'An interrupted journal requires recovery');
      const record = JournalSchema.parse(await json(join(directory, 'operations', name)));
      if (record.result.operation === 'workspace.checkpoint' && record.result.checkpoint.id === id) return record.result.checkpoint;
    }
    requireStorage(false, 'INCOMPLETE_WORKSPACE', 'The previous checkpoint is missing from durable history');
  }
  async function validateJournalResult(directory: string, journal: Journal, input: EngineeringAuthorityInput, action: EngineeringBrokerAction, signal?: AbortSignal) {
    const result = journal.result;
    requireStorage(result.operation === action.operation, 'INTEGRITY_FAILURE', 'The stored result belongs to a different tool operation');
    const files = await readGeneration(directory, journal.after.sourceDigest, signal);
    if (result.operation === 'workspace.checkpoint') {
      requireStorage(result.checkpoint.id === journal.after.checkpointId && result.checkpoint.digest === journal.after.checkpointDigest &&
        result.checkpoint.sourceDigest === journal.after.sourceDigest && journal.before.sourceDigest === journal.after.sourceDigest,
        'INTEGRITY_FAILURE', 'The checkpoint receipt no longer matches its durable pointer transition');
      requireStorage(action.operation === 'workspace.checkpoint' && action.sourceDigest.replace(/^sha256:/, '') === journal.after.sourceDigest &&
        result.patchArtifact.body === patchBody(files, await readGeneration(directory, journal.before.baseSourceDigest, signal), input.attempt, journal.after.sourceDigest),
        'IMMUTABLE_VERSION', 'The checkpoint patch differs from its exact source and original base');
      const previous = await previousCheckpoint(directory, journal.before.checkpointId);
      const { checkpointId: _id, checkpointDigest: _digest, ...binding } = input.attempt;
      const attempt = { ...binding, ...(journal.before.checkpointId ? { checkpointId: journal.before.checkpointId } : {}),
        ...(journal.before.checkpointDigest ? { checkpointDigest: journal.before.checkpointDigest } : {}) };
      await assertEngineeringCheckpoint({ spec: input.spec, attempt, checkpoint: result.checkpoint, patchArtifact: result.patchArtifact, files, ...(previous ? { previous } : {}) });
    } else {
      requireStorage(result.sourceDigest === journal.after.sourceDigest && result.checkpointDigest === journal.before.checkpointDigest &&
        journal.before.checkpointId === journal.after.checkpointId && journal.before.checkpointDigest === journal.after.checkpointDigest,
        'INTEGRITY_FAILURE', 'The file tool receipt changed its source or checkpoint anchor');
      if (result.operation === 'workspace.applyChanges') {
        const changed = await validateEngineeringEdits({ ...input, files: await readGeneration(directory, journal.before.sourceDigest, signal) });
        requireStorage(engineeringManifestPayload(result.files) === engineeringManifestPayload(await engineeringFileManifest(files)) &&
          engineeringManifestPayload(result.files) === engineeringManifestPayload(await engineeringFileManifest(changed)),
          'INTEGRITY_FAILURE', 'The edit receipt differs from the originally authorized changes');
      }
      else {
        requireStorage(action.operation === 'repository.readFiles' && journal.before.sourceDigest === journal.after.sourceDigest, 'INTEGRITY_FAILURE', 'The read operation changed source');
        const expected = action.paths.map((path) => { const file = files.find((file) => file.path === path); return { path, digest: file ? hash(file.body) : null, content: file?.body ?? null }; });
        requireStorage(JSON.stringify(expected) === JSON.stringify(result.files), 'INTEGRITY_FAILURE', 'The cached file contents changed');
      }
    }
  }
  async function completeJournal(directory: string, path: string, journal: Journal, request: EngineeringBrokerRequest, action: EngineeringBrokerAction, signal?: AbortSignal): Promise<EngineeringBrokerResult> {
    const input = await authority(request, action, signal, true);
    const current = await state(directory, input.attempt);
    requireStorage(journal.identityDigest === current.identityDigest && journal.before.identityDigest === current.identityDigest && journal.after.identityDigest === current.identityDigest &&
      journal.before.baseSourceDigest === current.baseSourceDigest && journal.after.baseSourceDigest === current.baseSourceDigest &&
      journal.after.sequence === journal.before.sequence + 1, 'INTEGRITY_FAILURE', 'The command journal lost its execution binding');
    if (journal.status === 'confirmed') {
      requireStorage(current.sequence >= journal.after.sequence, 'INTEGRITY_FAILURE', 'A confirmed receipt is ahead of the durable workspace');
      await validateJournalResult(directory, journal, input, action, signal);
      await cleanupAtomicTemps(path); await cleanupAtomicTemps(join(directory, 'current.json'));
      await authority(request, action, signal, true);
      return journal.result;
    }
    if (sameState(current, journal.before)) {
      const currentInput = await authority(request, action, signal);
      if (action.operation === 'workspace.applyChanges') {
        const files = await readGeneration(directory, journal.before.sourceDigest, signal);
        const changed = await validateEngineeringEdits({ ...currentInput, files });
        requireStorage(hash(engineeringManifestPayload(await engineeringFileManifest(changed))) === journal.after.sourceDigest,
          'INTEGRITY_FAILURE', 'The prepared edit differs from its original durable intent');
        requireStorage(await storageBytes(directory) + changed.reduce((sum, file) => sum + Buffer.byteLength(file.body), 0) + Buffer.byteLength(JSON.stringify(journal)) * 2 + 100_000 < 64_000_000,
          'STORAGE_LIMIT', 'Recovery cannot exceed the original workspace storage allowance');
        await writeGeneration(directory, changed, signal); await config.observeDurableBoundary?.('generation');
      }
      await validateJournalResult(directory, journal, currentInput, action, signal);
      await authority(request, action, signal);
      await atomicPrivateJson(join(directory, 'current.json'), journal.after);
      await config.observeDurableBoundary?.('published');
    } else {
      requireStorage(sameState(current, journal.after), 'UNCERTAIN_OPERATION', 'The workspace pointer no longer matches the original operation');
      await validateJournalResult(directory, journal, input, action, signal);
    }
    // Once the effect is durable, receipt cleanup completes even if cancellation arrives. It cannot start another edit.
    await atomicPrivateJson(path, { ...journal, status: 'confirmed' });
    await cleanupAtomicTemps(path); await cleanupAtomicTemps(join(directory, 'current.json'));
    await authority(request, action, signal, true);
    return journal.result;
  }

  async function execute(rawRequest: EngineeringBrokerRequest, rawAction: EngineeringBrokerAction, signal?: AbortSignal): Promise<EngineeringBrokerResult> {
    const request = EngineeringBrokerRequestSchema.parse(rawRequest); const action = EngineeringBrokerActionSchema.parse(rawAction);
    // This first authorization permits only looking up a prior immutable receipt. Fresh effects check the original anchor below.
    const initial = await authority(request, action, signal, true);
    const key = storageKey(initial.attempt); const directory = join(root, key);
    return config.withWorkspaceLock(key, async () => {
      let input = await authority(request, action, signal, true);
      if (!await exists(directory)) { input = await authority(request, action, signal); await initialize(directory, input, signal); }
      const current = await state(directory, input.attempt);
      await privateDirectory(join(directory, 'operations'), false);
      const path = join(directory, 'operations', `${hash(request.id)}.json`);
      const requestDigest = hash(JSON.stringify(request));
      if (await exists(path)) {
        const journal = JournalSchema.parse(await json(path));
        requireStorage(journal.requestDigest === requestDigest, 'IDEMPOTENCY_CONFLICT', 'This operation ID is already bound to a different request');
        return completeJournal(directory, path, journal, request, action, signal);
      }
      input = await authority(request, action, signal);
      requireStorage(current.checkpointDigest === request.expectedCheckpointDigest && current.checkpointId === (input.attempt.checkpointId ?? null),
        'CHECKPOINT_PENDING', 'The authoritative attempt and local durable checkpoint must agree before another tool operation');
      const operationPaths = await readdir(join(directory, 'operations'));
      requireStorage(operationPaths.length === current.sequence && operationPaths.length < 32, 'INCOMPLETE_WORKSPACE', 'Command history is missing, interrupted, or exhausted');
      for (const name of operationPaths) {
        requireStorage(/^[a-f0-9]{64}\.json$/.test(name), 'UNCERTAIN_OPERATION', 'An interrupted command requires recovery before another tool call');
        const prior = JournalSchema.parse(await json(join(directory, 'operations', name)));
        requireStorage(prior.status === 'confirmed' && prior.identityDigest === current.identityDigest, 'UNCERTAIN_OPERATION', 'A previous command still requires reconciliation');
      }
      const allocated = await storageBytes(directory);
      const files = await readGeneration(directory, current.sourceDigest, signal);
      let result: EngineeringBrokerResult; let next = { ...current, sequence: current.sequence + 1 };
      if (action.operation === 'repository.readFiles') {
        result = { operation: action.operation, sourceDigest: current.sourceDigest, checkpointDigest: current.checkpointDigest,
          files: action.paths.map((path) => { const file = files.find((file) => file.path === path); return { path, digest: file ? hash(file.body) : null, content: file?.body ?? null }; }) };
      } else if (action.operation === 'workspace.applyChanges') {
        const changed = await validateEngineeringEdits({ ...input, files });
        const entries = await engineeringFileManifest(changed); const sourceDigest = hash(engineeringManifestPayload(entries));
        requireStorage(allocated + entries.reduce((sum, file) => sum + file.byteLength, 0) + 100_000 < 64_000_000, 'STORAGE_LIMIT', 'This edit exceeds the workspace storage allowance');
        result = { operation: action.operation, sourceDigest, files: entries, checkpointDigest: current.checkpointDigest }; next.sourceDigest = sourceDigest;
      } else {
        requireStorage(action.sourceDigest.replace(/^sha256:/, '') === current.sourceDigest, 'REVISION_CONFLICT', 'The checkpoint source anchor is stale');
        const baseFiles = await readGeneration(directory, current.baseSourceDigest, signal);
        const entries = await engineeringFileManifest(files);
        const previousResult = current.checkpointId ? (await Promise.all(operationPaths.map(async (name) => JournalSchema.parse(await json(join(directory, 'operations', name))).result)))
          .find((result) => result.operation === 'workspace.checkpoint' && result.checkpoint.id === current.checkpointId) : undefined;
        const previous = previousResult?.operation === 'workspace.checkpoint' ? previousResult.checkpoint : undefined;
        requireStorage(current.checkpointId === null || previous, 'INCOMPLETE_WORKSPACE', 'The earlier checkpoint artifact is missing');
        const contributors = [...(previous?.contributors ?? input.currentWork.contributors)];
        if (!contributors.some((actor) => actor.id === input.attempt.actor.id && actor.kind === input.attempt.actor.kind)) contributors.push(input.attempt.actor);
        const patch = patchBody(files, baseFiles, input.attempt, current.sourceDigest);
        requireStorage(Buffer.byteLength(patch) <= 5_000_000, 'PATCH_LIMIT', 'The escaped patch artifact exceeds the 5 MB publication profile');
        const createdAt = now(); const checkpointId = `checkpoint-${hash(`${key}:${request.id}`)}`;
        const patchArtifact = ArtifactVersionSchema.parse({ id: `patch-${hash(checkpointId)}`, scope: input.attempt.scope,
          workItemId: input.spec.work.id, revision: current.sequence + 1, digest: hash(patch), mediaType: 'application/vnd.coform.engineering-patch+json', body: patch,
          contextBundleId: input.spec.contextBundleId, ...(input.spec.work.prerequisiteBinding ? { prerequisiteBinding: input.spec.work.prerequisiteBinding } : {}), createdBy: input.attempt.actor, contributors, attributionComplete: true, createdAt,
          audience: input.spec.outputAudience, sourceRevision: input.spec.work.revision, durable: true });
        const binding = JSON.parse(identity(input.attempt)) as object;
        let checkpoint = WorkspaceCheckpointSchema.parse({ ...binding, id: checkpointId, previousDigest: current.checkpointDigest,
          files: entries, sourceDigest: current.sourceDigest, patchArtifactId: patchArtifact.id, patchDigest: patchArtifact.digest,
          contributors, audience: input.spec.outputAudience, durable: true, createdBy: input.attempt.actor, createdAt, digest: '0'.repeat(64) });
        checkpoint = { ...checkpoint, digest: hash(engineeringCheckpointPayload(checkpoint)) };
        await assertEngineeringCheckpoint({ spec: input.spec, attempt: input.attempt, checkpoint, patchArtifact, files, ...(previous ? { previous } : {}) });
        result = { operation: action.operation, checkpoint, patchArtifact }; next = { ...next, checkpointId, checkpointDigest: checkpoint.digest };
      }
      const journal: Journal = { version: 1, requestDigest, identityDigest: current.identityDigest, before: current, after: next, result, status: 'prepared' };
      // Reserve both the journal and its atomic replacement. Partial files are included in the next quota scan.
      requireStorage(await storageBytes(directory) + Buffer.byteLength(JSON.stringify(journal)) * 2 + 100_000 < 64_000_000,
        'STORAGE_LIMIT', 'This command exceeds the workspace storage allowance');
      await authority(request, action, signal);
      await writePrivate(path, JSON.stringify(journal)); await config.observeDurableBoundary?.('prepared');
      return completeJournal(directory, path, journal, request, action, signal);
    });
  }
  /** Supervisor-only export. The runtime tool surface receives execute alone and cannot read the complete source tree. */
  async function exportCheckpoint(request: EngineeringBrokerRequest, action: Extract<EngineeringBrokerAction, { operation: 'workspace.checkpoint' }>, signal?: AbortSignal) {
    const result = await execute(request, action, signal);
    requireStorage(result.operation === 'workspace.checkpoint', 'INVALID_OPERATION', 'Candidate publication requires a checkpoint receipt');
    const input = await authority(request, action, signal, true); const key = storageKey(input.attempt);
    return config.withWorkspaceLock(key, async () => {
      await authority(request, action, signal, true);
      await state(join(root, key), input.attempt);
      const files = await readGeneration(join(root, key), result.checkpoint.sourceDigest, signal);
      await authority(request, action, signal, true);
      return { ...result, files };
    });
  }
  return { execute, exportCheckpoint };
}
export type EngineeringWorkspaceStore = Awaited<ReturnType<typeof createEngineeringWorkspaceStore>>;
