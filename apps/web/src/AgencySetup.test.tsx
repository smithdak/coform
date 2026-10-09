// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defaultAgencyTeam } from '@coform/domain';
import { api, type EngagementData } from './api';
import { clearCreationRecoveries } from './creation-recovery';
import { AgentSetup } from './AgentSetup';
import { ClientSetup } from './ClientSetup';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const scope = { organizationId: 'o', workspaceId: 'w', clientId: 'c', clientSpaceId: 's', engagementId: 'eng' };
const data = { scope, engagement: { id: 'eng' }, channels: [{ id: 'room', name: 'engineering', scope }], members: [] } as unknown as EngagementData;
const lead = { actor: { id: 'lead', kind: 'agent', name: 'Engineering Lead', role: 'Coordinate reviewed engineering work', availability: 'idle' }, membership: { id: 'm', actorId: 'lead', role: 'agent', scope, channelIds: ['room'], revision: 1, agencyTeam: { definitionId: defaultAgencyTeam.id, definitionVersion: 1, roleId: 'engineering-lead', department: 'engineering', level: 'lead' } } };
const mounts: Array<{ node: HTMLDivElement; root: ReturnType<typeof createRoot>; client: QueryClient }> = [];
beforeEach(() => { clearCreationRecoveries(); vi.mocked(api).mockReset(); });
afterEach(async () => { for (const item of mounts.splice(0)) { await act(async () => item.root.unmount()); item.client.clear(); item.node.remove(); } });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); }); }
async function mount(mode: 'agent' | 'client', actorId = 'owner') {
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); mounts.push({ node, root, client });
  await act(async () => root.render(<QueryClientProvider client={client}>{mode === 'agent' ? <AgentSetup data={data} actorId={actorId} /> : <ClientSetup data={data} actorId={actorId} />}</QueryClientProvider>)); await settle(); return { node, root, client };
}
async function fill(node: HTMLElement, selector: string, value: string) {
  await act(async () => { const field = node.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!; Object.getOwnPropertyDescriptor(field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); });
}
async function submit(node: HTMLElement) { await act(async () => node.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await settle(); }

test('a lost client response keeps one request across remount and validates current destination membership before showing the client', async () => {
  const target = { ...scope, clientId: 'new-c', clientSpaceId: 'new-s', engagementId: 'new-eng' }; const receipt = { scope: target, clientName: 'Second client', engagementName: 'Redesign', createdAgentCount: 12 };
  let lose = true; let allowed = false; const sent: unknown[] = []; const receipts = new Map<string, unknown>();
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (options?.method === 'POST') { sent.push(options); expect(path).toBe('/api/engagements/eng/clients'); receipts.set(options.idempotencyKey!, receipt); if (lose) { lose = false; throw new TypeError('Lost after commit'); } return receipt; }
    return { actor: { id: 'owner' }, memberships: allowed ? [{ actorId: 'owner', role: 'admin', scope: target }] : [], workspaces: [] };
  });
  const first = await mount('client'); await fill(first.node, '#new-client-name', 'Second client'); await fill(first.node, '#new-client-engagement', 'Redesign'); await submit(first.node);
  expect(first.node.textContent).toContain('Retry client request'); await act(async () => first.root.render(null));
  const second = await mount('client'); expect(second.node.querySelector<HTMLInputElement>('#new-client-name')!.value).toBe('Second client'); await submit(second.node);
  expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]); expect(receipts.size).toBe(1); expect(second.node.querySelector('a')).toBeNull();
  allowed = true; await submit(second.node); expect(sent).toHaveLength(2); expect(second.node.querySelector('a')?.href).toContain('engagement=new-eng');
  const other = await mount('client', 'another-owner'); expect(other.node.querySelector<HTMLInputElement>('#new-client-name')!.value).toBe('');
});
test('department UI creates an explicitly scoped platform specialist without credentials or automatic work', async () => {
  let captured: unknown;
  vi.mocked(api).mockImplementation(async (_path, options) => {
    if (!options?.method) return { defaultTeam: defaultAgencyTeam, agents: [lead], repositories: [], runtimes: [] };
    captured = options.body; return { agent: { ...lead.actor, id: 'new', name: 'Shopify specialist' }, membership: { ...lead.membership, actorId: 'new' } };
  });
  const view = await mount('agent'); expect(view.node.textContent).toContain('Digital strategy'); expect(view.node.textContent).toContain('bounded delegation');
  await fill(view.node, '#agent-setup-name', 'Shopify specialist'); await fill(view.node, '#agent-setup-role', 'Implement reviewed storefront requirements'); await fill(view.node, '#agent-department', 'engineering'); await fill(view.node, '#agent-lead', 'lead'); await fill(view.node, '#agent-platform', 'Shopify');
  await act(async () => view.node.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()); await submit(view.node);
  expect(captured).toEqual({ name: 'Shopify specialist', role: 'Implement reviewed storefront requirements', channelIds: ['room'], team: { department: 'engineering', leadActorId: 'lead', platform: 'Shopify' } });
  expect(view.node.textContent).toContain('Shopify specialist is ready to receive tasks in this engagement.'); expect(view.node.textContent).toContain('Execution and delivery keep their existing approval, allowance and permission checks');
});
