// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type EngagementData } from './api';
import { ParticipationSettings, SharedReplyStatus } from './Participation';
import type { Actor } from '@coform/contracts';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<{ root: Root; node: HTMLDivElement; client: QueryClient }> = [];
afterEach(async () => { for (const { root, node, client } of mounted.splice(0)) { await act(async () => root.unmount()); client.clear(); node.remove(); } vi.mocked(api).mockReset(); });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); }
async function mount(element: ReactNode) { const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); mounted.push({ root, node, client }); await act(async () => root.render(<QueryClientProvider client={client}>{element}</QueryClientProvider>)); await settle(); return { node, client }; }
const owner: Actor = { id: 'owner', kind: 'human', name: 'Owner', role: 'Lead', availability: 'active' };
const agent: Actor = { id: 'agent', kind: 'agent', name: 'Design specialist', role: 'Review accessibility and interaction', availability: 'idle' };
const data = { engagement: { id: 'eng' }, channels: [{ id: 'channel', name: 'design', visibility: 'internal', memberIds: [owner.id, agent.id] }, { id: 'client-channel', name: 'Client review', visibility: 'client', memberIds: [owner.id, agent.id] }], members: [owner, agent] } as unknown as EngagementData;
const path = '/api/channels/channel/participation';
test('shared replies are off until explicit admin opt-in and retain the current policy revision when saving', async () => {
  let revision = 0;
  vi.mocked(api).mockImplementation(async (_path, options) => { if (options?.method === 'PUT') { revision = 1; return {}; } return { canConfigure: true, jobs: [], policies: revision ? [{ agentId: agent.id, revision, enabled: true, respondToMentions: true, respondToAssignments: true }] : [] }; });
  const { node } = await mount(<ParticipationSettings data={data} />);
  expect(node.querySelector('select')!.textContent).not.toContain('Client review');
  expect(node.textContent).toContain('Private Work sessions are not included'); expect(node.textContent).toContain('Provider charges must be reconciled');
  const checkbox = node.querySelector<HTMLInputElement>('input[type="checkbox"]')!; expect(checkbox.checked).toBe(false);
  await act(async () => checkbox.click()); await act(async () => node.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await settle();
  expect(api).toHaveBeenCalledWith(`${path}/agent`, { method: 'PUT', body: { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: true } });
  await act(async () => node.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await settle();
  expect(api).toHaveBeenLastCalledWith(path);
  expect(vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'PUT')[1]?.[1]?.body).toMatchObject({ expectedRevision: 1 });
});
test('waiting replies can be cancelled by their human requester and render the durable canceled status', async () => {
  let cancelled = false;
  vi.mocked(api).mockImplementation(async (_path, options) => { if (options?.method === 'POST') { cancelled = true; return { job: { id: 'reply', status: 'cancelled' } }; } return { canConfigure: false, policies: [], jobs: [{ id: 'reply', agentId: agent.id, status: cancelled ? 'cancelled' : 'queued', summary: cancelled ? 'Cancelled by a human.' : 'Waiting for allowance.', requestedBy: { id: owner.id, kind: 'human' } }] }; });
  const { node } = await mount(<SharedReplyStatus channelId="channel" actor={owner} members={[agent]} />);
  expect(node.textContent).toContain('Waiting for allowance.');
  await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="Cancel response from Design specialist"]')!.click()); await settle();
  expect(api).toHaveBeenCalledWith('/api/participation/reply/cancel', { method: 'POST', body: {} }); expect(node.textContent).toContain('Cancelled by a human.'); expect(node.querySelector('button')).toBeNull();
});
test('a status refresh error hides stale request details and offers a retry', async () => {
  vi.mocked(api).mockResolvedValueOnce({ canConfigure: false, policies: [], jobs: [{ id: 'reply', agentId: agent.id, status: 'queued', summary: 'Previously visible request.', requestedBy: { id: owner.id, kind: 'human' } }] });
  const { node, client } = await mount(<SharedReplyStatus channelId="channel" actor={owner} members={[agent]} />); expect(node.textContent).toContain('Previously visible request.');
  vi.mocked(api).mockRejectedValue(new Error('Access revoked'));
  await act(async () => { await client.refetchQueries({ queryKey: ['participation', 'channel'] }); }); await settle();
  expect(node.textContent).toContain('Shared reply status could not be refreshed.'); expect(node.textContent).not.toContain('Previously visible request.'); expect(node.querySelector('button')?.textContent).toContain('Try again');
});

test('an in-flight refresh cannot cancel an old queued row while a new human request replaces it', async () => {
  const job = (id: string, status = 'queued') => ({ id, status, agentId: agent.id, summary: 'Waiting for allowance.', requestedBy: { id: owner.id, kind: 'human' } });
  const snapshot = (jobs: unknown[]) => ({ canConfigure: false, policies: [], jobs });
  vi.mocked(api).mockResolvedValue(snapshot([job('first')]));
  const { node, client } = await mount(<SharedReplyStatus channelId="channel" actor={owner} members={[agent]} />);
  let resolveRefresh!: (value: unknown) => void;
  vi.mocked(api).mockImplementationOnce(() => new Promise(resolve => { resolveRefresh = resolve; }));
  let refresh!: Promise<void>;
  await act(async () => { refresh = client.refetchQueries({ queryKey: ['participation', 'channel'] }); }); await settle();
  const oldButton = node.querySelector('button')!; expect(oldButton.disabled).toBe(true);
  await act(async () => oldButton.click()); expect(vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
  await act(async () => { resolveRefresh(snapshot([job('first', 'replied'), job('second')])); await refresh; }); await settle();
  vi.mocked(api).mockImplementation(async (_path, options) => options?.method === 'POST' ? { job: job('second', 'cancelled') } : snapshot([job('first', 'replied'), job('second', 'cancelled')]));
  await act(async () => node.querySelector('button')!.click()); await settle();
  expect(api).toHaveBeenCalledWith('/api/participation/second/cancel', { method: 'POST', body: {} }); expect(node.textContent).toContain('Cancelled');
});
test('a response completed before cancellation reports that outcome and leaves a separate waiting request alone', async () => {
  const first = { id: 'first', status: 'queued', agentId: agent.id, requestedBy: { id: owner.id, kind: 'human' } };
  vi.mocked(api).mockResolvedValueOnce({ canConfigure: false, policies: [], jobs: [first] });
  const { node } = await mount(<SharedReplyStatus channelId="channel" actor={owner} members={[agent]} />);
  vi.mocked(api).mockImplementation(async (_path, options) => options?.method === 'POST' ? { job: { ...first, status: 'replied' } } : { canConfigure: false, policies: [], jobs: [{ ...first, status: 'replied' }, { ...first, id: 'second' }] });
  await act(async () => node.querySelector('button')!.click()); await settle();
  expect(node.querySelector('[role=status]')?.textContent).toContain('already posted'); expect(node.textContent).toContain('Waiting'); expect(node.textContent).not.toContain('Cancelled');
  expect(vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST').map(([path]) => path)).toEqual(['/api/participation/first/cancel']);
});
