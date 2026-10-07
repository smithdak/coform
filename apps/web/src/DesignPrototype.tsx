import { useEffect, useId, useRef, useState } from 'react';
import type { DesignAction, DesignField, DesignPrototype as Prototype } from '@coform/contracts';
import './design-prototype.css';

type Values = Record<string, string | boolean>;
function fieldError(field: DesignField, value: string | boolean | undefined): string {
  if (field.required && (field.input === 'checkbox' ? value !== true : typeof value !== 'string' || !value.trim())) return `${field.label} is required.`;
  if (field.input === 'email' && typeof value === 'string' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.trim())) return 'Enter an email address, such as name@example.com.';
  return '';
}

/** Trusted controls only. Values are local to this mounted immutable artifact. */
export function DesignPrototype({ prototype }: { prototype: Prototype }) {
  const prefix = useId();
  const [location, setLocation] = useState({ screenId: prototype.initialScreenId, step: 0 });
  const [values, setValues] = useState<Values>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ message: string; tone: 'neutral' | 'success' | 'warning' } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const controls = useRef(new Map<string, HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>());
  const screen = prototype.screens.find(item => item.id === location.screenId)!;
  const fields = new Map(prototype.screens.flatMap(item => item.blocks.flatMap(block => block.kind === 'field' ? [[block.id, block] as const] : [])));
  const valueFor = (id: string) => Object.hasOwn(values, id) ? values[id] : undefined;
  const errorFor = (id: string) => Object.hasOwn(errors, id) ? errors[id] : undefined;
  useEffect(() => { if (location.step > 0) heading.current?.focus(); }, [location]);
  function navigate(screenId: string) { setErrors({}); setLocation(current => ({ screenId, step: current.step + 1 })); }
  function perform(action: DesignAction) {
    if (action.kind === 'reset') { setValues({}); setNotice(null); navigate(prototype.initialScreenId); return; }
    if (action.kind === 'notice') { setNotice(action); return; }
    if (action.kind === 'submit') {
      const nextErrors = Object.fromEntries(screen.blocks.flatMap(block => {
        if (block.kind !== 'field') return [];
        const error = fieldError(block, valueFor(block.id)); return error ? [[block.id, error]] : [];
      }));
      setErrors(nextErrors);
      const first = Object.keys(nextErrors)[0];
      if (first) { setNotice(null); controls.current.get(first)?.focus(); return; }
      setNotice({ message: action.message, tone: 'success' });
    } else setNotice(null);
    navigate(action.screenId);
  }
  function update(field: DesignField, value: string | boolean) {
    setValues(current => ({ ...current, [field.id]: value }));
    if (errorFor(field.id)) setErrors(current => ({ ...current, [field.id]: fieldError(field, value) }));
  }
  return <section className="design-prototype" aria-label={`Interactive prototype: ${prototype.title}`}>
    <p className="prototype-title">{prototype.title}</p>
    <div className="prototype-bar"><span>Interactive prototype · local preview</span><button className="button secondary" type="button" onClick={() => perform({ kind: 'reset' })}>Restart prototype</button></div>
    <p className="prototype-disclaimer">Try the flow with example information. Entries stay in this preview and are cleared when it closes. Actions do not send data or record approval.</p>
    <details className="prototype-notes"><summary>Design rationale & accessibility notes</summary><h4>Design rationale</h4><p>{prototype.rationale}</p><h4>Accessibility notes</h4><p>{prototype.accessibilityNotes}</p></details>
    <div className="prototype-screen" role="form" aria-label={screen.title} onKeyDown={event => {
      if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement) || event.target.type === 'checkbox' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      const submit = screen.blocks.flatMap(block => block.kind === 'actions' ? block.buttons : []).find(button => button.action.kind === 'submit');
      if (submit) perform(submit.action);
    }}>
      <p className="prototype-screen-position">Screen {prototype.screens.indexOf(screen) + 1} of {prototype.screens.length}</p>
      <h3 ref={heading} tabIndex={-1}>{screen.title}</h3>
      {screen.description ? <p className="prototype-description">{screen.description}</p> : null}
      {Object.values(errors).some(Boolean) ? <p className="prototype-validation" role="alert">Check the highlighted fields to continue.</p> : null}
      {notice ? <p className={`prototype-callout prototype-tone-${notice.tone}`} role="status">{notice.message}</p> : null}
      {screen.blocks.map((block, index) => {
        if (block.kind === 'text') return <p className="prototype-text" key={index}>{block.text}</p>;
        if (block.kind === 'callout') return <p key={index} className={`prototype-callout prototype-tone-${block.tone}`}>{block.text}</p>;
        if (block.kind === 'summary') return <section key={index} className="prototype-summary" aria-label={block.title}><h4>{block.title}</h4><dl>{block.fieldIds.map(id => <div key={id}><dt>{fields.get(id)!.label}</dt><dd>{typeof valueFor(id) === 'boolean' ? valueFor(id) ? 'Yes' : 'No' : valueFor(id) || 'Not provided'}</dd></div>)}</dl></section>;
        if (block.kind === 'actions') return <div className="prototype-actions" key={index}>{block.buttons.map((button, buttonIndex) => <button key={buttonIndex} type="button" className={`button ${button.emphasis}`} onClick={() => perform(button.action)}>{button.label}</button>)}</div>;
        const controlId = `${prefix}-${block.id}`, error = errorFor(block.id);
        const common = { id: controlId, 'aria-required': block.required, 'aria-invalid': Boolean(error), 'aria-describedby': [block.hint ? `${controlId}-hint` : '', error ? `${controlId}-error` : ''].filter(Boolean).join(' ') || undefined, ref: (element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null) => { if (element) controls.current.set(block.id, element); else controls.current.delete(block.id); } };
        return <div className={`prototype-field ${block.input === 'checkbox' ? 'prototype-checkbox' : ''}`} key={block.id}>
          <label htmlFor={controlId}>{block.label}{block.required ? <span aria-hidden="true"> *</span> : null}</label>
          {block.input === 'textarea' ? <textarea {...common} rows={4} maxLength={2000} value={String(valueFor(block.id) ?? '')} onChange={event => update(block, event.target.value)} /> : block.input === 'select' ? <select {...common} value={String(valueFor(block.id) ?? '')} onChange={event => update(block, event.target.value)}><option value="">Choose an option</option>{block.options!.map(option => <option key={option}>{option}</option>)}</select> : block.input === 'checkbox' ? <input {...common} type="checkbox" checked={valueFor(block.id) === true} onChange={event => update(block, event.target.checked)} /> : <input {...common} type={block.input} autoComplete="off" maxLength={block.input === 'email' ? 254 : 2000} value={String(valueFor(block.id) ?? '')} onChange={event => update(block, event.target.value)} />}
          {block.hint ? <p className="prototype-hint" id={`${controlId}-hint`}>{block.hint}</p> : null}{error ? <p className="prototype-field-error" id={`${controlId}-error`}>{error}</p> : null}
        </div>;
      })}
    </div>
  </section>;
}
