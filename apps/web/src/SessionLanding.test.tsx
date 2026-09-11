// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { HarnessSession } from '@coform/contracts';
import { SessionLanding } from './SessionLanding';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<{ root: Root; node: HTMLDivElement }> = [];
afterEach(async () => { for (const { root, node } of mounted.splice(0)) { await act(async () => root.unmount()); node.remove(); } vi.restoreAllMocks(); });
function sampleSessions() {
  return Array.from({ length: 12 }, (_, index) => ({ id: `session-${index}`, title: index === 11 ? 'Older research session' : `Synthetic session ${index + 1}`, status: index === 10 ? 'failed' : 'idle', provider: index === 11 ? 'claude' : 'codex', updatedAt: '2026-09-11T12:00:00.000Z' })) as HarnessSession[];
}
async function mount(sessions: HarnessSession[], browseAll = true, loading = false) {
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); mounted.push({ root, node });
  const onSelect = vi.fn(); const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
  const render = async (nextBrowse = browseAll, nextLoading = loading, nextSessions = sessions) => act(async () => root.render(<SessionLanding sessions={nextSessions} loading={nextLoading} browseAll={nextBrowse} onRetry={() => {}} onSelect={onSelect}><textarea aria-label="Opening prompt" defaultValue="Retained opening text" /></SessionLanding>));
  await render();
  return { node, render, onSelect, scroll };
}
async function search(node: HTMLElement, text: string) {
  const input = node.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}

test('landing separates pending responses and recent sessions while keeping archives discoverable without selecting one', () => {
  const sessions = [
    { id: 'pending', title: 'Review request', status: 'waiting-approval' },
    { id: 'ready', title: 'Continue planning', status: 'idle' },
    { id: 'archive', title: 'Archived private title', status: 'archived' },
  ].map(session => ({ ...session, provider: 'codex', updatedAt: '2026-09-11T12:00:00.000Z' })) as HarnessSession[];
  const html = renderToStaticMarkup(<SessionLanding sessions={sessions} loading={false} onRetry={() => {}} onSelect={() => { throw new Error('Rendering must not select a session.'); }}><textarea aria-label="Opening prompt" /></SessionLanding>);
  const document = new DOMParser().parseFromString(html, 'text/html');
  expect(document.querySelector('section[aria-label="Sessions needing your response"]')?.textContent).toContain('Review request');
  expect(document.querySelector('section[aria-label="Recent sessions"]')?.textContent).toContain('Continue planning');
  expect(document.querySelector('section[aria-label="Recent sessions"]')?.textContent).not.toContain('Review request');
  expect(document.querySelector('section[aria-label="Recent sessions"]')?.textContent).not.toContain('Archived private title');
  expect(document.querySelector('details.session-archived')?.textContent).toContain('Archived private title');
  expect(document.querySelector('details.session-archived')?.hasAttribute('open')).toBe(false);
  expect(document.querySelector('[aria-current]')).toBeNull();
  expect(document.querySelector('textarea')).not.toBeNull();
});

test('complete history exposes older sessions through progressive disclosure and title, provider, and status search', async () => {
  const f = await mount(sampleSessions());
  const history = () => f.node.querySelector('section[aria-label="Session history"]')!;
  expect(history().querySelectorAll('.session-recent-row')).toHaveLength(8);
  expect(history().textContent).not.toContain('Older research session');
  const more = history().querySelector<HTMLButtonElement>('.session-history-more')!;
  await act(async () => more.click());
  expect(history().querySelectorAll('.session-recent-row')).toHaveLength(12);
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Open session Synthetic session 9');
  for (const value of ['Older research', 'claude', 'failed']) {
    await search(f.node, value);
    expect(history().querySelectorAll('.session-recent-row')).toHaveLength(1);
  }
  await search(f.node, 'Older research');
  await act(async () => history().querySelector<HTMLButtonElement>('.session-recent-row')!.click());
  expect(f.onSelect).toHaveBeenCalledExactlyOnceWith('session-11');
  await search(f.node, 'no matching sessions'); expect(history().textContent).toContain('No sessions match this search.');
  await act(async () => history().querySelector<HTMLButtonElement>('.text-button')!.click());
  expect(history().querySelectorAll('.session-recent-row')).toHaveLength(8);
  expect(document.activeElement).toBe(f.node.querySelector('input[type="search"]'));
  expect(f.node.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Retained opening text');
});

test('pending approval counts filter history without duplicating session rows, and archives stay reachable', async () => {
  const sessions = [...sampleSessions(), { id: 'pending', title: 'Exact response needed', status: 'running', provider: 'codex', pendingApprovalCount: 2, updatedAt: '2026-09-11T12:00:00.000Z' }, { id: 'archived', title: 'Older archived work', status: 'archived', provider: 'claude', updatedAt: '2026-09-11T12:00:00.000Z' }] as HarnessSession[];
  const f = await mount(sessions);
  await search(f.node, 'no match');
  const attention = f.node.querySelector('section[aria-label="Sessions needing your response"]')!;
  expect(attention.textContent).toContain('Needs you 1'); expect(attention.querySelectorAll('.session-recent-row')).toHaveLength(0);
  await act(async () => attention.querySelector<HTMLButtonElement>('button')!.click());
  expect(document.activeElement).toBe(f.node.querySelector('input[type="search"]'));
  expect(f.node.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('needs you');
  expect(f.node.querySelector('section[aria-label="Session history"]')?.textContent).toContain('Exact response needed');
  expect(f.node.querySelectorAll('[aria-label="Open session Exact response needed"]')).toHaveLength(1);
  expect(f.node.querySelectorAll('section[aria-label="Session history"] .session-recent-row')).toHaveLength(1);
  const archived = f.node.querySelector<HTMLDetailsElement>('details.session-archived')!;
  expect(archived.open).toBe(false); expect(archived.textContent).toContain('Older archived work');
  expect(f.onSelect).not.toHaveBeenCalled();
});

test('All sessions focuses once after loading and does not steal focus on filtering or refresh', async () => {
  const f = await mount(sampleSessions(), false, true);
  await f.render(true, true);
  expect(f.scroll).not.toHaveBeenCalled();
  await f.render(true, false);
  expect(document.activeElement).toBe(f.node.querySelector('#session-history-heading')); expect(f.scroll).toHaveBeenCalledOnce();
  const input = await search(f.node, 'claude'); input.focus();
  await f.render(true, false, [...sampleSessions()]);
  expect(document.activeElement).toBe(input); expect(input.value).toBe('claude'); expect(f.scroll).toHaveBeenCalledOnce();
  await f.render(false, false); await f.render(true, false);
  expect(document.activeElement).toBe(f.node.querySelector('#session-history-heading')); expect(f.scroll).toHaveBeenCalledTimes(2);
});
