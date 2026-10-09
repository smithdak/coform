// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type Session } from './api';
import { ClientReviewBoundary } from './ClientReview';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({ useSearch: () => ({ engagement: 'eng', channel: 'private-channel', view: 'work' }), useNavigate: () => navigate }));
vi.mock('./workspace-updates', async () => ({ ...await vi.importActual('./workspace-updates'), createWorkspaceUpdates: () => ({ dispose() {} }) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const scope = { organizationId: 'org', workspaceId: 'space', clientId: 'client', clientSpaceId: 'client-space', engagementId: 'eng' };
const session: Session = { actor: { id: 'guest', kind: 'human', name: 'Guest', role: 'Client', availability: 'active' }, memberships: [{ id: 'permission', scope, actorId: 'guest', role: 'guest', channelIds: ['shared-channel'], revision: 1 }], workspaces: [{ id: 'space', name: 'Team', clientSpaces: [{ id: 'client-space', name: 'Client', engagementId: 'eng' }] }] };
const snapshot = { scope, watermark: '1', engagement: { id: 'eng', name: 'Shared', description: '' }, members: [session.actor], channels: [{ id: 'shared-channel', scope, name: 'Shared updates', description: '', visibility: 'client', memberIds: ['guest'] }] };
const messages = { messages: [{ id: 'first', threadId: 'first', channelId: 'shared-channel', scope, author: { id: 'guest', kind: 'human' }, body: 'Retained authorized update.', revision: 1, createdAt: '2026-10-07T12:00:00Z' }] };
const mounted: Array<{ root: Root; node: HTMLDivElement; client: QueryClient }> = [];
afterEach(async () => { for (const { root, node, client } of mounted.splice(0)) { await act(async () => root.unmount()); client.clear(); node.remove(); } vi.mocked(api).mockReset(); navigate.mockReset(); });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); }
async function mount(element: ReactNode) { const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); mounted.push({ root, node, client }); await act(async () => root.render(<QueryClientProvider client={client}>{element}</QueryClientProvider>)); await settle(); await settle(); return { node, client }; }
function boundary(value = session, ended = vi.fn(async () => {})) { return <ClientReviewBoundary session={value} onSessionEnded={ended}><p>Internal team workspace</p></ClientReviewBoundary>; }

test('guest deep links mount only the authorized read-only channel workspace, without internal queries or controls', async () => {
  vi.mocked(api).mockImplementation(async path => path.startsWith('/api/engagements/') ? snapshot : messages);
  const { node } = await mount(boundary());
  expect(node.textContent).toContain('Retained authorized update.'); expect(node.textContent).toContain('read-only'); expect(node.textContent).not.toContain('Internal team workspace');
  expect(node.querySelector('textarea')).toBeNull(); expect(node.querySelector('[aria-label="Open settings"]')).toBeNull();
  expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual(['/api/engagements/eng', '/api/channels/shared-channel/messages']);
});
test('failed current authority hides cached messages and peers immediately while retaining an access refresh action', async () => {
  vi.mocked(api).mockImplementation(async path => path.startsWith('/api/engagements/') ? snapshot : messages);
  const ended = vi.fn(async () => {}); const { node, client } = await mount(boundary(session, ended)); expect(node.textContent).toContain('Retained authorized update.');
  vi.mocked(api).mockRejectedValue(new Error('Access revoked'));
  await act(async () => { await client.refetchQueries({ queryKey: ['engagement', 'eng'] }); }); await settle();
  expect(node.textContent).not.toContain('Retained authorized update.'); expect(node.querySelector('nav')!.textContent).not.toContain('Shared updates'); expect(node.textContent).toContain('Client access could not be confirmed.');
  const refresh = [...node.querySelectorAll('button')].find(button => button.textContent === 'Refresh my access')!; await act(async () => refresh.click()); expect(ended).toHaveBeenCalledOnce();
});
test('internal members retain the full workspace and never mount guest queries', async () => {
  const member: Session = { ...session, memberships: session.memberships!.map(permission => ({ ...permission, role: 'member' })) };
  const { node } = await mount(boundary(member)); expect(node.textContent).toBe('Internal team workspace'); expect(api).not.toHaveBeenCalled();
});

test('guest project choices distinguish the same client while retaining exact engagement navigation', async () => {
  const value: Session = { ...session, workspaces: [{ ...session.workspaces[0]!, clientSpaces: [
    { id: 'client-space', name: 'Client', clientId: 'client', engagementId: 'eng', engagementName: 'Site redesign' },
    { id: 'client-space', name: 'Client', clientId: 'client', engagementId: 'second-eng', engagementName: 'Product launch' },
  ] }] };
  vi.mocked(api).mockImplementation(async path => path.startsWith('/api/engagements/') ? snapshot : messages);
  const { node } = await mount(boundary(value));
  const select = node.querySelector('select')!;
  expect(select.closest('label')!.textContent).toContain('Project');
  expect([...select.options].map(option => [option.value, option.textContent])).toEqual([
    ['eng', 'Site redesign · Client'], ['second-eng', 'Product launch · Client'],
  ]);
  expect(node.querySelector('.client-review-content .client-review-eyebrow')!.textContent).toBe('Client · Site redesign');
  await act(async () => { select.value = 'second-eng'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(navigate).toHaveBeenCalledWith({ to: '/', search: { engagement: 'second-eng', channel: '', view: 'overview' }, hash: '' });
});
