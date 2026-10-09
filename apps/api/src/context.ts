import { createHash } from 'node:crypto';
import { ContextBundleSchema, ContextManifestSchema, type ContextBundle, type ContextSource } from '@coform/contracts';

/** Authorization happens before this function, including for sources omitted by budget. */
export function materializeContext(input: Omit<ContextBundle, 'digest' | 'retrieval' | 'omissions'>, reservedCharacters = 0): ContextBundle {
  if (!Number.isSafeInteger(reservedCharacters) || reservedCharacters < 0 || reservedCharacters > 60_000) throw new Error('Invalid reserved context allowance');
  const sources: ContextSource[] = [];
  const omissions: ContextBundle['omissions'] = [];
  let remaining = 60_000 - input.objective.length - (input.agencyContext ? JSON.stringify(input.agencyContext).length : 0) - reservedCharacters;
  for (const source of input.sources) {
    if (source.body.length > remaining) omissions.push({ kind: source.kind, id: source.id, revision: source.revision, reason: 'character-budget' });
    else { sources.push(source); remaining -= source.body.length; }
  }
  const manifest = ContextManifestSchema.parse({ ...input, sources, omissions, retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 } });
  const digest = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  return ContextBundleSchema.parse({ ...manifest, digest });
}

export function contextDigestMatches(bundle: ContextBundle): boolean {
  const { digest, ...contents } = bundle;
  const manifest = ContextManifestSchema.parse(contents);
  return digest.replace(/^sha256:/, '') === createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}

/** Preserve generated Markdown as editable text. Provider HTML is never trusted markup. */
export function draftHtml(body: string): string {
  const escaped = body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  return escaped.split(/\n\s*\n/).map((paragraph) => `<p>${paragraph.replaceAll('\n', '<br>')}</p>`).join('');
}
