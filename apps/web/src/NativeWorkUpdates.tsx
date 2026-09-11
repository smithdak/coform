import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowUpRight, CheckCircle2, CirclePause, LoaderCircle, MessageSquare, TriangleAlert } from 'lucide-react';
import type { Actor, HarnessWorkPhase, HarnessWorkUpdate } from '@coform/contracts';
import { dateTime, Modal } from './components';
import './native-work-updates.css';

const phases: Record<HarnessWorkPhase, { label: string; description: string; icon: typeof MessageSquare }> = {
  starting: { label: 'Starting', description: 'A linked session is starting a turn.', icon: LoaderCircle },
  running: { label: 'Working', description: 'The linked session is working on this task.', icon: LoaderCircle },
  'waiting-approval': { label: 'Waiting for its owner', description: 'The session owner needs to answer an agent request.', icon: CirclePause },
  completed: { label: 'Turn finished', description: 'The agent finished this turn.', icon: CheckCircle2 },
  failed: { label: 'Needs follow-up', description: 'The turn ended before it could finish. Its owner can review the session.', icon: TriangleAlert },
  interrupted: { label: 'Stopped', description: 'The session stopped before this turn finished.', icon: CirclePause },
  unconfirmed: { label: 'Stop not confirmed', description: 'The app is waiting for confirmation that the agent stopped.', icon: TriangleAlert },
};

export function NativeWorkUpdates({ updates, members }: { updates: HarnessWorkUpdate[]; members: Actor[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = updates.find(update => update.id === selectedId && update.result);
  if (!updates.length) return null;
  const ordered = [...updates].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const name = (update: HarnessWorkUpdate) => members.find(member => member.id === update.actor.id)?.name ?? 'Former member';
  return <section className="native-work-updates" aria-label="Session updates">
    <h3><MessageSquare size={16} />Session updates</h3>
    {ordered.map(update => {
      const phase = phases[update.phase]; const Icon = phase.icon;
      return <article className="native-work-update" key={update.id}>
        <div className={`native-update-status native-update-${update.phase}`}><Icon size={16} /><strong>{phase.label}</strong><time dateTime={update.updatedAt}>{dateTime(update.updatedAt)}</time></div>
        <p>{name(update)} · {update.provider === 'codex' ? 'Codex' : 'Claude'}</p>
        <p className="native-update-description">{phase.description}</p>
        {update.result ? <button type="button" className="text-button native-update-read" onClick={() => setSelectedId(update.id)}>Read shared response <ArrowUpRight size={14} /></button> : update.resultUnavailable ? <p className="field-help">{update.resultUnavailable === 'too-large' ? 'The response is too long to share automatically. Its owner can review it in My work.' : 'No final response was available to share.'}</p> : null}
      </article>;
    })}
    {selected?.result ? <Modal title="Shared session response" description={`${name(selected)} · ${selected.provider === 'codex' ? 'Codex' : 'Claude'} · ${dateTime(selected.result.completedAt)}`} className="native-result-modal" onClose={() => setSelectedId(null)}>
      <p className="native-result-context">Review this agent response before using it as a deliverable.</p>
      <SharedSessionResponse body={selected.result.body} />
      <details className="native-result-source"><summary>Source details</summary><p>Shared automatically from the linked session’s final response.</p><code>{selected.result.digest}</code></details>
      <div className="form-actions"><button type="button" className="button secondary" onClick={() => setSelectedId(null)}>Close</button></div>
    </Modal> : null}
  </section>;
}

/** Shared content never loads provider-authored images or executes embedded HTML. */
export function SharedSessionResponse({ body }: { body: string }) {
  return <div className="native-result-prose"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
    a: ({ children, href }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
    img: ({ alt }) => <span>{alt ? `Image: ${alt}` : 'Image reference'}</span>,
  }}>{body}</ReactMarkdown></div>;
}
