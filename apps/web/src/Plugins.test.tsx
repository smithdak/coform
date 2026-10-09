// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { coformPluginCatalog, type PluginEntry } from '@coform/contracts';
import { Plugins, reviewedPlugin } from './Plugins';
import { api, type EngagementData } from './api';
import { clearCreationRecoveries } from './creation-recovery';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
vi.mock('./Work', () => ({ CreateWorkModal: ({ initialTemplate }: { initialTemplate: unknown }) => <output data-testid="workflow-draft">{JSON.stringify(initialTemplate)}</output> }));
vi.mock('./Sources', () => ({ Sources: () => <p>Authorized repository tools</p> }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: { root: Root; node: HTMLDivElement; client: QueryClient }[] = [];
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'eng' };
const data = { scope, engagement: { id: 'eng', name: 'Product launch' }, members: [], channels: [], workItems: [] } as unknown as EngagementData;
afterEach(async () => { for (const { root, node, client } of mounted.splice(0)) { await act(async () => root.unmount()); client.clear(); node.remove(); } vi.mocked(api).mockReset(); vi.unstubAllGlobals(); clearCreationRecoveries(); });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); }
async function mount(canManage = true, installed: PluginEntry[] = []) {
  vi.stubGlobal('crypto', webcrypto);
  vi.mocked(api).mockResolvedValue({ canManage, catalog: coformPluginCatalog, installed });
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); mounted.push({ node, root, client });
  await act(async () => root.render(<QueryClientProvider client={client}><Plugins data={data} actorId="owner" /></QueryClientProvider>)); await settle(); return { node, client };
}
const button = (node: ParentNode, name: string) => [...node.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent === name)!;
async function click(node: ParentNode, name: string) { const target = button(node, name); expect(target).toBeDefined(); await act(async () => target.click()); await settle(); }
async function installed(): Promise<PluginEntry> {
  vi.stubGlobal('crypto', webcrypto); const { manifest, digest } = await reviewedPlugin(coformPluginCatalog[0]); const actor = { id: 'owner', kind: 'human' as const }; const time = '2026-10-09T12:00:00.000Z';
  return { installation: { id: 'installed', scope, pluginId: manifest.id, revision: 1, versionId: 'version', digest, enabled: true, changedBy: actor, changedAt: time }, version: { id: 'version', scope, manifest, digest, installedBy: actor, installedAt: time } };
}
test('catalog selection requires package review before an exact installation write', async () => {
  const { node } = await mount();
  await click(node, 'Review Agency delivery workflows');
  expect(node.textContent).toContain('Review full package');
  expect(vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
  await click(node, 'Install reviewed plugin');
  const writes = vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST');
  expect(writes).toHaveLength(1); expect(writes[0]?.[0]).toBe('/api/engagements/eng/plugins');
  expect(writes[0]?.[1]?.body).toEqual({ manifest: coformPluginCatalog[0], expectedDigest: (await reviewedPlugin(coformPluginCatalog[0])).digest, expectedRevision: 0 });
});
test('a member can draft from installed workflows, with no execution or configuration authority', async () => {
  const entry = await installed(); const { node } = await mount(false, [entry]);
  expect(node.querySelector('input[type=file]')).toBeNull(); expect(button(node, 'Install reviewed plugin')).toBeUndefined();
  await click(node, 'Use Digital strategy');
  const template = JSON.parse(node.querySelector('[data-testid=workflow-draft]')!.textContent!);
  expect(template).toMatchObject({ title: 'Define the digital experience strategy', documentProfile: 'strategy@1' });
  expect(template.objective).toContain('Agency delivery workflows 1.0.0');
  expect(vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
});
test('disabled plugins hide workflow actions and an access failure hides retained installed details', async () => {
  const entry = await installed(); entry.installation.enabled = false;
  const { node, client } = await mount(false, [entry]);
  expect(button(node, 'Use Discovery')).toBeUndefined(); expect(node.textContent).toContain('Previously created agents and tasks are retained');
  vi.mocked(api).mockRejectedValue(new Error('Access revoked'));
  await act(async () => { await client.refetchQueries({ queryKey: ['plugins'] }); }); await settle();
  expect(node.textContent).not.toContain('Agency delivery workflows'); expect(node.textContent).toContain('Access revoked');
});
test('unsupported executable packages fail local validation before any request', async () => {
  await mount();
  await expect(reviewedPlugin({ ...coformPluginCatalog[0], script: 'unreviewed executable' })).rejects.toThrow();
  await expect(reviewedPlugin({ ...coformPluginCatalog[0], credentials: { token: 'unapproved' } })).rejects.toThrow();
  expect(vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
});
