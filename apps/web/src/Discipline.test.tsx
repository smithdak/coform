// @vitest-environment happy-dom
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test } from 'vitest';
import { disciplineMediaType, disciplineTemplate, disciplineReviewValid, documentProfiles, parseDisciplineDeliverable } from '@coform/contracts';
import { ArtifactContent } from './ArtifactPreview';
import { ArtifactAuthoring, artifactAuthoringError } from './ArtifactAuthoring';
import { DisciplineReviewEditor, disciplineReview, type ReviewNotes } from './Discipline';
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<{ root: Root; node: HTMLDivElement }> = [];
afterEach(async () => { for (const { root, node } of mounted.splice(0)) { await act(async () => root.unmount()); node.remove(); } });
async function mount(element: ReactNode) { const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); mounted.push({ root, node }); await act(async () => root.render(element)); return { root, node }; }
async function fill(element: HTMLTextAreaElement, value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); }); }
const citation = { kind: 'artifact' as const, id: 'accepted-source', revision: 3, digest: 'd'.repeat(64), label: 'Accepted source' };

test('classified human drafts keep incomplete writing editable and observations require a captured source', async () => {
  let recorded = { body: '', mediaType: disciplineMediaType as string };
  function Draft() { const [value, setValue] = useState(recorded); return <ArtifactAuthoring {...value} title="Architecture proposal" profile="architecture@1" sources={[citation]} onChange={next => { recorded = next; setValue(next); }} />; }
  const { node } = await mount(<Draft />);
  expect(node.querySelectorAll('.discipline-editor-section')).toHaveLength(4);
  const first = node.querySelector('textarea')!;
  await fill(first, 'A partly written observation'); await fill(first, ''); expect(node.querySelector('textarea')).toBe(first);
  expect(artifactAuthoringError(recorded.body, recorded.mediaType)).not.toBe('');
  for (const textarea of node.querySelectorAll<HTMLTextAreaElement>('.discipline-editor-claim textarea')) await fill(textarea, 'Explicit missing evidence to resolve before acting.');
  expect(artifactAuthoringError(recorded.body, recorded.mediaType)).toBe('');
  const select = node.querySelector('select')!; await act(async () => { select.value = 'observation'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(artifactAuthoringError(recorded.body, recorded.mediaType)).not.toBe('');
  await act(async () => node.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  expect(parseDisciplineDeliverable(recorded.body).sections[0]!.claims[0]!.citations).toEqual([{ kind: citation.kind, id: citation.id, revision: citation.revision, digest: citation.digest }]);
  expect(artifactAuthoringError(recorded.body, recorded.mediaType)).toBe('');
});
test('discipline previews keep source markup inert and invalid structured content remains inspectable', async () => {
  const draft = disciplineTemplate('discovery@1', 'Discovery'); for (const section of draft.sections) section.claims[0]!.text = '<img src="https://external.invalid" onerror="run()">';
  const artifact = { id: 'draft', digest: 'd', mediaType: disciplineMediaType, body: JSON.stringify(draft) };
  const { node, root } = await mount(<ArtifactContent artifact={artifact} />);
  expect(node.querySelector('img,script,iframe,a[href]')).toBeNull(); expect(node.textContent).toContain('Evidence missing'); expect(node.textContent).toContain(draft.sections[0]!.claims[0]!.text);
  await act(async () => root.render(<ArtifactContent artifact={{ ...artifact, body: '{invalid retained content' }} />));
  expect(node.textContent).toContain('exact recorded source'); expect(node.querySelector('.discipline-report')).toBeNull();
});
test('human rubric review defaults inconclusive and cannot pass until each criterion has an observation', async () => {
  let recorded: ReviewNotes = {};
  function Review() { const [value, setValue] = useState(recorded); return <DisciplineReviewEditor profile="strategy@1" value={value} disabled={false} onChange={next => { recorded = next; setValue(next); }} />; }
  const { node } = await mount(<Review />);
  expect(disciplineReviewValid('strategy@1', 'passed', disciplineReview('strategy@1', recorded))).toBe(false);
  for (const select of node.querySelectorAll('select')) await act(async () => { select.value = 'passed'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(disciplineReviewValid('strategy@1', 'passed', disciplineReview('strategy@1', recorded))).toBe(false);
  for (const textarea of node.querySelectorAll('textarea')) await fill(textarea, 'I compared the exact candidate and found the documented limitation explicit.');
  expect(disciplineReview('strategy@1', recorded).checks.map(check => check.id)).toEqual(documentProfiles['strategy@1'].checks.map(check => check.id));
  expect(disciplineReviewValid('strategy@1', 'passed', disciplineReview('strategy@1', recorded))).toBe(true);
});
