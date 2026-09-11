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
  const descriptionId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  // Capture before children with autoFocus mount and take focus from the opener.
  const opener = useRef(typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // React's autoFocus runs before showModal. Move focus after the dialog has
    // entered the top layer, so keyboard users can start with its primary field.
    (dialog?.querySelector<HTMLElement>('[data-autofocus], input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled)') ?? dialog?.querySelector<HTMLElement>('.modal-header h2'))?.focus({ preventScroll: true });
    return () => {
      dialog?.close();
      const target = opener.current;
      queueMicrotask(() => {
        const active = document.activeElement;
        const anotherDialog = document.querySelector('dialog[open]');
        const intentionalFocus = active instanceof HTMLElement && active !== document.body && active.isConnected && !dialog?.contains(active) && active !== target;
        if ((!anotherDialog || target && anotherDialog.contains(target)) && !intentionalFocus && target?.isConnected && target.getClientRects().length && !target.closest('[inert]')) target.focus({ preventScroll: true });
      });
    };
  }, []);
  return <dialog ref={ref} className={`modal ${className}`} onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={(event) => {
    if (event.key !== 'Tab' || (event.target as Element).closest('dialog') !== event.currentTarget) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, [contenteditable="true"], [tabindex]')).filter((element) => element.tabIndex >= 0 && element.getClientRects().length && !element.closest('[inert]'));
    const first = items[0]; const last = items.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }} onClick={(event) => { const bounds = event.currentTarget.getBoundingClientRect(); if (event.target === event.currentTarget && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)) onClose(); }} aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined}>
    <div className="modal-header"><div><h2 id={titleId} tabIndex={-1}>{title}</h2>{description ? <p id={descriptionId} className="muted">{description}</p> : null}</div><button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={20} /></button></div>
    {children}
  </dialog>;
}

export const dateTime = (value: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
export const clockTime = (value: string) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(value));
