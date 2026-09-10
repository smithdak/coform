import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RepositoryCandidateReceiptSchema, type RepositoryCandidateReceipt, type Scope } from '@coform/contracts';
import { assertEngineeringCandidateAtBase } from './engineering-candidates.js';
import { engineeringDirectory, engineeringGit, type EngineeringGitBinding } from './engineering-git.js';
import { CandidateSchema, type Candidate, type CandidateSnapshot, type RepositoryBinding } from './contracts.js';
import { assertScope, DeliveryError, digest, durableMkdir, manifest, manifestDigest, requireCondition, safePath, scopeDigest, writeBundle } from './shared.js';

const execute = promisify(execFile);
async function git(binding: EngineeringGitBinding, args: string[], signal?: AbortSignal): Promise<string> {
  if (binding.effectLockPath) return engineeringGit(binding, args, undefined, signal);
  signal?.throwIfAborted();
  const result = await execute('git', ['--no-pager', '-C', binding.rootPath, ...args], {
    timeout: 10_000, maxBuffer: 5_000_000, encoding: 'buffer',
    ...(signal ? { signal } : {}),
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(result.stdout); }
  catch { throw new DeliveryError('UNSUPPORTED_BINARY', 'The offline fixture profile currently supports UTF-8 repository files only'); }
}
/** Paths and Git refs are installed by a trusted operator, never accepted from API commands. */
export function createLocalRepositoryStore(root: string, bindings: readonly (EngineeringGitBinding & { revision?: number })[], options?: { validateCandidateReceipt: (receipt: RepositoryCandidateReceipt) => Promise<void> }) {
  const find = (scope: Scope, id: string): EngineeringGitBinding & { revision?: number } => {
    const binding = bindings.find((entry) => entry.id === id);
    requireCondition(binding, 'UNKNOWN_REPOSITORY', 'This repository binding is not configured');
    assertScope(binding.scope, scope);
    return binding;
  };
  return {
    async assertCurrent(candidate: Candidate, signal?: AbortSignal): Promise<void> {
      CandidateSchema.parse(candidate);
      const binding = find(candidate.scope, candidate.repositoryId);
      requireCondition((await git(binding, ['rev-parse', '--verify', `${binding.ref}^{commit}`], signal)).trim() === candidate.candidateCommit, 'STALE_HEAD', 'The repository reference advanced; rebuild and request a new decision');
    },
    async assertCandidateCurrent(candidate: Candidate, receipt: RepositoryCandidateReceipt, signal?: AbortSignal): Promise<void> {
      CandidateSchema.parse(candidate); const value = RepositoryCandidateReceiptSchema.parse(receipt);
      requireCondition(options?.validateCandidateReceipt, 'AUTHORITY_REQUIRED', 'Candidate snapshots require a trusted current receipt validator');
      await options.validateCandidateReceipt(value);
      requireCondition(candidate.baseCommit === value.baseCommit && candidate.candidateCommit === value.candidateCommit && candidate.repositoryId === value.repositoryId && candidate.sourceDigest === value.sourceDigest, 'INTEGRITY_FAILURE', 'The snapshot differs from its authorized candidate receipt');
      await assertEngineeringCandidateAtBase(find(candidate.scope, candidate.repositoryId), value, signal);
      await options.validateCandidateReceipt(value); signal?.throwIfAborted();
    },
    async snapshot(input: { scope: Scope; repositoryId: string; baseCommit: string; candidateCommit: string; candidateReceipt?: RepositoryCandidateReceipt }, signal?: AbortSignal): Promise<CandidateSnapshot> {
      const binding = find(input.scope, input.repositoryId);
      requireCondition(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(input.baseCommit) && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(input.candidateCommit), 'INVALID_COMMIT', 'Snapshot commits must be complete immutable object identifiers');
      await git(binding, ['merge-base', '--is-ancestor', input.baseCommit, input.candidateCommit], signal);
      if (input.candidateReceipt) {
        const receipt = RepositoryCandidateReceiptSchema.parse(input.candidateReceipt);
        requireCondition(options?.validateCandidateReceipt, 'AUTHORITY_REQUIRED', 'Candidate snapshots require a trusted current receipt validator');
        await options.validateCandidateReceipt(receipt);
        requireCondition(input.baseCommit === receipt.baseCommit && input.candidateCommit === receipt.candidateCommit && input.repositoryId === receipt.repositoryId, 'INTEGRITY_FAILURE', 'The selected commits differ from their authorized candidate receipt');
        await assertEngineeringCandidateAtBase(binding, receipt, signal);
      } else requireCondition((await git(binding, ['rev-parse', '--verify', `${binding.ref}^{commit}`], signal)).trim() === input.candidateCommit, 'STALE_HEAD', 'The candidate must match the configured integration reference');
      const tree = (await git(binding, ['ls-tree', '-rz', '--full-tree', input.candidateCommit], signal)).split('\0').filter(Boolean);
      const files: Array<{ path: string; body: string }> = [];
      let sourceBytes = 0;
      requireCondition(tree.length <= 256, 'INVALID_BUNDLE', 'The local fixture profile supports at most 256 source files');
      for (const entry of tree) {
        signal?.throwIfAborted();
        const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/.exec(entry);
        requireCondition(match, 'UNSAFE_REPOSITORY', 'Submodules, links, and nonregular source objects are unsupported');
        const path = safePath(match[3]!);
        const body = await git(binding, ['cat-file', 'blob', match[2]!], signal);
        sourceBytes += Buffer.byteLength(body);
        requireCondition(sourceBytes <= 5_000_000, 'INVALID_BUNDLE', 'The source snapshot exceeds the 5 MB profile limit');
        files.push({ path, body });
      }
      const entries = manifest(files);
      const sourceDigest = manifestDigest(entries);
      const id = randomUUID();
      const snapshotRef = `${scopeDigest(input.scope)}/${digest(binding.id)}/${id}`;
      const directory = resolve(root, snapshotRef);
      if (input.candidateReceipt) await options!.validateCandidateReceipt(input.candidateReceipt);
      await engineeringDirectory(root);
      requireCondition(await realpath(root) === resolve(root) && directory.startsWith(`${await realpath(root)}/`), 'UNSAFE_PATH', 'Snapshot storage escaped the configured root');
      await writeBundle(directory, files, signal);
      const { candidateReceipt: receipt, ...commits } = input;
      if (receipt) requireCondition(sourceDigest === receipt.sourceDigest, 'INTEGRITY_FAILURE', 'The committed candidate differs from its receipt manifest');
      const candidate = CandidateSchema.parse({ id, ...commits, sourceDigest, files: entries, snapshotRef });
      if (receipt) await options!.validateCandidateReceipt(receipt);
      signal?.throwIfAborted();
      return { candidate, directory: join(root, snapshotRef) };
    },
  };
}
