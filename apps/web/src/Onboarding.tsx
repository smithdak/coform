import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, LockKeyhole } from 'lucide-react';
import { api, errorMessage } from './api';
import { ErrorNotice, Loading, Logo } from './components';
import './onboarding.css';

type AuthConfiguration = { oidc: { label: string } | null; localTokensEnabled: boolean };
const loginErrors: Record<string, string> = {
  LOGIN_EXPIRED: 'Your sign-in expired. Please try again from this browser.',
  INVITATION_REQUIRED: 'Ask your administrator for an invitation to this private team.',
  INVITATION_UNAVAILABLE: 'This invitation is unavailable, expired, or intended for another account. Ask your administrator for a new invitation.',
  VERIFIED_EMAIL_REQUIRED: 'Your team account needs a verified email address. Contact your identity provider administrator.',
  MEMBERSHIP_REQUIRED: 'Your account no longer has access to this workspace. Contact your administrator.',
  ALREADY_MEMBER: 'You already belong to this engagement. Sign in without the invitation link.',
  SIGN_IN_FAILED: 'Team sign-in could not be completed. Please try again or contact your administrator.',
};
export function invitationFromLocation(): string | undefined {
  const value = new URLSearchParams(window.location.hash.slice(1)).get('invitation');
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}
function Welcome({ children }: { children: React.ReactNode }) {
  return <main className="sign-in-page"><section className="sign-in-story"><Logo /><div className="sign-in-intro"><h1>Good work.<br />Great company.</h1><p>A place for your team and your agents to think together, make decisions, and deliver work that matters.</p></div><footer>Human direction. Shared context. Meaningful outcomes.</footer></section><section className="sign-in-form"><span className="private-label"><LockKeyhole size={13} /> YOUR PRIVATE WORKSPACE</span><div>{children}</div><span className="sign-in-bottom"><LockKeyhole size={12} /> Access is limited to your workspace memberships.</span></section></main>;
}
export function SignIn({ onSuccess }: { onSuccess: () => void }) {
  const config = useQuery({ queryKey: ['auth-config'], queryFn: () => api<AuthConfiguration>('/api/auth/config') });
  const [token, setToken] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(() => loginErrors[new URLSearchParams(window.location.search).get('authError') ?? ''] ?? '');
  const invitation = invitationFromLocation();
  async function start() {
    setPending(true); setError('');
    try {
      const result = await api<{ url: string }>('/api/auth/oidc/start', { method: 'POST', body: invitation ? { invitation } : {} });
      window.location.assign(result.url);
    } catch (cause) { setError(errorMessage(cause)); setPending(false); }
  }
  async function signIn(event: React.FormEvent) {
    event.preventDefault(); setPending(true); setError('');
    try { await api('/api/auth/session', { method: 'POST', body: { token: token.trim() } }); setToken(''); onSuccess(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <Welcome><h2>{invitation ? 'Join your team' : 'Welcome to Coform'}</h2><p className="muted sign-in-description">{invitation ? 'Sign in with the account your administrator invited. Your invitation determines which spaces you can access.' : 'Bring your people, agents, and projects into one shared workspace.'}</p>
    {error ? <ErrorNotice message={error} /> : null}
    {config.isPending ? <Loading text="Loading team sign-in…" /> : config.error ? <ErrorNotice message={errorMessage(config.error)} retry={() => { void config.refetch(); }} /> : <>
      {config.data?.oidc ? <><button type="button" className="button primary sign-in-submit" disabled={pending} onClick={() => { void start(); }}>{pending ? 'Opening sign-in…' : `Continue with ${config.data.oidc.label}`}<ArrowRight size={17} /></button><p className="field-help">Use your organization’s sign-in. New members need an invitation.</p></> : null}
      {config.data?.localTokensEnabled && !invitation ? <form onSubmit={event => { void signIn(event); }}><label htmlFor="access-token">Workspace access token</label><input id="access-token" type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="current-password" placeholder="Enter your access token" required /><p className="field-help">Local development access provided by your administrator.</p><button className="button primary sign-in-submit" disabled={pending || !token.trim()}>{pending ? 'Signing in…' : 'Enter workspace'}<ArrowRight size={17} /></button></form> : null}
      {!config.data?.oidc && (!config.data?.localTokensEnabled || invitation) ? <p role="status">Team sign-in has not been configured. Your installation administrator needs to connect your identity provider before you can continue.</p> : null}
    </>}
  </Welcome>;
}
export function Onboarding({ onSuccess, onSignOut }: { onSuccess: () => void; onSignOut: () => Promise<void> }) {
  const [form, setForm] = useState({ organizationName: '', workspaceName: '', clientName: '', engagementName: '' });
  const [pending, setPending] = useState(false); const [error, setError] = useState('');
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setPending(true); setError('');
    try { await api('/api/onboarding', { method: 'POST', body: form }); onSuccess(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <Welcome><h2>Make room for your team</h2><p className="muted sign-in-description">Create your workspace and first client engagement. You’ll be its administrator, ready to invite teammates and begin discovery.</p><form className="onboarding-form" onSubmit={event => { void submit(event); }}>{([
    ['organizationName', 'Organization', 'Your company or studio'], ['workspaceName', 'Workspace', 'Where your team works'], ['clientName', 'First client', 'Client or internal team'], ['engagementName', 'First engagement', 'The project you’re starting'],
  ] as const).map(([key, label, placeholder]) => <div key={key}><label htmlFor={`setup-${key}`}>{label}</label><input id={`setup-${key}`} value={form[key]} placeholder={placeholder} maxLength={120} required disabled={pending} onChange={event => setForm({ ...form, [key]: event.target.value })} /></div>)}{error ? <ErrorNotice message={error} /> : null}<button className="button primary sign-in-submit" disabled={pending || Object.values(form).some(value => !value.trim())}>{pending ? 'Creating your workspace…' : 'Create workspace'}<ArrowRight size={17} /></button></form><button className="button secondary" disabled={pending} onClick={() => { void onSignOut().catch(cause => setError(errorMessage(cause))); }}>Sign out</button></Welcome>;
}
