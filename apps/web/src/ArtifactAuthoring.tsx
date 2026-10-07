import { DesignPrototypeDraftSchema, designPrototypeMaxLength, designPrototypeMediaType, designPrototypeTemplate, parseDesignPrototype, disciplineMediaType, type DocumentProfile, type DesignBlock, type DesignPrototype } from '@coform/contracts';
import { useMemo } from 'react';
import './design-prototype.css';
import { DisciplineEditor, disciplineAuthoringError, type DisciplineInput } from './Discipline';

export function artifactAuthoringError(body: string, mediaType: string): string {
  if (mediaType === disciplineMediaType) return disciplineAuthoringError(body);
  if (mediaType !== designPrototypeMediaType) return '';
  try { parseDesignPrototype(body); return ''; }
  catch (cause) {
    if (cause && typeof cause === 'object' && 'issues' in cause && Array.isArray(cause.issues)) {
      const issue = cause.issues[0] as { path?: Array<string | number>; message?: string } | undefined;
      return `Finish the prototype before publishing: ${issue?.path?.join(' → ') || 'design'} — ${issue?.message ?? 'invalid content'}.`;
    }
    return 'Enter valid prototype JSON, up to 120,000 characters, or use the starter flow.';
  }
}

/** Controlled by the actor-scoped work draft; every edit uses its existing recovery. */
export function ArtifactAuthoring({ body, mediaType, title, disabled = false, onChange, profile, sources = [] }: { body: string; mediaType: string; title: string; disabled?: boolean; profile?: DocumentProfile; sources?: DisciplineInput[]; onChange: (value: { body: string; mediaType: string }) => void }) {
  const prototype = useMemo(() => {
    if (mediaType !== designPrototypeMediaType || body.length > designPrototypeMaxLength) return undefined;
    try { const parsed = DesignPrototypeDraftSchema.safeParse(JSON.parse(body) as unknown); return parsed.success ? parsed.data : undefined; } catch { return undefined; }
  }, [body, mediaType]);
  if (profile) return <DisciplineEditor profile={profile} body={body} title={title} sources={sources} disabled={disabled} onChange={onChange} />;
  const error = artifactAuthoringError(body, mediaType);
  function write(value: DesignPrototype) { onChange({ body: JSON.stringify(value, null, 2), mediaType: designPrototypeMediaType }); }
  function changeBlock(screenIndex: number, blockIndex: number, block: DesignBlock) {
    if (!prototype) return;
    write({ ...prototype, screens: prototype.screens.map((screen, index) => index === screenIndex ? { ...screen, blocks: screen.blocks.map((value, index) => index === blockIndex ? block : value) } : screen) });
  }
  return <div className="artifact-authoring">
    <label>Deliverable format<select value={mediaType} disabled={disabled} onChange={event => {
      const selected = event.target.value;
      onChange({ mediaType: selected, body: selected === designPrototypeMediaType && !body.trim() ? JSON.stringify(designPrototypeTemplate(title), null, 2) : body });
    }}><option value="text/plain">Plain text</option><option value="text/markdown">Markdown</option><option value={designPrototypeMediaType}>Interactive design prototype</option></select></label>
    {mediaType !== designPrototypeMediaType ? <label>Deliverable content<textarea required rows={6} value={body} disabled={disabled} onChange={event => onChange({ body: event.target.value, mediaType })} /></label> : <>
      <p className="field-help">Build a local flow to review navigation, wording, and form states. Published versions remain unchanged; entries in the preview are temporary.</p>
      {!prototype ? <button type="button" className="button secondary" disabled={disabled || Boolean(body.trim())} onClick={() => write(designPrototypeTemplate(title))}>Use starter flow</button> : <div className="prototype-editor">
        <label>Prototype title<input maxLength={240} value={prototype.title} disabled={disabled} onChange={event => write({ ...prototype, title: event.target.value })} /></label>
        <label>Design rationale<textarea rows={3} maxLength={4000} value={prototype.rationale} disabled={disabled} onChange={event => write({ ...prototype, rationale: event.target.value })} /></label>
        <label>Accessibility notes<textarea rows={3} maxLength={4000} value={prototype.accessibilityNotes} disabled={disabled} onChange={event => write({ ...prototype, accessibilityNotes: event.target.value })} /></label>
        {prototype.screens.map((screen, screenIndex) => <details className="prototype-editor-screen" key={screen.id}>
          <summary>Screen {screenIndex + 1}: {screen.title || 'Untitled screen'}</summary>
          <label>Screen {screenIndex + 1} title<input value={screen.title} maxLength={160} disabled={disabled} onChange={event => write({ ...prototype, screens: prototype.screens.map((item, index) => index === screenIndex ? { ...item, title: event.target.value } : item) })} /></label>
          {screen.description !== undefined ? <label>Screen {screenIndex + 1} description<textarea rows={2} value={screen.description} maxLength={1000} disabled={disabled} onChange={event => write({ ...prototype, screens: prototype.screens.map((item, index) => index === screenIndex ? { ...item, description: event.target.value } : item) })} /></label> : null}
          {screen.blocks.map((block, blockIndex) => <div className="prototype-editor-block" key={blockIndex}>
            {block.kind === 'text' || block.kind === 'callout' ? <label>Screen {screenIndex + 1} text {blockIndex + 1}<textarea rows={3} maxLength={block.kind === 'text' ? 2000 : 1000} value={block.text} disabled={disabled} onChange={event => changeBlock(screenIndex, blockIndex, { ...block, text: event.target.value })} /></label> : block.kind === 'field' ? <>
              <label>Field {block.id} label<input maxLength={120} value={block.label} disabled={disabled} onChange={event => changeBlock(screenIndex, blockIndex, { ...block, label: event.target.value })} /></label>
              <label>Field {block.id} type<select value={block.input} disabled={disabled} onChange={event => {
                const input = event.target.value as typeof block.input; const { options: _options, ...field } = block;
                changeBlock(screenIndex, blockIndex, { ...field, input, ...(input === 'select' ? { options: ['First option', 'Second option'] } : {}) });
              }}><option value="text">Short text</option><option value="email">Email address</option><option value="textarea">Long text</option><option value="select">Choice</option><option value="checkbox">Checkbox</option></select></label>
              {block.input === 'select' ? <label>Field {block.id} choices (one per line)<textarea rows={3} maxLength={960} value={(block.options ?? []).join('\n')} disabled={disabled} onChange={event => changeBlock(screenIndex, blockIndex, { ...block, options: event.target.value.split('\n').slice(0, 12).map(option => option.slice(0, 80)) })} /></label> : null}
              <label className="prototype-required"><input type="checkbox" checked={block.required} disabled={disabled} onChange={event => changeBlock(screenIndex, blockIndex, { ...block, required: event.target.checked })} />Require {block.label || block.id}</label>
            </> : block.kind === 'summary' ? <label>Summary title<input value={block.title} maxLength={120} disabled={disabled} onChange={event => changeBlock(screenIndex, blockIndex, { ...block, title: event.target.value })} /></label> : block.buttons.map((button, buttonIndex) => <div key={buttonIndex}>
              <label>Screen {screenIndex + 1} button {buttonIndex + 1}<input value={button.label} maxLength={80} disabled={disabled} onChange={event => changeBlock(screenIndex, blockIndex, { ...block, buttons: block.buttons.map((item, index) => index === buttonIndex ? { ...item, label: event.target.value } : item) })} /></label>
              {'screenId' in button.action ? <label>Button {buttonIndex + 1} destination<select value={button.action.screenId} disabled={disabled} onChange={event => changeBlock(screenIndex, blockIndex, { ...block, buttons: block.buttons.map((item, index) => index === buttonIndex && 'screenId' in item.action ? { ...item, action: { ...item.action, screenId: event.target.value } } : item) })}>{prototype.screens.map(item => <option key={item.id} value={item.id}>{item.title || item.id}</option>)}</select></label> : null}
              {'message' in button.action ? <label>Button {buttonIndex + 1} feedback<textarea rows={2} maxLength={500} value={button.action.message} disabled={disabled} onChange={event => changeBlock(screenIndex, blockIndex, { ...block, buttons: block.buttons.map((item, index) => index === buttonIndex && 'message' in item.action ? { ...item, action: { ...item.action, message: event.target.value } } : item) })} /></label> : null}
            </div>)}
          </div>)}
        </details>)}
      </div>}
      {error ? <p className="prototype-validation" role="status">{error}</p> : <p className="field-help">Prototype ready to publish. Publishing starts the usual independent review and human acceptance workflow.</p>}
      <details className="prototype-editor-source" open={!prototype}><summary>Edit prototype JSON</summary><p className="field-help">Add screens, fields, summaries, or actions using schema version 1. Only navigate, submit, notice, and reset actions are supported. To use the starter flow, clear this source first.</p><label>Prototype JSON<textarea rows={12} maxLength={designPrototypeMaxLength} spellCheck={false} value={body} disabled={disabled} onChange={event => onChange({ body: event.target.value, mediaType })} /></label></details>
    </>}
  </div>;
}
