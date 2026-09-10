import { describe, expect, it } from 'vitest';
import {
  BusinessBindingSchema, EvidenceSchema, RequirementAcceptanceSchema, RequirementBodySchema, WorkItemSchema,
  businessBindingPayload, requirementBodyDigest, requirementDigest, requirementPayload,
  type AcceptedRequirementRecords, type Evidence,
} from '@coform/contracts';
import {
  assertAcceptance, assertAcceptedRequirement, assertAcceptedRequirements, assertBusinessEvidence,
  assertCurrentBusinessBinding, assertEngineeringEligibility, assertHistoricalBusinessBinding,
  assertRequirementContext, createBusinessBinding, verifyRequirementRecords,
} from '../src/index.js';
import { engineeringFixture } from '../src/engineering-fixture.js';
import { requirementFixture } from '../src/requirements-fixture.js';
import { agent, artifact, decision, evidence, human, later, now, requirements, scope, verifier, work } from './fixtures.js';

const record = () => structuredClone(requirements[0]!);
const acceptance = () => ({ artifact, evidence: [evidence], decision, requirements });

describe('immutable accepted business conditions', () => {
  it('serializes schema order and excludes the artifact self-reference and later acceptance from its digest', async () => {
    const original = record();
    expect(requirementPayload({ ...original.version, artifactVersionId: 'another-artifact' })).toBe(original.artifact.body);
    expect(await requirementDigest(original.version)).toBe(original.version.digest);
    expect(await requirementBodyDigest(original.artifact.body)).toBe(original.artifact.digest);
    const reordered = Object.fromEntries(Object.entries(original.version).reverse()) as typeof original.version;
    expect(requirementPayload(reordered)).toBe(original.artifact.body);
    expect(JSON.parse(original.artifact.body)).not.toHaveProperty('artifactVersionId');
    expect(JSON.parse(original.artifact.body)).not.toHaveProperty('acceptanceId');
  });

  it('uses WebCrypto UTF-8 hashing and rejects unsupported condition text instead of changing it', async () => {
    expect(await requirementBodyDigest('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const body = JSON.parse(record().artifact.body);
    expect(() => RequirementBodySchema.parse({ ...body, condition: '\ud800' })).toThrow('UTF-8');
    expect(() => RequirementBodySchema.parse({ ...body, condition: 'broken\0text' })).toThrow('UTF-8');
    expect(() => RequirementBodySchema.parse({ ...body, condition: 'x'.repeat(8_001) })).toThrow();
  });

  it('requires the actual condition body, immutable source, and independent source acceptance record', async () => {
    const valid = record();
    await expect(verifyRequirementRecords(valid)).resolves.toEqual(valid);
    await expect(verifyRequirementRecords({ ...valid, artifact: { ...valid.artifact, body: `${valid.artifact.body} ` } })).rejects.toThrow('canonical');
    await expect(verifyRequirementRecords({ ...valid, sourceArtifact: { ...valid.sourceArtifact, body: 'changed source' } })).rejects.toThrow('source document');
    expect(() => assertAcceptedRequirement({ ...valid, bodyDigests: { ...valid.bodyDigests, artifact: '0'.repeat(64) } }, scope)).toThrow('canonical');
    expect(() => assertAcceptedRequirement({ ...valid, sourceAcceptance: { ...valid.sourceAcceptance, artifactVersionId: 'different' } }, scope)).toThrow('source document');
  });

  it('does not confuse a proposed/rejected condition or its source acceptance with human condition acceptance', () => {
    const valid = record();
    expect(() => assertAcceptedRequirement({ ...valid, acceptance: { ...valid.acceptance, outcome: 'rejected' } }, scope)).toThrow('human');
    expect(() => assertAcceptedRequirement({ ...valid, acceptance: { ...valid.acceptance, requirementDigest: valid.sourceArtifact.digest } }, scope)).toThrow('human');
    expect(() => RequirementAcceptanceSchema.parse({ ...valid.acceptance, actor: agent })).toThrow('human');
    expect(() => assertAcceptedRequirement({ ...valid, acceptance: undefined } as unknown as AcceptedRequirementRecords, scope)).toThrow();
  });

  it('retains cross-client and source audience boundaries for an otherwise valid accepted condition', () => {
    const valid = record();
    expect(() => assertAcceptedRequirement(valid, { ...scope, clientId: 'other-client' })).toThrow('different');
    expect(() => assertAcceptedRequirement({ ...valid, sourceArtifact: { ...valid.sourceArtifact, audience: [human.id] } }, scope)).toThrow('restricted');
  });

  it('does not invent a source acceptance that happened after condition creation', () => {
    const valid = record();
    expect(() => assertAcceptedRequirement({ ...valid, sourceAcceptance: { ...valid.sourceAcceptance, createdAt: later } }, scope)).toThrow('precede');
  });

  it('keeps legacy work and evidence readable while rejecting new acceptance without explicit records', () => {
    const { businessBinding: _binding, ...legacy } = work;
    const { purpose: _purpose, requirementDigest: _digest, acceptanceId: _acceptance, ...oldEvidence } = evidence;
    expect(WorkItemSchema.parse(legacy)).not.toHaveProperty('businessBinding');
    expect(EvidenceSchema.parse(oldEvidence)).not.toHaveProperty('purpose');
    expect(() => assertAcceptance(legacy, acceptance())).toThrow('legacy');
    expect(() => assertAcceptance(work, { artifact, evidence: [evidence], decision })).toThrow('actual accepted');
    expect(() => assertAcceptance(work, { ...acceptance(), evidence: [oldEvidence] })).toThrow('legacy evidence');
  });

  it('binds selection to accepted version, acceptance identity, plan, and policy without mutating history', () => {
    const original = JSON.stringify(requirements);
    expect(assertAcceptedRequirements(work, requirements)).toEqual(work.businessBinding);
    expect(() => assertAcceptedRequirements({ ...work, planRevision: work.planRevision + 1 }, requirements)).toThrow('business policy changed');
    expect(() => assertAcceptedRequirements({ ...work, acceptanceRequirementVersions: ['other'] }, requirements)).toThrow('conditions');
    const changed = record(); changed.acceptance.id = 'different-human-decision';
    expect(() => assertAcceptedRequirements(work, [changed])).toThrow('acceptance decisions');
    expect(JSON.stringify(requirements)).toBe(original);
  });

  it('canonicalizes multiple conditions and rejects duplicate requirements or artifact identities', async () => {
    const second = await requirementFixture({ scope, author: human, audience: artifact.audience, createdAt: now, id: 'design@1', requirementId: 'design', condition: 'The public page presents the accepted campaign name.' });
    const forward = createBusinessBinding(work, [record(), second]);
    const reversed = createBusinessBinding(work, [second, record()]);
    expect(businessBindingPayload(forward)).toBe(businessBindingPayload(reversed));
    expect(() => createBusinessBinding(work, [record(), record()])).toThrow('unique');
    expect(() => BusinessBindingSchema.parse({ ...forward, requirements: [] })).toThrow();
  });

  it('permits original-record observation after an amendment while rejecting a fresh old-bound effect', () => {
    const changed = { ...work, planRevision: 2, businessBinding: createBusinessBinding({ ...work, planRevision: 2 }, requirements) };
    expect(() => assertCurrentBusinessBinding(changed, work.businessBinding, requirements)).toThrow('differs');
    expect(() => assertHistoricalBusinessBinding(scope, work.businessBinding!, requirements)).not.toThrow();
  });
});

describe('mandatory condition context and business evidence', () => {
  it('includes actual condition and original source bodies in engineering context', async () => {
    const fixture = await engineeringFixture();
    expect(() => assertRequirementContext(fixture.currentWork, fixture.contextBundle, fixture.acceptedRequirements)).not.toThrow();
    expect(fixture.contextBundle.sources.map((source) => source.body)).toContain(fixture.acceptedRequirements[0]!.artifact.body);
    await expect(assertEngineeringEligibility(fixture)).resolves.toBeUndefined();
    await expect(assertEngineeringEligibility({ ...fixture, currentWork: { ...fixture.currentWork, inputArtifactIds: [] } })).resolves.toBeUndefined();
  });

  it.each(['condition', 'source'])('rejects omitted, truncated, or opaque-ID-only mandatory %s input', async (kind) => {
    const fixture = await engineeringFixture();
    const selected = fixture.acceptedRequirements[0]!;
    const target = kind === 'condition' ? selected.artifact : selected.sourceArtifact;
    const context = fixture.contextBundle;
    expect(() => assertRequirementContext(fixture.currentWork, { ...context,
      sources: context.sources.filter((source) => source.id !== target.id),
      omissions: [{ kind: 'artifact', id: target.id, revision: target.revision, reason: 'character-budget' }],
    }, fixture.acceptedRequirements)).toThrow('cannot be omitted');
    expect(() => assertRequirementContext(fixture.currentWork, { ...context,
      sources: context.sources.map((source) => source.id === target.id ? { ...source, body: target.id } : source),
    }, fixture.acceptedRequirements)).toThrow('complete accepted');
  });

  it('recomputes the actual requirement bytes at the async engineering boundary', async () => {
    const fixture = await engineeringFixture();
    fixture.acceptedRequirements[0]!.sourceArtifact.body = 'changed after loader hash';
    await expect(assertEngineeringEligibility(fixture)).rejects.toThrow('source document');
    const legacy = await engineeringFixture();
    delete legacy.currentWork.businessBinding;
    await expect(assertEngineeringEligibility(legacy)).rejects.toThrow('legacy');
  });

  it('supports a current-time fixture without rewriting immutable accepted JSON afterward', async () => {
    const fixture = await engineeringFixture('2026-09-10T18:00:00.000Z');
    expect(fixture.acceptedRequirements[0]!.version.createdAt).toBe(fixture.now);
    expect(fixture.conformance.expiresAt).toBe('2026-09-10T19:00:00.000Z');
    await expect(assertEngineeringEligibility(fixture)).resolves.toBeUndefined();
  });

  it.each([
    { purpose: 'protected-delivery' as const }, { purpose: undefined },
    { requirementDigest: '0'.repeat(64) }, { acceptanceId: 'another-decision' },
    { artifactVersionId: 'old-artifact' },
  ])('denies protected, historical, or mismatched evidence %#', (change) => {
    expect(() => assertBusinessEvidence(work, artifact, record(), { ...evidence, ...change } as Evidence)).toThrow();
  });

  it('requires an actual human review and retains implementation contributor independence', () => {
    expect(() => assertBusinessEvidence(work, artifact, record(), evidence)).not.toThrow();
    expect(() => assertBusinessEvidence(work, artifact, record(), { ...evidence, evaluatorVersion: 'claimed-browser@1' })).toThrow('human review');
    expect(() => assertBusinessEvidence(work, { ...artifact, contributors: [human] }, record(), { ...evidence, createdBy: human })).toThrow('contributor');
    expect(() => assertBusinessEvidence(work, artifact, record(), { ...evidence, createdBy: agent })).toThrow('own work');
    expect(() => assertBusinessEvidence(work, artifact, record(), { ...evidence, createdBy: { id: verifier.id, kind: 'agent' } })).toThrow('human review');
    expect(() => assertBusinessEvidence(work, { ...artifact, audience: [...artifact.audience, 'outside-reader'] }, record(), evidence)).toThrow('restricted');
  });

  it('does not repair unknown non-document implementation attribution by selecting accepted conditions', () => {
    for (const complete of [undefined, false]) {
      const unknown = { ...artifact, attributionComplete: complete };
      expect(() => assertBusinessEvidence(work, unknown, record(), evidence)).toThrow('complete implementation authorship');
      expect(() => assertAcceptance(work, { ...acceptance(), artifact: unknown })).toThrow('complete implementation authorship');
    }
  });

  it('requires passing evidence for every current accepted condition, then permits the explicit human decision', async () => {
    const second = await requirementFixture({ scope, author: human, audience: artifact.audience, createdAt: now, id: 'design@1', requirementId: 'design', condition: 'The public page presents the accepted campaign name.' });
    const records = [record(), second];
    const binding = createBusinessBinding(work, records);
    const current = { ...work, businessBinding: binding, acceptanceRequirementVersions: binding.requirements.map((ref) => ref.versionId) };
    const chosen = { ...decision, requirementVersions: current.acceptanceRequirementVersions };
    expect(() => assertAcceptance(current, { ...acceptance(), decision: chosen, requirements: records })).toThrow('lacks passing evidence');
    const review: Evidence = { ...evidence, id: 'design-review', requirementVersion: second.version.id,
      requirementDigest: second.version.digest, acceptanceId: second.acceptance.id };
    expect(() => assertAcceptance(current, { artifact, evidence: [evidence, review], decision: { ...chosen, evidenceIds: [evidence.id, review.id] }, requirements: records })).not.toThrow();
  });
});
