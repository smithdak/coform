// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MyWorkNavigation } from './MyWorkNavigation';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const time = '2026-10-09T12:00:00.000Z';
const session = { id: 'private-session', scope, ownerId: 'owner', title: 'Private session title', provider: 'codex', connectionId: 'connection', projectId: 'project', status: 'idle', revision: 1, createdAt: time, updatedAt: time, lastSequence: 0 };
const requests: Array<(response: Response) => void> = [];
const mounts: Array<{ root: ReturnType<typeof createRoot>; node: HTMLDivElement; client: QueryClient }> = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => requests.push(resolve))));
});
afterEach(async () => {
  for (const { root, node, client } of mounts.splice(0)) { await act(async () => root.unmount()); client.clear(); node.remove(); }
  requests.length = 0; vi.unstubAllGlobals(); vi.useRealTimers();
});
async function tick(ms = 1) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function respond(body: unknown, status = 200) {
  const resolve = requests.shift(); expect(resolve).toBeDefined();
  await act(async () => resolve!(Response.json(body, { status }))); await tick();
}
async function mount() {
  const node = document.createElement('div'); document.body.append(node); const root = createRoot(node);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); mounts.push({ root, node, client });
  const render = async (actorId = 'owner', engagementId = 'engagement') => {
    await act(async () => root.render(<QueryClientProvider client={client}><MyWorkNavigation engagementId={engagementId} actorId={actorId} selectedSessionId={null} active={false} compact={false} onOpen={() => {}} onBrowse={() => {}} /></QueryClientProvider>)); await tick();
  };
  await render(); return { node, client, render };
}

test('background polling keeps the settled unavailable message until a fresh session list arrives', async () => {
  const { node } = await mount();
  expect(node.textContent).toContain('Loading sessions…');
  await respond({ error: { code: 'HARNESS_UNAVAILABLE', message: 'No bridge configured.' } }, 503);
  const settled = node.textContent;
  expect(settled).toContain('Private coding sessions are not configured');
  await tick(5000);
  expect(requests).toHaveLength(1); // The actual hook has started its next poll.
  expect(node.textContent).toBe(settled);
  expect(node.textContent).not.toContain('Loading sessions…');
  await respond({ error: { code: 'HARNESS_UNAVAILABLE', message: 'No bridge configured.' } }, 503);
  await tick(5000);
  expect(node.textContent).toBe(settled);
  await respond({ sessions: [session] });
  expect(node.textContent).toContain(session.title);
  expect(node.textContent).not.toContain('not configured');
});

test('an unavailable actor or engagement cannot carry its status or private titles into another scope', async () => {
  const { node, client, render } = await mount();
  await respond({ sessions: [session] });
  expect(node.textContent).toContain(session.title);
  await act(async () => { void client.invalidateQueries({ queryKey: ['harness-sessions'] }); });
  await respond({ error: { code: 'HARNESS_ACCESS_DENIED', message: 'Access denied.' } }, 403);
  expect(node.textContent).toContain('Sessions unavailable.');
  expect(node.textContent).not.toContain(session.title);
  await tick(5000);
  expect(node.textContent).not.toContain(session.title);
  await respond({ error: { code: 'HARNESS_ACCESS_DENIED', message: 'Access denied.' } }, 403);
  await render('other-owner');
  expect(node.textContent).toContain('Loading sessions…');
  expect(node.textContent).not.toContain('Sessions unavailable.');
  expect(node.textContent).not.toContain(session.title);
  await respond({ error: { code: 'HARNESS_UNAVAILABLE', message: 'No bridge configured.' } }, 503);
  await render('other-owner', 'other-engagement');
  expect(node.textContent).toContain('Loading sessions…');
  expect(node.textContent).not.toContain('not configured');
  await respond({ sessions: [] });
  expect(node.textContent).toContain('Your sessions will appear here.');
});

test('an explicit retry retains its error affordance until a successful empty result', async () => {
  const { node } = await mount();
  await respond({ error: { code: 'HARNESS_RESPONSE_UNCONFIRMED', message: 'Response unconfirmed.' } }, 503);
  const settled = node.textContent;
  const retry = [...node.querySelectorAll('button')].find(button => button.textContent === 'Retry');
  expect(retry).toBeDefined();
  await act(async () => retry!.click()); await tick();
  expect(requests).toHaveLength(1);
  expect(node.textContent).toBe(settled);
  expect(node.textContent).not.toContain('Loading sessions…');
  await respond({ sessions: [] });
  expect(node.textContent).toContain('Your sessions will appear here.');
  expect(node.textContent).not.toContain('Retry');
});
