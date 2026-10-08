import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Archive, ArrowLeft, ArrowUpRight, Hash, Plus, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { ChannelManagementSchema, ChannelReceiptSchema, CreateChannelSchema, UpdateChannelMembersSchema, UpdateChannelSchema, type Channel } from '@coform/contracts';
import { api, errorMessage } from './api';
import { ErrorNotice, Loading, Modal } from './components';
import { creationRecovery, releaseCreationRecovery } from './creation-recovery';
import { workspaceCommand } from './workspace-command';
import './channel-manager.css';

interface Props { engagementId: string; actorId: string; onClose: () => void; onChanged: () => Promise<void>; onOpenChannel?: (channel: Channel) => void }
type Draft = { mode: 'create' | 'edit' | 'access' | 'archive' | 'restore'; channel: Channel | null; name: string; description: string; visibility: 'internal' | 'client'; memberIds: string[] } | null;

export function ChannelManager(props: Props) { return <ChannelManagerContent key={`${props.actorId}:${props.engagementId}`} {...props} />; }
function ChannelManagerContent({ engagementId, actorId, onClose, onChanged, onOpenChannel }: Props) {
  const query = useQuery({ queryKey: ['channel-management', engagementId, actorId], retry: false, refetchOnMount: 'always', queryFn: async ({ signal }) => {
    const result = ChannelManagementSchema.parse(await api(`/api/engagements/${engagementId}/channels`, { signal }));
    if (result.channels.some((channel) => channel.scope.engagementId !== engagementId || channel.revision === undefined)) throw new Error('The channel list does not match the current engagement.');
    return result;
  } });
  const [checked, setChecked] = useState(false);
  const [archived, setArchived] = useState(false);
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [memberSearch, setMemberSearch] = useState('');
  const [validation, setValidation] = useState('');
  const [reviewingAccess, setReviewingAccess] = useState(false);
  const recoveryKey = { actorId, engagementId, form: 'channel-management' };
  const [command] = useState(() => creationRecovery(recoveryKey, () => workspaceCommand<Draft, { channel: Channel }>(null)));
  const state = useSyncExternalStore(command.subscribe, command.read, command.read);
  const mounted = useRef(true);
  const formRef = useRef<HTMLFormElement>(null);
  const unavailableRef = useRef<HTMLHeadingElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const previousDraft = useRef<Draft>(null);
  const refetch = query.refetch;
  useEffect(() => {
    let current = true; mounted.current = true;
    void refetch({ cancelRefetch: false, throwOnError: true }).then(() => { if (current) setChecked(true); }).catch(() => {});
    return () => { current = false; mounted.current = false; };
  }, [refetch]);
  const draft = state.draft;
  const data = checked && !query.isError ? query.data : undefined;
  const draftAvailable = !draft?.channel || Boolean(data?.channels.some(channel => channel.id === draft.channel?.id));
  useEffect(() => {
    if (!data) return;
    if (draft && data.canManage && !draftAvailable) unavailableRef.current?.focus();
    else if (draft && data.canManage) formRef.current?.querySelector<HTMLElement>('input:not(:disabled), h3[tabindex]')?.focus();
    else if (previousDraft.current) {
      const previous = previousDraft.current;
      const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-channel-id]') ?? []).find((element) => element.dataset.channelId === previous.channel?.id);
      (row?.querySelector<HTMLButtonElement>(`[data-channel-action="${previous.mode}"]`) ?? row?.querySelector<HTMLButtonElement>('button') ?? newButton.current ?? searchRef.current)?.focus();
    }
    previousDraft.current = draft;
  }, [draft?.mode, draft?.channel?.id, data?.canManage, checked, draftAvailable]);
  const matchingState = data?.channels.filter((channel) => Boolean(channel.archivedAt) === archived) ?? [];
  const searchTerm = search.trim().toLocaleLowerCase();
  const visible = matchingState.filter((channel) => !searchTerm || `${channel.name} ${channel.description}`.toLocaleLowerCase().includes(searchTerm));
  async function refresh() { await refetch({ cancelRefetch: false, throwOnError: true }); if (mounted.current) setChecked(true); }
  function edit(value: Draft) { creationRecovery(recoveryKey, () => command); command.edit(value); setNotice(''); setValidation(''); }
  function open(mode: NonNullable<Draft>['mode'], channel: Channel | null = null) {
    setMemberSearch('');
    const eligible = new Set((channel?.visibility === 'client' ? data?.clientMembers : data?.members)?.map(member => member.id));
    edit({ mode, channel, name: channel?.name ?? '', description: channel?.description ?? '', visibility: channel?.visibility ?? 'internal', memberIds: channel?.memberIds.filter(id => mode !== 'access' || eligible.has(id)) ?? [actorId] });
  }
  function back() {
    if (state.pending || state.intent || reviewingAccess) return;
    command.clear(null); releaseCreationRecovery(recoveryKey, command); setValidation('');
  }
  async function reviewCurrentAccess() {
    if (state.pending || state.intent || reviewingAccess || !draft?.channel || draft.mode !== 'access') return;
    const selectedId = draft.channel.id;
    setReviewingAccess(true); setValidation('');
    try {
      // A background refresh must not disable this action during its pointer
      // sequence. Once requested, start a fresh read after the known conflict.
      const result = await refetch({ cancelRefetch: true, throwOnError: true });
      if (!mounted.current || command.read().draft?.channel?.id !== selectedId) return;
      const current = result.data?.channels.find(channel => channel.id === selectedId);
      if (!current || !result.data?.canManage) return;
      const eligible = new Set((current.visibility === 'client' ? result.data.clientMembers : result.data.members).map(member => member.id));
      edit({ mode: 'access', channel: current, name: current.name, description: current.description, visibility: current.visibility, memberIds: current.memberIds.filter(id => eligible.has(id)) });
      setNotice('Current access loaded. Review the selected members before saving.');
      formRef.current?.querySelector<HTMLElement>('h3[tabindex]')?.focus();
    } catch (cause) { if (mounted.current) setValidation(`Current access could not be loaded. ${errorMessage(cause)}`); }
    finally { if (mounted.current) setReviewingAccess(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !draftAvailable || !data?.canManage || state.pending || reviewingAccess) return;
    const path = draft.mode === 'create' ? `/api/engagements/${engagementId}/channels` : `/api/channels/${draft.channel?.id}${draft.mode === 'access' ? '/members' : ''}`;
    const parsed = draft.mode === 'create' ? CreateChannelSchema.safeParse({ name: draft.name, description: draft.description, visibility: draft.visibility, memberIds: draft.memberIds })
      : draft.mode === 'access' ? UpdateChannelMembersSchema.safeParse({ expectedRevision: draft.channel?.revision, memberIds: draft.memberIds })
      : UpdateChannelSchema.safeParse({ expectedRevision: draft.channel?.revision, ...(draft.mode === 'edit' ? { name: draft.name, description: draft.description } : { archived: draft.mode === 'archive' }) });
    if (!parsed.success) {
      setValidation(draft.memberIds.length > 200 ? 'Choose up to 200 channel members. Remove a member and try again.' : 'Enter a channel name of 1–100 characters and a description of up to 2,000 characters.');
      return;
    }
    const completed = await command.run({ path, method: draft.mode === 'create' ? 'POST' : 'PATCH', body: parsed.data,
      parse: (value) => {
        const result = ChannelReceiptSchema.parse(value);
        if (result.channel.scope.engagementId !== engagementId || (draft.channel && result.channel.id !== draft.channel.id)) throw new Error('The channel receipt does not match this change.');
        return result;
      }, refresh: async () => { if (mounted.current) { await refresh(); if (mounted.current) await onChanged(); } },
    });
    if (completed && mounted.current) {
      const message = draft.mode === 'create' ? 'Channel created.' : draft.mode === 'archive' ? 'Channel archived. Its history is still available.' : draft.mode === 'restore' ? 'Channel restored.' : draft.mode === 'access' ? 'Channel access updated.' : 'Channel updated.';
      command.clear(null); releaseCreationRecovery(recoveryKey, command); setNotice(message);
      if (draft.mode !== 'edit' && draft.mode !== 'access') { setArchived(draft.mode === 'archive'); setSearch(''); }
    }
  }
  const locked = state.pending || Boolean(state.intent) || reviewingAccess;
  const options = draft?.visibility === 'client' ? data?.clientMembers : data?.members;
  const memberSearchTerm = memberSearch.trim().toLocaleLowerCase();
  const visibleMembers = options?.filter((member) => !memberSearchTerm || `${member.name} ${member.kind === 'agent' ? 'Agent' : member.role}`.toLocaleLowerCase().includes(memberSearchTerm));
  const label = draft?.mode === 'create' ? 'Create channel' : draft?.mode === 'edit' ? 'Save channel' : draft?.mode === 'access' ? 'Save channel access' : draft?.mode === 'archive' ? 'Archive channel' : 'Restore channel';
  return <Modal title="Channels" description="Conversations and the people who can take part." className="channel-manager" onClose={onClose}>
    {query.isError ? <ErrorNotice message={`Channels could not be checked. ${errorMessage(query.error)}`} retry={() => { void refresh().catch(() => {}); }} /> : !data ? <Loading text="Checking channel access…" /> : draft && data.canManage && !draftAvailable ? <div className="channel-manager-empty"><h3 ref={unavailableRef} tabIndex={-1}>This channel is no longer available</h3><p>Your current access does not permit this saved form. Any unconfirmed change is retained and will not be sent automatically.</p><button type="button" className="button secondary" disabled={query.isFetching} onClick={() => { void refresh().catch(() => {}); }}>Check channel access</button>{!state.intent && !state.pending ? <button type="button" className="text-button" onClick={back}>Return to channels</button> : null}</div> : draft && data.canManage ? <form className="channel-manager-form" ref={formRef} onSubmit={(event) => { void save(event); }}>
      <div><button type="button" className="text-button" disabled={locked} onClick={back}><ArrowLeft size={14} />All channels</button></div>
      {draft.mode === 'archive' || draft.mode === 'restore' ? <div className="channel-manager-confirmation"><h3 tabIndex={-1}>{draft.mode === 'archive' ? 'Archive' : 'Restore'} #{draft.name}?</h3><p>{draft.mode === 'archive' ? 'Channel history stays available. New messages and replies will be read-only until the channel is restored.' : 'People with channel access will be able to write here again.'}</p></div> : <>
        <h3 tabIndex={-1}>{draft.mode === 'create' ? 'Create a channel' : draft.mode === 'access' ? `Manage access to #${draft.channel?.name}` : `Edit #${draft.channel?.name}`}</h3>
        <fieldset className="channel-manager-fields" disabled={locked}>
          {draft.mode !== 'access' ? <>
          <label>Channel name<input type="text" required maxLength={100} value={draft.name} onChange={(event) => edit({ ...draft, name: event.target.value })} autoComplete="off" /></label>
          <label>Description<textarea maxLength={2000} value={draft.description} onChange={(event) => edit({ ...draft, description: event.target.value })} placeholder="What belongs in this conversation?" /></label>
          </> : null}
          {draft.mode === 'create' || draft.mode === 'access' ? <>{draft.mode === 'create' ? <label>Visibility<select value={draft.visibility} onChange={(event) => {
            const visibility = event.target.value as 'internal' | 'client';
            const eligible = new Set((visibility === 'client' ? data.clientMembers : data.members).map((member) => member.id));
            setMemberSearch(''); edit({ ...draft, visibility, memberIds: [...new Set([actorId, ...draft.memberIds.filter((id) => eligible.has(id))])] });
          }}><option value="internal">Internal team</option><option value="client">Client-accessible</option></select></label> : <p className="channel-management-help">{draft.visibility === 'internal' ? 'Internal team' : 'Client-accessible'} · Changing access shares this channel’s existing history with newly selected members. People and agents removed here lose access to its conversations and dependent sources.</p>}
          <p className="channel-management-help">Choose who can access the channel. Your administrator access stays included.{draft.visibility === 'client' ? ' Client access is limited to the people selected below.' : ' Client guests are excluded from internal channels.'}</p>
          {draft.mode === 'access' ? <p className="channel-management-help">Pending shared replies are stopped. Work that depends on this channel may also be stopped for review; restoring access does not restart it. Unknown provider charges remain reserved.</p> : null}
          <fieldset className="channel-member-options"><legend>Channel members <span>{draft.memberIds.length} selected</span></legend>
            {(options?.length ?? 0) > 8 ? <label className="channel-member-search">Find a member<input type="search" value={memberSearch} onChange={(event) => setMemberSearch(event.target.value)} placeholder="Search by name or role" /></label> : null}
            {draft.memberIds.length >= 200 ? <p className="channel-member-limit" role="status">200 members selected. Remove a member to choose another.</p> : null}
            {visibleMembers?.map((member) => <label key={member.id}><input type="checkbox" checked={member.id === actorId || draft.memberIds.includes(member.id)} disabled={member.id === actorId || locked || (draft.memberIds.length >= 200 && !draft.memberIds.includes(member.id))} onChange={(event) => edit({ ...draft, memberIds: event.target.checked ? [...new Set([...draft.memberIds, member.id])] : draft.memberIds.filter((id) => id !== member.id) })} /><span><strong>{member.name}{member.id === actorId ? ' (you)' : ''}</strong><small>{member.kind === 'agent' ? 'Agent' : member.role}</small></span></label>)}
            {!visibleMembers?.length && memberSearchTerm ? <p className="channel-member-limit" role="status">No members match this search. Try another name or role.</p> : null}
          </fieldset></> : <p className="channel-management-help">{draft.visibility === 'internal' ? 'Internal team' : 'Client-accessible'} · {draft.memberIds.length} {draft.memberIds.length === 1 ? 'channel member' : 'channel members'}. This change updates the name and description.</p>}
        </fieldset>
      </>}
      {state.intent ? <div className="channel-manager-recovery" role="status"><strong>{state.pending ? 'Saving this exact change…' : state.intent.saved ? 'The channel change is saved.' : 'This change is not yet confirmed.'}</strong><p>{state.intent.saved ? 'Refresh the channel list to continue. The saved command will not be sent again.' : 'You can close this panel and return to the same request. Its details stay fixed while the result is being checked.'}</p></div> : null}
      {state.error ? <ErrorNotice message={state.error} /> : null}
      {state.error && draft.mode === 'access' && !state.intent ? <button type="button" className="button secondary" disabled={reviewingAccess} onClick={() => { void reviewCurrentAccess(); }}>{reviewingAccess ? 'Checking current channel access…' : 'Review current channel access'}</button> : null}
      {notice ? <p role="status" className="channel-management-help">{notice}</p> : null}
      {validation ? <ErrorNotice message={validation} /> : null}
      <div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>Close</button><button type="submit" className="button primary" disabled={state.pending || reviewingAccess || (!state.intent && (draft.mode === 'create' || draft.mode === 'edit') && !draft.name.trim())}>{state.pending ? 'Saving…' : state.intent?.saved ? 'Refresh channels' : state.intent?.uncertain ? 'Retry same change' : label}</button></div>
    </form> : <>
      {!data.canManage ? <p className="channel-management-help">An engagement admin can create channels, manage access, rename, archive, or restore them.</p> : null}
      <div className="channel-manager-toolbar"><label className="channel-manager-search"><Search size={16} aria-hidden="true" /><input ref={searchRef} type="search" aria-label="Search channels" placeholder="Search channels" value={search} onChange={(event) => setSearch(event.target.value)} /></label>{data.canManage ? <button ref={newButton} type="button" className="button secondary small" onClick={() => open('create')}><Plus size={14} />Create channel</button> : null}</div>
      {notice ? <p role="status" className="channel-management-help">{notice}</p> : null}
      <div className="channel-manager-toolbar"><div className="channel-manager-tabs" aria-label="Filter channels"><button type="button" aria-pressed={!archived} onClick={() => setArchived(false)}>Active ({data.channels.filter((channel) => !channel.archivedAt).length})</button><button type="button" aria-pressed={archived} onClick={() => setArchived(true)}>Archived ({data.channels.filter((channel) => channel.archivedAt).length})</button></div><button type="button" className="icon-button" aria-label="Refresh channels" disabled={query.isFetching} onClick={() => { void refresh().catch(() => {}); }}><RefreshCw size={16} /></button></div>
      {searchTerm ? <p className="sr-only" role="status">{visible.length} {visible.length === 1 ? 'channel matches' : 'channels match'} this search.</p> : null}
      {visible.length ? <ul ref={listRef} className="channel-manager-list">{visible.map((channel) => <li className="channel-manager-row" data-channel-id={channel.id} key={channel.id}><Hash size={18} aria-hidden="true" /><div><h3>{channel.name}</h3>{channel.description ? <p>{channel.description}</p> : null}<div className="channel-manager-meta"><span>{channel.visibility === 'internal' ? 'Internal team' : 'Client-accessible'}</span><span>{channel.memberIds.length} {channel.memberIds.length === 1 ? 'member' : 'members'}</span>{channel.archivedAt ? <span>Archived · read-only</span> : null}</div><div className="channel-manager-actions">{onOpenChannel ? <button type="button" className="text-button" onClick={() => onOpenChannel(channel)}>{archived ? 'Read channel history' : 'Open channel'}<ArrowUpRight size={13} /></button> : null}{data.canManage ? <><button type="button" data-channel-action="access" className="text-button" onClick={() => open('access', channel)}>Manage access</button><button type="button" data-channel-action="edit" className="text-button" onClick={() => open('edit', channel)}>Edit channel</button><button type="button" data-channel-action={channel.archivedAt ? 'restore' : 'archive'} className="text-button" onClick={() => open(channel.archivedAt ? 'restore' : 'archive', channel)}>{channel.archivedAt ? <><RotateCcw size={13} />Restore</> : <><Archive size={13} />Archive</>}</button></> : null}</div></div></li>)}</ul> : <div className="channel-manager-empty"><h3>{searchTerm ? 'No matching channels' : archived ? 'No archived channels' : 'No active channels'}</h3><p>{searchTerm ? `No ${archived ? 'archived' : 'active'} channels match “${search.trim()}”.` : archived ? 'Archived conversations remain available here for reference.' : data.canManage ? 'Create a channel to start a focused conversation.' : 'No active channels are available to you.'}</p>{searchTerm ? <button type="button" className="text-button" onClick={() => { setSearch(''); searchRef.current?.focus(); }}>Clear search</button> : null}</div>}
    </>}
  </Modal>;
}
