// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { WorkItemSchema, ActorSchema, ArtifactVersionSchema } from '@coform/contracts';
import { ReviewPolicySettings, WorkReviewAssignments, useWorkReviews } from './ReviewPolicy';
import { api, type EngagementData } from './api';
import { clearCreationRecoveries, creationRecovery } from './creation-recovery';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: { root: Root; node: HTMLDivElement; client: QueryClient }[] = [];
const scope = { organizationId: 'org', workspaceId: 'ws', clientId: 'client', clientSpaceId: 'space', engagementId: 'eng' };
const policy = { schemaVersion: 1, id: 'policy', scope, revision: 1, mode: 'independent-agent-or-human', createdBy: { id: 'owner', kind: 'human' }, createdAt: '2026-10-09T12:00:00.000Z', digest: 'a'.repeat(64) };
const response = { policy, defaultMode: 'independent-agent-or-human', canConfigure: true };
afterEach(async () => { for (const { root, node, client } of mounted.splice(0)) { await act(async () => root.unmount()); client.clear(); node.remove(); } vi.mocked(api).mockReset(); vi.unstubAllGlobals(); clearCreationRecoveries(); });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); }
async function mount() {
  vi.stubGlobal('crypto', webcrypto); vi.mocked(api).mockResolvedValue(response);
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); mounted.push({ root, node, client });
  await act(async () => root.render(<QueryClientProvider client={client}><ReviewPolicySettings engagementId="eng" actorId="owner" /></QueryClientProvider>)); await settle(); return { node, client };
}
async function change(element: HTMLSelectElement, value: string) { await act(async () => { element.value = value; element.dispatchEvent(new Event('change', { bubbles: true })); }); }
test('explicit setting acknowledgement pins exact current policy and does not silently alter old tasks', async () => {
  const { node } = await mount(); const select = node.querySelector('select')!;
  expect(select.value).toBe('independent-agent-or-human'); expect(node.textContent).toContain('Requirement definitions and deployment authorization remain separate human decisions');
  await change(select, 'none'); const save = node.querySelector<HTMLButtonElement>('.button.primary')!; expect(save.disabled).toBe(true);
  await act(async () => node.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  vi.mocked(api).mockImplementation(async (_path, options) => options?.method === 'POST' ? { policy: { ...policy, mode: 'none' } } : response);
  await act(async () => save.click()); await settle();
  const writes = vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST'); expect(writes).toHaveLength(1);
  expect(writes[0]?.[1]?.body).toEqual({ expectedPolicyDigest: policy.digest, mode: 'none' }); expect(writes[0]?.[1]?.idempotencyKey).toBeTruthy();
  expect(node.textContent).toContain('Existing tasks keep their selected policy');
});
test('background refresh preserves focused control and draft, disables mutation and hides cached data on error', async () => {
  const { node, client } = await mount(); const select = node.querySelector('select')!; await change(select, 'independent-human'); select.focus();
  let reject!: (error: Error) => void; vi.mocked(api).mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
  let pending!: Promise<void>; await act(async () => { pending = client.refetchQueries({ queryKey: ['review-policy'] }); }); await settle();
  expect(node.querySelector('select')).toBe(select); expect(select.value).toBe('independent-human'); expect(select.disabled).toBe(false); expect(document.activeElement).toBe(select); expect(node.querySelector('.button.primary')!.getAttribute('aria-disabled')).toBe('true'); expect(node.textContent).not.toContain('Checking review policy');
  await act(async () => reject(new Error('Access revoked'))); await pending; await settle();
  expect(node.querySelector('select')).toBeNull(); expect(node.textContent).toContain('Access revoked'); expect(node.textContent).not.toContain('version 1');
});
test('a current policy change invalidates an earlier acknowledgement without reusing its permission', async () => {
  const { node, client } = await mount(); await change(node.querySelector('select')!, 'none'); await act(async () => node.querySelector<HTMLInputElement>('input')!.click());
  vi.mocked(api).mockResolvedValue({ ...response, policy: { ...policy, revision: 2, digest: 'b'.repeat(64) } });
  await act(async () => client.refetchQueries({ queryKey: ['review-policy'] })); await settle();
  expect(node.querySelector<HTMLInputElement>('input')!.checked).toBe(false); expect(node.querySelector<HTMLButtonElement>('.button.primary')!.disabled).toBe(true);
  expect(node.textContent).toContain('policy changed while you were reviewing'); expect(vi.mocked(api).mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
});
test('an unknown save retries the original exact request key even after refresh', async () => {
  const { node } = await mount(); await change(node.querySelector('select')!, 'none'); await act(async () => node.querySelector<HTMLInputElement>('input')!.click());
  let first = true; vi.mocked(api).mockImplementation(async (_path, options) => { if (options?.method !== 'POST') return response; if (first) { first = false; throw new TypeError('Connection lost'); } return { policy }; });
  await act(async () => node.querySelector<HTMLButtonElement>('.button.primary')!.click()); await settle();
  expect(node.textContent).toContain('unconfirmed'); expect(node.querySelector('select')!.disabled).toBe(true);
  await act(async () => node.querySelector<HTMLButtonElement>('.button.primary')!.click()); await settle();
  const writes = vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST'); expect(writes).toHaveLength(2); expect(writes[0]?.[1]?.idempotencyKey).toBe(writes[1]?.[1]?.idempotencyKey); expect(writes[0]?.[1]?.body).toEqual(writes[1]?.[1]?.body);
});

test('assignment controls coexist with the task panel’s retained review draft without recovery-key collision', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const actor = ActorSchema.parse({ id: 'owner', kind: 'human', name: 'Owner', role: 'Owner', availability: 'active' });
  const work = WorkItemSchema.parse({ id: 'task', scope, revision: 1, title: 'Actual task', objective: 'Actual outcome', status: 'verifying', accountableOwner: { id: actor.id, kind: actor.kind }, assignee: { id: actor.id, kind: actor.kind }, contributors: [], dependencyIds: [], acceptanceRequirementVersions: [], planRevision: 1, policyVersion: 'v1', customerAcceptance: 'pending', createdAt: policy.createdAt, updatedAt: policy.createdAt, reviewPolicy: policy });
  const allowed = ActorSchema.parse({ ...actor, id: 'agent-allowed', kind: 'agent', name: 'Visible reviewer' });
  const denied = ActorSchema.parse({ ...allowed, id: 'agent-denied', name: 'Outside candidate audience' });
  const artifact = ArtifactVersionSchema.parse({ id: 'candidate', scope, revision: 1, sourceRevision: 1, digest: 'a'.repeat(64), mediaType: 'text/markdown', body: 'Private candidate', durable: true, createdBy: { id: actor.id, kind: actor.kind }, attributionComplete: true, audience: [actor.id, allowed.id], createdAt: policy.createdAt });
  const draft = { draft: { summary: 'Retain actual reviewer observations.' }, command: null };
  creationRecovery({ actorId: actor.id, engagementId: scope.engagementId, form: `work-review:${work.id}` }, () => draft);
  vi.mocked(api).mockImplementation(async path => path.endsWith('/reviews') ? { reviews: [] } : response);
  function Wrapper() { const query = useWorkReviews(work, actor.id); return <WorkReviewAssignments work={work} actor={actor} artifact={artifact} data={{ members: [actor, allowed, denied] } as EngagementData} refresh={async () => {}} query={query} />; }
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); const client = new QueryClient(); mounted.push({ node, root, client });
  await act(async () => root.render(<QueryClientProvider client={client}><Wrapper /></QueryClientProvider>)); await settle();
  expect(node.textContent).toContain('Review policy & assignments'); expect(creationRecovery({ actorId: actor.id, engagementId: scope.engagementId, form: `work-review:${work.id}` }, () => undefined)).toBe(draft);
  expect(node.querySelector('option[value="agent-allowed"]')).not.toBeNull(); expect(node.querySelector('option[value="agent-denied"]')).toBeNull();
});
