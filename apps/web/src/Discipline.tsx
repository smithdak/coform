import { useId, useMemo } from 'react';
import { DisciplineDeliverableDraftSchema, disciplineMaxLength, disciplineMediaType, disciplineTemplate, documentProfiles, parseDisciplineDeliverable, type DisciplineCitation, type DisciplineCitationAddress, type DisciplineDeliverable, type DisciplineReview, type DocumentProfile } from '@coform/contracts';
import './discipline.css';

export type DisciplineInput = DisciplineCitation & { label: string };
export type ReviewNotes = Record<string, { result: 'passed' | 'failed' | 'inconclusive'; notes: string }>;
export const disciplineReview = (profile: DocumentProfile, notes: ReviewNotes): DisciplineReview => ({ profile, checks: documentProfiles[profile].checks.map(check => ({ id: check.id, ...(notes[check.id] ?? { result: 'inconclusive', notes: '' }) })) });
export function disciplineAuthoringError(body: string, profile?: DocumentProfile): string {
  try { parseDisciplineDeliverable(body, profile); return ''; }
  catch { return 'Complete every required section, classify each claim, and cite supplied sources for observations before publishing.'; }
}

export function DisciplineContent({ report, onCitation }: { report: DisciplineDeliverable; onCitation?: (citation: DisciplineCitation, address: DisciplineCitationAddress) => void }) {
  const definition = documentProfiles[report.profile];
  return <section className="discipline-report" aria-label={`${definition.label}: ${report.title}`}>
    <p className="discipline-profile">{definition.label} · {report.profile}</p><p className="discipline-purpose">{definition.purpose}</p>
    <p className="field-help">This deliverable records observations and proposals. Independent evidence and human acceptance remain separate.</p>
    {report.sections.map((section, sectionIndex) => <section key={section.id} aria-label={definition.sections.find(item => item.id === section.id)!.title}>
      <h3>{definition.sections.find(item => item.id === section.id)!.title}</h3>
      {section.claims.map((claim, index) => <div className="discipline-claim" key={index}><span className={`discipline-kind discipline-kind-${claim.kind}`}>{claim.kind === 'unknown' ? 'Evidence missing' : claim.kind === 'observation' ? 'Source-backed observation' : claim.kind === 'assumption' ? 'Assumption' : 'Proposal'}</span><p>{claim.text}</p>
        {claim.citations.length ? <details><summary>{claim.citations.length} source {claim.citations.length === 1 ? 'citation' : 'citations'}</summary><ul>{claim.citations.map((citation, citationIndex) => <li key={`${citation.kind}:${citation.id}:${citation.revision}`}><span>{citation.kind === 'message' ? 'Recorded message' : 'Immutable artifact'} · revision {citation.revision}</span>{onCitation ? <button type="button" className="button secondary" onClick={() => onCitation(citation, { section: sectionIndex, claim: index, citation: citationIndex })}>Open cited source {citationIndex + 1}</button> : null}<details><summary>Source identity</summary><code>{citation.id}</code><code>{citation.digest}</code></details></li>)}</ul></details> : null}
      </div>)}
    </section>)}
    <details className="discipline-rubric"><summary>Independent review criteria</summary><ul>{definition.checks.map(check => <li key={check.id}>{check.label}</li>)}</ul></details>
  </section>;
}

export function DisciplineEditor({ profile, body, title, sources, disabled, onChange }: { profile: DocumentProfile; body: string; title: string; sources: DisciplineInput[]; disabled: boolean; onChange: (value: { body: string; mediaType: string }) => void }) {
  const definition = documentProfiles[profile]; const prefix = useId();
  const draft = useMemo(() => {
    if (!body) return disciplineTemplate(profile, title);
    try { const result = DisciplineDeliverableDraftSchema.parse(JSON.parse(body)); return result.profile === profile ? result : undefined; } catch { return undefined; }
  }, [body, profile, title]);
  function write(value: DisciplineDeliverable) { onChange({ body: JSON.stringify(value, null, 2), mediaType: disciplineMediaType }); }
  function update(sectionIndex: number, claimIndex: number, value: DisciplineDeliverable['sections'][number]['claims'][number]) {
    if (draft) write({ ...draft, sections: draft.sections.map((section, index) => index === sectionIndex ? { ...section, claims: section.claims.map((claim, index) => index === claimIndex ? value : claim) } : section) });
  }
  return <div className="discipline-editor"><p><strong>{definition.label}</strong> · {profile}</p><p className="field-help">{definition.purpose} Classify uncertain material explicitly. Publishing does not apply proposals or accept their claims.</p>
    {draft ? <><label>Deliverable title<input maxLength={240} value={draft.title} disabled={disabled} onChange={event => write({ ...draft, title: event.target.value })} /></label>
      {definition.sections.map((section, sectionIndex) => {
        const current = draft.sections[sectionIndex];
        if (!current || current.id !== section.id) return <p key={section.id}>Restore the required sections in the JSON source below.</p>;
        return <fieldset className="discipline-editor-section" key={section.id} disabled={disabled}><legend>{section.title}</legend><p className="field-help">{section.instruction}</p>
          {current.claims.map((claim, claimIndex) => <div className="discipline-editor-claim" key={claimIndex}>
            <label htmlFor={`${prefix}-${section.id}-${claimIndex}-kind`}>Claim {claimIndex + 1} classification<select id={`${prefix}-${section.id}-${claimIndex}-kind`} value={claim.kind} onChange={event => update(sectionIndex, claimIndex, { ...claim, kind: event.target.value as typeof claim.kind })}><option value="unknown">Evidence missing</option><option value="observation">Source-backed observation</option><option value="assumption">Assumption</option><option value="proposal">Proposal</option></select></label>
            <label>{section.title} · claim {claimIndex + 1}<textarea required maxLength={2000} rows={4} value={claim.text} onChange={event => update(sectionIndex, claimIndex, { ...claim, text: event.target.value })} /></label>
            <details><summary>Source citations ({claim.citations.length})</summary>{sources.length ? sources.map(source => {
              const selected = claim.citations.some(citation => citation.kind === source.kind && citation.id === source.id && citation.revision === source.revision && citation.digest === source.digest);
              return <label className="discipline-citation-choice" key={`${source.kind}:${source.id}`}><input type="checkbox" checked={selected} disabled={!selected && claim.citations.length >= 8} onChange={() => { const { label: _label, ...citation } = source; update(sectionIndex, claimIndex, { ...claim, citations: selected ? claim.citations.filter(item => item.id !== source.id || item.kind !== source.kind) : [...claim.citations, citation] }); }} /><span>{source.label} · revision {source.revision}</span></label>;
            }) : <p className="field-help">No attached source versions are available. Record assumptions or missing evidence instead of an observation.</p>}</details>
            {current.claims.length > 1 ? <button type="button" className="text-button" onClick={() => write({ ...draft, sections: draft.sections.map((item, index) => index === sectionIndex ? { ...item, claims: item.claims.filter((_claim, index) => index !== claimIndex) } : item) })}>Remove claim {claimIndex + 1}</button> : null}
          </div>)}
          <button type="button" className="button secondary" disabled={current.claims.length >= 12} onClick={() => write({ ...draft, sections: draft.sections.map((item, index) => index === sectionIndex ? { ...item, claims: [...item.claims, { kind: 'unknown', text: '', citations: [] }] } : item) })}>Add claim to {section.title.toLowerCase()}</button>
        </fieldset>;
      })}</> : <p role="status">The draft does not match this task's profile. Correct its JSON below; your content is retained.</p>}
    {disciplineAuthoringError(body, profile) ? <p className="field-help" role="status">{disciplineAuthoringError(body, profile)}</p> : null}
    <details open={!draft}><summary>Edit structured source</summary><label>Discipline JSON<textarea disabled={disabled} rows={10} maxLength={disciplineMaxLength} value={body} onChange={event => onChange({ body: event.target.value, mediaType: disciplineMediaType })} /></label></details>
  </div>;
}

export function DisciplineReviewEditor({ profile, value, disabled, onChange }: { profile: DocumentProfile; value: ReviewNotes; disabled: boolean; onChange: (value: ReviewNotes) => void }) {
  return <fieldset className="discipline-review" disabled={disabled}><legend>{documentProfiles[profile].label} review</legend><p className="field-help">Record your independent observations for each criterion. Passing evidence requires every criterion to pass, as well as the selected business condition.</p>{documentProfiles[profile].checks.map(check => {
    const current = value[check.id] ?? { result: 'inconclusive', notes: '' };
    return <div key={check.id}><label>{check.label}<select value={current.result} onChange={event => onChange({ ...value, [check.id]: { ...current, result: event.target.value as typeof current.result } })}><option value="inconclusive">Inconclusive</option><option value="passed">Passed</option><option value="failed">Failed</option></select></label><label>Review notes: {check.label}<textarea rows={3} required maxLength={2000} value={current.notes} onChange={event => onChange({ ...value, [check.id]: { ...current, notes: event.target.value } })} /></label></div>;
  })}</fieldset>;
}
