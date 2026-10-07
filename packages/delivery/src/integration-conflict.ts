import { z } from 'zod';
import { DigestSchema, IdSchema, RepositoryCandidateReceiptSchema, ScopeSchema, TimestampSchema, type RepositoryCandidateReceipt } from '@coform/contracts';
import { assertDirectRef, gitRef, readCommitFiles, type EngineeringGitBinding } from './engineering-git.js';
import { DeliveryError, digest, requireCondition, safePath } from './shared.js';

const paths = z.array(z.string().min(1).max(240).refine(path => { try { return safePath(path) === path; } catch { return false; } })).max(512)
  .refine(values => new Set(values).size === values.length && JSON.stringify([...values].sort()) === JSON.stringify(values));
const commit = RepositoryCandidateReceiptSchema.shape.baseCommit;
export const IntegrationConflictSchema = z.strictObject({
  version: z.literal('git-integration-conflict@1'), scope: ScopeSchema,
  repositoryId: IdSchema, repositoryRevision: z.number().int().positive(), candidateReceiptId: IdSchema,
  expectedBase: commit, currentHead: commit, candidateCommit: commit, sourceDigest: DigestSchema,
  candidateChangedPaths: paths, headChangedPaths: paths, overlappingPaths: paths, conflictingPaths: paths,
  observedAt: TimestampSchema, digest: DigestSchema,
}).refine(value => value.currentHead !== value.expectedBase &&
  value.overlappingPaths.every(path => value.candidateChangedPaths.includes(path) && value.headChangedPaths.includes(path)) &&
  value.conflictingPaths.every(path => value.overlappingPaths.includes(path)), 'Conflict evidence must describe the changed head and bounded overlapping paths');
export type IntegrationConflict = z.infer<typeof IntegrationConflictSchema>;
export const integrationConflictPayload = ({ digest: _digest, ...payload }: IntegrationConflict) => JSON.stringify(payload);
export class IntegrationConflictError extends DeliveryError {
  constructor(readonly conflict: IntegrationConflict) {
    super('STALE_HEAD', conflict.conflictingPaths.length ? 'The development branch advanced and changed files also changed by this candidate. Review the recorded conflict and prepare a new candidate against the reviewed current base.' : 'The development branch advanced. This candidate needs a new reviewed base, fresh build and integration decision even when its changed files do not conflict.');
  }
}

/** Caller owns the repository lock and has checked the original candidate journal and current human authority. */
export async function observeIntegrationConflict(binding: EngineeringGitBinding & { revision: number }, receipt: RepositoryCandidateReceipt, observedAt: string, signal?: AbortSignal): Promise<IntegrationConflict | undefined> {
  await assertDirectRef(binding, binding.ref, signal);
  const currentHead = await gitRef(binding, binding.ref, signal);
  if (currentHead === receipt.baseCommit) return undefined;
  requireCondition(currentHead, 'STALE_HEAD', 'The registered development branch is missing. Restore its exact identity before reviewing integration.');
  const original = await readCommitFiles(binding, receipt.baseCommit, signal);
  const candidate = await readCommitFiles(binding, receipt.candidateCommit, signal);
  const current = await readCommitFiles(binding, currentHead, signal);
  const state = (tree: typeof original) => new Map(tree.files.map(file => [file.path, `${tree.modes.get(file.path)}:${digest(file.body)}`]));
  const base = state(original); const next = state(candidate); const head = state(current);
  const changed = (other: Map<string, string>) => [...new Set([...base.keys(), ...other.keys()])].filter(path => base.get(path) !== other.get(path)).sort();
  const candidateChangedPaths = changed(next); const headChangedPaths = changed(head);
  const overlappingPaths = candidateChangedPaths.filter(path => headChangedPaths.includes(path));
  const conflictingPaths = overlappingPaths.filter(path => next.get(path) !== head.get(path));
  // Verify again after reading; never describe a moving branch as a stable observation.
  requireCondition(await gitRef(binding, binding.ref, signal) === currentHead, 'STALE_HEAD', 'The development branch changed during conflict inspection. Inspect it again.');
  const value = IntegrationConflictSchema.parse({ version: 'git-integration-conflict@1', scope: receipt.scope, repositoryId: receipt.repositoryId, repositoryRevision: receipt.repositoryRevision, candidateReceiptId: receipt.id,
    expectedBase: receipt.baseCommit, currentHead, candidateCommit: receipt.candidateCommit, sourceDigest: receipt.sourceDigest,
    candidateChangedPaths, headChangedPaths, overlappingPaths, conflictingPaths, observedAt, digest: '0'.repeat(64) });
  return { ...value, digest: digest(integrationConflictPayload(value)) };
}
