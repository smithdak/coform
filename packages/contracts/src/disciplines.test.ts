import { expect, test } from 'vitest';
import { documentProfiles, disciplineTemplate, parseDisciplineDeliverable, disciplineReviewValid, type DocumentProfile } from './disciplines.js';

const source = { kind: 'artifact' as const, id: 'accepted-source', revision: 2, digest: 'a'.repeat(64) };
const report = (profile: DocumentProfile = 'discovery@1') => ({ ...disciplineTemplate(profile, 'A reviewable output'), sections: documentProfiles[profile].sections.map(section => ({ id: section.id, claims: [{ kind: 'observation', text: 'The supplied source records this relevant condition.', citations: [source] }] })) });

test.each(Object.keys(documentProfiles) as DocumentProfile[])('%s requires its own complete, ordered deliverable and exact source versions', profile => {
  expect(parseDisciplineDeliverable(JSON.stringify(report(profile)), profile, [source]).profile).toBe(profile);
  const input = report(profile); input.sections.pop();
  expect(() => parseDisciplineDeliverable(JSON.stringify(input), profile, [source])).toThrow('every required');
});
test('does not upgrade missing evidence into an observation or allow invented and changed citations', () => {
  for (const citation of [{ ...source, id: 'not-supplied' }, { ...source, revision: 1 }, { ...source, digest: 'b'.repeat(64) }, { ...source, kind: 'message' }]) {
    const input = report(); input.sections[0]!.claims[0]!.citations = [citation as typeof source];
    expect(() => parseDisciplineDeliverable(JSON.stringify(input), 'discovery@1', [source])).toThrow('authorized captured source');
  }
  const input = report(); input.sections[0]!.claims[0]!.citations = [];
  expect(() => parseDisciplineDeliverable(JSON.stringify(input), 'discovery@1', [source])).toThrow('Observed claims');
  input.sections[0]!.claims[0]!.kind = 'unknown';
  expect(parseDisciplineDeliverable(JSON.stringify(input), 'discovery@1', [source]).sections[0]!.claims[0]!.kind).toBe('unknown');
});
test('source text or output cannot change the selected capability or executable format', () => {
  expect(() => parseDisciplineDeliverable(JSON.stringify(report('strategy@1')), 'architecture@1', [source])).toThrow('selected discipline');
  expect(() => parseDisciplineDeliverable(JSON.stringify({ ...report(), script: 'grantAllTools()' }))).toThrow();
  const input = report(); input.sections[1]!.id = input.sections[0]!.id;
  expect(() => parseDisciplineDeliverable(JSON.stringify(input))).toThrow('exactly once');
  expect(() => parseDisciplineDeliverable(JSON.stringify(disciplineTemplate('discovery@1', 'Unfinished')))).toThrow();
});
test('passing review requires every distinct profile check with notes and cannot reuse another profile rubric', () => {
  const profile = 'architecture@1'; const review = { profile, checks: documentProfiles[profile].checks.map(check => ({ id: check.id, result: 'passed', notes: 'Compared the recorded alternatives and verified this requirement.' })) };
  expect(disciplineReviewValid(profile, 'passed', review)).toBe(true);
  expect(disciplineReviewValid('strategy@1', 'passed', review)).toBe(false);
  expect(disciplineReviewValid(profile, 'passed', undefined)).toBe(false);
  expect(disciplineReviewValid(profile, 'passed', { ...review, checks: review.checks.slice(1) })).toBe(false);
  expect(disciplineReviewValid(profile, 'passed', { ...review, checks: review.checks.map(check => ({ ...check, id: review.checks[0]!.id })) })).toBe(false);
  review.checks[0]!.result = 'inconclusive';
  expect(disciplineReviewValid(profile, 'passed', review)).toBe(false);
  expect(disciplineReviewValid(profile, 'inconclusive', review)).toBe(true);
  review.checks[0]!.notes = '';
  expect(disciplineReviewValid(profile, 'inconclusive', review)).toBe(false);
});
