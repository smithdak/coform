import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, AtSign, Check, Inbox as InboxIcon, Mail, MessageSquare, PanelRightOpen, RefreshCw, ShieldCheck, UserRound } from 'lucide-react';
import { AttentionInboxSchema, AttentionReceiptSchema, ResolveAttentionSchema, type AttentionItem } from '@coform/contracts';
import { api, errorMessage } from './api';
import { dateTime, ErrorNotice, Loading } from './components';
import { creationRecovery, releaseCreationRecovery } from './creation-recovery';
import { workspaceCommand } from './workspace-command';
import './inbox.css';

export const inboxQueryKey = (actorId: string, clientSpaceId: string) => ['inbox', actorId, clientSpaceId] as const;
export function useAttentionInbox(clientSpaceId: string, actorId: string) {
  return useQuery({ queryKey: inboxQueryKey(actorId, clientSpaceId), retry: false, refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      const result = AttentionInboxSchema.parse(await api(`/api/client-spaces/${encodeURIComponent(clientSpaceId)}/inbox`, { signal }));
      if (result.clientSpaceId !== clientSpaceId || result.recipientId !== actorId || result.items.some((item) => item.recipientId !== actorId || item.scope.clientSpaceId !== clientSpaceId)) throw new Error('The Inbox response does not match this client and signed-in person.');
      return result;
    },
  });
}

interface InboxProps { clientSpaceId: string; actorId: string; selectedWorkId: string | null; onOpen: (item: AttentionItem) => void }
type Filter = 'all' | 'action' | 'unread' | 'read';
const reasons: Record<AttentionItem['kind'], string> = { mention: 'You were mentioned', 'thread-reply': 'Reply to your thread', assignment: 'Assigned to you', 'work-attention': 'Your work needs attention', 'harness-approval': 'Your coding session needs a response' };
const emptyViews = {
  action: { title: 'No action needed', description: 'Your other updates are available in All. Reading an item does not resolve a task or approval.' },
  unread: { title: 'You’re up to date', description: 'No unread items. Check Needs action for anything still waiting on you.' },
  read: { title: 'No read items yet', description: 'Items appear here after you mark them read. Their action status stays separate.' },
};
type ReadConfirmation = { itemId: string; sourceRevision: AttentionItem['source']['revision']; readState: AttentionItem['readState']; index: number; control: HTMLButtonElement | null; restoreFocus: boolean };

export function Inbox(props: InboxProps) { return <InboxContent key={`${props.actorId}:${props.clientSpaceId}`} {...props} />; }
function InboxContent({ clientSpaceId, actorId, selectedWorkId, onOpen }: InboxProps) {
  const query = useAttentionInbox(clientSpaceId, actorId);
  const [filter, setFilter] = useState<Filter>('all');
  const [checked, setChecked] = useState(false);
  const [confirmation, setConfirmation] = useState<ReadConfirmation | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const filtersRef = useRef<HTMLDivElement>(null);
  const refetch = query.refetch;
  useEffect(() => {
    let current = true;
    void refetch({ cancelRefetch: false, throwOnError: true }).then(() => { if (current) setChecked(true); }).catch(() => {});
    return () => { current = false; };
  }, [refetch]);
  async function refresh() { await refetch({ cancelRefetch: false, throwOnError: true }); setChecked(true); }
  const items = checked && !query.isError ? query.data?.items : undefined;
  const counts = items ? { all: items.length, action: items.filter((item) => item.actionState === 'needs-action').length, unread: items.filter((item) => item.readState === 'unread').length, read: items.filter((item) => item.readState === 'read').length } : undefined;
  const visible = items?.filter((item) => filter === 'all' || (filter === 'action' ? item.actionState === 'needs-action' : item.readState === filter));
  const confirmedItem = confirmation ? items?.find((item) => item.id === confirmation.itemId && item.source.revision === confirmation.sourceRevision) : undefined;
  useEffect(() => {
    if (!confirmation?.restoreFocus || (document.activeElement !== confirmation.control && document.activeElement !== document.body)) return;
    const controls = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('.inbox-read-button') ?? []);
    const sameItem = controls.find((control) => control.dataset.itemId === confirmation.itemId);
    (sameItem ?? controls[Math.min(confirmation.index, controls.length - 1)] ?? filtersRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]'))?.focus();
  }, [confirmation]);
  const emptyView = filter === 'all' ? null : emptyViews[filter];
  const incompleteEmptyTitle = !query.data?.nativeAttentionAvailable ? filter === 'action' ? 'No team actions in this view' : filter === 'unread' ? 'No unread team updates' : filter === 'read' ? 'No read team updates' : null : null;
  return <section className="attention-inbox" aria-label="Your Inbox">
    <header className="inbox-toolbar">{items ? <div ref={filtersRef} className="inbox-filters" aria-label="Filter Inbox">{([['all', 'All'], ['action', 'Needs action'], ['unread', 'Unread'], ['read', 'Read']] as const).map(([value, label]) => <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}<span>{counts?.[value]}</span></button>)}</div> : null}<button type="button" className="icon-button inbox-refresh" aria-label="Refresh Inbox" disabled={query.isFetching} onClick={() => { void refresh().catch(() => {}); }}><RefreshCw size={17} className={query.isFetching ? 'spin' : ''} /></button></header>
    {query.isError ? <ErrorNotice message={`Your Inbox could not be checked. ${errorMessage(query.error)}`} retry={() => { void refresh().catch(() => {}); }} /> : !items ? <Loading text="Checking your Inbox…" /> : <>
      {!query.data?.nativeAttentionAvailable ? <p className="info-notice" role="status">{query.data?.nativeAttentionNotice ?? 'Coding-session requests could not be checked. Your available team updates are shown below.'}</p> : null}

      <p className="sr-only" role="status">{confirmedItem && confirmation ? `${confirmedItem.title} marked ${confirmation.readState}.` : ''}</p>
      {visible?.length ? <ul ref={listRef} className="inbox-list">{visible.map((item, index) => <InboxRow key={`${item.id}:${item.source.revision}`} item={item} selected={item.destination.kind === 'work' && item.destination.workItemId === selectedWorkId} index={index} actorId={actorId} refresh={refresh} onOpen={onOpen} onReadConfirmed={setConfirmation} />)}</ul>
        : <div className="inbox-empty"><InboxIcon size={25} aria-hidden="true" /><h3>{incompleteEmptyTitle ?? emptyView?.title ?? (query.data?.nativeAttentionAvailable ? 'Your Inbox is clear' : 'No team updates need your attention')}</h3><p>{incompleteEmptyTitle ? 'Available team updates are shown here. Coding-session requests are not included until they can be checked.' : emptyView?.description ?? 'Mentions, thread replies, tasks, and coding-session requests appear here when they need your attention.'}</p>{filter !== 'all' ? <button type="button" className="text-button" onClick={() => setFilter('all')}>Show all items</button> : null}</div>}
      <p className="inbox-read-note">Read status is yours alone. Marking an item read does not finish the work or respond to a message.</p>
    </>}
  </section>;
}

function InboxRow({ item, selected, index, actorId, refresh, onOpen, onReadConfirmed }: { item: AttentionItem; selected: boolean; index: number; actorId: string; refresh: () => Promise<void>; onOpen: (item: AttentionItem) => void; onReadConfirmed: (confirmation: ReadConfirmation) => void }) {
  const recoveryKey = { actorId, engagementId: item.scope.engagementId, form: `inbox:${item.id}:${item.source.revision}` };
  const [command] = useState(() => creationRecovery(recoveryKey, () => workspaceCommand<null, { item: AttentionItem }>(null)));
  const state = useSyncExternalStore(command.subscribe, command.read, command.read);
  const mounted = useRef(true);
  const readButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function mark() {
    const control = readButton.current;
    const restoreFocus = document.activeElement === control;
    const readState = item.readState === 'unread' ? 'read' : 'unread';
    const completed = await command.run({ path: `/api/engagements/${item.scope.engagementId}/inbox/${item.id}`, method: 'POST',
      body: ResolveAttentionSchema.parse({ sourceRevision: item.source.revision, expectedRevision: item.revision, readState }),
      parse: (value) => {
        const result = AttentionReceiptSchema.parse(value);
        if (result.item.id !== item.id || result.item.recipientId !== actorId || result.item.source.revision !== item.source.revision) throw new Error('The read receipt does not match this Inbox item.');
        return result;
      }, refresh: async () => { if (mounted.current) await refresh(); },
    });
    if (completed) {
      const savedItem = command.read().intent?.saved?.item;
      if (savedItem) onReadConfirmed({ itemId: savedItem.id, sourceRevision: savedItem.source.revision, readState: savedItem.readState, index, control, restoreFocus });
      command.clear(null); releaseCreationRecovery(recoveryKey, command);
    }
  }
  const Icon = item.kind === 'mention' ? AtSign : item.kind === 'thread-reply' ? MessageSquare : item.kind === 'harness-approval' ? ShieldCheck : UserRound;
  const reason = reasons[item.kind];
  const summary = item.summary === reason || item.summary === item.title ? '' : item.summary.startsWith(`${reason} · `) ? item.summary.slice(reason.length + 3) : item.summary;
  return <li className="inbox-item" data-selected={selected} data-unread={item.readState === 'unread'}>
    <span className="inbox-item-icon" aria-hidden="true"><Icon size={17} /></span><div className="inbox-item-content">
      <div className="inbox-item-meta"><span>{reasons[item.kind]}</span><span className="inbox-read-state">{item.readState === 'unread' ? <span className="inbox-unread-dot" aria-hidden="true" /> : null}{item.readState === 'unread' ? 'Unread' : 'Read'}</span><time dateTime={item.createdAt}>{dateTime(item.createdAt)}</time></div>
      <h3>{item.title}</h3>{summary ? <p className="inbox-item-summary">{summary}</p> : null}
      <div className="inbox-item-actions"><button type="button" className="text-button inbox-open-button" aria-expanded={item.destination.kind === 'work' ? selected : undefined} aria-controls={selected ? 'workspace-context-panel' : undefined} onClick={() => onOpen(item)}>{item.destination.kind === 'work' ? 'Open task' : item.destination.kind === 'harness' ? 'Open approval' : 'Open thread'}{item.destination.kind === 'work' ? <PanelRightOpen size={14} aria-hidden="true" /> : <ArrowUpRight size={14} aria-hidden="true" />}</button><button ref={readButton} data-item-id={item.id} type="button" className="text-button inbox-read-button" disabled={state.pending} onClick={() => { void mark(); }}>{state.pending ? 'Saving…' : state.intent?.saved ? 'Refresh read status' : state.intent?.uncertain ? 'Retry read status' : item.readState === 'unread' ? <><Check size={14} />Mark read</> : <><Mail size={14} />Mark unread</>}</button><span className="inbox-action-status">{item.actionState === 'needs-action' ? 'Action needed from you' : 'For your awareness'}</span></div>
      {state.error ? <ErrorNotice message={state.error} /> : null}
    </div>
  </li>;
}
