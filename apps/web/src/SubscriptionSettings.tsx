import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { SubscriptionConnectionRefSchema, SubscriptionConnectionRegistrationSchema, SubscriptionConsentSchema, SubscriptionModelChoiceSchema, type SubscriptionConsent, type SubscriptionConnectionRegistration, type SubscriptionPurpose } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { ErrorNotice, Loading } from './components';
import './subscription-settings.css';

const receiptSchema = z.strictObject({ version: z.literal(1), connection: SubscriptionConnectionRefSchema, label: z.string().min(1).max(200), models: z.array(SubscriptionModelChoiceSchema).min(1).max(100) });
const settingsSchema = z.object({ connections: z.array(SubscriptionConnectionRegistrationSchema), consents: z.array(SubscriptionConsentSchema) });
const purposes: { id: SubscriptionPurpose; label: string }[] = [
  { id: 'document', label: 'Requirements and deliverables' }, { id: 'suggestion', label: 'Document suggestions' },
  { id: 'participation', label: 'Shared replies' }, { id: 'engineering', label: 'Engineering' },
];
const purposeLabel = (purpose: SubscriptionPurpose) => purposes.find(entry => entry.id === purpose)?.label ?? purpose;

export function SubscriptionSettings({ data, actorId }: { data: EngagementData; actorId: string }) {
  const endpoint = `/api/engagements/${encodeURIComponent(data.engagement.id)}`;
  const query = useQuery({ queryKey: ['subscriptions', data.engagement.id, actorId], queryFn: async () => settingsSchema.parse(await api(`${endpoint}/subscriptions`)), refetchInterval: 10_000 });
  const [pending, setPending] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const intent = useRef<{ payload: string; key: string } | undefined>(undefined);
  const connections = query.data?.connections.filter(entry => entry.connection.ownerId === actorId) ?? [];
  const consents = query.data?.consents.filter(entry => entry.connection.ownerId === actorId) ?? [];
  function downloadSelection() {
    const selection = { version: 1, ownerId: actorId, scope: data.scope, agentIds: data.members.filter(member => member.kind === 'agent').map(member => member.id) };
    const url = URL.createObjectURL(new Blob([`${JSON.stringify(selection, null, 2)}\n`], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'coform-subscription-selection.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function command(path: string, body: unknown) {
    const payload = JSON.stringify([path, body]);
    if (intent.current?.payload !== payload) intent.current = { payload, key: crypto.randomUUID() };
    await api(`${endpoint}/${path}`, { method: 'POST', body, idempotencyKey: intent.current.key });
    intent.current = undefined;
    await query.refetch();
  }
  async function importReceipt(file: File | undefined) {
    if (!file) return;
    setPending(true); setError(''); setNotice('');
    try {
      if (file.size > 30_000) throw new Error('Choose the small connection receipt created by Coform setup.');
      const receipt = receiptSchema.safeParse(JSON.parse(await file.text()));
      if (!receipt.success) throw new Error('This is not a Coform connection receipt. Credentials cannot be imported here.');
      if (receipt.data.connection.ownerId !== actorId) throw new Error('This connection receipt belongs to another Coform user.');
      const prior = connections.find(entry => entry.connection.id === receipt.data.connection.id);
      await command('subscription-connections', { connection: receipt.data.connection, label: receipt.data.label, models: receipt.data.models, expectedRevision: prior?.revision ?? 0 });
      setNotice('Connection registered. Choose the work you want to allow below.');
    } catch (cause) { setError(cause instanceof SyntaxError ? 'This is not a valid Coform connection receipt.' : errorMessage(cause)); }
    finally { setPending(false); }
  }
  async function revoke(consent: SubscriptionConsent) {
    setPending(true); setError(''); setNotice('');
    try {
      await command('subscription-consents', { connection: consent.connection, agentId: consent.agentId, purpose: consent.purpose, model: consent.model, limits: consent.limits, expiresAt: consent.expiresAt, enabled: false, expectedRevision: consent.revision });
      setNotice('Access revoked. This consent cannot authorize further work.');
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <section className="subscription-settings" aria-labelledby="subscription-settings-title">
    <h4 id="subscription-settings-title">Your ChatGPT plan for shared work</h4>
    <p>Choose which agents may use your connected plan in {data.engagement.name}. They receive the approved shared task context. Private session histories stay separate.</p>
    <details><summary>Connect an account</summary><p>Download your setup selection, run Coform’s subscription setup on the computer that will run your agents, sign in with ChatGPT, then import its connection receipt here. The receipt contains the account label and available model choices; credentials stay on that computer.</p><button type="button" className="button secondary" onClick={downloadSelection} disabled={!data.members.some(member => member.kind === 'agent')}>Download setup selection</button><p>Follow the <a href="https://github.com/smithdak/coform/blob/main/docs/subscription-setup.md" target="_blank" rel="noreferrer">subscription setup guide</a>, including protected transfer for a remote host. Setup identity: <code>{actorId}</code>.</p></details>
    <label className="subscription-receipt">Import connection receipt<input type="file" accept="application/json,.json" disabled={pending || query.isPending || Boolean(query.error)} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void importReceipt(file); }} /></label>
    {query.isPending ? <Loading text="Loading your subscription connections…" /> : query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : <>
      {connections.length ? <ConsentEditor key={`${actorId}:${data.engagement.id}`} data={data} connections={connections} consents={consents} disabled={pending || query.isFetching} save={async body => { setError(''); setNotice(''); await command('subscription-consents', body); setNotice('Consent saved. Eligible work can use this connection within your selected limits.'); }} /> : <p>No subscription connection is registered for your account in this engagement.</p>}
      {consents.length ? <ul className="subscription-consents" aria-label="Your shared work consents">{consents.map(consent => <li key={consent.id}><div><strong>{data.members.find(member => member.id === consent.agentId)?.name ?? 'Former agent'} · {purposeLabel(consent.purpose)}</strong><p>{consent.model} · {consent.enabled && Date.parse(consent.expiresAt) > Date.now() ? 'Allowed' : consent.enabled ? 'Expired' : 'Revoked'} · {consent.limits.attempts} total attempts · {consent.limits.runtimeSeconds}s per attempt</p><small>Expires {new Date(consent.expiresAt).toLocaleString()}</small></div>{consent.enabled ? <button type="button" className="button secondary" disabled={pending || query.isFetching} onClick={() => { void revoke(consent); }} aria-label={`Revoke ${purposeLabel(consent.purpose)} access for ${data.members.find(member => member.id === consent.agentId)?.name ?? 'former agent'}`}>Revoke access</button> : null}</li>)}</ul> : null}
    </>}
    <p className="field-help">Coform limits runtime, attempts and concurrent work. Token observations may be unavailable; subscription cost is unmeasured. Your plan’s usage controls still apply in ChatGPT. A connected account does not by itself verify model access or a completed delivery.</p>
    {notice ? <p role="status">{notice}</p> : null}{error ? <ErrorNotice message={error} /> : null}
  </section>;
}

function ConsentEditor({ data, connections, consents, disabled, save }: {
  data: EngagementData; connections: SubscriptionConnectionRegistration[]; consents: SubscriptionConsent[]; disabled: boolean;
  save: (body: unknown) => Promise<void>;
}) {
  const agents = data.members.filter(member => member.kind === 'agent');
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? '');
  const connection = connections.find(entry => entry.id === connectionId) ?? connections[0];
  const [agentId, setAgentId] = useState(agents[0]?.id ?? ''), [purpose, setPurpose] = useState<SubscriptionPurpose>('document');
  const [model, setModel] = useState(connection?.models[0]?.id ?? '');
  const selectedModel = connection?.models.some(entry => entry.id === model) ? model : connection?.models[0]?.id ?? '';
  const [seconds, setSeconds] = useState(60), [attempts, setAttempts] = useState(5), [concurrency, setConcurrency] = useState(1), [days, setDays] = useState(1);
  const [acknowledgement, setAcknowledgement] = useState<string | undefined>(), [pending, setPending] = useState(false), [error, setError] = useState('');
  const submitted = useRef<{ selection: string; body: unknown } | undefined>(undefined);
  const prior = consents.find(entry => entry.agentId === agentId && entry.purpose === purpose);
  const selection = JSON.stringify({ connection: connection?.connection, agentId, purpose, model: selectedModel, seconds, attempts, concurrency, days, expectedRevision: prior?.revision ?? 0 });
  const acknowledged = acknowledgement === selection;
  if (!agents.length) return <p>Add an engagement agent before allowing shared work.</p>;
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!connection || !acknowledged || disabled || pending) return;
    setPending(true); setError('');
    try {
      if (submitted.current?.selection !== selection) submitted.current = { selection, body: { connection: connection.connection, agentId, purpose, model: selectedModel, limits: { runtimeSeconds: seconds, attempts, concurrency }, expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(), enabled: true, expectedRevision: prior?.revision ?? 0 } };
      await save(submitted.current.body);
      submitted.current = undefined;
      setAcknowledgement(undefined);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <form className="subscription-consent-form" aria-label="Allow shared work with your ChatGPT plan" onSubmit={event => { void submit(event); }}>
    <fieldset disabled={disabled || pending}><legend>Allow selected work</legend><div className="subscription-fields">
      <label>Connection<select value={connection?.id ?? ''} onChange={event => { setConnectionId(event.target.value); setAcknowledgement(undefined); }}>{connections.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select></label>
      <label>Agent<select value={agentId} onChange={event => { setAgentId(event.target.value); setAcknowledgement(undefined); }}>{agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>
      <label>Work<select value={purpose} onChange={event => { setPurpose(event.target.value as SubscriptionPurpose); setAcknowledgement(undefined); }}>{purposes.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select></label>
      <label>Model<select value={selectedModel} onChange={event => { setModel(event.target.value); setAcknowledgement(undefined); }}>{connection?.models.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select></label>
      <label>Seconds per attempt<input type="number" min={1} max={120} required value={seconds} onChange={event => { setSeconds(Number(event.target.value)); setAcknowledgement(undefined); }} /></label>
      <label>Total attempts<input type="number" min={1} max={100} required value={attempts} onChange={event => { setAttempts(Number(event.target.value)); setAcknowledgement(undefined); }} /></label>
      <label>Concurrent work<input type="number" min={1} max={4} required value={concurrency} onChange={event => { setConcurrency(Number(event.target.value)); setAcknowledgement(undefined); }} /></label>
      <label>Days until expiry<input type="number" min={1} max={30} required value={days} onChange={event => { setDays(Number(event.target.value)); setAcknowledgement(undefined); }} /></label>
    </div><p className="field-help">Total attempts include previous admissions for this agent and kind of work. Shared replies also require a channel reply policy. Engineering also requires a verified repository and runtime registration.</p>
    <label className="subscription-acknowledgement"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledgement(event.target.checked ? selection : undefined)} /><span>I allow this agent to use my ChatGPT plan for the selected shared work and limits.</span></label>
    <button className="button primary" disabled={!acknowledged || !selectedModel || !agents.some(agent => agent.id === agentId)}>{pending ? 'Saving…' : prior ? 'Update my consent' : 'Allow selected work'}</button></fieldset>
    {error ? <ErrorNotice message={error} /> : null}
  </form>;
}
