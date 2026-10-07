// @vitest-environment happy-dom
import { createHash, webcrypto } from 'node:crypto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { EngagementExportPayloadSchema } from '@coform/contracts';
import { api, ApiError } from './api';
import { EngagementExport, readEngagementExport } from './EngagementExport';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.stubGlobal('crypto', webcrypto);
const mounted: Array<{ root: Root; node: HTMLDivElement }> = [];
afterEach(async () => { for (const { root, node } of mounted.splice(0)) { await act(async () => root.unmount()); node.remove(); } vi.mocked(api).mockReset(); vi.restoreAllMocks(); });
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
function exported() { const payload = EngagementExportPayloadSchema.parse({ schemaVersion: 1, profile: 'coform-readable-engagement@1', generatedAt: '2026-10-07T10:00:00.000Z', requestedBy: { id: 'owner', kind: 'human' }, scope, engagement: { id: scope.engagementId, name: 'Example engagement', description: '' }, coverage: 'currently-authorized-shared-records', use: 'readable-copy-not-restore-or-sharing-authority', records: [] }); return { ...payload, digest: createHash('sha256').update(JSON.stringify(payload)).digest('hex') }; }
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); }
async function mount() { const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); mounted.push({ root, node }); await act(async () => root.render(<EngagementExport engagementId={scope.engagementId} />)); return { node, root }; }

test('validates exact scope, schema and complete payload digest before enabling a local readable download', async () => {
  const value = exported(); expect(await readEngagementExport(value, scope.engagementId)).toEqual(value);
  await expect(readEngagementExport(value, 'another-engagement')).rejects.toThrow('another engagement');
  await expect(readEngagementExport({ ...value, engagement: { ...value.engagement, name: 'Changed after hashing' } }, scope.engagementId)).rejects.toThrow('integrity');
  await expect(readEngagementExport({ ...value, schemaVersion: 99 }, scope.engagementId)).rejects.toThrow('unsupported');
  vi.mocked(api).mockResolvedValue(value); const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:readable-fixture'); const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const { node } = await mount(); await act(async () => node.querySelector('button')!.click()); await settle();
  expect(api).toHaveBeenCalledWith('/api/engagements/engagement/export', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(created).toHaveBeenCalledTimes(1); expect(clicked).toHaveBeenCalledTimes(1); expect(JSON.parse(await (created.mock.calls[0]![0] as Blob).text())).toEqual(value);
  expect(node.querySelector('[role="status"]')!.textContent).toContain('0 readable shared records'); expect(node.textContent).toContain('after access changes');
});

test('failed or revoked export offers retry without downloading cached private data', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError('Access changed while preparing the export. Retry.', 'EXPORT_CHANGED', 503)).mockResolvedValue(exported());
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {}); vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:retry-fixture');
  const { node } = await mount(); await act(async () => node.querySelector('button')!.click()); await settle();
  expect(clicked).not.toHaveBeenCalled(); expect(node.querySelector('[role="alert"]')!.textContent).toContain('Access changed'); expect(node.querySelector('button')!.disabled).toBe(false);
  await act(async () => node.querySelector('button')!.click()); await settle(); expect(clicked).toHaveBeenCalledTimes(1); expect(node.querySelector('[role="alert"]')).toBeNull();
});

test('closing settings aborts the pending request and prevents a late download', async () => {
  let complete: (value: unknown) => void = () => {}; vi.mocked(api).mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const { node, root } = await mount(); await act(async () => node.querySelector('button')!.click()); expect(node.querySelector('button')!.disabled).toBe(true);
  const signal = vi.mocked(api).mock.calls[0]![1]!.signal!; await act(async () => root.unmount()); mounted.splice(0); node.remove(); expect(signal.aborted).toBe(true);
  complete(exported()); await settle(); expect(clicked).not.toHaveBeenCalled();
});
