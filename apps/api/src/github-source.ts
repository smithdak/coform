import { createHash } from 'node:crypto';
import { z } from 'zod';
import { GitHubCommitSchema, GitHubSourceBindingSchema, MarkdownSourcePathSchema, type GitHubSourceBinding } from '@coform/contracts';

export class SourceIngestionError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 413 | 429 | 503, readonly code: string, message: string) { super(message); }
}
export type GitHubFetch = typeof globalThis.fetch;
const fail = (status: SourceIngestionError['status'], code: string, message: string): never => { throw new SourceIngestionError(status, code, message); };
const sha = GitHubCommitSchema;
const commitObject = z.object({ sha, tree: z.object({ sha }) });
const treeObject = z.object({ sha, truncated: z.boolean(), tree: z.array(z.object({ path: z.string(), mode: z.string(), type: z.string(), sha, size: z.number().int().nonnegative().optional() })).max(5000) });
const blobObject = z.object({ sha, encoding: z.literal('base64'), size: z.number().int().min(1).max(128_000), content: z.string().max(180_000) });
/** A fixed GitHub.com adapter. Remote URLs, redirects, checkout, archives and executable content are never used. */
export function createGitHubSourceReader(options: { credentials: (reference: string) => string | undefined; fetch?: GitHubFetch }) {
  const fetcher = options.fetch ?? globalThis.fetch;
  let active = 0;
  async function session<T>(raw: GitHubSourceBinding, operation: (get: (suffix: string) => Promise<unknown>, binding: GitHubSourceBinding) => Promise<T>, signal?: AbortSignal) {
    const binding = GitHubSourceBindingSchema.parse(raw);
    if (!binding.enabled) return fail(403, 'SOURCE_REVOKED', 'This GitHub source binding is disabled.');
    const token = options.credentials(binding.credentialEnv);
    if (!token || token.length < 20 || token.length > 2048 || !/^[\x21-\x7e]+$/.test(token)) return fail(503, 'GITHUB_CREDENTIAL_UNAVAILABLE', 'The operator must configure a valid read-only GitHub credential for this source.');
    if (active >= 4) return fail(429, 'SOURCE_CAPACITY', 'Four GitHub source reads are active. Retry after they finish.');
    active += 1;
    const deadline = AbortSignal.timeout(10_000);
    const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let requests = 0;
    try {
      const get = async (suffix: string): Promise<unknown> => {
        if (++requests > 11) return fail(413, 'SOURCE_LIMIT', 'This import exceeded its bounded GitHub request allowance.');
        abort.throwIfAborted();
        const url = `https://api.github.com/repos/${encodeURIComponent(binding.owner)}/${encodeURIComponent(binding.repository)}${suffix}`;
        const response = await fetcher(url, { method: 'GET', redirect: 'manual', signal: abort, headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2026-03-10', 'User-Agent': 'Coform-private-source-import' } });
        if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); return fail(409, 'GITHUB_REDIRECT_DENIED', 'The repository moved or returned a redirect. The operator must review its binding before importing.'); }
        if (response.status === 429 || response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after'))) {
          await response.body?.cancel(); return fail(429, 'GITHUB_RATE_LIMIT', 'GitHub rate-limited this source. Wait for its rate limit to reset before retrying; no automatic retry was made.');
        }
        if ([401, 403, 404].includes(response.status)) { await response.body?.cancel(); return fail(403, 'GITHUB_ACCESS_UNAVAILABLE', 'The configured account can no longer read this exact GitHub source. Ask the operator to verify repository access.'); }
        if (response.status !== 200) { await response.body?.cancel(); return fail(503, 'GITHUB_UNAVAILABLE', 'GitHub could not provide this source. Retry the explicit import when the service is available.'); }
        if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) { await response.body?.cancel(); return fail(503, 'GITHUB_INVALID_RESPONSE', 'GitHub returned an unsupported source response.'); }
        if (Number(response.headers.get('content-length')) > 1_000_000) { await response.body?.cancel(); return fail(413, 'SOURCE_LIMIT', 'The GitHub response exceeds the supported source limit.'); }
        const reader = response.body?.getReader(); if (!reader) return fail(503, 'GITHUB_INVALID_RESPONSE', 'GitHub returned an empty source response.');
        let size = 0; const chunks: Uint8Array[] = [];
        try {
          for (;;) { abort.throwIfAborted(); const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.byteLength; if (size > 1_000_000) return fail(413, 'SOURCE_LIMIT', 'The GitHub response exceeds the supported source limit.'); chunks.push(chunk.value); }
          return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
        } finally { await reader.cancel(); reader.releaseLock(); }
      };
      return await operation(get, binding);
    } catch (error) {
      if (error instanceof SourceIngestionError) throw error;
      if (abort.aborted) return fail(503, 'GITHUB_DEADLINE', 'The bounded GitHub source read was cancelled or exceeded ten seconds. No source was imported.');
      return fail(503, 'GITHUB_INVALID_RESPONSE', 'The GitHub source could not be verified. No credentials or remote error body were retained.');
    } finally { active -= 1; }
  }
  async function repository(get: (suffix: string) => Promise<unknown>, binding: GitHubSourceBinding) {
    const result = z.object({ id: z.number().int().positive(), full_name: z.string(), permissions: z.object({ pull: z.boolean() }).optional() }).parse(await get(''));
    if (result.id !== binding.repositoryId || result.full_name.toLowerCase() !== `${binding.owner}/${binding.repository}`.toLowerCase() || result.permissions?.pull === false) return fail(403, 'GITHUB_REPOSITORY_MISMATCH', 'The GitHub repository identity or read permission differs from the operator binding.');
  }
  return {
    assertAccess: (binding: GitHubSourceBinding, commit?: string, signal?: AbortSignal, expectedTree?: string) => session(binding, async (get, current) => {
      await repository(get, current);
      // Repository metadata alone may remain readable after Contents permission is removed.
      if (commit) { const expected = GitHubCommitSchema.parse(commit); const record = commitObject.parse(await get(`/git/commits/${expected}`)); if (record.sha !== expected || expectedTree !== undefined && record.tree.sha !== expectedTree) return fail(403, 'GITHUB_ACCESS_UNAVAILABLE', 'The exact source commit and tree are no longer readable.'); }
    }, signal),
    importMarkdown: (binding: GitHubSourceBinding, input: { commit: string; path: string }, signal?: AbortSignal) => session(binding, async (get, current) => {
      const commit = GitHubCommitSchema.parse(input.commit); const path = MarkdownSourcePathSchema.parse(input.path);
      if (!current.paths.includes(path)) return fail(403, 'SOURCE_PATH_DENIED', 'This file is outside the operator source allowlist.');
      await repository(get, current);
      const record = commitObject.parse(await get(`/git/commits/${commit}`));
      if (record.sha !== commit) return fail(503, 'SOURCE_INTEGRITY_FAILURE', 'GitHub returned a different source commit.');
      let tree = record.tree.sha; let blob: string | undefined; let size: number | undefined;
      const parts = path.split('/');
      for (const [index, part] of parts.entries()) {
        const listing = treeObject.parse(await get(`/git/trees/${tree}`));
        if (listing.sha !== tree || listing.truncated) return fail(413, 'SOURCE_TREE_LIMIT', 'The exact Git tree is unavailable or truncated.');
        const entries = listing.tree.filter(entry => entry.path === part); const entry = entries[0];
        if (entries.length !== 1 || !entry) return fail(404, 'SOURCE_NOT_FOUND', 'The allowlisted Markdown file is absent from this exact commit.');
        if (index < parts.length - 1) { if (entry.type !== 'tree' || entry.mode !== '040000') return fail(403, 'SOURCE_TYPE_DENIED', 'Source paths cannot traverse a symlink, submodule, or non-directory object.'); tree = entry.sha; }
        else { if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode) || entry.size === undefined || entry.size < 1 || entry.size > 128_000) return fail(413, 'SOURCE_TYPE_DENIED', 'Import a regular Markdown file between one and 128,000 bytes; symlinks and submodules are unsupported.'); blob = entry.sha; size = entry.size; }
      }
      if (!blob || !size) return fail(503, 'SOURCE_INTEGRITY_FAILURE', 'The exact source blob could not be resolved.');
      const content = blobObject.parse(await get(`/git/blobs/${blob}`));
      const encoded = content.content.replaceAll('\n', '').replaceAll('\r', '');
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return fail(503, 'SOURCE_INTEGRITY_FAILURE', 'GitHub returned invalid source encoding.');
      const bytes = Buffer.from(encoded, 'base64');
      const actualBlob = createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
      if (content.sha !== blob || actualBlob !== blob || bytes.length !== size || content.size !== size || bytes.includes(0)) return fail(503, 'SOURCE_INTEGRITY_FAILURE', 'The source content does not match its exact Git blob.');
      const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      return { body, commit, path, tree: record.tree.sha, blob, byteLength: bytes.length, digest: createHash('sha256').update(bytes).digest('hex') };
    }, signal),
  };
}
