import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HarnessCatalogSchema, HarnessSessionDetailSchema, HarnessSessionSchema, type HarnessEvent, type HarnessSessionDetail } from '@coform/contracts';
import { api, ApiError } from './api';

export const harnessPath = (engagementId: string) => `/api/engagements/${encodeURIComponent(engagementId)}/harness`;
export const sessionPath = (engagementId: string, sessionId: string) => `${harnessPath(engagementId)}/sessions/${encodeURIComponent(sessionId)}`;
// This code is emitted only when the API has no native bridge configuration.
// Transport failures and denied membership must keep their own error states.
export const harnessNotConfigured = (error: unknown): boolean => error instanceof ApiError && error.status === 503 && error.code === 'HARNESS_UNAVAILABLE';

export function readHarnessSessions(value: unknown, engagementId: string) {
  const result = HarnessSessionSchema.array().parse(value && typeof value === 'object' && 'sessions' in value ? value.sessions : undefined);
  if (result.some(session => session.scope.engagementId !== engagementId)) throw new Error('The session list does not belong to this engagement.');
  return result;
}
export function readHarnessDetail(value: unknown, engagementId: string, sessionId: string) {
  const result = HarnessSessionDetailSchema.parse(value);
  if (result.session.id !== sessionId || result.session.scope.engagementId !== engagementId || result.events.some(event => event.sessionId !== sessionId || !Number.isSafeInteger(event.sequence)) || result.approvals.some(approval => approval.sessionId !== sessionId)) throw new Error('The trajectory does not match this session.');
  if (new Set(result.events.map(event => event.id)).size !== result.events.length || new Set(result.events.map(event => event.sequence)).size !== result.events.length) throw new Error('The trajectory contains conflicting event identities.');
  return result;
}
/** Preserve every fetched native record; a later snapshot never rewrites history. */
export function mergeHarnessDetails(previous: HarnessSessionDetail | undefined, next: HarnessSessionDetail, direction: 'after' | 'before'): HarnessSessionDetail {
  if (!previous) return next;
  if (previous.session.id !== next.session.id || JSON.stringify(previous.session.scope) !== JSON.stringify(next.session.scope) || previous.session.ownerId !== next.session.ownerId || previous.session.connectionId !== next.session.connectionId || previous.session.projectId !== next.session.projectId || previous.session.provider !== next.session.provider) throw new Error('Cannot combine trajectories from different sessions.');
  const events = new Map(previous.events.map(event => [event.id, event]));
  for (const event of next.events) {
    const existing = events.get(event.id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(event)) throw new Error('A recorded trajectory event changed. Refresh the session before continuing.');
    events.set(event.id, event);
  }
  const ordered = [...events.values()].sort((a, b) => a.sequence - b.sequence);
  if (new Set(ordered.map(event => event.sequence)).size !== ordered.length) throw new Error('The trajectory contains conflicting event sequences.');
  const newer = next.session.revision >= previous.session.revision ? next : previous;
  // Sharing is API-owned and can change without advancing the native session.
  // Keep its own newest revision, including an explicit unlink tombstone.
  const workLink = (next.session.workLink?.revision ?? 0) >= (previous.session.workLink?.revision ?? 0) ? next.session.workLink : previous.session.workLink;
  return { ...newer, session: { ...newer.session, ...(workLink ? { workLink } : {}) }, events: ordered, hasEarlier: direction === 'before' ? next.hasEarlier : previous.hasEarlier,
    firstSequence: ordered[0]?.sequence ?? next.firstSequence, lastSequence: ordered.at(-1)?.sequence ?? next.lastSequence };
}

export function useHarnessCatalog(engagementId: string, actorId: string) {
  return useQuery({ queryKey: ['harness-catalog', engagementId, actorId], queryFn: async ({ signal }) => HarnessCatalogSchema.parse(await api<unknown>(`${harnessPath(engagementId)}/catalog`, { signal })), retry: false, staleTime: 0, refetchInterval: 10_000 });
}
export function useHarnessSessions(engagementId: string, actorId: string) {
  return useQuery({ queryKey: ['harness-sessions', engagementId, actorId], queryFn: async ({ signal }) => readHarnessSessions(await api<unknown>(`${harnessPath(engagementId)}/sessions`, { signal }), engagementId), retry: false, refetchInterval: 5000 });
}
export function useHarnessSession(engagementId: string, actorId: string, sessionId: string) {
  const client = useQueryClient();
  const queryKey = ['harness-session', engagementId, actorId, sessionId];
  return useQuery({ queryKey, retry: false, staleTime: 0,
    queryFn: async ({ signal }) => {
      const previous = client.getQueryData<HarnessSessionDetail>(queryKey);
      const suffix = previous?.lastSequence ? `?after=${previous.lastSequence}` : '';
      const next = readHarnessDetail(await api<unknown>(`${sessionPath(engagementId, sessionId)}${suffix}`, { signal }), engagementId, sessionId);
      return mergeHarnessDetails(client.getQueryData<HarnessSessionDetail>(queryKey) ?? previous, next, 'after');
    },
    refetchInterval: query => ['running', 'waiting-approval'].includes(query.state.data?.session.status ?? '') ? 1500 : 5000,
  });
}

export interface TranscriptItem { id: string; kind: HarnessEvent['kind']; title: string; text: string; eventIds: string[]; createdAt: string }
/** Collapse only explicit provider append/replace records sharing an item identity. */
export function harnessTranscript(events: readonly HarnessEvent[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  const active = new Map<string, TranscriptItem>();
  for (const event of [...events].sort((a, b) => a.sequence - b.sequence)) {
    if (!['user', 'assistant', 'reasoning', 'error', 'status'].includes(event.kind) || event.text === undefined || (event.text === '' && event.operation !== 'replace')) continue;
    const identity = event.itemId && event.operation !== 'event' ? `${event.turnId ?? ''}:${event.itemId}:${event.kind}` : undefined;
    const previous = identity ? active.get(identity) : undefined;
    if (previous) { previous.text = event.operation === 'replace' ? event.text : previous.text + event.text; previous.eventIds.push(event.id); }
    else {
      const item = { id: event.id, kind: event.kind, title: event.title, text: event.text, eventIds: [event.id], createdAt: event.createdAt };
      items.push(item); if (identity) active.set(identity, item);
    }
  }
  return items;
}

export interface TrajectoryNode { event: HarnessEvent; children: TrajectoryNode[]; unresolvedParent: boolean }
/** Only actual earlier parent identities create edges; malformed cycles stay visible as roots. */
export function harnessTrajectory(events: readonly HarnessEvent[]): TrajectoryNode[] {
  const roots: TrajectoryNode[] = [];
  const identities = new Map<string, TrajectoryNode>();
  for (const event of [...events].sort((a, b) => a.sequence - b.sequence)) {
    const parent = event.parentId ? identities.get(`${event.turnId ?? ''}:${event.parentId}`) : undefined;
    const node: TrajectoryNode = { event, children: [], unresolvedParent: Boolean(event.parentId && !parent) };
    if (parent) parent.children.push(node); else roots.push(node);
    identities.set(`${event.turnId ?? ''}:${event.id}`, node);
    if (event.itemId && !identities.has(`${event.turnId ?? ''}:${event.itemId}`)) identities.set(`${event.turnId ?? ''}:${event.itemId}`, node);
  }
  return roots;
}
