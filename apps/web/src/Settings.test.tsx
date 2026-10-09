// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defaultAgencyTeam } from '@coform/domain';
import { api, type EngagementData, type Session } from './api';
import { clearCreationRecoveries } from './creation-recovery';
import { Settings } from './Settings';
import { matchingSettingsSections } from './settings-sections';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
vi.mock('./ExecutionSettings', () => ({ ExecutionSettings: () => <p>Execution allowance panel</p> }));
vi.mock('./HarnessConnections', () => ({ HarnessConnections: () => <p>Private connection panel</p> }));
vi.mock('./TeamInvitations', () => ({ TeamInvitations: () => <p>Invitation panel</p> }));
vi.mock('./Participation', () => ({ ParticipationSettings: () => <p>Participation panel</p> }));
vi.mock('./SubscriptionSettings', () => ({ SubscriptionSettings: () => <p>Owner subscription panel</p> }));
vi.mock('./Sources', () => ({ Sources: () => <p>Reference panel</p> }));
vi.mock('./EngagementExport', () => ({ EngagementExport: () => <p>Export panel</p> }));
vi.mock('./Plugins', () => ({ Plugins: () => <p>Plugin panel</p> }));
vi.mock('./ClientSetup', () => ({ ProjectSetup: () => <input aria-label="Project draft" defaultValue="" /> }));
vi.mock('./ReviewPolicy', () => ({ ReviewPolicySettings: () => <p>Review policy panel</p> }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'project' };
const actor = { id: 'owner', kind: 'human', name: 'Workspace Owner', role: 'Client administrator', availability: 'active' } as const;
const session: Session = { actor, memberships: [{ id: 'membership', actorId: actor.id, scope, role: 'admin', channelIds: ['room'], revision: 1 }], workspaces: [{ id: scope.workspaceId, name: 'Client workspace', clientSpaces: [{ id: scope.clientSpaceId, name: 'Northstar', engagementId: scope.engagementId }] }] };
const data = { scope, engagement: { id: scope.engagementId, name: 'Website redesign' }, channels: [{ id: 'room', name: 'design', scope }], members: [actor], workItems: [] } as unknown as EngagementData;
const mounts: Array<{ root: ReturnType<typeof createRoot>; node: HTMLDivElement; client: QueryClient }> = [];
beforeEach(() => {
  clearCreationRecoveries(); vi.mocked(api).mockReset();
  vi.mocked(api).mockResolvedValue({ defaultTeam: defaultAgencyTeam, agents: [], repositories: [], runtimes: [] });
});
afterEach(async () => { for (const view of mounts.splice(0)) { await act(async () => view.root.unmount()); view.client.clear(); view.node.remove(); } });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); }); }
async function mount(initialSection?: 'project') {
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = async (currentSession = session, currentData = data) => { await act(async () => root.render(<QueryClientProvider client={client}><Settings session={currentSession} data={currentData} workspaceName="Client workspace" collapsed={false} onCollapsedChange={() => {}} onClose={() => {}} onOpenPeople={() => {}} {...(initialSection ? { initialSection } : {})} /></QueryClientProvider>)); await settle(); };
  mounts.push({ node, root, client }); await render(); return { node, root, client, render };
}
function navigationButton(node: HTMLElement, label: string) { const button = [...node.querySelectorAll<HTMLButtonElement>('.settings-nav button')].find(item => item.textContent === label); expect(button).toBeDefined(); return button!; }
async function choose(node: HTMLElement, label: string) { await act(async () => navigationButton(node, label).click()); await settle(); }
async function fill(node: HTMLElement, selector: string, value: string) { await act(async () => { const field = node.querySelector<HTMLInputElement>(selector)!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); }); }

test('search finds focused sections by task, resets scroll and supports keyboard selection without mounting unrelated panels', async () => {
  const view = await mount(); expect(vi.mocked(api)).not.toHaveBeenCalled();
  expect(view.node.querySelector('.modal-header')?.textContent).toContain('Northstar · Website redesign');
  await act(async () => view.node.querySelector('input[type=search]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(navigationButton(view.node, 'Project setup')); expect(view.node.querySelector('[aria-label="Browse settings"]')?.getAttribute('aria-expanded')).toBe('true');
  const content = view.node.querySelector<HTMLElement>('.settings-content')!; content.scrollTop = 240;
  await fill(view.node, '[aria-label="Search settings"]', 'approval');
  expect([...view.node.querySelectorAll('.settings-nav button')].map(button => button.textContent)).toEqual(['Review policy']);
  await act(async () => view.node.querySelector('input[type=search]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  expect(document.activeElement?.textContent).toBe('Review policy'); expect(content.scrollTop).toBe(0);
  expect(view.node.querySelector<HTMLInputElement>('input[type=search]')!.value).toBe('');
  expect(navigationButton(view.node, 'Review policy').getAttribute('aria-current')).toBe('page');
  expect(view.node.querySelector('[aria-label="Browse settings"]')?.getAttribute('aria-expanded')).toBe('false');
  await fill(view.node, '[aria-label="Search settings"]', 'no-such-setting'); expect(view.node.querySelector('[role=status]')?.textContent).toContain('No settings match');
  await act(async () => view.node.querySelector<HTMLButtonElement>('[aria-label="Clear settings search"]')!.click());
  expect(document.activeElement).toBe(view.node.querySelector('input[type=search]')); expect(vi.mocked(api)).not.toHaveBeenCalled();
  expect(matchingSettingsSections('model subscription', true).map(item => item.id)).toEqual(['models']);
});

test('switching sections retains an actual uncertain agent command and retries the exact request once', async () => {
  const sent: unknown[] = []; let lose = true;
  vi.mocked(api).mockImplementation(async (_path, options) => {
    if (options?.method === 'POST') { sent.push(options); if (lose) { lose = false; throw new TypeError('Connection lost after save'); } return { agent: { id: 'new-agent', kind: 'agent', name: 'Platform specialist', role: 'Review changes', availability: 'idle' }, membership: { id: 'new-membership', actorId: 'new-agent', scope, role: 'agent', channelIds: ['room'], revision: 1 } }; }
    return { defaultTeam: defaultAgencyTeam, agents: [], repositories: [], runtimes: [] };
  });
  const view = await mount(); await choose(view.node, 'Agency team');
  await fill(view.node, '#agent-setup-name', 'Platform specialist'); await fill(view.node, '#agent-setup-role', 'Review changes');
  await act(async () => view.node.querySelector<HTMLInputElement>('.agent-setup input[type=checkbox]')!.click());
  await act(async () => view.node.querySelector('.agent-setup form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await settle();
  expect(sent).toHaveLength(1); expect(view.node.querySelector('.agent-setup')?.textContent).toContain('Retry agent request');
  const field = view.node.querySelector<HTMLInputElement>('#agent-setup-name')!;
  await choose(view.node, 'Layout'); expect(field.closest('[hidden]')).not.toBeNull();
  await choose(view.node, 'Agency team'); expect(view.node.querySelector('#agent-setup-name')).toBe(field); expect(field.value).toBe('Platform specialist');
  await act(async () => view.node.querySelector('.agent-setup form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await settle();
  expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]);
  expect(view.node.querySelector('.agent-setup')?.textContent).toContain('Platform specialist is ready');
});

test('current scope and role changes remove administrator panels and never reuse another actor or project draft', async () => {
  const view = await mount('project'); const originalField = view.node.querySelector<HTMLInputElement>('[aria-label="Project draft"]')!; originalField.value = 'Private proposal';
  const memberSession = { ...session, memberships: session.memberships!.map(member => ({ ...member, role: 'member' as const })) };
  await view.render(memberSession); expect(view.node.querySelector('[aria-label="Project draft"]')).toBeNull();
  expect(view.node.querySelector('[data-settings-heading]')?.textContent).toBe('Layout');
  expect([...view.node.querySelectorAll('.settings-nav button')].map(button => button.textContent)).not.toContain('Agency team');
  await choose(view.node, 'Shared model accounts'); expect(view.node.textContent).not.toContain('Owner subscription panel'); expect(view.node.textContent).toContain('Installation connections');
  await view.render(); await choose(view.node, 'Project setup'); expect(view.node.querySelector<HTMLInputElement>('[aria-label="Project draft"]')!.value).toBe('');
  await fill(view.node, '[aria-label="Project draft"]', 'Current owner draft');
  const other = { ...session, actor: { ...actor, id: 'different-owner' }, memberships: session.memberships!.map(member => ({ ...member, actorId: 'different-owner' })) };
  await view.render(other); expect(view.node.querySelector<HTMLInputElement>('[aria-label="Project draft"]')!.value).toBe('');
  const nextScope = { ...scope, engagementId: 'another-project' };
  await view.render({ ...session, memberships: session.memberships!.map(member => ({ ...member, scope: nextScope })) }, { ...data, scope: nextScope, engagement: { ...data.engagement, id: nextScope.engagementId } });
  expect(view.node.querySelector<HTMLInputElement>('[aria-label="Project draft"]')!.value).toBe('');
});
