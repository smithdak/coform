// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { SubscriptionConnectionRegistrationSchema, SubscriptionConsentSchema } from '@coform/contracts';
import { SubscriptionSettings } from './SubscriptionSettings';
import { api, type EngagementData } from './api';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: { node: HTMLDivElement; root: Root; client: QueryClient }[] = [];
afterEach(async () => { for (const { node, root, client } of mounted.splice(0)) { await act(async () => root.unmount()); client.clear(); node.remove(); } vi.mocked(api).mockReset(); });
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'eng' };
const connection = SubscriptionConnectionRegistrationSchema.parse({ id: 'registration', scope, connection: { id: 'connection', ownerId: 'owner', revision: 2, digest: 'a'.repeat(64) }, label: 'My ChatGPT plan', revision: 1, models: [{ id: 'synthetic', label: 'Synthetic model' }], createdAt: '2026-10-08T00:00:00.000Z', updatedAt: '2026-10-08T00:00:00.000Z' });
const data = { scope, engagement: { id: 'eng', name: 'Product launch' }, members: [{ id: 'agent', kind: 'agent', name: 'Engineer' }] } as unknown as EngagementData;
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); }
async function mount() {
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); mounted.push({ node, root, client });
  await act(async () => root.render(<QueryClientProvider client={client}><SubscriptionSettings data={data} actorId="owner" /></QueryClientProvider>)); await settle(); return { node, client };
}
test('connection presence grants no shared work until explicit owner consent', async () => {
  vi.mocked(api).mockResolvedValue({ connections: [connection], consents: [] });
  const { node } = await mount();
  const submit = node.querySelector<HTMLButtonElement>('form button')!;
  expect(submit.disabled).toBe(true); expect(vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
  expect(node.textContent).toContain('subscription cost is unmeasured');
  await act(async () => node.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await act(async () => node.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await settle();
  const saved = vi.mocked(api).mock.calls.find(([, options]) => options?.method === 'POST');
  expect(saved?.[0]).toBe('/api/engagements/eng/subscription-consents');
  expect(saved?.[1]?.body).toMatchObject({ connection: connection.connection, agentId: 'agent', purpose: 'document', model: 'synthetic', enabled: true, expectedRevision: 0, limits: { runtimeSeconds: 60, attempts: 5, concurrency: 1 } });
  expect(node.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
});
test('failed refresh hides previously visible account and consent controls', async () => {
  vi.mocked(api).mockResolvedValue({ connections: [connection], consents: [] });
  const { node, client } = await mount(); expect(node.textContent).toContain('My ChatGPT plan');
  vi.mocked(api).mockRejectedValue(new Error('Access revoked'));
  await act(async () => { await client.refetchQueries({ queryKey: ['subscriptions', 'eng', 'owner'] }); }); await settle();
  expect(node.textContent).not.toContain('My ChatGPT plan'); expect(node.querySelector('form')).toBeNull();
  expect(node.querySelector<HTMLInputElement>('input[type=file]')!.disabled).toBe(true);
});
test('connection or model changes require fresh acknowledgement of the exact selection', async () => {
  vi.mocked(api).mockResolvedValue({ connections: [connection], consents: [] });
  const { node, client } = await mount();
  await act(async () => node.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  expect(node.querySelector<HTMLButtonElement>('form button')!.disabled).toBe(false);
  const replaced = { ...connection, connection: { ...connection.connection, revision: 3, digest: 'd'.repeat(64) }, models: [{ id: 'different-model', label: 'Different model' }] };
  vi.mocked(api).mockResolvedValue({ connections: [replaced], consents: [] });
  await act(async () => { await client.refetchQueries({ queryKey: ['subscriptions', 'eng', 'owner'] }); }); await settle();
  expect(node.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
  expect(node.querySelector<HTMLButtonElement>('form button')!.disabled).toBe(true);
  await act(async () => node.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
});
test('revoke submits the exact old consent even after connection generation changed', async () => {
  const consent = SubscriptionConsentSchema.parse({ id: 'consent', scope, connection: { ...connection.connection, revision: 1, digest: 'b'.repeat(64) }, revision: 3, agentId: 'agent', purpose: 'engineering', model: 'synthetic', limits: { runtimeSeconds: 120, attempts: 2, concurrency: 1 }, expiresAt: '2026-10-09T00:00:00.000Z', enabled: true, digest: 'c'.repeat(64), createdAt: connection.createdAt, updatedAt: connection.updatedAt });
  vi.mocked(api).mockResolvedValue({ connections: [connection], consents: [consent] });
  const { node } = await mount();
  await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="Revoke Engineering access for Engineer"]')!.click()); await settle();
  expect(vi.mocked(api).mock.calls.find(([, options]) => options?.method === 'POST')?.[1]?.body).toMatchObject({ connection: consent.connection, expectedRevision: 3, enabled: false, limits: consent.limits });
});
test('credentials and another owner receipt are rejected before an API write', async () => {
  vi.mocked(api).mockResolvedValue({ connections: [], consents: [] });
  const { node } = await mount(), input = node.querySelector<HTMLInputElement>('input[type=file]')!;
  for (const value of [
    { version: 1, connection: connection.connection, label: 'Plan', models: connection.models, access_token: 'must-never-leave-the-browser' },
    { version: 1, connection: { ...connection.connection, ownerId: 'someone-else' }, label: 'Plan', models: connection.models },
  ]) {
    const file = new File([JSON.stringify(value)], 'receipt.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true }))); await settle();
  }
  expect(vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
  expect(node.textContent).not.toContain('must-never-leave-the-browser'); expect(node.textContent).toContain('another Coform user');
});
