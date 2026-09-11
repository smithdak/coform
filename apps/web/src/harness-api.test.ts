import { describe, expect, it } from 'vitest';
import type { HarnessEvent, HarnessSessionDetail } from '@coform/contracts';
import { harnessTranscript, harnessTrajectory, mergeHarnessDetails, readHarnessDetail, readHarnessSessions } from './harness-api';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const time = '2026-09-10T10:00:00.000Z';
const event = (sequence: number, fields: Partial<HarnessEvent> = {}): HarnessEvent => ({ id: `event-${sequence}`, sessionId: 'session', sequence, createdAt: time, kind: 'provider', title: 'Native event', operation: 'event', ...fields });
const detail = (events: HarnessEvent[], revision = 1): HarnessSessionDetail => ({ session: { id: 'session', scope, ownerId: 'human', title: 'Investigate a change', provider: 'codex', connectionId: 'connection', projectId: 'project', status: 'idle', revision, createdAt: time, updatedAt: time, lastSequence: 5 }, events, approvals: [], hasEarlier: true, firstSequence: events[0]?.sequence ?? 0, lastSequence: events.at(-1)?.sequence ?? 0 });

describe('harness authorized history', () => {
  it('rejects sessions or event bodies from another requested source', () => {
    expect(() => readHarnessSessions({ sessions: [{ ...detail([]).session, scope: { ...scope, engagementId: 'other' } }] }, 'engagement')).toThrow('does not belong');
    expect(() => readHarnessDetail(detail([event(1, { sessionId: 'other' })]), 'engagement', 'session')).toThrow('does not match');
    expect(() => readHarnessDetail(detail([event(1), event(1)]), 'engagement', 'session')).toThrow('conflicting event identities');
  });
  it('retains loaded historical pages and new events without replaying overlaps', () => {
    const initial = detail([event(3), event(4)], 2);
    const older = { ...detail([event(1), event(2)], 1), hasEarlier: false };
    const withEarlier = mergeHarnessDetails(initial, older, 'before');
    const result = mergeHarnessDetails(withEarlier, detail([event(4), event(5)], 3), 'after');
    expect(result.events.map(item => item.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(result.session.revision).toBe(3);
    expect(result.hasEarlier).toBe(false);
  });
  it('does not let a delayed earlier page regress current approval state', () => {
    const current = detail([event(3)], 3);
    current.approvals = [{ id: 'approval', sessionId: 'session', turnId: 'turn', revision: 2, kind: 'command', title: 'Run command', description: 'Exact operation', status: 'approved', createdAt: time }];
    const older = detail([event(1), event(2)], 1);
    expect(mergeHarnessDetails(current, older, 'before').approvals).toEqual(current.approvals);
  });
  it('keeps a newer unlink when a delayed page carries the old sharing link at the same native revision', () => {
    const current = detail([event(3)], 3);
    current.session.workLink = { workItemId: null, shareResults: false, revision: 2 };
    const earlier = detail([event(1), event(2)], 3);
    earlier.session.workLink = { workItemId: 'old-task', shareResults: true, revision: 1 };
    const result = mergeHarnessDetails(current, earlier, 'before');
    expect(result.session.workLink).toEqual(current.session.workLink);
    expect(result.events.map(item => item.sequence)).toEqual([1, 2, 3]);
  });
  it('advances sharing independently while retaining newer native status and approvals', () => {
    const current = detail([event(3)], 4);
    current.session.status = 'running';
    current.session.workLink = { workItemId: 'task', shareResults: false, revision: 1 };
    const delayed = detail([event(1), event(2)], 3);
    delayed.session.workLink = { workItemId: 'task', shareResults: true, revision: 2 };
    const result = mergeHarnessDetails(current, delayed, 'before');
    expect(result.session).toMatchObject({ revision: 4, status: 'running', workLink: delayed.session.workLink });
    expect(mergeHarnessDetails(result, detail([], 5), 'after').session.workLink).toEqual(delayed.session.workLink);
  });
  it('refuses changed immutable records, conflicting sequences, and changed session ownership', () => {
    const initial = detail([event(1)]);
    expect(() => mergeHarnessDetails(initial, detail([event(1, { text: 'rewritten' })]), 'after')).toThrow('event changed');
    expect(() => mergeHarnessDetails(initial, detail([event(1, { id: 'different-id' })]), 'after')).toThrow('conflicting event sequences');
    expect(() => mergeHarnessDetails(initial, { ...detail([]), session: { ...initial.session, ownerId: 'other' } }, 'after')).toThrow('different sessions');
  });
});

describe('provider trajectory fidelity', () => {
  it('applies explicit append/replace to one item and keeps the raw records unchanged', () => {
    const events = [event(1, { kind: 'assistant', itemId: 'answer', turnId: 'turn', operation: 'append', text: 'First ' }), event(2, { kind: 'assistant', itemId: 'answer', turnId: 'turn', operation: 'append', text: 'draft' }), event(3, { kind: 'assistant', itemId: 'answer', turnId: 'turn', operation: 'replace', text: 'Final answer' })];
    const original = structuredClone(events);
    expect(harnessTranscript(events)).toMatchObject([{ text: 'Final answer', eventIds: ['event-1', 'event-2', 'event-3'] }]);
    expect(events).toEqual(original);
  });
  it('does not merge separate turns or events without a shared append identity', () => {
    const events = [event(1, { kind: 'assistant', itemId: 'answer', turnId: 'first', operation: 'append', text: 'One' }), event(2, { kind: 'assistant', itemId: 'answer', turnId: 'second', operation: 'append', text: 'Two' }), event(3, { kind: 'assistant', text: 'Three' }), event(4, { kind: 'tool', text: 'Tool output' })];
    expect(harnessTranscript(events).map(item => item.text)).toEqual(['One', 'Two', 'Three']);
    expect(harnessTrajectory(events).map(node => node.event.id)).toEqual(events.map(item => item.id));
  });
  it('honors an explicit empty replacement instead of retaining earlier text', () => {
    const events = [event(1, { kind: 'assistant', itemId: 'answer', operation: 'append', text: 'Retracted text' }), event(2, { kind: 'assistant', itemId: 'answer', operation: 'replace', text: '' })];
    expect(harnessTranscript(events)).toMatchObject([{ text: '', eventIds: ['event-1', 'event-2'] }]);
  });
  it('links real parent identities within a turn and labels unloaded parents', () => {
    const parent = event(1, { kind: 'subagent', itemId: 'child-thread', turnId: 'first' });
    const child = event(2, { kind: 'tool', parentId: 'child-thread', turnId: 'first', data: { method: 'exec', result: { stdout: 'actual bytes' } } });
    const otherTurn = event(3, { parentId: 'child-thread', turnId: 'second' });
    const roots = harnessTrajectory([child, otherTurn, parent]);
    expect(roots).toHaveLength(2);
    expect(roots[0]?.children[0]?.event).toEqual(child);
    expect(roots[1]?.unresolvedParent).toBe(true);
    expect(harnessTrajectory([child])[0]?.unresolvedParent).toBe(true);
  });
  it('keeps a self-referencing or future-parent event visible instead of cycling', () => {
    const roots = harnessTrajectory([event(1, { itemId: 'one', parentId: 'two' }), event(2, { itemId: 'two', parentId: 'one' }), event(3, { itemId: 'self', parentId: 'self' })]);
    expect(roots).toHaveLength(2);
    expect(roots[0]?.children).toHaveLength(1);
    expect(roots.every(node => node.unresolvedParent)).toBe(true);
  });
});
