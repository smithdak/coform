import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Archive, ArrowLeft, ArrowUpRight, Hash, Plus, RefreshCw, RotateCcw } from 'lucide-react';
import { ChannelManagementSchema, ChannelReceiptSchema, CreateChannelSchema, UpdateChannelSchema, type Channel } from '@coform/contracts';
import { api, errorMessage } from './api';
import { ErrorNotice, Loading, Modal } from './components';
import { creationRecovery, releaseCreationRecovery } from './creation-recovery';
import { workspaceCommand } from './workspace-command';
import './channel-manager.css';

interface Props { engagementId: string; actorId: string; onClose: () => void; onChanged: () => Promise<void>; onOpenChannel?: (channel: Channel) => void }
type Draft = { mode: 'create' | 'edit' | 'archive' | 'restore'; channel: Channel | null; name: string; description: string; visibility: 'internal' | 'client'; memberIds: string[] } | null;

export function ChannelManager(props: Props) { return <ChannelManagerContent key={`${props.actorId}:${props.engagementId}`} {...props} />; }
function ChannelManagerContent({ engagementId, actorId, onClose, onChanged, onOpenChannel }: Props) {
  const query = useQuery({ queryKey: ['channel-management', engagementId], retry: false, refetchOnMount: 'always', queryFn: async ({ signal }) => {
    const result = ChannelManagementSchema.parse(await api(`/api/engagements/${engagementId}/channels`, { signal }));
    if (result.channels.some((channel) => channel.scope.engagementId !== engagementId || channel.revision === undefined)) throw new Error('The channel list does not match the current engagement.');
    return result;
  } });
  const [checked, setChecked] = useState(false);
  const [archived, setArchived] = useState(false);
  const [notice, setNotice] = useState('');
  const recoveryKey = { actorId, engagementId, form: 'channel-management' };
  const [command] = useState(() => creationRecovery(recoveryKey, () => workspaceCommand<Draft, { channel: Channel }>(null)));
  const state = useSyncExternalStore(command.subscribe, command.read, command.read);
  const mounted = useRef(true);
  const formRef = useRef<HTMLFormElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const previousMode = useRef<string | null>(null);
  const refetch = query.refetch;
  useEffect(() => {
    let current = true; mounted.current = true;
    void refetch({ cancelRefetch: false, throwOnError: true }).then(() => { if (current) setChecked(true); }).catch(() => {});
    return () => { current = false; mounted.current = false; };
  }, [refetch]);
  const draft = state.draft;
  const data = checked && !query.isError ? query.data : undefined;
  useEffect(() => {
    if (!data) return;
    if (draft && data.canManage) formRef.current?.querySelector<HTMLElement>('input:not(:disabled), h3[tabindex]')?.focus();
    else if (previousMode.current) newButton.current?.focus();
    previousMode.current = draft?.mode ?? null;
  }, [draft?.mode, draft?.channel?.id, data?.canManage, checked]);
  const visible = data?.channels.filter((channel) => Boolean(channel.archivedAt) === archived) ?? [];
  async function refresh() { await refetch({ cancelRefetch: false, throwOnError: true }); if (mounted.current) setChecked(true); }
  function edit(value: Draft) { creationRecovery(recoveryKey, () => command); command.edit(value); setNotice(''); }
  function open(mode: NonNullable<Draft>['mode'], channel: Channel | null = null) {
    edit({ mode, channel, name: channel?.name ?? '', description: channel?.description ?? '', visibility: channel?.visibility ?? 'internal', memberIds: channel?.memberIds ?? [actorId] });
  }
  function back() {
    if (state.pending || state.intent) return;
    command.clear(null); releaseCreationRecovery(recoveryKey, command); newButton.current?.focus();
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !data?.canManage || state.pending) return;
    const path = draft.mode === 'create' ? `/api/engagements/${engagementId}/channels` : `/api/channels/${draft.channel?.id}`;
    const parsed = draft.mode === 'create' ? CreateChannelSchema.safeParse({ name: draft.name, description: draft.description, visibility: draft.visibility, memberIds: draft.memberIds })
      : UpdateChannelSchema.safeParse({ expectedRevision: draft.channel?.revision, ...(draft.mode === 'edit' ? { name: draft.name, description: draft.description } : { archived: draft.mode === 'archive' }) });
    if (!parsed.success) return;
    const completed = await command.run({ path, method: draft.mode === 'create' ? 'POST' : 'PATCH', body: parsed.data,
      parse: (value) => {
        const result = ChannelReceiptSchema.parse(value);
        if (result.channel.scope.engagementId !== engagementId || (draft.channel && result.channel.id !== draft.channel.id)) throw new Error('The channel receipt does not match this change.');
        return result;
      }, refresh: async () => { if (mounted.current) { await refresh(); if (mounted.current) await onChanged(); } },
    });
    if (completed && mounted.current) {
      const message = draft.mode === 'create' ? 'Channel created.' : draft.mode === 'archive' ? 'Channel archived. Its history is still available.' : draft.mode === 'restore' ? 'Channel restored.' : 'Channel updated.';
      command.clear(null); releaseCreationRecovery(recoveryKey, command); setNotice(message); setArchived(draft.mode === 'archive');
    }
  }
  const locked = state.pending || Boolean(state.intent);
  const options = draft?.visibility === 'client' ? data?.clientMembers : data?.members;
  const label = draft?.mode === 'create' ? 'Create channel' : draft?.mode === 'edit' ? 'Save channel' : draft?.mode === 'archive' ? 'Archive channel' : 'Restore channel';
  return <Modal title="Channels" description="Conversations and the people who can take part." className="channel-manager" onClose={onClose}>
    {query.isError ? <ErrorNotice message={`Channels could not be checked. ${errorMessage(query.error)}`} retry={() => { void refresh().catch(() => {}); }} /> : !data ? <Loading text="Checking channel access…" /> : draft && data.canManage ? <form className="channel-manager-form" ref={formRef} onSubmit={(event) => { void save(event); }}>
      <div><button type="button" className="text-button" disabled={locked} onClick={back}><ArrowLeft size={14} />All channels</button></div>
      {draft.mode === 'archive' || draft.mode === 'restore' ? <div className="channel-manager-confirmation"><h3 tabIndex={-1}>{draft.mode === 'archive' ? 'Archive' : 'Restore'} #{draft.name}?</h3><p>{draft.mode === 'archive' ? 'Channel history stays available. New messages and replies will be read-only until the channel is restored.' : 'People with channel access will be able to write here again.'}</p></div> : <>
        <h3 tabIndex={-1}>{draft.mode === 'create' ? 'Create a channel' : `Edit #${draft.channel?.name}`}</h3>
        <fieldset className="channel-manager-fields" disabled={locked}>
          <label>Channel name<input type="text" required maxLength={100} value={draft.name} onChange={(event) => edit({ ...draft, name: event.target.value })} autoComplete="off" /></label>
          <label>Description<textarea maxLength={2000} value={draft.description} onChange={(event) => edit({ ...draft, description: event.target.value })} placeholder="What belongs in this conversation?" /></label>
          {draft.mode === 'create' ? <><label>Visibility<select value={draft.visibility} onChange={(event) => {
            const visibility = event.target.value as 'internal' | 'client';
            const eligible = new Set((visibility === 'client' ? data.clientMembers : data.members).map((member) => member.id));
            edit({ ...draft, visibility, memberIds: [...new Set([actorId, ...draft.memberIds.filter((id) => eligible.has(id))])] });
          }}><option value="internal">Internal team</option><option value="client">Client-accessible</option></select></label>
          <p className="channel-management-help">Choose who can access the channel. You are included as its creator.{draft.visibility === 'client' ? ' Client access is limited to the people selected below.' : ' Client guests are excluded from internal channels.'}</p>
          <fieldset className="channel-member-options"><legend>Channel members</legend>{options?.map((member) => <label key={member.id}><input type="checkbox" checked={member.id === actorId || draft.memberIds.includes(member.id)} disabled={member.id === actorId || locked} onChange={(event) => edit({ ...draft, memberIds: event.target.checked ? [...new Set([...draft.memberIds, member.id])] : draft.memberIds.filter((id) => id !== member.id) })} /><span><strong>{member.name}{member.id === actorId ? ' (you)' : ''}</strong><small>{member.kind === 'agent' ? 'Agent' : member.role}</small></span></label>)}</fieldset></> : <p className="channel-management-help">{draft.visibility === 'internal' ? 'Internal team' : 'Client-accessible'} · {draft.memberIds.length} channel members. This change updates the name and description.</p>}
        </fieldset>
      </>}
      {state.intent ? <div className="channel-manager-recovery" role="status"><strong>{state.pending ? 'Saving this exact change…' : state.intent.saved ? 'The channel change is saved.' : 'This change is not yet confirmed.'}</strong><p>{state.intent.saved ? 'Refresh the channel list to continue. The saved command will not be sent again.' : 'You can close this panel and return to the same request. Its details stay fixed while the result is being checked.'}</p></div> : null}
      {state.error ? <ErrorNotice message={state.error} /> : null}
      <div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>Close</button><button type="submit" className="button primary" disabled={state.pending || (!state.intent && (draft.mode === 'create' || draft.mode === 'edit') && !draft.name.trim())}>{state.pending ? 'Saving…' : state.intent?.saved ? 'Refresh channels' : state.intent?.uncertain ? 'Retry same change' : label}</button></div>
    </form> : <>
      <div className="channel-manager-toolbar"><p>{data.canManage ? 'Create a focused conversation, or manage existing channels.' : 'An engagement admin can create, rename, archive, or restore channels.'}</p>{data.canManage ? <button ref={newButton} type="button" className="button secondary small" onClick={() => open('create')}><Plus size={14} />Create channel</button> : null}</div>
      {notice ? <p role="status" className="channel-management-help">{notice}</p> : null}
      <div className="channel-manager-toolbar"><div className="channel-manager-tabs" aria-label="Filter channels"><button type="button" aria-pressed={!archived} onClick={() => setArchived(false)}>Active ({data.channels.filter((channel) => !channel.archivedAt).length})</button><button type="button" aria-pressed={archived} onClick={() => setArchived(true)}>Archived ({data.channels.filter((channel) => channel.archivedAt).length})</button></div><button type="button" className="icon-button" aria-label="Refresh channels" disabled={query.isFetching} onClick={() => { void refresh().catch(() => {}); }}><RefreshCw size={16} /></button></div>
      {visible.length ? <ul className="channel-manager-list">{visible.map((channel) => <li className="channel-manager-row" key={channel.id}><Hash size={18} aria-hidden="true" /><div><h3>{channel.name}</h3>{channel.description ? <p>{channel.description}</p> : null}<div className="channel-manager-meta"><span>{channel.visibility === 'internal' ? 'Internal team' : 'Client-accessible'}</span><span>{channel.memberIds.length} members</span>{channel.archivedAt ? <span>Archived · read-only</span> : null}</div><div className="channel-manager-actions">{onOpenChannel ? <button type="button" className="text-button" onClick={() => onOpenChannel(channel)}>{archived ? 'Read channel history' : 'Open channel'}<ArrowUpRight size={13} /></button> : null}{data.canManage ? <><button type="button" className="text-button" onClick={() => open('edit', channel)}>Edit channel</button><button type="button" className="text-button" onClick={() => open(channel.archivedAt ? 'restore' : 'archive', channel)}>{channel.archivedAt ? <><RotateCcw size={13} />Restore</> : <><Archive size={13} />Archive</>}</button></> : null}</div></div></li>)}</ul> : <p className="channel-management-help">{archived ? 'No archived channels. Archived conversations remain available here.' : 'No active channels are available to you.'}</p>}
    </>}
  </Modal>;
}
