// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { MyWorkNavigation } from './MyWorkNavigation';

const state = vi.hoisted(() => ({ query: {} as Record<string, unknown> }));
vi.mock('./harness-api', async original => ({ ...await original<typeof import('./harness-api')>(), useHarnessSessions: () => state.query }));
const session = { id: 'session-1', ownerId: 'owner', title: 'Retained private session', status: 'waiting-approval', createdAt: '2026-10-07T12:00:00Z', pendingApprovalCount: 1 };
function show(error: Error, data = [session]) {
  state.query = { error, data, isPending: false, refetch: vi.fn() };
  const html = renderToStaticMarkup(<MyWorkNavigation engagementId="engagement" actorId="owner" selectedSessionId={null} active={false} compact={false} onOpen={vi.fn()} onBrowse={vi.fn()} />);
  return new DOMParser().parseFromString(html, 'text/html');
}
describe('session availability in navigation', () => {
  it('explains absent configuration without stale private sessions or a false retry warning', () => {
    const document = show(new ApiError('No bridge configured.', 'HARNESS_UNAVAILABLE', 503));
    expect(document.body.textContent).toContain('Private coding sessions are not configured for this installation.');
    expect(document.body.textContent).not.toContain(session.title); expect(document.body.textContent).not.toContain('Retry');
    expect(document.querySelector('[aria-label="1 sessions need you"]')).toBeNull();
  });
  it('keeps a real transport failure retryable and marks cached status as last known', () => {
    const document = show(new ApiError('Response unconfirmed.', 'HARNESS_RESPONSE_UNCONFIRMED', 503));
    expect(document.body.textContent).toContain('Retry'); expect(document.body.textContent).toContain(session.title);
    expect(document.body.textContent).toContain('Last known'); expect(document.querySelector('[aria-label="1 sessions need you"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Private coding sessions are not configured for this installation.');
  });
  it('removes cached private titles after permission denial', () => {
    const document = show(new ApiError('Access denied.', 'HARNESS_ACCESS_DENIED', 403));
    expect(document.body.textContent).toContain('Sessions unavailable.'); expect(document.body.textContent).not.toContain(session.title);
  });
});
