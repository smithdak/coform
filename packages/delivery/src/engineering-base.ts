import { z } from 'zod';
import { EngineeringBaseAdoptionSchema, MAXIMUM_ENGINEERING_BASE_ADOPTIONS, engineeringBaseAdoptionPayload, type EngineeringBaseAdoptionRef, type Scope } from '@coform/contracts';
import { DevelopmentIntegrationReceiptSchema } from './engineering-candidates.js';
import { assertScope, digest, requireCondition } from './shared.js';

export const EngineeringBaseProofSchema = z.array(z.strictObject({
  adoption: EngineeringBaseAdoptionSchema, receipt: DevelopmentIntegrationReceiptSchema,
})).max(MAXIMUM_ENGINEERING_BASE_ADOPTIONS);
export type EngineeringBaseProof = z.infer<typeof EngineeringBaseProofSchema>;
export type EngineeringBaseAnchor = { id: string; scope: Scope; revision: number; baseCommit: string };
export const integrationReceiptDigest = (value: unknown) => digest(JSON.stringify(DevelopmentIntegrationReceiptSchema.parse(value)));

/** Structural provenance only. The caller must also check current audience and
 * the supervisor's protected confirmed Git journals before invoking a provider. */
export function assertEngineeringBaseProof(anchor: EngineeringBaseAnchor, baseCommit: string, reference: EngineeringBaseAdoptionRef | undefined, rawProof: unknown): EngineeringBaseProof {
  const proof = EngineeringBaseProofSchema.parse(rawProof);
  requireCondition(Boolean(reference) === Boolean(proof.length), 'BASE_PROOF_REQUIRED', 'An adopted engineering base requires its exact complete lineage');
  let previousCommit = anchor.baseCommit;
  let previous: EngineeringBaseAdoptionRef | undefined;
  for (const [index, { adoption, receipt }] of proof.entries()) {
    assertScope(anchor.scope, adoption.scope); assertScope(anchor.scope, receipt.scope);
    requireCondition(adoption.repositoryId === anchor.id && adoption.repositoryRevision === anchor.revision &&
      receipt.repositoryId === anchor.id && receipt.repositoryRevision === anchor.revision && adoption.operatorBaseCommit === anchor.baseCommit &&
      adoption.sequence === index + 1 && adoption.previousCommit === previousCommit && JSON.stringify(adoption.previous) === JSON.stringify(previous),
    'BASE_PROOF_CHANGED', 'The engineering base lineage differs from the operator registration or previous human decision');
    requireCondition(digest(engineeringBaseAdoptionPayload(adoption)) === adoption.digest && integrationReceiptDigest(receipt) === adoption.integrationReceiptDigest &&
      receipt.operationId === adoption.integrationJobId && receipt.baseCommit === adoption.previousCommit && receipt.candidateCommit === adoption.baseCommit &&
      Date.parse(receipt.observedAt) <= Date.parse(adoption.createdAt), 'BASE_PROOF_CHANGED', 'The adopted base differs from its full confirmed integration receipt');
    previousCommit = adoption.baseCommit; previous = { id: adoption.id, digest: adoption.digest };
  }
  requireCondition(previousCommit === baseCommit && JSON.stringify(previous) === JSON.stringify(reference), 'BASE_PROOF_CHANGED', 'The execution must pin the exact final reviewed base decision');
  return proof;
}
