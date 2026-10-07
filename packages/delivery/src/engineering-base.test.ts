import { expect, test } from 'vitest';
import { EngineeringBaseAdoptionSchema, engineeringBaseAdoptionPayload, type EngineeringBaseAdoptionRef } from '@coform/contracts';
import { assertEngineeringBaseProof, integrationReceiptDigest, type EngineeringBaseProof } from './engineering-base.js';
import { DevelopmentIntegrationReceiptSchema } from './engineering-candidates.js';
import { digest } from './shared.js';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const anchor = { id: 'repository', scope, revision: 1, baseCommit: 'a'.repeat(40) };
function chain(length: number): EngineeringBaseProof {
  const proof: EngineeringBaseProof = []; let baseCommit = anchor.baseCommit; let previous: EngineeringBaseAdoptionRef | undefined;
  for (let index = 0; index < length; index++) {
    const next = digest(`candidate-${index}`).slice(0, 40);
    const receipt = DevelopmentIntegrationReceiptSchema.parse({ id: `receipt-${index}`, operationId: `integration-${index}`, scope, repositoryId: anchor.id, repositoryRevision: 1,
      baseCommit, candidateCommit: next, candidateReceiptId: `candidate-receipt-${index}`, checkpointDigest: digest('checkpoint'), sourceDigest: digest('source'),
      authorizationId: `human-delivery-${index}`, buildId: `build-${index}`, verificationId: `verification-${index}`, artifactDigest: digest('output'), status: 'confirmed', observedAt: '2026-10-07T12:00:00.000Z' });
    let adoption = EngineeringBaseAdoptionSchema.parse({ id: `adoption-${index}`, scope, repositoryId: anchor.id, repositoryRevision: 1, sequence: index + 1,
      operatorBaseCommit: anchor.baseCommit, previousCommit: baseCommit, baseCommit: next, ...(previous ? { previous } : {}), integrationJobId: receipt.operationId,
      integrationReceiptDigest: integrationReceiptDigest(receipt), actor: { id: 'human-reviewer', kind: 'human' }, reason: 'Review this exact confirmed integration as the next engineering base', createdAt: '2026-10-07T12:01:00.000Z', digest: '0'.repeat(64) });
    adoption = { ...adoption, digest: digest(engineeringBaseAdoptionPayload(adoption)) };
    proof.push({ adoption, receipt }); baseCommit = next; previous = { id: adoption.id, digest: adoption.digest };
  }
  return proof;
}
const ref = (proof: EngineeringBaseProof) => ({ id: proof.at(-1)!.adoption.id, digest: proof.at(-1)!.adoption.digest });

test('retains historical absence and validates the complete human-reviewed chain from the operator base', () => {
  expect(assertEngineeringBaseProof(anchor, anchor.baseCommit, undefined, [])).toEqual([]);
  const proof = chain(2);
  expect(assertEngineeringBaseProof(anchor, proof[1]!.adoption.baseCommit, ref(proof), proof)).toEqual(proof);
  expect(() => assertEngineeringBaseProof(anchor, proof[1]!.adoption.baseCommit, undefined, proof)).toThrow();
  expect(() => assertEngineeringBaseProof(anchor, proof[1]!.adoption.baseCommit, ref(proof), proof.slice(1))).toThrow();
});

test.each(['observedAt', 'verificationId', 'authorizationId', 'artifactDigest'] as const)('rejects changed full receipt field %s even when commit identity stays equal', field => {
  const proof = chain(2); const reference = ref(proof);
  proof[1]!.receipt[field] = field === 'observedAt' ? '2026-10-07T12:00:01.000Z' : field === 'artifactDigest' ? digest('changed-output') : 'other-record';
  expect(() => assertEngineeringBaseProof(anchor, proof[1]!.adoption.baseCommit, reference, proof)).toThrow();
});

test('rejects transplanted scope, operator revision, omitted predecessors and runtime-authored decisions', () => {
  const proof = chain(2); const reference = ref(proof); const baseCommit = proof[1]!.adoption.baseCommit;
  expect(() => assertEngineeringBaseProof({ ...anchor, revision: 2 }, baseCommit, reference, proof)).toThrow();
  expect(() => assertEngineeringBaseProof({ ...anchor, scope: { ...scope, clientSpaceId: 'other' } }, baseCommit, reference, proof)).toThrow();
  expect(() => assertEngineeringBaseProof(anchor, baseCommit, reference, [...proof].reverse())).toThrow();
  const changed = structuredClone(proof); changed[1]!.adoption.actor.kind = 'agent';
  expect(() => assertEngineeringBaseProof(anchor, baseCommit, reference, changed)).toThrow();
});

test('accepts the declared 256-decision bound and refuses another record', () => {
  const proof = chain(256);
  expect(assertEngineeringBaseProof(anchor, proof.at(-1)!.adoption.baseCommit, ref(proof), proof)).toHaveLength(256);
  expect(() => chain(257)).toThrow();
});
