import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ArrowUpRight, Bot, Check, Circle, FileText, LoaderCircle, X } from 'lucide-react';
import type { Actor, WorkItem } from '@coform/contracts';

export function Logo({ small = false }: { small?: boolean }) {
  return <span className={`brand ${small ? 'brand-small' : ''}`}><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span><span>coform<span className="brand-period">.</span></span></span>;
}

export function Avatar({ actor, small = false }: { actor: Pick<Actor, 'name' | 'kind'>; small?: boolean }) {
  const initials = actor.name.split(' ').slice(0, 2).map((part) => part[0]).join('');
  return <span className={`avatar ${small ? 'avatar-small' : ''} ${actor.kind === 'agent' ? 'avatar-agent' : ''}`} title={`${actor.name}${actor.kind === 'agent' ? ' · Agent' : ''}`} aria-hidden="true">{actor.kind === 'agent' ? <Bot size={small ? 15 : 18} /> : initials}</span>;
}

export const statusLabels: Record<WorkItem['status'], string> = {
  proposed: 'Proposed', ready: 'Ready', running: 'In progress', verifying: 'In review',
  'waiting-for-decision': 'Awaiting decision', blocked: 'Blocked', rework: 'Rework',
  completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled',
};

export function StatusBadge({ status }: { status: WorkItem['status'] }) {
  return <span className={`status-badge status-${status}`}>{status === 'completed' ? <Check size={11} /> : <Circle size={9} />}{statusLabels[status]}</span>;
}

export function EmptyState({ title, description, action, icon }: { title: string; description: string; action?: ReactNode; icon?: ReactNode }) {
  return <div className="empty-state"><span className="empty-icon">{icon ?? <FileText size={24} />}</span><h3>{title}</h3><p>{description}</p>{action}</div>;
}

export function Loading({ text = 'Opening your workspace…' }: { text?: string }) {
  return <div className="loading-state" role="status"><LoaderCircle className="spin" size={20} /><span>{text}</span></div>;
}

export function ErrorNotice({ message, retry }: { message: string; retry?: () => void }) {
  return <div className="error-notice" role="alert"><span>{message}</span>{retry ? <button type="button" onClick={retry}>Try again <ArrowUpRight size={13} /></button> : null}</div>;
}

export function Modal({ title, description, children, onClose, className = '' }: { title: string; description?: string; children: ReactNode; onClose: () => void; className?: string }) {
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className={`modal ${className}`} onCancel={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }} aria-labelledby={titleId}>
    <div className="modal-header"><div><p className="eyebrow">SHARED WORKSPACE</p><h2 id={titleId}>{title}</h2>{description ? <p className="muted">{description}</p> : null}</div><button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={20} /></button></div>
    {children}
  </dialog>;
}

export const dateTime = (value: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
export const clockTime = (value: string) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(value));
