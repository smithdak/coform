import { expect, test } from 'vitest';
import { createGitHubSourceReader } from '../src/github-source.js';
import { childTree, gitBlob, githubFixture, json, sourceBinding, sourceBody, sourceCommit } from './fixtures/github-source.js';

const token = 'synthetic-github-credential-no-account';
test('reads only the operator repository through exact commit/tree/blob objects with protected request configuration', async () => {
  const fixture = githubFixture();
  const result = await createGitHubSourceReader({ credentials: () => token, fetch: fixture.fetch }).importMarkdown(sourceBinding, { commit: sourceCommit, path: 'docs/requirements.md' });
  expect(result).toMatchObject({ body: sourceBody, commit: sourceCommit, blob: gitBlob(sourceBody), byteLength: Buffer.byteLength(sourceBody) });
  expect(fixture.requests).toHaveLength(5);
  for (const request of fixture.requests) {
    expect(request.url).toMatch(/^https:\/\/api\.github\.com\/repos\/example-team\/private-project(?:\/git\/|$)/);
    expect(request.options).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2026-03-10' } });
    expect(request.options?.signal).toBeInstanceOf(AbortSignal);
  }
});
test.each([{ commit: 'main', path: 'docs/requirements.md' }, { commit: sourceCommit, path: '../secrets.md' }, { commit: sourceCommit, path: 'docs/other.md' }, { commit: sourceCommit, path: 'https://example.com/secret.md' }])('refuses unpinned or unallowlisted source input before any fetch', async input => {
  const fixture = githubFixture(); await expect(createGitHubSourceReader({ credentials: () => token, fetch: fixture.fetch }).importMarkdown(sourceBinding, input)).rejects.toThrow(); expect(fixture.requests).toHaveLength(0);
});
test.each([301, 302, 307, 308])('never forwards credentials through a %s redirect', async status => {
  let calls = 0; const reader = createGitHubSourceReader({ credentials: () => token, fetch: async () => { calls += 1; return new Response(null, { status, headers: { location: 'https://unapproved.example/credentials' } }); } });
  await expect(reader.assertAccess(sourceBinding)).rejects.toMatchObject({ code: 'GITHUB_REDIRECT_DENIED' }); expect(calls).toBe(1);
});
test.each([401, 403, 404])('treats a %s response as lost source access without retaining the response or credential', async status => {
  const error = await createGitHubSourceReader({ credentials: () => token, fetch: async () => json({ message: token }, status) }).assertAccess(sourceBinding).catch(error => error);
  expect(error).toMatchObject({ code: 'GITHUB_ACCESS_UNAVAILABLE' }); expect(String(error)).not.toContain(token);
});
test('reports rate limiting without automatic retries and bounds streamed responses without trusting content length', async () => {
  let calls = 0;
  await expect(createGitHubSourceReader({ credentials: () => token, fetch: async () => { calls += 1; return json({}, 403, { 'x-ratelimit-remaining': '0' }); } }).assertAccess(sourceBinding)).rejects.toMatchObject({ code: 'GITHUB_RATE_LIMIT' }); expect(calls).toBe(1);
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(500_001)); }, cancel() { cancelled = true; } });
  await expect(createGitHubSourceReader({ credentials: () => token, fetch: async () => new Response(stream, { headers: { 'content-type': 'application/json' } }) }).assertAccess(sourceBinding)).rejects.toMatchObject({ code: 'SOURCE_LIMIT' }); expect(cancelled).toBe(true);
});
test.each(['symlink-directory', 'symlink-file', 'submodule', 'wrong-blob', 'truncated-tree', 'wrong-repository', 'invalid-utf8'] as const)('rejects %s before creating source content', async defect => {
  const fixture = githubFixture();
  const reader = createGitHubSourceReader({ credentials: () => token, fetch: async (url, options) => {
    const response = await fixture.fetch(url, options); const data = await response.json() as Record<string, unknown>;
    if (defect === 'wrong-repository' && 'full_name' in data) data['id'] = 999;
    if (String(url).includes('/git/trees/')) {
      const entries = data['tree'] as Array<Record<string, unknown>>;
      if (defect === 'truncated-tree') data['truncated'] = true;
      if (defect === 'symlink-directory' && !String(url).endsWith(childTree) || defect === 'symlink-file' && String(url).endsWith(childTree)) Object.assign(entries[0]!, { type: 'blob', mode: '120000' });
      if (defect === 'submodule' && String(url).endsWith(childTree)) Object.assign(entries[0]!, { type: 'commit', mode: '160000' });
    }
    if (String(url).includes('/git/blobs/')) {
      if (defect === 'wrong-blob') data['content'] = Buffer.from('Different bytes').toString('base64');
      if (defect === 'invalid-utf8') data['content'] = Buffer.from([0xff, 0xfe]).toString('base64');
    }
    return json(data);
  } });
  await expect(reader.importMarkdown(sourceBinding, { commit: sourceCommit, path: 'docs/requirements.md' })).rejects.toThrow();
});
test('requires an explicitly supplied credential and honors cancellation before the first request', async () => {
  const fixture = githubFixture();
  await expect(createGitHubSourceReader({ credentials: () => undefined, fetch: fixture.fetch }).assertAccess(sourceBinding)).rejects.toMatchObject({ code: 'GITHUB_CREDENTIAL_UNAVAILABLE' });
  const controller = new AbortController(); controller.abort();
  await expect(createGitHubSourceReader({ credentials: () => token, fetch: fixture.fetch }).assertAccess(sourceBinding, undefined, controller.signal)).rejects.toMatchObject({ code: 'GITHUB_DEADLINE' });
  expect(fixture.requests).toHaveLength(0);
});

test('checks Contents permission even when repository metadata remains readable', async () => {
  const fixture = githubFixture();
  await expect(createGitHubSourceReader({ credentials: () => token, fetch: (url, options) => String(url).includes('/git/commits/') ? Promise.resolve(json({}, 403)) : fixture.fetch(url, options) }).assertAccess(sourceBinding, sourceCommit)).rejects.toMatchObject({ code: 'GITHUB_ACCESS_UNAVAILABLE' });
});
test('rejects correctly hashed non-UTF-8 source bytes and caps concurrent external sessions', async () => {
  const invalid = githubFixture(Buffer.from([0xff, 0xfe]));
  await expect(createGitHubSourceReader({ credentials: () => token, fetch: invalid.fetch }).importMarkdown(sourceBinding, { commit: sourceCommit, path: 'docs/requirements.md' })).rejects.toMatchObject({ code: 'GITHUB_INVALID_RESPONSE' });
  let release!: () => void; const pending = new Promise<void>(resolve => { release = resolve; });
  const reader = createGitHubSourceReader({ credentials: () => token, fetch: async () => { await pending; return json({ id: sourceBinding.repositoryId, full_name: `${sourceBinding.owner}/${sourceBinding.repository}` }); } });
  const active = Array.from({ length: 4 }, () => reader.assertAccess(sourceBinding));
  await expect(reader.assertAccess(sourceBinding)).rejects.toMatchObject({ code: 'SOURCE_CAPACITY' });
  release(); await Promise.all(active);
});
