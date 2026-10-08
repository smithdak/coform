import { createElement, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownToLine, FileText } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ArtifactVersion, DisciplineCitation, DisciplineCitationAddress, Scope } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, ErrorNotice, Modal } from './components';
import { artifactContent, artifactExtension, verifiedArtifact } from './artifact-content';
import { DesignPrototype } from './DesignPrototype';
import { DisciplineContent } from './Discipline';
import { DisciplineCitationReader } from './DisciplineCitationReader';
import './artifact-preview.css';

const markdownPlugins = [remarkGfm];
const safeTags = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'blockquote', 'ul', 'ol', 'li', 'pre', 'code', 'br', 'hr', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'a']);
const omittedTags = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript']);

function matchesReaderTitle(text: string, title: string | undefined) {
  if (!title?.trim()) return false;
  const normalize = (value: string) => value.trim().replace(/\s+/gu, ' ');
  return normalize(text) === normalize(title);
}

function safeHref(value: string | null): string | undefined {
  if (!value) return undefined;
  try { const url = new URL(value); return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? value : undefined; } catch { return undefined; }
}

/** Copy a small rich-text allowlist into React, never mounting supplied HTML or assets. */
export function ArtifactHtml({ text, title }: { text: string; title?: string | undefined }) {
  const nodes = useMemo(() => {
    const template = document.createElement('template');
    template.innerHTML = text;
    const first = Array.from(template.content.childNodes).find(node => node.nodeType !== 3 || node.textContent?.trim());
    // The reader already supplies the title. Keep headings with a source link
    // or image reference, and leave the immutable original untouched.
    const duplicate = first instanceof Element && first.tagName === 'H1' && !first.querySelector('a, img') && matchesReaderTitle(first.textContent ?? '', title) ? first : null;
    function read(node: Node, key: string): ReactNode {
      if (node === duplicate) return null;
      if (node.nodeType === 3) return node.textContent;
      if (node.nodeType !== 1) return null;
      const element = node as Element, tag = element.tagName.toLowerCase();
      if (omittedTags.has(tag)) return null;
      if (tag === 'img') return <span key={key}>{element.getAttribute('alt') ? `Image: ${element.getAttribute('alt')}` : 'Image reference'}</span>;
      const children = Array.from(element.childNodes).map((child, index) => read(child, `${key}:${index}`));
      if (!safeTags.has(tag)) return <span key={key}>{children}</span>;
      if (tag === 'a') return <a key={key} href={safeHref(element.getAttribute('href'))} target="_blank" rel="noopener noreferrer">{children}</a>;
      if (tag === 'br' || tag === 'hr') return createElement(tag, { key });
      const start = tag === 'ol' && /^\d+$/.test(element.getAttribute('start') ?? '') ? Number(element.getAttribute('start')) : undefined;
      return createElement(tag, { key, ...(start === undefined ? {} : { start }) }, children);
    }
    return Array.from(template.content.childNodes).map((node, index) => read(node, String(index)));
  }, [text, title]);
  return <div className="deliverable-prose">{nodes}</div>;
}

interface TextTree { value?: string; tagName?: string; children?: TextTree[] }
function markdownNodeText(node: TextTree): string {
  if (typeof node.value === 'string') return node.value;
  return (node.children ?? []).map(markdownNodeText).join('');
}
function hasHeadingReference(node: TextTree): boolean {
  return node.tagName === 'a' || node.tagName === 'img' || Boolean(node.children?.some(hasHeadingReference));
}

function MarkdownContent({ text, title }: { text: string; title?: string | undefined }) {
  return <div className="deliverable-prose"><Markdown remarkPlugins={markdownPlugins} skipHtml components={{
    h1: ({ node, children }) => {
      const offset = node?.position?.start.offset;
      const leading = offset !== undefined && !text.slice(0, offset).trim();
      return leading && node && !hasHeadingReference(node) && matchesReaderTitle(markdownNodeText(node), title) ? null : <h1>{children}</h1>;
    },
    a: ({ children, href }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
    img: ({ alt }) => <span>{alt ? `Image: ${alt}` : 'Image reference'}</span>,
  }}>{text}</Markdown></div>;
}

export function ArtifactContent({ artifact, title, onCitation }: { artifact: Pick<ArtifactVersion, 'body' | 'mediaType'> & Partial<Pick<ArtifactVersion, 'id' | 'digest'>>; title?: string; onCitation?: (citation: DisciplineCitation, address: DisciplineCitationAddress) => void }) {
  const content = useMemo(() => artifactContent(artifact), [artifact.body, artifact.mediaType]);
  switch (content.kind) {
    case 'discipline': return <DisciplineContent report={content.report} {...(onCitation ? { onCitation } : {})} />;
    case 'design-prototype': return <DesignPrototype key={`${artifact.id ?? ''}:${artifact.digest ?? ''}:${artifact.body}`} prototype={content.prototype} />;
    case 'markdown': return <MarkdownContent text={content.text} title={title} />;
    case 'html': return <ArtifactHtml text={content.text} title={title} />;
    case 'text': return <div className="deliverable-prose deliverable-plain">{content.text || 'This version has no text content.'}</div>;
    case 'build-manifest': return <section className="deliverable-files" aria-label="Built files">
      <h3>Built files</h3><p className="deliverable-introduction">{content.files.length} {content.files.length === 1 ? 'file' : 'files'} · {content.files.reduce((total, file) => total + file.byteLength, 0).toLocaleString()} bytes</p>
      <p className="deliverable-explanation">This version records the files produced by the build. File contents are not included in this record.</p>
      <ul>{content.files.map(file => <li key={file.path}><div className="deliverable-file-heading"><FileText size={18} aria-hidden="true" /><strong>{file.path}</strong><span>{file.byteLength.toLocaleString()} bytes</span></div><details className="deliverable-file-identity"><summary>File fingerprint</summary><code>{file.digest}</code></details></li>)}</ul>
    </section>;
    case 'engineering-patch': return <section aria-label="Recorded file changes"><h3>Recorded file changes</h3>
      <p className="deliverable-introduction">{content.changes.length} {content.changes.length === 1 ? 'changed file' : 'changed files'} · {content.mode === 'fixture' ? 'Fixture execution' : content.mode === 'provider' ? 'Provider execution' : 'Native execution'}</p>
      <p className="deliverable-explanation">These are the source changes recorded in this version. Review and acceptance are separate decisions.</p>
      <div className="deliverable-changes">{content.changes.map(change => <details key={change.path} className="deliverable-change" open={content.changes.length === 1}><summary><span>{change.path}</span><span>{change.expectedDigest === null ? 'Added file' : 'Updated file'}</span></summary><pre className="deliverable-code"><code>{change.content}</code></pre>{change.expectedDigest ? <details className="deliverable-file-identity"><summary>Previous file fingerprint</summary><code>{change.expectedDigest}</code></details> : null}</details>)}</div>
      <details className="deliverable-file-identity"><summary>Source identity</summary><dl><dt>Base commit</dt><dd><code>{content.baseCommit}</code></dd><dt>Source fingerprint</dt><dd><code>{content.sourceDigest}</code></dd></dl></details>
    </section>;
    case 'requirement': return <section aria-label="Business condition">{content.requirement.title !== title ? <h3>{content.requirement.title}</h3> : null}<div className="deliverable-prose deliverable-plain">{content.requirement.condition}</div><p className="deliverable-explanation">Verification: human review. This definition does not record an acceptance decision.</p><details className="deliverable-file-identity"><summary>Condition source</summary><dl><dt>Source artifact</dt><dd><code>{content.requirement.source.artifactVersionId}</code></dd><dt>Source fingerprint</dt><dd><code>{content.requirement.source.artifactDigest}</code></dd></dl></details></section>;
    case 'source': return <div className="deliverable-format-notice"><h3>{content.reason === 'invalid-json' ? 'The structured content could not be read' : content.reason === 'structured' ? 'Structured deliverable' : 'Original deliverable'}</h3><p>{content.reason === 'invalid-json' ? 'This version is labeled as JSON, but its contents could not be parsed. You can inspect or download the exact recorded source below.' : 'A reading view is not available for this format. You can inspect or download the exact recorded source below.'}</p></div>;
  }
}

/** Shared by the exact-version modal and both comparison panes. */
export function ArtifactReadingContent({ artifact, title, scope, onCitationState }: { artifact: ArtifactVersion; title: string; scope: Scope; onCitationState?: (open: boolean) => void }) {
  const [selected, setSelected] = useState<{ citation: DisciplineCitation; address: DisciplineCitationAddress }>();
  return selected ? <DisciplineCitationReader parent={artifact} scope={scope} {...selected} onBack={() => { setSelected(undefined); onCitationState?.(false); }} renderContent={source => <ArtifactContent artifact={{ id: source.citation.id, digest: source.citation.digest, body: source.body, mediaType: source.mediaType }} title={source.label} />} />
    : <ArtifactContent artifact={artifact} title={title} onCitation={(citation, address) => { setSelected({ citation, address }); onCitationState?.(true); }} />;
}

function artifactTitle(artifact: ArtifactVersion, data: EngagementData): string {
  const condition = data.requirementVersions?.find(version => version.artifactVersionId === artifact.id);
  if (condition) return condition.title;
  if (artifact.documentId && !artifact.workItemId) return data.documents.find(document => document.id === artifact.documentId)?.title ?? 'Shared document';
  return data.workItems.find(work => work.id === artifact.workItemId)?.title ?? 'Deliverable';
}

export function ArtifactPreview({ artifactId, data, onClose, onDownload }: { artifactId: string; data: EngagementData; onClose: () => void; onDownload: (id: string, name: string) => Promise<void> }) {
  const [downloadError, setDownloadError] = useState('');
  const [citationOpen, setCitationOpen] = useState(false);
  const query = useQuery({ queryKey: ['artifact-preview', data.scope, artifactId], queryFn: async ({ signal }) => {
    const { artifact } = await api<{ artifact: unknown }>(`/api/artifacts/${encodeURIComponent(artifactId)}`, { signal });
    return verifiedArtifact(artifact, artifactId, data.scope, data.artifacts.find(item => item.id === artifactId));
  }, gcTime: 0, retry: false, refetchOnMount: 'always', refetchInterval: 10_000 });
  const artifact = query.data;
  const title = artifact ? artifactTitle(artifact, data) : 'Deliverable';
  const condition = artifact ? data.requirementVersions?.find(version => version.artifactVersionId === artifact.id) : undefined;
  const author = artifact ? data.members.find(member => member.id === artifact.createdBy.id) : undefined;
  const revision = artifact?.documentId && !artifact.workItemId ? artifact.sourceRevision : artifact?.revision;
  return <Modal title={title} onClose={onClose} className="artifact-reader-modal">
    {query.isPending ? <p className="artifact-reader-loading" role="status">Loading this deliverable…</p> : query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : artifact ? <>
      <div className="artifact-reader-meta"><span>{condition ? 'Condition definition' : artifact.documentId && !artifact.workItemId ? 'Accepted document' : 'Deliverable'} · version {revision}</span><span>{author?.name ?? 'Former member'}{artifact.createdBy.kind === 'agent' ? ' · Agent' : artifact.createdBy.kind === 'service' ? ' · Service' : ''}</span><time dateTime={artifact.createdAt}>{dateTime(artifact.createdAt)}</time></div>
      <div className="artifact-reader-content"><ArtifactReadingContent key={`${artifact.id}:${artifact.digest}`} artifact={artifact} title={title} scope={data.scope} onCitationState={setCitationOpen} /></div>
      <details className="artifact-reader-details"><summary>Version details & original source</summary><dl><dt>Artifact</dt><dd><code>{artifact.id}</code></dd><dt>SHA-256 fingerprint</dt><dd><code>{artifact.digest}</code></dd><dt>Format</dt><dd>{artifact.mediaType}</dd>{(artifact.contributors?.length ?? 0) > 1 ? <><dt>Contributors</dt><dd>{artifact.contributors?.map((contributor, index) => <span key={`${contributor.kind}:${contributor.id}`}>{index ? ', ' : ''}{data.members.find(member => member.id === contributor.id)?.name ?? 'Former member'}{contributor.kind === 'agent' ? ' (Agent)' : contributor.kind === 'service' ? ' (Service)' : ''}</span>)}</dd></> : null}</dl><details className="artifact-reader-source"><summary>Read original {artifact.mediaType.includes('json') ? 'JSON' : 'source'}</summary><pre className="deliverable-code"><code>{artifact.body}</code></pre></details></details>
      {downloadError ? <ErrorNotice message={downloadError} /> : null}
      <div className="form-actions artifact-reader-actions"><button className="button secondary" type="button" onClick={onClose}>Close</button><button className="button primary" type="button" onClick={() => { setDownloadError(''); void onDownload(artifact.id, `${title}-v${revision}${artifactExtension(artifact.mediaType)}`).catch(cause => setDownloadError(errorMessage(cause))); }}><ArrowDownToLine size={15} />{citationOpen ? 'Download deliverable' : 'Download original'}</button></div>
    </> : null}
  </Modal>;
}
