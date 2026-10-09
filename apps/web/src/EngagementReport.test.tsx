// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import type { Actor, EffortView, EngagementReport as Report } from '@coform/contracts';
import { api, ApiError, type EngagementData } from './api';
import { EngagementReport, readEngagementReport } from './EngagementReport';
import { clearCreationRecoveries } from './creation-recovery';

vi.mock('./api', async () => ({ ...await vi.importActual('./api'), api: vi.fn() }));
vi.mock('./components', async () => ({ ...await vi.importActual('./components'), Modal: ({ title, children }: { title: string; children: ReactNode }) => <div role="dialog" aria-label={title}>{children}</div> }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<{ root: Root; node: HTMLDivElement; client: QueryClient }> = [];
afterEach(async () => { for (const { root, node, client } of mounted.splice(0)) { await act(async () => root.unmount()); client.clear(); node.remove(); } vi.mocked(api).mockReset(); clearCreationRecoveries(); });
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const owner: Actor = { id: 'owner', kind: 'human', name: 'Owner', role: 'Lead', availability: 'active' };
const at = '2026-10-07T10:00:00.000Z';
const data = { engagement: { id: scope.engagementId }, scope, watermark: 1, workItems: [{ id: 'work', title: 'A shared reviewed task', revision: 7 }] } as unknown as EngagementData;
const empty = (): Report => ({ schemaVersion: 1, scope, generatedAt: at, window: { days: 30, since: '2026-09-07T10:00:00.000Z', until: at }, coverage: 'currently-authorized-shared-records', provider: { attempts: 0, subscriptionAttempts: 0, inputTokens: null, outputTokens: null, inputReportedAttempts: 0, outputReportedAttempts: 0, currency: 'USD', observedMinor: null, reportedChargeAttempts: 0, unknownChargeAttempts: 0, pendingChargeAttempts: 0, historicalUsage: 'unmetered' }, outcomes: { page: 0, pageSize: 20, total: 0, rows: [] }, rework: { page: 0, pageSize: 20, total: 0, rows: [] }, currentReworkTasks: 0, effort: { page: 0, pageSize: 20, total: 0, rows: [], recordedMinutes: null, recordedEntries: 0, voidedEntries: 0, measurement: 'explicit-self-report' } });
const entry = (): EffortView => ({ id: 'effort', workItemId: 'work', workTitle: 'A shared reviewed task', authorId: owner.id, authorName: owner.name, canEdit: true, version: { id: 'version-1', entryId: 'effort', revision: 1, scope, date: at.slice(0, 10), minutes: 35, category: 'review', note: 'Original inspected outcome', status: 'recorded', createdAt: at } });
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); }); }
async function mount() { const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); client.setQueryData(['session'], { actor: owner }); mounted.push({ root, node, client }); await act(async () => root.render(<QueryClientProvider client={client}><EngagementReport data={data} onSelectWork={vi.fn()} /></QueryClientProvider>)); await settle(); return { node, client }; }
const button = (node: HTMLElement, label: string) => [...node.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.startsWith(label))!;
async function input(node: HTMLElement, label: string, value: string) { const field = [...node.querySelectorAll<HTMLLabelElement>('label')].find(element => element.firstChild?.textContent === label)!.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input,textarea,select')!; await act(async () => { if (field instanceof HTMLSelectElement) { field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })); } else { Object.getOwnPropertyDescriptor(field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); } }); }
async function submit(node: HTMLElement) { await act(async () => node.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await settle(); }

test('missing measurements stay unknown while explicitly reported zero remains visible with coverage', async () => {
  let report = empty(); vi.mocked(api).mockImplementation(async () => report); const { node, client } = await mount();
  expect(node.querySelector('[aria-label="Provider usage coverage"]')!.textContent).toContain('Not reported'); expect(node.querySelector('[aria-label="Effort measurement"]')!.textContent).toContain('Not recorded'); expect(node.textContent).toContain('does not certify the decision-maker’s customer identity');
  report = { ...report, provider: { ...report.provider, attempts: 2, inputTokens: 0, inputReportedAttempts: 1, observedMinor: 0, reportedChargeAttempts: 1, unknownChargeAttempts: 1 } };
  await act(async () => { await client.refetchQueries({ queryKey: ['engagement-report'] }); }); await settle();
  expect(node.textContent).toContain('0 USD minor units'); expect(node.textContent).toContain('1 of 2 attempts reported'); expect(node.textContent).toContain('1 amounts remain unknown'); expect(node.textContent).toContain('passing build alone does not count');
  expect(() => readEngagementReport({ ...report, provider: { ...report.provider, inputTokens: null } }, scope.engagementId)).toThrow('incomplete');
  expect(() => readEngagementReport(report, 'other-engagement')).toThrow('another engagement');
});

test('accepted and rejected outcomes retain agent or human provenance and the exact selected review policy', async () => {
  const report = empty();
  const policy = { schemaVersion: 1 as const, id: 'policy', scope, revision: 1, mode: 'independent-agent-or-human' as const, createdBy: { id: owner.id, kind: 'human' as const }, createdAt: at, digest: 'a'.repeat(64) };
  report.outcomes = { ...report.outcomes, total: 2, rows: [
    { workItemId: 'work', workTitle: 'Agent-reviewed outcome', artifactVersionId: 'artifact-agent', artifactDigest: 'b'.repeat(64), decisionId: 'agent-decision', acceptedAt: at, decidedBy: 'review-agent', decisionActor: { id: 'review-agent', kind: 'agent' }, reviewPolicy: policy, evidenceIds: ['actual-evidence'], requirementVersions: ['condition'] },
    { workItemId: 'work', workTitle: 'Explicit no-review human decision', artifactVersionId: 'artifact-human', artifactDigest: 'c'.repeat(64), decisionId: 'human-decision', acceptedAt: at, decidedBy: owner.id, decisionActor: { id: owner.id, kind: 'human' }, reviewPolicy: { ...policy, mode: 'none' }, evidenceIds: [], requirementVersions: ['condition'] },
  ] };
  report.rework = { ...report.rework, total: 1, rows: [{ workItemId: 'work', workTitle: 'Agent requested changes', decisionId: 'rejected', artifactVersionId: 'artifact-rejected', artifactDigest: 'd'.repeat(64), rejectedAt: at, decisionActor: { id: 'review-agent', kind: 'agent' }, reviewPolicy: policy }] };
  vi.mocked(api).mockResolvedValue(report); const { node } = await mount();
  expect(node.textContent).toContain('Accepted outcomes 2'); expect(node.textContent).not.toContain('Human-accepted');
  expect(node.textContent).toContain('review-agent · Agent · Independent agent or human');
  expect(node.textContent).toContain('owner · Human · No additional review'); expect(node.textContent).toContain('0 evidence records');
  expect(node.textContent).toContain('Human or authorized agent rejections');
});

test('a revoked report hides cached details and closes visible effort history rather than displaying old totals', async () => {
  const row = entry(); const report = empty(); report.effort = { ...report.effort, total: 1, recordedMinutes: 35, recordedEntries: 1, rows: [row] };
  vi.mocked(api).mockImplementation(async path => path.startsWith('/api/effort/') ? { entry: row, versions: [row.version] } : report);
  const { node, client } = await mount(); await act(async () => button(node, 'History').click()); await settle(); expect(node.textContent).toContain('Original inspected outcome');
  vi.mocked(api).mockRejectedValue(new ApiError('Current source access was revoked.', 'ACCESS_DENIED', 403)); await act(async () => { await client.refetchQueries({ queryKey: ['engagement-report'] }); }); await settle();
  expect(node.textContent).toContain('Current source access was revoked'); expect(node.textContent).not.toContain('Original inspected outcome'); expect(node.textContent).not.toContain('35 min'); expect(node.querySelector('[role="dialog"]')).toBeNull();
});

test('an uncertain effort creation retains its exact command and locked draft through closing and retrying', async () => {
  let attempts = 0; vi.mocked(api).mockImplementation(async (_path, options) => { if (options?.method === 'POST') { attempts++; if (attempts === 1) throw new TypeError('The response was lost'); return { entry: entry() }; } return empty(); });
  const { node } = await mount(); await act(async () => button(node, 'Record my effort').click()); await input(node, 'Task', 'work'); await input(node, 'Minutes', '35'); await input(node, 'Shared note (optional)', 'Review result to retain'); await submit(node);
  const first = vi.mocked(api).mock.calls.find(([, options]) => options?.method === 'POST')!;
  expect(first[0]).toBe('/api/work-items/work/effort'); expect(first[1]?.body).toMatchObject({ expectedWorkRevision: 7, minutes: 35, note: 'Review result to retain' }); expect(node.querySelector('fieldset')!.disabled).toBe(true);
  await act(async () => button(node, 'Close · keep draft').click()); await act(async () => button(node, 'Record my effort').click());
  expect(node.querySelector('textarea')!.value).toBe('Review result to retain'); expect(node.querySelector('fieldset')!.disabled).toBe(true); expect(button(node, 'Retry saved request').disabled).toBe(false);
  await submit(node); const sent = vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'POST'); expect(sent).toHaveLength(2); expect(sent[1]).toEqual(first); expect(node.querySelector('[role="dialog"]')).toBeNull(); expect(node.textContent).toContain('entry was saved');
});

test('corrections carry the reviewed revision and a reason, then retain prior values in history', async () => {
  let row = entry(); const versions = [row.version];
  vi.mocked(api).mockImplementation(async (path, options) => { if (options?.method === 'POST') { row = { ...row, version: { ...row.version, id: 'version-2', revision: 2, previousVersionId: row.version.id, minutes: 20, changeReason: 'Correct a transcription error.' } }; versions.unshift(row.version); return { entry: row }; } if (path.startsWith('/api/effort/')) return { entry: row, versions }; const report = empty(); return { ...report, effort: { ...report.effort, total: 1, rows: [row], recordedMinutes: row.version.minutes, recordedEntries: 1 } }; });
  const { node } = await mount(); await act(async () => button(node, 'Correct or void').click()); await input(node, 'Minutes', '20'); await input(node, 'Reason for this change', 'Correct a transcription error.'); await submit(node);
  expect(vi.mocked(api).mock.calls.find(([, options]) => options?.method === 'POST')).toEqual(['/api/effort/effort/revisions', expect.objectContaining({ body: expect.objectContaining({ expectedRevision: 1, minutes: 20, status: 'recorded', changeReason: 'Correct a transcription error.' }) })]);
  await act(async () => button(node, 'History').click()); await settle(); expect(node.textContent).toContain('Version 2 · 20 minutes'); expect(node.textContent).toContain('Version 1 · 35 minutes'); expect(node.textContent).toContain('Correct a transcription error.');
});
