import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage, type EngagementData } from './api';
import { ErrorNotice, Loading } from './components';
import type { Membership } from '@coform/contracts';

type Invitation = { id: string; email: string; role: string; expires_at: string; accepted_at: string | null; revoked_at: string | null };
export function TeamInvitations({ data }: { data: EngagementData }) {
  const path = `/api/engagements/${encodeURIComponent(data.engagement.id)}/invitations`;
  const listing = useQuery({ queryKey: ['invitations', data.engagement.id], queryFn: () => api<{ enabled: boolean; invitations: Invitation[]; memberships: Membership[] }>(path) });
  const [email, setEmail] = useState(''); const [role, setRole] = useState<'admin' | 'member' | 'guest'>('member');
  const [selected, setSelected] = useState<string[]>([]); const [link, setLink] = useState('');
  const [pending, setPending] = useState(false); const [error, setError] = useState('');
  const [remove, setRemove] = useState<string | null>(null);
  const channels = data.channels.filter(channel => !channel.archivedAt && (role !== 'guest' || channel.visibility === 'client'));
  async function invite(event: React.FormEvent) {
    event.preventDefault(); setPending(true); setError(''); setLink('');
    try {
      const result = await api<{ url: string }>(path, { method: 'POST', body: { email, role, channelIds: selected } });
      setLink(result.url); setEmail(''); await listing.refetch();
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  async function revoke(id: string) {
    setPending(true); setError(''); setLink('');
    try { await api(`${path}/${encodeURIComponent(id)}`, { method: 'DELETE' }); await listing.refetch(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  async function revokeMembership(member: Membership) {
    setPending(true); setError('');
    try { await api(`/api/memberships/${encodeURIComponent(member.id)}`, { method: 'DELETE', body: { expectedRevision: member.revision } }); setRemove(null); await listing.refetch(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <section className="team-invitations" aria-labelledby="team-invitations-title"><h4 id="team-invitations-title">Invite a teammate or client</h4>
    {listing.isPending ? <Loading text="Loading invitations…" /> : listing.error ? <ErrorNotice message={errorMessage(listing.error)} retry={() => { void listing.refetch(); }} /> : !listing.data?.enabled ? <p>Your installation administrator must configure team sign-in to enable invitations.</p> : <>
      <p>Invitations last seven days and only work for the invited email address. Share the link with your teammate after creating it.</p>
      <form onSubmit={event => { void invite(event); }}><label htmlFor="invite-email">Email address<input id="invite-email" type="email" autoComplete="email" required maxLength={320} value={email} disabled={pending} onChange={event => setEmail(event.target.value)} /></label>
        <label htmlFor="invite-role">Access<select id="invite-role" value={role} disabled={pending} onChange={event => { setRole(event.target.value as typeof role); setSelected([]); }}><option value="member">Team member</option><option value="admin">Administrator</option><option value="guest">Client reviewer</option></select></label>
        <p className="field-help">{role === 'guest' ? 'Client reviewers can read only the client channels you select. Internal work stays private.' : role === 'admin' ? 'Administrators can invite people, manage channels, and change engagement settings.' : 'Team members can collaborate in the selected channels and work in this engagement.'}</p>
        <fieldset disabled={pending}><legend>Channels</legend>{channels.length ? channels.map(channel => <label className="invitation-channel" key={channel.id}><input type="checkbox" checked={selected.includes(channel.id)} onChange={event => setSelected(current => event.target.checked ? [...current, channel.id] : current.filter(id => id !== channel.id))} />#{channel.name}</label>) : <p>Create a client channel before inviting a client reviewer.</p>}</fieldset>
        <button className="button primary" disabled={pending || !email.trim() || !selected.length}>{pending ? 'Saving…' : 'Create invitation'}</button>
      </form>
      {link ? <div role="status"><label htmlFor="invitation-created-link">Invitation link</label><input id="invitation-created-link" className="invitation-link" value={link} readOnly onFocus={event => event.target.select()} /><p className="field-help">Copy this link and share it with the invited person.</p></div> : null}
      <ul className="invitation-list">{listing.data.invitations.map(invitation => {
        const expired = Date.parse(invitation.expires_at) <= Date.now();
        const state = invitation.accepted_at ? 'Accepted' : invitation.revoked_at ? 'Revoked' : expired ? 'Expired' : 'Pending';
        return <li key={invitation.id}><div><strong>{invitation.email}</strong><span>{invitation.role} · {state}</span></div>{state === 'Pending' ? <button type="button" className="button secondary" disabled={pending} aria-label={`Revoke invitation for ${invitation.email}`} onClick={() => { void revoke(invitation.id); }}>Revoke</button> : null}</li>;
      })}</ul>
      <h4>Current access</h4><ul className="invitation-list">{listing.data.memberships.filter(member => ['admin', 'member', 'guest'].includes(member.role)).map(member => <li key={member.id}><div><strong>{data.members.find(actor => actor.id === member.actorId)?.name ?? 'Team member'}</strong><span>{member.role}</span>{remove === member.id ? <p>Remove this person’s access to this engagement? Their work and decision history will remain.</p> : null}</div>{remove === member.id ? <div><button className="button secondary" disabled={pending} onClick={() => setRemove(null)}>Keep access</button><button className="button danger" disabled={pending} onClick={() => { void revokeMembership(member); }}>Remove access</button></div> : <button className="button secondary" disabled={pending || (member.role === 'admin' && listing.data.memberships.filter(entry => entry.role === 'admin').length === 1)} onClick={() => setRemove(member.id)}>Remove</button>}</li>)}</ul>
    </>}{error ? <ErrorNotice message={error} /> : null}
  </section>;
}
