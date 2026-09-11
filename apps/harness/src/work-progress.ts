import { HarnessWorkProgressSchema, type HarnessEvent, type HarnessSession, type HarnessWorkProgress } from '@coform/contracts';
import type { ExecutionReceipt } from './types.js';

/** Reconstruct only the last completed top-level assistant response, never a trace. */
export function finalWorkResponse(events: HarnessEvent[], turnId: string): HarnessWorkProgress['result'] | 'too-large' | undefined {
  const items = new Map<string, { text: string; completed: boolean; firstSequence: number; sequence: number; ids: string[]; responseId: string; phase: HarnessEvent['responsePhase'] }>();
  for (const event of [...events].sort((a, b) => a.sequence - b.sequence)) {
    if (event.turnId !== turnId || event.kind !== 'assistant' || event.parentId || event.responseScope === 'subagent') continue;
    const key = event.itemId ?? event.id;
    const prior = items.get(key);
    const append = event.operation === 'append';
    const retainsText = event.text === undefined && event.operation !== 'replace';
    items.set(key, {
      text: retainsText ? prior?.text ?? '' : append ? (prior?.text ?? '') + (event.text ?? '') : event.text ?? '',
      completed: event.status === 'completed', firstSequence: prior?.firstSequence ?? event.sequence, sequence: event.sequence,
      ids: append || retainsText ? [...(prior?.ids ?? []), event.id] : [event.id],
      responseId: event.responseId ?? prior?.responseId ?? key, phase: event.responsePhase ?? prior?.phase,
    });
  }
  const last = [...items.values()].sort((a, b) => b.sequence - a.sequence)[0];
  if (!last) return undefined;
  // Claude delivers a single assistant message as multiple text blocks. Its
  // normalized response identity groups them without copying raw provider data.
  const parts = [...items.values()].filter(item => item.responseId === last.responseId).sort((a, b) => a.firstSequence - b.firstSequence);
  if (parts.some(part => !part.completed || part.phase === 'commentary')) return undefined;
  const body = parts.map(part => part.text).filter(text => text.trim()).join('\n\n');
  if (!body.trim()) return undefined;
  const sourceEventIds = [...new Set(parts.flatMap(part => part.ids))];
  if (body.length > 500_000 || sourceEventIds.length > 100) return 'too-large';
  return { body, sourceEventIds };
}

export function workProgressReport(session: HarnessSession, receipt: ExecutionReceipt, phase: HarnessWorkProgress['phase'], events: HarnessEvent[], shareResults: boolean): HarnessWorkProgress {
  if (['completed', 'failed', 'interrupted'].includes(phase) && receipt.status !== 'stopped') throw new Error('A shared terminal update requires a confirmed native stop.');
  const response = phase === 'completed' && shareResults ? finalWorkResponse(events, receipt.turnId) : undefined;
  return HarnessWorkProgressSchema.parse({
    sessionId: session.id, turnId: receipt.turnId, attemptId: receipt.attemptId, deadlineAt: receipt.deadlineAt,
    sequence: session.lastSequence, phase,
    ...(phase === 'completed' && shareResults ? response && response !== 'too-large' ? { result: response } : { resultUnavailable: response === 'too-large' ? 'too-large' : 'no-final-response' } : {}),
  });
}
