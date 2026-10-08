import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage, type EngagementData } from './api';
import { ErrorNotice, Loading } from './components';
import type { Membership } from '@coform/contracts';
import { creationRecovery } from './creation-recovery';
import { workspaceCommand } from './workspace-command';

type Invitation = { id: string; email: string; role: string; expires_at: string; accepted_at: string | null; revoked_at: string | null };
type InvitationDraft = { email: string; role: 'admin' | 'member' | 'guest'; channelIds: string[] };
const receiptSchema = z.strictObject({ id: z.string().min(1), email: z.email(), role: z.enum(['admin', 'member', 'guest']), expiresAt: z.iso.datetime(), url: z.url() });
export function TeamInvitations({ data, actorId }: { data: EngagementData; actorId: string }) {
  return <ScopedTeamInvitations key={`${actorId}:${data.engagement.id}`} data={data} actorId={actorId} />;
}
function ScopedTeamInvitations({ data, actorId }: { data: EngagementData; actorId: string }) {
  const path = `/api/engagements/${encodeURIComponent(data.engagement.id)}/invitations`;
  const recoveryKey = { actorId, engagementId: data.engagement.id, form: 'team-invitation' };
  const [command] = useState(() => creationRecovery(recoveryKey, () => workspaceCommand<InvitationDraft, z.infer<typeof receiptSchema>>({ email: '', role: 'member', channelIds: [] })));
  const state = useSyncExternalStore(command.subscribe, command.read, command.read);
  const listing = useQuery({ queryKey: ['invitations', actorId, data.engagement.id], queryFn: ({ signal }) => {
    const receiptId = command.read().intent?.saved?.id;
    return api<{ enabled: boolean; invitations: Invitation[]; memberships: Membership[]; receiptAccess?: { id: string; available: boolean } }>(`${path}${receiptId ? `?receiptId=${encodeURIComponent(receiptId)}` : ''}`, { signal });
  }, retry: false, refetchOnMount: 'always', refetchInterval: 5000 });
  const { email, role, channelIds: selected } = state.draft;
  const [accessPending, setAccessPending] = useState(false); const [error, setError] = useState('');
  const [remove, setRemove] = useState<string | null>(null);
  const pending = state.pending || accessPending, locked = pending || Boolean(state.intent);
  const channels = data.channels.filter(channel => !channel.archivedAt && (role !== 'guest' || channel.visibility === 'client'));
  const current = listing.isFetchedAfterMount && !listing.error ? listing.data : undefined;
  const saved = state.intent?.saved;
  const invitation = saved && current?.invitations.find(entry => entry.id === saved.id && entry.email === saved.email && entry.role === saved.role);
  const link = saved && current?.receiptAccess?.id === saved.id && current.receiptAccess.available && invitation && !invitation.accepted_at && !invitation.revoked_at && Date.parse(invitation.expires_at) > Date.now() && selected.every(id => channels.some(channel => channel.id === id)) ? saved!.url : '';
  const linkRef = useRef<HTMLInputElement>(null), statusRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (link) linkRef.current?.focus(); }, [link]);
  useEffect(() => { if (!state.pending && state.intent && !saved && state.error) statusRef.current?.focus(); }, [state.pending, state.intent, state.error, saved]);
  async function refresh() { const result = await listing.refetch({ cancelRefetch: false }); if (result.error) throw result.error; }
  async function invite(event: React.FormEvent) {
    event.preventDefault(); if (pending || !current?.enabled) return; setError('');
    await command.run({ path, method: 'POST', body: { email, role, channelIds: selected }, parse: value => {
      const result = receiptSchema.parse(value), url = new URL(result.url);
      if (result.email !== email.toLowerCase() || result.role !== role || url.origin !== window.location.origin || url.pathname !== '/' || url.search || !/^#invitation=[A-Za-z0-9_-]{43}$/.test(url.hash)) throw new Error('The invitation receipt does not match this request. Retry the same request to check it.');
      return result;
    }, refresh });
  }
  async function revoke(id: string) {
    setAccessPending(true); setError('');
    try { await api(`${path}/${encodeURIComponent(id)}`, { method: 'DELETE' }); await listing.refetch(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setAccessPending(false); }
  }
  async function revokeMembership(member: Membership) {
    setAccessPending(true); setError('');
    try { await api(`/api/memberships/${encodeURIComponent(member.id)}`, { method: 'DELETE', body: { expectedRevision: member.revision } }); setRemove(null); await listing.refetch(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setAccessPending(false); }
  }
  return <section className="team-invitations" aria-labelledby="team-invitations-title"><h4 id="team-invitations-title">Invite a teammate or client</h4>
    {!listing.isFetchedAfterMount && !listing.error ? <Loading text="Loading invitations…" /> : listing.error ? <ErrorNotice message={errorMessage(listing.error)} retry={() => { void listing.refetch(); }} /> : !current?.enabled ? <p>Your installation administrator must configure team sign-in to enable invitations.</p> : <>
      <p>Invitations last seven days and only work for the invited email address. Share the link with your teammate after creating it.</p>
      <form onSubmit={event => { void invite(event); }}><label htmlFor="invite-email">Email address<input id="invite-email" type="email" autoComplete="email" required maxLength={320} value={email} disabled={locked} onChange={event => command.edit({ ...state.draft, email: event.target.value })} /></label>
        <label htmlFor="invite-role">Access<select id="invite-role" value={role} disabled={locked} onChange={event => command.edit({ ...state.draft, role: event.target.value as typeof role, channelIds: [] })}><option value="member">Team member</option><option value="admin">Administrator</option><option value="guest">Client reviewer</option></select></label>
        <p className="field-help">{role === 'guest' ? 'Client reviewers can read only the client channels you select. Internal work stays private.' : role === 'admin' ? 'Administrators can invite people, manage channels, and change engagement settings.' : 'Team members can collaborate in the selected channels and work in this engagement.'}</p>
        <fieldset disabled={locked}><legend>Channels</legend>{channels.length ? channels.map(channel => <label className="invitation-channel" key={channel.id}><input type="checkbox" checked={selected.includes(channel.id)} onChange={event => command.edit({ ...state.draft, channelIds: event.target.checked ? [...selected, channel.id] : selected.filter(id => id !== channel.id) })} />#{channel.name}</label>) : <p>Create a client channel before inviting a client reviewer.</p>}</fieldset>
        <button className="button primary" disabled={pending || !email.trim() || !selected.length}>{state.pending ? 'Checking invitation…' : saved ? 'Refresh invitation' : state.intent ? 'Retry same invitation' : 'Create invitation'}</button>
      </form>
      {state.intent ? <p ref={statusRef} tabIndex={-1} role="status">{saved ? 'Invitation saved. Its link is shown only while current access and invitation status permit it.' : 'The invitation result is unconfirmed. Retry the same invitation to recover its original link. You can close Settings and return to this request.'}</p> : null}
      {state.error ? <ErrorNotice message={state.error} /> : null}
      {saved && !link ? <p role="status">The saved invitation link is unavailable with its current status or your current access. Refresh to check again.</p> : null}
      {saved ? <button type="button" className="button secondary" disabled={pending} onClick={() => { command.clear({ email: '', role: 'member', channelIds: [] }); setError(''); }}>Create another invitation</button> : null}
      {link ? <div role="status"><label htmlFor="invitation-created-link">Invitation link</label><input ref={linkRef} id="invitation-created-link" className="invitation-link" value={link} readOnly onFocus={event => event.target.select()} /><p className="field-help">Copy this link and share it with the invited person.</p></div> : null}
      <ul className="invitation-list">{current.invitations.map(invitation => {
        const expired = Date.parse(invitation.expires_at) <= Date.now();
        const state = invitation.accepted_at ? 'Accepted' : invitation.revoked_at ? 'Revoked' : expired ? 'Expired' : 'Pending';
        return <li key={invitation.id}><div><strong>{invitation.email}</strong><span>{invitation.role} · {state}</span></div>{state === 'Pending' ? <button type="button" className="button secondary" disabled={pending} aria-label={`Revoke invitation for ${invitation.email}`} onClick={() => { void revoke(invitation.id); }}>Revoke</button> : null}</li>;
      })}</ul>
      <h4>Current access</h4><ul className="invitation-list">{current.memberships.filter(member => ['admin', 'member', 'guest'].includes(member.role)).map(member => <li key={member.id}><div><strong>{data.members.find(actor => actor.id === member.actorId)?.name ?? 'Team member'}</strong><span>{member.role}</span>{remove === member.id ? <p>Remove this person’s access to this engagement? Their work and decision history will remain.</p> : null}</div>{remove === member.id ? <div><button className="button secondary" disabled={pending} onClick={() => setRemove(null)}>Keep access</button><button className="button danger" disabled={pending} onClick={() => { void revokeMembership(member); }}>Remove access</button></div> : <button className="button secondary" disabled={pending || (member.role === 'admin' && current.memberships.filter(entry => entry.role === 'admin').length === 1)} onClick={() => setRemove(member.id)}>Remove</button>}</li>)}</ul>
    </>}{error ? <ErrorNotice message={error} /> : null}
  </section>;
}
