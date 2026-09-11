import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, RefreshCw, X } from 'lucide-react';
import { HarnessLoginSchema, type HarnessConnection, type HarnessLogin } from '@coform/contracts';
import { api, errorMessage } from './api';
import { ErrorNotice, Loading } from './components';
import { harnessPath, useHarnessCatalog } from './harness-api';
import { useHarnessCommand } from './harness-command';
import './work-sessions.css';

export const providerName = (provider: string) => provider === 'codex' ? 'Codex' : provider === 'claude' ? 'Claude Code' : provider;
const connectionStatus = { ready: 'Connected', 'sign-in-required': 'Sign-in required', unavailable: 'Unavailable', connecting: 'Connecting', error: 'Connection error' };

export function HarnessConnections({ engagementId, actorId }: { engagementId: string; actorId: string }) {
  const catalog = useHarnessCatalog(engagementId, actorId);
  if (catalog.isPending) return <Loading text="Loading agent connections…" />;
  if (catalog.error) return <ErrorNotice message={errorMessage(catalog.error)} retry={() => { void catalog.refetch(); }} />;
  return <div className="harness-connections"><header><h3 tabIndex={-1}>Agent connections</h3><p>Connect your ChatGPT or Claude account to start private coding sessions. Sign-in credentials stay with the native provider profile on the host.</p></header>
    {catalog.data.message ? <p className="field-help">{catalog.data.message}</p> : null}
    {!catalog.data.connections.length ? <p className="info-notice">No coding agent connections are registered. An installation operator must add a connection before you can sign in.</p> : catalog.data.connections.map(connection => <Connection key={`${actorId}:${engagementId}:${connection.id}`} connection={connection} engagementId={engagementId} actorId={actorId} />)}
    <p className="field-help">Connecting an account does not send a prompt. Model availability and usage follow the connected provider.</p>
  </div>;
}

function Connection({ connection, engagementId, actorId }: { connection: HarnessConnection; engagementId: string; actorId: string }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const refreshedLogin = useRef<string | undefined>(undefined);
  const path = `${harnessPath(engagementId)}/connections/${encodeURIComponent(connection.id)}/login`;
  const login = useQuery({ queryKey: ['harness-login', engagementId, actorId, connection.id], enabled: open,
    queryFn: async ({ signal }) => { const result = await api<unknown>(path, { signal }); return result === null ? null : HarnessLoginSchema.parse(result); },
    retry: false, staleTime: 0, refetchInterval: query => query.state.data?.status === 'waiting' ? 2000 : false,
  });
  const command = useHarnessCommand<HarnessLogin>(actorId, engagementId, `connection:${connection.id}`, async result => {
    HarnessLoginSchema.parse(result); setCode('');
    await Promise.all([client.invalidateQueries({ queryKey: ['harness-login', engagementId, actorId, connection.id] }, { cancelRefetch: false, throwOnError: true }), client.invalidateQueries({ queryKey: ['harness-catalog', engagementId, actorId] }, { cancelRefetch: false, throwOnError: true })]);
  });
  const current = login.error ? undefined : login.data;
  useEffect(() => {
    if (!current || current.status !== 'complete' || refreshedLogin.current === current.id) return;
    refreshedLogin.current = current.id;
    void client.invalidateQueries({ queryKey: ['harness-catalog', engagementId, actorId] }, { cancelRefetch: false });
  }, [client, engagementId, actorId, current?.id, current?.status]);
  const safeUrl = current?.url && /^https?:\/\//i.test(current.url) ? current.url : undefined;
  return <section className="harness-connection"><div className="harness-connection-heading"><div><h4>{connection.name}</h4><p>{providerName(connection.provider)}{connection.accountName ? ` · ${connection.accountName}` : ''}</p></div><span>{connectionStatus[connection.status]}</span></div>
    {connection.message ? <p>{connection.message}</p> : null}
    <div className="harness-connection-actions"><button type="button" className="button secondary" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide sign-in details' : connection.status === 'ready' ? 'Account sign-in' : 'Connect account'}</button><button type="button" className="icon-button" aria-label={`Refresh ${connection.name}`} onClick={() => { void client.invalidateQueries({ queryKey: ['harness-catalog', engagementId, actorId] }, { cancelRefetch: false }); }}><RefreshCw size={15} /></button></div>
    {open ? <div className="harness-login">
      {login.isPending ? <p role="status">Checking the current sign-in…</p> : login.error ? <ErrorNotice message={errorMessage(login.error)} retry={() => { void login.refetch(); }} /> : <>
        {current?.message ? <p role="status">{current.message}</p> : null}
        {current?.status === 'waiting' ? <><p>Complete the provider’s sign-in, then return here.</p>{safeUrl ? <a className="button secondary" href={safeUrl} target="_blank" rel="noopener noreferrer">Open {providerName(connection.provider)} sign-in<ExternalLink size={14} /></a> : null}{current.userCode ? <p className="harness-login-code">Device code <code>{current.userCode}</code></p> : null}
          {current.acceptsCode ? <form onSubmit={event => { event.preventDefault(); if (code.trim() && !command.locked) void command.perform(`${path}/code`, { code: code.trim() }); }}><label>Provider sign-in code<input type="password" autoComplete="off" value={code} disabled={command.locked} onChange={event => setCode(event.target.value)} /></label><button className="button primary" disabled={command.locked || !code.trim()}>Complete sign-in</button></form> : null}
          <button type="button" className="text-button" disabled={command.locked} onClick={() => { void command.perform(path, {}, 'DELETE'); }}><X size={14} />Cancel sign-in</button>
        </> : <button type="button" className="button primary" disabled={command.locked} onClick={() => { void command.perform(path, {}); }}>{command.pending ? 'Starting sign-in…' : current?.status === 'complete' ? 'Sign in again' : 'Start provider sign-in'}</button>}
      </>}
      {command.error ? <ErrorNotice message={command.error} /> : null}{command.uncertain || command.saved ? <div className="info-notice"><span>{command.saved ? 'The sign-in request is recorded.' : 'The sign-in request is not confirmed. Keep this same request to check its outcome.'}</span><button type="button" className="button secondary" disabled={command.pending} onClick={() => { void command.retry(); }}>{command.saved ? 'Refresh sign-in result' : 'Retry exact request'}</button></div> : null}
    </div> : null}
  </section>;
}
