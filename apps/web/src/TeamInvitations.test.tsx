// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api, ApiError, type EngagementData } from './api';
import { clearCreationRecoveries } from './creation-recovery';
import { TeamInvitations } from './TeamInvitations';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const scope = { organizationId: 'o', workspaceId: 'w', clientId: 'c', clientSpaceId: 's', engagementId: 'eng' };
const data = { engagement: { id: 'eng' }, members: [], channels: [{ id: 'general', name: 'general', visibility: 'internal', memberIds: ['owner'], scope }] } as unknown as EngagementData;
const path = '/api/engagements/eng/invitations';
const mounts: Array<{ node: HTMLDivElement; root: ReturnType<typeof createRoot>; client: QueryClient }> = [];
beforeEach(() => { clearCreationRecoveries(); vi.mocked(api).mockReset(); });
afterEach(async () => { for (const mounted of mounts.splice(0)) { await act(async () => mounted.root.unmount()); mounted.client.clear(); mounted.node.remove(); } });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); }); }
async function mount(actorId = 'owner') {
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); const mounted = { node, root, client }; mounts.push(mounted);
  await act(async () => root.render(<QueryClientProvider client={client}><TeamInvitations data={data} actorId={actorId} /></QueryClientProvider>)); await settle(); return mounted;
}
async function submit(node: HTMLElement) { await act(async () => node.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await settle(); }
async function fill(node: HTMLElement) {
  await act(async () => { const email = node.querySelector<HTMLInputElement>('#invite-email')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(email, 'member@example.com'); email.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => node.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
}

test('a committed lost response retains exact invitation identity through navigation and checks current access before showing its link', async () => {
  const receipts = new Map<string, unknown>(); const sent: unknown[] = []; let allowed = true; let receiptAvailable = true; let lose = true;
  const receipt = { id: 'invite-original', email: 'member@example.com', role: 'member', expiresAt: '2099-01-01T00:00:00Z', url: `${window.location.origin}/#invitation=${'a'.repeat(43)}` };
  vi.mocked(api).mockImplementation(async (url, options) => {
    if (!allowed) throw new ApiError('Administrator access is required.', 'ADMIN_REQUIRED', 403);
    if (options?.method === 'POST') {
      sent.push(options); expect(url).toBe(path); expect(options.idempotencyKey).toBeTruthy();
      if (!receipts.has(options.idempotencyKey!)) receipts.set(options.idempotencyKey!, receipt);
      if (lose) { lose = false; throw new TypeError('Connection lost after commit'); }
      return receipts.get(options.idempotencyKey!);
    }
    return { enabled: true, receiptAccess: { id: receipt.id, available: receiptAvailable }, memberships: [], invitations: receipts.size ? [{ ...receipt, expires_at: receipt.expiresAt, accepted_at: null, revoked_at: null }] : [] };
  });
  const first = await mount(); await fill(first.node); await submit(first.node);
  expect(receipts.size).toBe(1); expect(first.node.textContent).toContain('Retry same invitation'); expect(first.node.querySelector<HTMLInputElement>('#invite-email')!.disabled).toBe(true);
  await act(async () => first.root.render(null));
  const resumed = await mount(); expect(resumed.node.querySelector<HTMLInputElement>('#invite-email')!.value).toBe('member@example.com');
  await submit(resumed.node); expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]); expect(receipts.size).toBe(1);
  expect(resumed.node.querySelector<HTMLInputElement>('#invitation-created-link')!.value).toBe(receipt.url);
  // Parent engagement data deliberately stays unchanged: a fresh successful
  // listing must independently refuse the old private link after source loss.
  receiptAvailable = false;
  await act(async () => resumed.client.invalidateQueries({ queryKey: ['invitations'] })); await settle();
  expect(resumed.node.querySelector('#invitation-created-link')).toBeNull(); expect(resumed.node.querySelector('form')).not.toBeNull();
  expect(resumed.node.textContent).toContain('The saved invitation link is unavailable');
  receiptAvailable = true;
  await act(async () => resumed.client.invalidateQueries({ queryKey: ['invitations'] })); await settle();
  expect(resumed.node.querySelector<HTMLInputElement>('#invitation-created-link')!.value).toBe(receipt.url); expect(sent).toHaveLength(2);
  allowed = false;
  await act(async () => resumed.client.invalidateQueries({ queryKey: ['invitations'] })); await settle();
  expect(resumed.node.querySelector('#invitation-created-link')).toBeNull(); expect(resumed.node.querySelector('form')).toBeNull();
  expect(resumed.node.textContent).not.toContain(receipt.email); expect(resumed.node.textContent).toContain('Administrator access is required.');
});

test('another actor cannot inherit an unconfirmed invitation draft or key', async () => {
  vi.mocked(api).mockImplementation(async (_path, options) => { if (options?.method === 'POST') throw new TypeError('Connection lost'); return { enabled: true, memberships: [], invitations: [] }; });
  const first = await mount(); await fill(first.node); await submit(first.node); await act(async () => first.root.render(null));
  const other = await mount('another-admin'); expect(other.node.querySelector<HTMLInputElement>('#invite-email')!.value).toBe(''); expect(other.node.textContent).not.toContain('Retry same invitation');
});
