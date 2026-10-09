// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defaultAgencyTeam } from '@coform/domain';
import { api, type EngagementData } from './api';
import { clearCreationRecoveries } from './creation-recovery';
import { AgentSetup } from './AgentSetup';
import { ProjectSetup } from './ClientSetup';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const scope = { organizationId: 'o', workspaceId: 'w', clientId: 'c', clientSpaceId: 's', engagementId: 'eng' };
const data = { scope, engagement: { id: 'eng' }, channels: [{ id: 'room', name: 'engineering', scope }], members: [] } as unknown as EngagementData;
const lead = { actor: { id: 'lead', kind: 'agent', name: 'Engineering Lead', role: 'Coordinate reviewed engineering work', availability: 'idle' }, membership: { id: 'm', actorId: 'lead', role: 'agent', scope, channelIds: ['room'], revision: 1, agencyTeam: { definitionId: defaultAgencyTeam.id, definitionVersion: 1, roleId: 'engineering-lead', department: 'engineering', level: 'lead' } } };
const mounts: Array<{ node: HTMLDivElement; root: ReturnType<typeof createRoot>; client: QueryClient }> = [];
const sessionUpdated = vi.fn();
beforeEach(() => { clearCreationRecoveries(); vi.mocked(api).mockReset(); sessionUpdated.mockClear(); window.addEventListener('coform:session-updated', sessionUpdated); });
afterEach(async () => { window.removeEventListener('coform:session-updated', sessionUpdated); for (const item of mounts.splice(0)) { await act(async () => item.root.unmount()); item.client.clear(); item.node.remove(); } });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); }); }
async function mount(mode: 'agent' | 'project', actorId = 'owner') {
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); mounts.push({ node, root, client });
  await act(async () => root.render(<QueryClientProvider client={client}>{mode === 'agent' ? <AgentSetup data={data} actorId={actorId} /> : <ProjectSetup data={data} actorId={actorId} />}</QueryClientProvider>)); await settle(); return { node, root, client };
}
async function fill(node: HTMLElement, selector: string, value: string) {
  await act(async () => { const field = node.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!; Object.getOwnPropertyDescriptor(field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); });
}
async function submit(node: HTMLElement) { await act(async () => node.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await settle(); }

test('a lost project response keeps one request across remount and validates current destination membership before showing the project', async () => {
  const target = { ...scope, engagementId: 'new-eng' }; const receipt = { scope: target, clientName: 'Existing client', engagementName: 'Redesign', createdAgentCount: 12, teamDefinitionId: defaultAgencyTeam.id };
  let lose = true; let allowed = false; const sent: unknown[] = []; const receipts = new Map<string, unknown>();
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (options?.method === 'POST') { sent.push(options); expect(path).toBe('/api/engagements/eng/projects'); receipts.set(options.idempotencyKey!, receipt); if (lose) { lose = false; throw new TypeError('Lost after commit'); } return receipt; }
    return { actor: { id: 'owner' }, memberships: allowed ? [{ actorId: 'owner', role: 'admin', scope: target }] : [], workspaces: [] };
  });
  const first = await mount('project'); await fill(first.node, 'input[name=engagementName]', 'Redesign'); await submit(first.node);
  expect(first.node.textContent).toContain('Retry project request'); expect(sessionUpdated).not.toHaveBeenCalled(); await act(async () => first.root.render(null));
  const second = await mount('project'); expect(second.node.querySelector<HTMLInputElement>('input[name=engagementName]')!.value).toBe('Redesign'); await submit(second.node);
  expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]); expect(receipts.size).toBe(1); expect(second.node.querySelector('a')).toBeNull(); expect(sessionUpdated).not.toHaveBeenCalled();
  allowed = true; await submit(second.node); expect(sent).toHaveLength(2); expect(second.node.querySelector('a')?.href).toContain('engagement=new-eng'); expect(sessionUpdated).toHaveBeenCalledTimes(1);
  const other = await mount('project', 'another-owner'); expect(other.node.querySelector<HTMLInputElement>('input[name=engagementName]')!.value).toBe('');
});
test.each(['client', 'client-space', 'same-project', 'wrong-name'] as const)('project creation refuses a %s receipt instead of navigating to another authority', async drift => {
  const target = { ...scope, engagementId: 'new-eng', ...(drift === 'client' ? { clientId: 'other' } : {}), ...(drift === 'client-space' ? { clientSpaceId: 'other-space' } : {}), ...(drift === 'same-project' ? { engagementId: scope.engagementId } : {}) };
  vi.mocked(api).mockResolvedValue({ scope: target, clientName: 'Existing client', engagementName: drift === 'wrong-name' ? 'Unexpected project' : 'Redesign', createdAgentCount: 12, teamDefinitionId: defaultAgencyTeam.id });
  const view = await mount('project'); await fill(view.node, 'input[name=engagementName]', 'Redesign'); await submit(view.node);
  expect(view.node.querySelector('a')).toBeNull(); expect(view.node.textContent).toContain('project receipt differs');
  expect(vi.mocked(api).mock.calls).toHaveLength(1); expect(sessionUpdated).not.toHaveBeenCalled();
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
