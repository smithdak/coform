import { z } from 'zod';
import { DigestSchema, IdSchema, RevisionSchema } from './core.js';

export const DocumentProfileSchema = z.enum(['discovery@1', 'strategy@1', 'architecture@1', 'delivery-plan@1']);
export type DocumentProfile = z.infer<typeof DocumentProfileSchema>;
export const disciplineMediaType = 'application/vnd.coform.discipline-deliverable+json';
export const disciplineMaxLength = 100_000;
export interface DisciplineDefinition {
  label: string; purpose: string;
  sections: ReadonlyArray<{ id: string; title: string; instruction: string }>;
  checks: ReadonlyArray<{ id: string; label: string }>;
}
/** Versioned product definitions. Source text cannot add a capability or alter its review rules. */
export const documentProfiles: Readonly<Record<DocumentProfile, DisciplineDefinition>> = {
  'discovery@1': {
    label: 'Discovery brief', purpose: 'Understand the current situation, stakeholder needs, and testable acceptance examples using the supplied evidence.',
    sections: [
      { id: 'people-and-outcomes', title: 'People and outcomes', instruction: 'Identify stakeholders, their needs, and desired outcomes. Distinguish source-backed needs from assumptions.' },
      { id: 'current-process', title: 'Current process', instruction: 'Describe the current steps, inputs, decisions, handoffs, and observed problems. Identify missing process evidence.' },
      { id: 'requirements-and-examples', title: 'Requirements and acceptance examples', instruction: 'Propose bounded requirements and concrete examples of success and failure. These proposals do not change accepted conditions.' },
      { id: 'constraints-and-questions', title: 'Constraints and open questions', instruction: 'Record constraints, assumptions, unresolved questions, and how each uncertainty could be resolved.' },
    ],
    checks: [
      { id: 'source-traceability', label: 'Observed needs and process claims are supported by the cited source versions.' },
      { id: 'stakeholder-coverage', label: 'Stakeholder needs and process handoffs cover the agreed scope, with missing perspectives explicit.' },
      { id: 'acceptance-examples', label: 'Proposed requirements have concrete success and failure examples without silently changing accepted conditions.' },
      { id: 'uncertainty', label: 'Assumptions, constraints, and unresolved questions have a practical follow-up.' },
    ],
  },
  'strategy@1': {
    label: 'Strategy brief', purpose: 'Compare priorities and propose measurable hypotheses without treating forecasts as observed results.',
    sections: [
      { id: 'audience-and-baseline', title: 'Audience and baseline', instruction: 'Identify audiences and the available baseline evidence. Do not invent research, competitor findings, or observed metrics.' },
      { id: 'options-and-priorities', title: 'Options and priorities', instruction: 'Compare plausible options, tradeoffs, constraints, and a reasoned priority order.' },
      { id: 'hypotheses-and-experiments', title: 'Hypotheses and experiments', instruction: 'Propose falsifiable hypotheses and bounded experiments with explicit assumptions and decision thresholds.' },
      { id: 'measurement-and-risks', title: 'Measurement and risks', instruction: 'Specify measurements, baseline gaps, ownership proposals, risks, and review timing. Separate proposed impact from observed impact.' },
    ],
    checks: [
      { id: 'source-traceability', label: 'Audience and baseline claims are supported; missing research and metrics are explicit.' },
      { id: 'options', label: 'Priorities consider credible alternatives and explain their tradeoffs.' },
      { id: 'testability', label: 'Hypotheses can be disproved with bounded experiments and stated decision thresholds.' },
      { id: 'measurement', label: 'Measures, ownership, risks, and review timing are actionable; forecasts are not presented as results.' },
    ],
  },
  'architecture@1': {
    label: 'Architecture decision', purpose: 'Evaluate constraints and alternatives, define interfaces, and propose a verifiable migration and recovery approach.',
    sections: [
      { id: 'context-and-boundaries', title: 'Context and boundaries', instruction: 'Map system context, trust boundaries, dependencies, and constraints grounded in the supplied sources.' },
      { id: 'alternatives-and-decision', title: 'Alternatives and proposed decision', instruction: 'Compare at least two credible approaches and explain the proposed decision, costs, and rejected tradeoffs.' },
      { id: 'interfaces-and-data', title: 'Interfaces and data', instruction: 'Describe responsibilities, input/output contracts, data ownership, failure behavior, permissions, and compatibility.' },
      { id: 'migration-and-recovery', title: 'Migration and recovery', instruction: 'Propose migration steps, verification, rollback or recovery, operational ownership, and unresolved risks.' },
    ],
    checks: [
      { id: 'source-traceability', label: 'Constraints and existing-system claims trace to the supplied source versions.' },
      { id: 'alternatives', label: 'Credible alternatives and their consequences support the proposed decision.' },
      { id: 'contracts-and-boundaries', label: 'Interfaces, ownership, permissions, and failure behavior are explicit and consistent.' },
      { id: 'operability', label: 'Migration, independent verification, recovery, and remaining risks are practical for the supported environment.' },
    ],
  },
  'delivery-plan@1': {
    label: 'Delivery plan', purpose: 'Propose a feasible sequence of reviewable outcomes, dependencies, capacity, and risk responses.',
    sections: [
      { id: 'outcomes-and-scope', title: 'Outcomes and scope', instruction: 'State reviewable outcomes, scope limits, and the accepted conditions they support.' },
      { id: 'sequence-and-dependencies', title: 'Sequence and dependencies', instruction: 'Propose milestones, dependencies, and safe parallel work. Do not claim that proposed assignments or dependencies were applied.' },
      { id: 'capacity-and-forecast', title: 'Capacity and forecast', instruction: 'Use available capacity and evidence to express forecast uncertainty. Do not convert story points into fictitious agent-hours.' },
      { id: 'risks-and-decisions', title: 'Risks and decisions', instruction: 'Identify owners to confirm, blockers, scope-change decisions, review points, and risk responses.' },
    ],
    checks: [
      { id: 'source-traceability', label: 'Scope, constraints, and capacity claims trace to current supplied evidence.' },
      { id: 'dependency-feasibility', label: 'The proposed sequence and parallel work respect dependencies and review gates.' },
      { id: 'forecast-honesty', label: 'Forecasts state assumptions and uncertainty without invented capacity or completed assignments.' },
      { id: 'ownership-and-risk', label: 'Decisions, owners to confirm, risk responses, and review points are explicit.' },
    ],
  },
};

const text = (max: number) => z.string().trim().min(1).max(max).refine(value => !value.includes('\0'));
export const DisciplineCitationSchema = z.strictObject({ kind: z.enum(['artifact', 'message']), id: IdSchema, revision: RevisionSchema, digest: DigestSchema });
export type DisciplineCitation = z.infer<typeof DisciplineCitationSchema>;
export const DisciplineClaimSchema = z.strictObject({
  kind: z.enum(['observation', 'assumption', 'proposal', 'unknown']), text: text(2000), citations: z.array(DisciplineCitationSchema).max(8),
});
/** Plain schema for provider structured output; semantic checks also run before publication. */
export const DisciplineDeliverableSchema = z.strictObject({
  schemaVersion: z.literal(1), profile: DocumentProfileSchema, title: text(240),
  sections: z.array(z.strictObject({ id: text(80), claims: z.array(DisciplineClaimSchema).min(1).max(12) })).min(1).max(8),
});
export type DisciplineDeliverable = z.infer<typeof DisciplineDeliverableSchema>;
export const DisciplineDeliverableDraftSchema = DisciplineDeliverableSchema.extend({
  title: z.string().max(240),
  sections: z.array(z.strictObject({ id: text(80), claims: z.array(DisciplineClaimSchema.extend({ text: z.string().max(2000) })).min(1).max(12) })).min(1).max(8),
});
const normalizedDigest = (value: string) => value.replace(/^sha256:/, '');
const citationKey = (value: DisciplineCitation) => `${value.kind}:${value.id}:${value.revision}:${normalizedDigest(value.digest)}`;

export function parseDisciplineDeliverable(body: string, expected?: DocumentProfile, sources?: readonly DisciplineCitation[]): DisciplineDeliverable {
  if (body.length > disciplineMaxLength) throw new Error('The discipline deliverable exceeds 100,000 characters.');
  const result = DisciplineDeliverableSchema.parse(JSON.parse(body) as unknown);
  if (expected && result.profile !== expected) throw new Error('The deliverable must use the task’s selected discipline profile.');
  const required = documentProfiles[result.profile].sections.map(section => section.id);
  if (result.sections.length !== required.length || result.sections.some((section, index) => section.id !== required[index])) throw new Error('Include every required discipline section exactly once, in the recorded order.');
  const available = sources && new Set(sources.map(citationKey));
  for (const section of result.sections) for (const claim of section.claims) {
    if (claim.kind === 'observation' && !claim.citations.length) throw new Error('Observed claims require a supplied source citation. Use assumption or unknown when evidence is missing.');
    const citations = claim.citations.map(citationKey);
    if (new Set(citations).size !== citations.length) throw new Error('A claim cannot repeat the same citation.');
    if (available && citations.some(key => !available.has(key))) throw new Error('Citations must match an authorized captured source, revision, and digest.');
  }
  return result;
}

export const DisciplineReviewSchema = z.strictObject({
  profile: DocumentProfileSchema,
  checks: z.array(z.strictObject({ id: text(80), result: z.enum(['passed', 'failed', 'inconclusive']), notes: text(2000) })).min(1).max(8),
});
export type DisciplineReview = z.infer<typeof DisciplineReviewSchema>;
/** Structural review requirements supplement, and never replace, accepted business conditions. */
export function disciplineReviewValid(profile: DocumentProfile, result: 'passed' | 'failed' | 'inconclusive', review: unknown): boolean {
  const parsed = DisciplineReviewSchema.safeParse(review);
  if (!parsed.success || parsed.data.profile !== profile) return false;
  const required = documentProfiles[profile].checks.map(check => check.id);
  if (parsed.data.checks.length !== required.length || new Set(parsed.data.checks.map(check => check.id)).size !== required.length || parsed.data.checks.some(check => !required.includes(check.id))) return false;
  return result !== 'passed' || parsed.data.checks.every(check => check.result === 'passed');
}

export function disciplineTemplate(profile: DocumentProfile, title: string): DisciplineDeliverable {
  return { schemaVersion: 1, profile, title, sections: documentProfiles[profile].sections.map(section => ({ id: section.id, claims: [{ kind: 'unknown', text: '', citations: [] }] })) };
}
