// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { ArtifactVersionSchema, RequirementBodySchema, requirementMediaType } from '@coform/contracts';
import { ArtifactContent, ArtifactPreview } from './ArtifactPreview';
import { artifactContent, artifactExtension, buildManifestMediaType, engineeringPatchMediaType, verifiedArtifact } from './artifact-content';
import type { EngagementData } from './api';

const scope = { organizationId: 'org-fixture', workspaceId: 'workspace-fixture', clientId: 'client-fixture', clientSpaceId: 'space-fixture', engagementId: 'eng-fixture' };
const actor = { id: 'human-fixture', kind: 'human' as const };
const digest = 'a'.repeat(64);
const createdAt = '2026-09-10T12:00:00.000Z';
const manifest = [
  { path: 'client.js', digest, byteLength: 151 }, { path: 'details.html', digest: 'b'.repeat(64), byteLength: 374 },
  { path: 'index.html', digest: 'c'.repeat(64), byteLength: 691 }, { path: 'site.css', digest: 'd'.repeat(64), byteLength: 537 },
];
function artifact(body = JSON.stringify(manifest), mediaType = buildManifestMediaType) {
  return ArtifactVersionSchema.parse({ id: 'artifact-fixture', scope, workItemId: 'work-fixture', revision: 2, sourceRevision: 2, digest: createHash('sha256').update(body).digest('hex'), body, mediaType, createdBy: actor, createdAt, audience: [actor.id], durable: true });
}
function htmlFor(body: string, mediaType: string) { return renderToStaticMarkup(<ArtifactContent artifact={{ body, mediaType }} />); }

describe('deliverable reading formats', () => {
  it('presents the actual build-manifest contract as files and sizes without inventing file contents or approval', () => {
    const source = artifact();
    const html = renderToStaticMarkup(<ArtifactContent artifact={source} />);
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelectorAll('.deliverable-files li')).toHaveLength(4);
    expect(document.body.textContent).toContain('1,753 bytes');
    for (const file of manifest) expect(document.body.textContent).toContain(file.path);
    expect(document.body.textContent).toContain('File contents are not included in this record.');
    expect(document.querySelector('pre')).toBeNull();
    expect(document.querySelectorAll('details:not([open]) code')).toHaveLength(4);
    expect(document.body.textContent).not.toMatch(/approved|accepted|deployed|successful/i);
    expect(source.body).toBe(JSON.stringify(manifest));
    expect(artifactExtension(source.mediaType)).toBe('.json');
  });

  it.each([['fixture', 'Fixture execution'], ['provider', 'Provider execution'], ['native', 'Native execution']])('renders a valid %s engineering patch and keeps the exact source change', (mode, label) => {
    const change = { path: 'index.html', expectedDigest: null, content: '<h1>Campaign</h1>\n<script>neverExecute()</script>' };
    const body = JSON.stringify({ version: 1, mode, baseCommit: 'b'.repeat(40), sourceDigest: digest, changes: [change] });
    const html = htmlFor(body, engineeringPatchMediaType);
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.body.textContent).toContain(label);
    expect(document.body.textContent).toContain('Added file');
    expect(document.querySelector('.deliverable-code code')?.textContent).toBe(change.content);
    expect(document.querySelector('script')).toBeNull();
    expect(artifactContent({ body: body.replace('"version":1', '"version":2'), mediaType: engineeringPatchMediaType }).kind).toBe('source');
  });

  it('renders condition text from the strict business condition contract, without implying acceptance', () => {
    const requirement = RequirementBodySchema.parse({ schemaVersion: 1, id: 'condition-v1', requirementId: 'condition', revision: 1, scope, title: 'Clear customer outcome', condition: 'A reader can identify the offer.\nThe contact action remains visible.', source: { artifactVersionId: 'accepted-source', artifactDigest: digest }, verification: { kind: 'human-review', profileVersion: 'human-review@1' }, createdBy: actor, createdAt });
    const html = htmlFor(JSON.stringify(requirement), requirementMediaType);
    expect(html).toContain('Clear customer outcome');
    expect(html).toContain(requirement.condition);
    expect(html).toContain('does not record an acceptance decision');
    expect(html).not.toContain('"schemaVersion"');
    const source = artifact(JSON.stringify(requirement), requirementMediaType);
    const data = { scope, artifacts: [source], members: [], workItems: [], requirementVersions: [{ artifactVersionId: source.id, title: requirement.title }] } as unknown as EngagementData;
    const client = new QueryClient(); client.setQueryData(['artifact-preview', scope, source.id], source);
    const modal = new DOMParser().parseFromString(renderToStaticMarkup(<QueryClientProvider client={client}><ArtifactPreview artifactId={source.id} data={data} onClose={() => {}} onDownload={async () => {}} /></QueryClientProvider>), 'text/html');
    expect(modal.querySelector('.modal-header h2')?.textContent).toBe(requirement.title);
    expect(modal.querySelector('.artifact-reader-content h3')).toBeNull();
    expect(modal.querySelector('.artifact-reader-content')?.textContent).toContain(requirement.condition);
    const differentlyNamed = renderToStaticMarkup(<ArtifactContent artifact={source} title="Another condition" />);
    expect(differentlyNamed).toContain(`<h3>${requirement.title}</h3>`);
    const authoredHeading = renderToStaticMarkup(<ArtifactContent artifact={{ body: `## ${requirement.title}`, mediaType: 'text/markdown' }} title={requirement.title} />);
    expect(authoredHeading).toContain(`<h2>${requirement.title}</h2>`);
    client.clear();
  });

  it.each([
    ['[{"path":"index.html","digest":"invalid","byteLength":10}]', buildManifestMediaType],
    [JSON.stringify([...manifest, manifest[0]]), buildManifestMediaType],
    [JSON.stringify(manifest.map(file => ({ ...file, approval: 'accepted' }))), buildManifestMediaType],
    ['{"title":"Looks accepted","status":"accepted"}', 'application/json'],
    ['{malformed', engineeringPatchMediaType],
  ])('does not infer human meaning from invalid or unknown structured content', (body, mediaType) => {
    expect(artifactContent({ body, mediaType }).kind).toBe('source');
    const html = htmlFor(body, mediaType);
    expect(html).toContain('exact recorded source');
    expect(html).not.toContain('Looks accepted');
    expect(html).not.toContain('Built files');
  });

  it('preserves readable rich text while removing scripts, event attributes, unsafe links, and remote assets', () => {
    const html = htmlFor('<h2>Findings</h2><ol start="3"><li><p><strong>Readable</strong> result</p></li></ol><p><a href="javascript:alert(1)" onclick="alert(2)">Unsafe link</a> <a href="https://example.com/source">Source</a></p><img src="https://remote.invalid/track" alt="Evidence image"><script>run()</script><iframe src="https://remote.invalid/frame"></iframe>', 'text/html');
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('h2')?.textContent).toBe('Findings');
    expect(document.querySelector('ol')?.getAttribute('start')).toBe('3');
    expect(document.querySelector('strong')?.textContent).toBe('Readable');
    expect(document.querySelector('a')?.hasAttribute('href')).toBe(false);
    expect(document.querySelector('a[href]')?.getAttribute('href')).toBe('https://example.com/source');
    expect(document.querySelector('img,script,iframe,[onclick]')).toBeNull();
    expect(document.body.textContent).toContain('Image: Evidence image');
    expect(html).not.toContain('remote.invalid');
  });

  it('renders Markdown sections, lists, and tables without executable HTML or remote images', () => {
    const html = htmlFor('## Findings\n\n- Clear result\n\n| Check | Result |\n| --- | --- |\n| Readability | Ready to review |\n\n![Screenshot](https://remote.invalid/track)\n\n<script>run()</script>', 'text/markdown');
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('h2')?.textContent).toBe('Findings');
    expect(document.querySelector('li')?.textContent).toBe('Clear result');
    expect(document.querySelector('table')).not.toBeNull();
    expect(document.querySelector('img,script')).toBeNull();
    expect(html).not.toContain('remote.invalid');
  });

  it.each([
    ['text/html', '\n<h1>Campaign <strong>publishing</strong> brief</h1><p>Review the publishing workflow.</p><h2>Next steps</h2>'],
    ['text/markdown', '\n# Campaign **publishing** brief\n\nReview the publishing workflow.\n\n## Next steps'],
  ])('shows one reader title for %s while retaining the exact immutable original', (mediaType, body) => {
    const source = artifact(body, mediaType);
    const data = { scope, artifacts: [source], members: [], workItems: [{ id: source.workItemId, title: 'Campaign publishing brief' }] } as unknown as EngagementData;
    const client = new QueryClient(); client.setQueryData(['artifact-preview', scope, source.id], source);
    const html = renderToStaticMarkup(<QueryClientProvider client={client}><ArtifactPreview artifactId={source.id} data={data} onClose={() => {}} onDownload={async () => {}} /></QueryClientProvider>);
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('.modal-header h2')?.textContent).toBe('Campaign publishing brief');
    expect(document.querySelector('.artifact-reader-content h1')).toBeNull();
    expect(document.querySelector('.artifact-reader-content p')?.textContent).toBe('Review the publishing workflow.');
    expect(document.querySelector('.artifact-reader-content h2')?.textContent).toBe('Next steps');
    expect(document.querySelector('.artifact-reader-source code')?.textContent).toBe(body);
    expect(source.body).toBe(body);
    expect(source.digest).toBe(createHash('sha256').update(body).digest('hex'));
    client.clear();
  });

  it.each([
    ['text/html', '<p>Introduction</p><h1>Campaign</h1>'],
    ['text/html', '<h1>Another heading</h1><h2>Campaign</h2>'],
    ['text/markdown', 'Introduction\n\n# Campaign'],
    ['text/markdown', '# Another heading\n\n## Campaign'],
  ])('keeps distinct or later authored headings in %s', (mediaType, body) => {
    const html = renderToStaticMarkup(<ArtifactContent artifact={{ body, mediaType }} title="Campaign" />);
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('h1')?.textContent).toBe(body.includes('Another') ? 'Another heading' : 'Campaign');
    expect(document.body.textContent).toContain('Campaign');
  });

  it.each([
    ['text/html', '<h1><a href="https://example.com/source">Campaign</a><img src="https://remote.invalid/image" alt="Evidence"></h1>'],
    ['text/markdown', '# [Campaign](https://example.com/source) ![Evidence](https://remote.invalid/image)'],
  ])('retains useful references in a matching %s heading without loading external assets', (mediaType, body) => {
    const html = renderToStaticMarkup(<ArtifactContent artifact={{ body, mediaType }} title="Campaign" />);
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('h1 a')?.getAttribute('href')).toBe('https://example.com/source');
    expect(document.querySelector('h1')?.textContent).toContain('Image: Evidence');
    expect(document.querySelector('img')).toBeNull();
    expect(html).not.toContain('remote.invalid');
  });

  it('keeps exact original JSON and immutable identity in a closed secondary disclosure', () => {
    const source = artifact();
    const data = { scope, engagement: { id: scope.engagementId }, artifacts: [source], members: [{ ...actor, name: 'Alex' }], workItems: [{ id: 'work-fixture', title: 'Campaign deliverable' }] } as EngagementData;
    const client = new QueryClient(); client.setQueryData(['artifact-preview', scope, source.id], source);
    const html = renderToStaticMarkup(<QueryClientProvider client={client}><ArtifactPreview artifactId={source.id} data={data} onClose={() => {}} onDownload={async () => {}} /></QueryClientProvider>);
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('.modal-header h2')?.textContent).toBe('Campaign deliverable');
    expect(document.querySelector('.artifact-reader-meta')?.textContent).toContain('version 2');
    expect(document.querySelector('.artifact-reader-meta')?.textContent).not.toContain(source.digest);
    expect(document.querySelector('.artifact-reader-details')?.hasAttribute('open')).toBe(false);
    expect(document.querySelector('.artifact-reader-source')?.hasAttribute('open')).toBe(false);
    expect(document.querySelector('.artifact-reader-source code')?.textContent).toBe(source.body);
    expect(document.querySelector('.artifact-reader-details')?.textContent).toContain(source.digest);
    client.clear();
  });
});

describe('exact deliverable identity', () => {
  it('checks the returned version, scope, metadata and actual body digest before presenting content', async () => {
    const source = artifact();
    await expect(verifiedArtifact(source, source.id, scope, source)).resolves.toEqual(source);
    await expect(verifiedArtifact({ ...source, body: 'different content' }, source.id, scope, source)).rejects.toThrow('could not be verified');
    for (const changed of [{ ...source, id: 'different-artifact' }, { ...source, scope: { ...scope, clientSpaceId: 'another-client' } }, { ...source, revision: 3 }, { ...source, mediaType: 'text/plain' }]) {
      await expect(verifiedArtifact(changed, source.id, scope, source)).rejects.toThrow('does not match');
    }
  });
});
