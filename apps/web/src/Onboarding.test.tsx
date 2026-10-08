// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api, type EngagementData } from './api';
import { Onboarding, SignIn } from './Onboarding';
import { TeamInvitations } from './TeamInvitations';
import { clearCreationRecoveries } from './creation-recovery';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<{ root: Root; node: HTMLDivElement; client: QueryClient }> = [];
beforeEach(() => { clearCreationRecoveries(); window.history.replaceState(null, '', '/'); vi.mocked(api).mockReset(); });
afterEach(async () => { for (const { root, node, client } of mounted.splice(0)) { await act(async () => root.unmount()); client.clear(); node.remove(); } vi.restoreAllMocks(); });
async function mount(children: ReactNode) {
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); mounted.push({ root, node, client });
  await act(async () => { root.render(<QueryClientProvider client={client}>{children}</QueryClientProvider>); });
  await settle(); return node;
}
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); }
async function input(node: HTMLElement, id: string, value: string) {
  const element = node.querySelector<HTMLInputElement>(`#${id}`)!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function submit(node: HTMLElement) { await act(async () => { node.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); await settle(); }

test('team sign-in has no token form and preserves a private invitation through the OIDC start', async () => {
  const invitation = 'a'.repeat(43); window.history.replaceState(null, '', `/#invitation=${invitation}`);
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
  vi.mocked(api).mockImplementation(async path => path === '/api/auth/config' ? { oidc: { label: 'Studio account' }, localTokensEnabled: false } : { url: 'https://identity.example/authorize' });
  const node = await mount(<SignIn onSuccess={vi.fn()} />);
  expect(node.textContent).toContain('Join your team'); expect(node.querySelector('#access-token')).toBeNull();
  await act(async () => { node.querySelector<HTMLButtonElement>('button')!.click(); });
  expect(api).toHaveBeenCalledWith('/api/auth/oidc/start', { method: 'POST', body: { invitation } });
  expect(assign).toHaveBeenCalledExactlyOnceWith('https://identity.example/authorize');
});

test('unconfigured sign-in gives an actionable administrator message and handles callback failures', async () => {
  window.history.replaceState(null, '', '/?authError=INVITATION_REQUIRED');
  vi.mocked(api).mockResolvedValue({ oidc: null, localTokensEnabled: false });
  const node = await mount(<SignIn onSuccess={vi.fn()} />);
  expect(node.textContent).toContain('Ask your administrator for an invitation'); expect(node.textContent).toContain('connect your identity provider');
  expect(node.querySelector('form')).toBeNull();
});

test('owner setup submits actual organization, workspace and engagement values and preserves drafts after a failure', async () => {
  const success = vi.fn(); vi.mocked(api).mockRejectedValueOnce(new Error('Setup temporarily unavailable'));
  const node = await mount(<Onboarding onSuccess={success} onSignOut={vi.fn()} />);
  const values = { organizationName: 'Studio', workspaceName: 'Delivery', clientName: 'Northwind', engagementName: 'Design system' };
  for (const [key, value] of Object.entries(values)) await input(node, `setup-${key}`, value);
  await submit(node); expect(node.textContent).toContain('Setup temporarily unavailable'); expect(success).not.toHaveBeenCalled();
  expect(node.querySelector<HTMLInputElement>('#setup-clientName')!.value).toBe('Northwind');
  vi.mocked(api).mockResolvedValue({ scope: { engagementId: 'new-engagement' } }); await submit(node);
  expect(api).toHaveBeenLastCalledWith('/api/onboarding', { method: 'POST', body: values }); expect(success).toHaveBeenCalledOnce();
});

test('client invitations expose client channels only, create a shareable link, and revoke a pending invitation', async () => {
  const scope = { organizationId: 'o', workspaceId: 'w', clientId: 'c', clientSpaceId: 's', engagementId: 'eng' };
  const data = { engagement: { id: 'eng' }, members: [], channels: [{ id: 'internal', name: 'Internal planning', visibility: 'internal', scope }, { id: 'client', name: 'Client review', visibility: 'client', scope }] } as unknown as EngagementData;
  const path = '/api/engagements/eng/invitations'; let created = false; let revoked = false;
  vi.mocked(api).mockImplementation(async (url, options) => {
    if (options?.method === 'POST') { created = true; return { id: 'invite', email: 'client@example.com', role: 'guest', expiresAt: '2099-01-01T00:00:00Z', url: `${window.location.origin}/#invitation=${'a'.repeat(43)}` }; }
    if (options?.method === 'DELETE') { revoked = true; return { revoked: true }; }
    if (url.startsWith(path)) return { enabled: true, receiptAccess: { id: 'invite', available: !revoked }, invitations: created ? [{ id: 'invite', email: 'client@example.com', role: 'guest', expires_at: '2099-01-01T00:00:00Z', accepted_at: null, revoked_at: revoked ? '2026-01-01' : null }] : [], memberships: [] };
    throw new Error(`Unexpected request ${url}`);
  });
  const node = await mount(<TeamInvitations data={data} actorId="owner" />);
  const select = node.querySelector<HTMLSelectElement>('#invite-role')!;
  await act(async () => { select.value = 'guest'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(node.querySelector('fieldset')!.textContent).not.toContain('Internal planning'); expect(node.querySelector('fieldset')!.textContent).toContain('Client review');
  await input(node, 'invite-email', 'client@example.com');
  await act(async () => { node.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); }); await submit(node);
  expect(api).toHaveBeenCalledWith(path, { method: 'POST', body: { email: 'client@example.com', role: 'guest', channelIds: ['client'] }, idempotencyKey: expect.any(String) });
  expect(node.querySelector<HTMLInputElement>('#invitation-created-link')!.value).toContain('#invitation=');
  await act(async () => { node.querySelector<HTMLButtonElement>('[aria-label="Revoke invitation for client@example.com"]')!.click(); }); await settle();
  expect(api).toHaveBeenCalledWith(`${path}/invite`, { method: 'DELETE' }); expect(node.textContent).toContain('Revoked');
});
