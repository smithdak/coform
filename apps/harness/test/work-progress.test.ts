import { describe, expect, it } from 'vitest';
import type { HarnessEvent, HarnessSession } from '@coform/contracts';
import { finalWorkResponse, workProgressReport } from '../src/work-progress.js';
import { createClaudeTrace } from '../src/claude.js';
import { codexEvent } from '../src/codex.js';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const now = '2026-09-10T12:00:00.000Z';
const session: HarnessSession = { id: 'session', scope, ownerId: 'owner', title: 'Private session title', provider: 'codex', connectionId: 'codex', projectId: 'project', status: 'idle', revision: 2, createdAt: now, updatedAt: now, lastSequence: 9 };
const receipt = { turnId: 'turn', attemptId: 'attempt', deadlineAt: now, status: 'stopped' as const, stoppedAt: now };
function event(sequence: number, patch: Partial<HarnessEvent>): HarnessEvent {
  return { id: `event-${sequence}`, sessionId: 'session', turnId: 'turn', sequence, createdAt: now, kind: 'assistant', title: 'Agent', operation: 'replace', status: 'completed', ...patch };
}

describe('explicitly shared final responses', () => {
  it('uses the final replacement instead of duplicating streaming deltas or earlier replies', () => {
    const events = [event(1, { itemId: 'earlier', text: 'Working on it.' }), event(2, { itemId: 'final', text: 'Hello', operation: 'append', status: 'running' }), event(3, { itemId: 'final', text: ' world', operation: 'append', status: 'running' }), event(4, { itemId: 'final', text: 'Hello world.' })];
    expect(finalWorkResponse(events, 'turn')).toEqual({ body: 'Hello world.', sourceEventIds: ['event-4'] });
  });
  it('never copies prompts, tools, reasoning, raw provider data or child-agent messages', () => {
    const events = [event(1, { kind: 'user', text: 'private prompt' }), event(2, { kind: 'tool', text: 'private command' }), event(3, { kind: 'reasoning', text: 'private thought' }), event(4, { text: 'Public result', data: { secret: 'private provider record' } }), event(5, { parentId: 'child', text: 'private child' })];
    const report = workProgressReport(session, receipt, 'completed', events, true);
    expect(report.result).toEqual({ body: 'Public result', sourceEventIds: ['event-4'] });
    expect(JSON.stringify(report)).not.toContain('private');
    expect(report).not.toHaveProperty('title');
  });
  it('preserves every text block of the final Claude message using actual normalization', () => {
    const trace = createClaudeTrace('turn');
    const frames = [
      { type: 'assistant', message: { id: 'earlier', content: [{ type: 'text', text: 'Earlier narration.' }] } },
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'final' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First part.' } } },
      { type: 'assistant', message: { id: 'final', content: [{ type: 'text', text: 'First part.' }] } },
      { type: 'assistant', message: { id: 'final', content: [{ type: 'thinking', thinking: 'Private thought.' }, { type: 'text', text: 'Second part.' }] } },
      { type: 'assistant', parent_tool_use_id: 'child', message: { id: 'child', content: [{ type: 'text', text: 'Private child reply.' }] } },
    ];
    const events = frames.flatMap(frame => trace(frame)).map((native, index) => event(index + 1, native));
    const parts = events.filter(item => item.kind === 'assistant' && item.operation === 'replace' && item.responseId === 'final');
    expect(parts.map(item => item.itemId)).toEqual(['final/0', 'final/2']);
    expect(finalWorkResponse(events, 'turn')).toEqual({ body: 'First part.\n\nSecond part.', sourceEventIds: parts.map(part => part.id) });
  });
  it('does not publish explicit Codex commentary as a final response', () => {
    const events = [event(1, codexEvent('item/completed', { threadId: 'thread', item: { id: 'note', type: 'agentMessage', phase: 'commentary', text: 'Interim progress narration.' } }, 'turn'))];
    expect(events[0]?.responsePhase).toBe('commentary');
    expect(finalWorkResponse(events, 'turn')).toBeUndefined();
    events.push(event(2, codexEvent('item/completed', { threadId: 'thread', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Actual final response.' } }, 'turn')));
    expect(finalWorkResponse(events, 'turn')).toEqual({ body: 'Actual final response.', sourceEventIds: ['event-2'] });
  });
  it('does not publish an unmapped Codex child thread even when its parent has not loaded', () => {
    const root = event(1, codexEvent('item/completed', { threadId: 'root', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Root final response.' } }, 'turn', 'root'));
    const child = event(2, codexEvent('item/completed', { threadId: 'unmapped-child', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Private child response.' } }, 'turn', 'root'));
    expect(child.parentId).toBeUndefined(); expect(child.responseScope).toBe('subagent');
    expect(finalWorkResponse([root, child], 'turn')).toEqual({ body: 'Root final response.', sourceEventIds: ['event-1'] });
  });
  it('retains compatibility when Codex does not report a message phase', () => {
    const events = [event(1, codexEvent('item/completed', { threadId: 'thread', item: { id: 'answer', type: 'agentMessage', text: 'Legacy final response.' } }, 'turn'))];
    expect(finalWorkResponse(events, 'turn')).toEqual({ body: 'Legacy final response.', sourceEventIds: ['event-1'] });
  });
  it('does not publish a partially completed Claude response', () => {
    const events = [event(1, { itemId: 'message/0', responseId: 'message', text: 'Finished first block.' }), event(2, { itemId: 'message/1', responseId: 'message', text: 'Incomplete next block.', operation: 'append', status: 'running' })];
    expect(finalWorkResponse(events, 'turn')).toBeUndefined();
  });
  it('leaves responses private unless sharing was explicitly enabled', () => {
    const report = workProgressReport(session, receipt, 'completed', [event(1, { text: 'Private response' })], false);
    expect(report).not.toHaveProperty('result'); expect(report).not.toHaveProperty('resultUnavailable');
  });
  it('does not substitute an earlier reply when the last assistant item is incomplete', () => {
    expect(finalWorkResponse([event(1, { itemId: 'early', text: 'Earlier' }), event(2, { itemId: 'final', text: 'Partial', status: 'running' })], 'turn')).toBeUndefined();
  });
  it('requires a confirmed stopped receipt and never publishes failure text as a result', () => {
    expect(() => workProgressReport(session, { ...receipt, status: 'uncertain' }, 'completed', [], true)).toThrow('confirmed native stop');
    expect(workProgressReport(session, receipt, 'failed', [event(1, { text: 'Unfinished' })], true)).not.toHaveProperty('result');
  });
  it('reports an oversized response honestly instead of silently truncating it', () => {
    const report = workProgressReport(session, receipt, 'completed', [event(1, { text: 'a'.repeat(500_001) })], true);
    expect(report.resultUnavailable).toBe('too-large'); expect(report).not.toHaveProperty('result');
  });
});
