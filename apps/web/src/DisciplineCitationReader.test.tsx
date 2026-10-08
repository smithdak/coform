// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { ArtifactVersionSchema, disciplineMediaType, disciplineTemplate, type DisciplineCitationSource } from '@coform/contracts';
import { api, ApiError, type EngagementData } from './api';
import { ArtifactPreview, ArtifactReadingContent } from './ArtifactPreview';
import { verifiedCitationSource } from './DisciplineCitationReader';
vi.mock('./api', async importOriginal => ({ ...await importOriginal<typeof import('./api')>(), api: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: { root: Root; node: HTMLDivElement; client: QueryClient }[] = [];
afterEach(async () => { for (const { root, node, client } of mounted.splice(0)) { await act(async () => root.unmount()); node.remove(); client.clear(); } vi.resetAllMocks(); });
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const body = '<p>Exact historical source bytes.</p><img src="https://outside.invalid" onerror="run()"><script>run()</script>';
const citation = { kind: 'artifact' as const, id: 'source', revision: 3, digest: hash(body) };
const draft = disciplineTemplate('architecture@1', 'A cited proposal'); for (const section of draft.sections) section.claims = [{ kind: 'observation', text: 'A source-backed claim.', citations: [citation] }];
const parentBody = JSON.stringify(draft);
const parent = ArtifactVersionSchema.parse({ id: 'parent', scope, workItemId: 'work', revision: 2, sourceRevision: 2, body: parentBody, digest: hash(parentBody), mediaType: disciplineMediaType, createdBy: { id: 'author', kind: 'human' }, createdAt: '2026-10-07T12:00:00.000Z', audience: ['reader'], durable: true });
const response: DisciplineCitationSource = { parentArtifactId: parent.id, parentArtifactDigest: parent.digest, scope, citation, body, label: 'Current authorized source title', mediaType: 'text/html', createdAt: parent.createdAt, author: parent.createdBy };
async function mount(element: ReactNode, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) { const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); mounted.push({ root, node, client }); await act(async () => root.render(<QueryClientProvider client={client}>{element}</QueryClientProvider>)); return { node, client }; }
const button = (node: HTMLElement, text: string) => [...node.querySelectorAll('button')].find(value => value.textContent?.trim() === text)!;
async function click(node: HTMLElement, text: string) { await act(async () => button(node, text).click()); }
async function rendered(check: () => void) { await act(async () => { await vi.waitFor(check); }); }

test('checks exact parent, scope, citation tuple and actual source bytes before rendering', async () => {
  await expect(verifiedCitationSource(response, parent, citation, scope)).resolves.toEqual(response);
  for (const changed of [{ ...response, parentArtifactId: 'other' }, { ...response, parentArtifactDigest: 'f'.repeat(64) }, { ...response, scope: { ...scope, clientSpaceId: 'other' } }, { ...response, citation: { ...citation, revision: 4 } }, { ...response, citation: { ...citation, kind: 'message' as const } }]) await expect(verifiedCitationSource(changed, parent, citation, scope)).rejects.toThrow('does not match');
  await expect(verifiedCitationSource({ ...response, body: 'different bytes' }, parent, citation, scope)).rejects.toThrow('could not be verified');
});
test('opens readable exact source without executable markup and returns to the original claim', async () => {
  vi.mocked(api).mockResolvedValue(response);
  const { node } = await mount(<ArtifactReadingContent artifact={parent} title={draft.title} scope={scope} />);
  await click(node, 'Open cited source 1'); await rendered(() => expect(node.querySelector('.discipline-citation-content')?.textContent).toContain('Exact historical source bytes.'));
  expect(node.querySelector('img,script,iframe')).toBeNull(); expect(node.textContent).toContain('revision 3'); expect(node.textContent).toContain('does not accept the claim');
  expect(vi.mocked(api).mock.calls[0]![0]).toBe(`/api/artifacts/parent/citations/0/0/0?digest=${parent.digest}`);
  await click(node, 'Back to deliverable'); expect(node.querySelector('.discipline-report')).not.toBeNull(); expect(node.querySelector('.discipline-citation-reader')).toBeNull();
});
test('hides cached source bytes and labels during a fresh authorization check and after revocation', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const address = { section: 0, claim: 0, citation: 0 };
  client.setQueryData(['discipline-citation', scope, parent.id, parent.digest, address, citation], response);
  let complete!: (value: unknown) => void;
  vi.mocked(api).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const { node } = await mount(<ArtifactReadingContent artifact={parent} title={draft.title} scope={scope} />, client);
  await click(node, 'Open cited source 1'); expect(node.textContent).toContain('Checking access'); expect(node.textContent).not.toContain(response.label); expect(node.textContent).not.toContain('Exact historical source bytes.');
  await act(async () => complete(response)); await rendered(() => expect(node.textContent).toContain(response.label));
  vi.mocked(api).mockRejectedValueOnce(new ApiError('This source is no longer available.', 'ACCESS_DENIED', 403));
  await click(node, 'Check source access again'); await rendered(() => expect(node.textContent).toContain('This source is no longer available.'));
  expect(node.textContent).not.toContain(response.label); expect(node.textContent).not.toContain('Exact historical source bytes.');
  vi.mocked(api).mockResolvedValueOnce(response); await click(node, 'Try again'); await rendered(() => expect(node.textContent).toContain(response.label));
});
test('labels the parent download explicitly while reading a cited source and preserves its exact artifact identity', async () => {
  vi.mocked(api).mockImplementation(async path => path.includes('/citations/') ? response : { artifact: parent });
  const download = vi.fn(async () => {});
  const data = { scope, artifacts: [parent], members: [], documents: [], workItems: [{ id: parent.workItemId, title: draft.title }] } as unknown as EngagementData;
  const { node } = await mount(<ArtifactPreview artifactId={parent.id} data={data} onClose={() => {}} onDownload={download} />);
  await rendered(() => expect(button(node, 'Open cited source 1')).toBeDefined()); await click(node, 'Open cited source 1');
  await rendered(() => expect(node.textContent).toContain(response.label)); await click(node, 'Download deliverable');
  expect(download).toHaveBeenCalledWith(parent.id, `${draft.title}-v2.json`); expect(button(node, 'Download original')).toBeUndefined();
  await click(node, 'Back to deliverable'); expect(button(node, 'Download original')).toBeDefined();
});
