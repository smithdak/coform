import { createHash } from 'node:crypto';
import type { GitHubSourceBinding } from '@coform/contracts';
import type { GitHubFetch } from '../../src/github-source.js';
import { northstarScope } from '../../src/seed.js';

export const sourceBinding: GitHubSourceBinding = { id: 'github-reference', name: 'Authorized repository reference', scope: northstarScope, revision: 1, owner: 'example-team', repository: 'private-project', repositoryId: 12345, paths: ['docs/requirements.md'], audience: ['human-alex', 'human-jordan', 'agent-jack'], credentialEnv: 'COFORM_GITHUB_TOKEN_REFERENCE', enabled: true };
export const sourceCommit = 'a'.repeat(40);
export const sourceTree = 'b'.repeat(40);
export const childTree = 'c'.repeat(40);
export const sourceBody = '# Team requirements\n\nThe sign-in flow must preserve private project access.\n';
export const gitBlob = (body: string | Buffer) => { const bytes = Buffer.from(body); return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'); };
export const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } });
/** Simulated GitHub HTTP protocol only. This fixture never uses an external account or network. */
export function githubFixture(body: string | Buffer = sourceBody) {
  const requests: Array<{ url: string; options: RequestInit | undefined }> = [];
  const fetch: GitHubFetch = async (input, options) => {
    const url = String(input); requests.push({ url, options });
    const base = `https://api.github.com/repos/${sourceBinding.owner}/${sourceBinding.repository}`;
    if (url === base) return json({ id: sourceBinding.repositoryId, full_name: `${sourceBinding.owner}/${sourceBinding.repository}`, permissions: { pull: true } });
    if (url === `${base}/git/commits/${sourceCommit}`) return json({ sha: sourceCommit, tree: { sha: sourceTree } });
    if (url === `${base}/git/trees/${sourceTree}`) return json({ sha: sourceTree, truncated: false, tree: [{ path: 'docs', type: 'tree', mode: '040000', sha: childTree }] });
    if (url === `${base}/git/trees/${childTree}`) return json({ sha: childTree, truncated: false, tree: [{ path: 'requirements.md', type: 'blob', mode: '100644', sha: gitBlob(body), size: Buffer.byteLength(body) }] });
    if (url === `${base}/git/blobs/${gitBlob(body)}`) return json({ sha: gitBlob(body), encoding: 'base64', size: Buffer.byteLength(body), content: Buffer.from(body).toString('base64') });
    throw new Error('Unexpected simulated GitHub request');
  };
  return { requests, fetch };
}
