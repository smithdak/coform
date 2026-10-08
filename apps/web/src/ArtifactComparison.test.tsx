// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import type { Actor, ArtifactVersion, WorkItem } from '@coform/contracts';
import { api, type EngagementData } from './api';
import { ArtifactComparison } from './ArtifactComparison';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
vi.mock('./components', async () => ({ ...await vi.importActual('./components'), Modal: ({ title, children }: { title: string; children: ReactNode }) => <div role="dialog" aria-label={title}>{children}</div> }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: { root: Root; node: HTMLDivElement; client: QueryClient }[] = [];
afterEach(async () => { for (const entry of mounted.splice(0)) { await act(async () => entry.root.unmount()); entry.client.clear(); entry.node.remove(); } vi.mocked(api).mockReset(); });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); }); }
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const actor: Actor = { id: 'human', kind: 'human', name: 'Reviewer', role: 'Lead', availability: 'active' };
const version = (id: string, revision: number, body: string): ArtifactVersion => ({ id, revision, sourceRevision: revision, workItemId: 'work', scope, body, digest: createHash('sha256').update(body).digest('hex'), mediaType: 'text/markdown', createdBy: { id: actor.id, kind: actor.kind }, contributors: [{ id: actor.id, kind: actor.kind }], attributionComplete: true, audience: [actor.id], createdAt: '2026-10-07T10:00:00.000Z', durable: true });
const first = version('first', 1, '# Clear first design\nChoose the main action.'); const second = version('second', 2, '# Alternative design\nA different approach.');
const work = { id: 'work', scope, revision: 3, artifactVersionId: second.id, title: 'Design review', status: 'verifying' } as WorkItem;
const data = { scope, artifacts: [first, second], members: [actor], evidence: [], decisions: [], workItems: [work], documents: [] } as unknown as EngagementData;
async function mount() {
  vi.mocked(api).mockImplementation(async path => ({ artifact: path.endsWith('/first') ? first : second }));
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); const select = vi.fn();
  mounted.push({ root, node, client });
  const render = async (current = work) => { await act(async () => root.render(<QueryClientProvider client={client}><ArtifactComparison work={current} data={data} actor={actor} locked={false} onClose={() => {}} onSelect={select} /></QueryClientProvider>)); await settle(); };
  await render(); return { node, client, select, render };
}
test('compares independently fetched exact versions without mutating the task or treating a choice as acceptance', async () => {
  const { node, select } = await mount();
  expect(node.textContent).toContain('Clear first design'); expect(node.textContent).toContain('Alternative design');
  expect(api).toHaveBeenCalledWith('/api/artifacts/first', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(api).toHaveBeenCalledWith('/api/artifacts/second', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(vi.mocked(api).mock.calls.every(([, options]) => !options?.method)).toBe(true);
  const submit = node.querySelector<HTMLButtonElement>('button.button.primary')!; expect(submit.disabled).toBe(true);
  expect(node.querySelector('.comparison-introduction')?.textContent).toContain('independent evidence and a human acceptance decision remain required.');
  expect(node.querySelector('.comparison-confirmation')?.textContent).toBe('I choose this version for review. Acceptance and release require separate decisions.');
  await act(async () => node.querySelector<HTMLInputElement>('input[type=radio]:not(:disabled)')!.click());
  expect(submit.disabled).toBe(true); expect(select).not.toHaveBeenCalled();
});
test('a changed task revision invalidates the review choice until the human reviews the new revision', async () => {
  const { node, render, select } = await mount();
  await act(async () => node.querySelector<HTMLInputElement>('input[type=radio]:not(:disabled)')!.click());
  await render({ ...work, revision: 4 });
  expect(node.textContent).toContain('The task changed while you compared versions.');
  expect(node.querySelector('fieldset')!.disabled).toBe(true);
  const review = [...node.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Review task revision 4')!;
  await act(async () => review.click());
  expect(node.querySelector('fieldset')!.disabled).toBe(false);
  expect([...node.querySelectorAll<HTMLInputElement>('input[type=radio]')].some(input => input.checked)).toBe(false);
  expect(select).not.toHaveBeenCalled();
});
test('revoked or changed source bytes hide stale pane content and disable selection', async () => {
  const { node, client } = await mount();
  vi.mocked(api).mockImplementation(async path => { if (path.endsWith('/first')) throw new Error('Access revoked'); return { artifact: { ...second, body: 'Unrecorded replacement' } }; });
  await act(async () => { await client.refetchQueries({ queryKey: ['artifact-comparison'] }); }); await settle();
  expect(node.textContent).toContain('Access revoked'); expect(node.textContent).toContain('could not be verified');
  expect(node.textContent).not.toContain('Clear first design'); expect(node.textContent).not.toContain('Alternative design'); expect(node.textContent).not.toContain('Unrecorded replacement');
  expect(node.querySelector('fieldset')!.disabled).toBe(true);
});
