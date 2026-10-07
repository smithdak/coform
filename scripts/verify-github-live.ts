import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { GitHubSourceBindingSchema, type ArtifactVersion, type SourceImport } from '../packages/contracts/src/index.js';
import { createDatabase, getEntity, listEntities, type Database } from '../packages/persistence/src/index.js';
import { createApp } from '../apps/api/src/app.js';
import { createGitHubSourceReader, type GitHubFetch } from '../apps/api/src/github-source.js';
import { northstarScope as scope } from '../apps/api/src/seed.js';

// Live network access is deliberately opt-in and bound to explicit immutable
// source identities. No environment file or installed Coform data is read.
class VerificationFailure extends Error { constructor(readonly code: string) { super(code); } }
function check(condition: unknown, code: string): asserts condition { if (!condition) throw new VerificationFailure(code); }
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const sourceFiles = ['scripts/verify-github-live.ts', 'apps/api/src/github-source.ts', 'apps/api/src/source-ingestion.ts', 'apps/api/src/app.ts', 'apps/api/src/auth.ts', 'packages/contracts/src/sources.ts', 'packages/persistence/src/index.ts'];
const sourceHashes = async () => Object.fromEntries(await Promise.all(sourceFiles.map(async path => [path, hash(await readFile(path))])));
const commandEnvironment: NodeJS.ProcessEnv = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', LANG: 'C' };
const gitEnvironment: NodeJS.ProcessEnv = { ...commandEnvironment, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' };
function command(executable: string, args: string[], env: NodeJS.ProcessEnv, code: string, maxBuffer = 200_000): Promise<Buffer> {
  // Do not reject with the process Error: it can retain stdout/stderr, including
  // the private credential or committed source bytes.
  return new Promise((done, reject) => execFile(executable, args, { env, encoding: 'buffer', timeout: 10_000, maxBuffer }, (error, stdout) => error ? reject(new VerificationFailure(code)) : done(stdout)));
}
const git = (args: string[]) => command('git', ['--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], gitEnvironment, 'LOCAL_GIT_SOURCE_UNAVAILABLE');
const requests: Array<{ sequence: number; object: string; objectId?: string; credential: 'cli' | 'generated-invalid'; status: number | null }> = [];
const checks: Array<{ id: string; status: 'passed' }> = [];
const outcomes: Array<{ id: string; status: number }> = [];
let report: Record<string, unknown> | undefined, database: Database | undefined, schema: string | undefined;
let cleanupDatabaseUrl: string | undefined;
let credential = '', credentialMode: 'cli' | 'generated-invalid' = 'cli', failureCode: string | undefined;
const interrupted = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => interrupted.abort());
let reportPath = resolve('artifacts/github-live-verification.json');
try {
  const { values } = parseArgs({ options: { 'allow-live-github-read': { type: 'boolean' }, owner: { type: 'string' }, repository: { type: 'string' }, 'repository-id': { type: 'string' }, commit: { type: 'string' }, path: { type: 'string' } }, strict: true, allowPositionals: false });
  check(values['allow-live-github-read'] === true, 'LIVE_OPT_IN_REQUIRED');
  const databaseUrl = process.env['TEST_DATABASE_URL']; check(databaseUrl, 'DISPOSABLE_POSTGRES_REQUIRED');
  const local = new URL(databaseUrl); check(['postgres:', 'postgresql:'].includes(local.protocol) && local.hostname === '127.0.0.1' && !local.search && !local.hash && local.username && local.password && local.pathname !== '/', 'DISPOSABLE_LOOPBACK_POSTGRES_REQUIRED');
  check(values.owner && values.repository && values['repository-id'] && values.commit && values.path, 'EXPLICIT_SOURCE_IDENTITIES_REQUIRED');
  check(/^[a-f0-9]{40}$/.test(values.commit), 'FULL_COMMIT_REQUIRED');
  check(/^[1-9][0-9]*$/.test(values['repository-id']), 'REPOSITORY_ID_REQUIRED');
  const binding = GitHubSourceBindingSchema.parse({ id: 'github-live-read-conformance', name: 'Explicit live read conformance', scope, revision: 1, owner: values.owner, repository: values.repository, repositoryId: Number(values['repository-id']), paths: [values.path], audience: ['human-alex'], credentialEnv: 'COFORM_GITHUB_TOKEN_LIVE_CONFORMANCE', enabled: true });
  const commit = values.commit, path = values.path;
  const limits = { maximumGitHubRequests: 60, deadlineMs: 120_000, requestDeadlineMs: 10_000, databaseStatementMs: 15_000, databaseLockMs: 5_000, paidProviderCalls: 0, externalWrites: 0 };
  const lifetime = AbortSignal.any([AbortSignal.timeout(limits.deadlineMs), interrupted.signal]);
  local.searchParams.set('connect_timeout', '5'); local.searchParams.set('statement_timeout', String(limits.databaseStatementMs)); local.searchParams.set('lock_timeout', String(limits.databaseLockMs));
  cleanupDatabaseUrl = local.href;
  reportPath = resolve(process.env['COFORM_GITHUB_LIVE_REPORT'] ?? reportPath);
  const measuredSources = await sourceHashes();
  report = { schemaVersion: 1, recordedAt: new Date().toISOString(), passed: false, target: { owner: binding.owner, repository: binding.repository, repositoryId: binding.repositoryId, commit, path }, limits, sourceHashes: measuredSources, node: process.version,
    limitsOfEvidence: ['Explicit read-only operations using an already-authorized GitHub CLI account; this does not provision or certify a least-privilege credential. The selected CLI account may retain unrelated write/admin capabilities.', 'Actual GitHub API plus real product reader and API routes; synthetic local human sessions and a disposable PostgreSQL schema, not fresh-team or independent-operator acceptance.', 'The authentication failure substitutes a generated invalid token for one request. It does not revoke or modify the real account, token, repository permissions or remote content.', 'No raw private Markdown, remote response body, token, cookie, CLI output or process-error object is retained in this report.'] };
  check((await git(['rev-parse', '--verify', `${commit}^{commit}`])).toString('utf8').trim() === commit, 'LOCAL_COMMIT_MISMATCH');
  const localBytes = await git(['cat-file', 'blob', `${commit}:${path}`]);
  check(localBytes.length > 0 && localBytes.length <= 128_000, 'LOCAL_SOURCE_SIZE');
  const expectedBlob = createHash('sha1').update(`blob ${localBytes.length}\0`).update(localBytes).digest('hex');
  const expectedTree = (await git(['rev-parse', `${commit}^{tree}`])).toString('utf8').trim();
  const expectedDigest = hash(localBytes);
  report['expectedSource'] = { blob: expectedBlob, tree: expectedTree, sha256: expectedDigest, byteLength: localBytes.length };
  // gh alone reads its already-authorized local credential store. The token is
  // returned privately in memory and never put in a child environment or file.
  const cliEnvironment: NodeJS.ProcessEnv = { ...commandEnvironment, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' };
  for (const name of ['HOME', 'XDG_CONFIG_HOME', 'GH_CONFIG_DIR', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) if (process.env[name]) cliEnvironment[name] = process.env[name];
  credential = (await command('gh', ['auth', 'token', '--hostname', 'github.com'], cliEnvironment, 'CLI_CREDENTIAL_UNAVAILABLE', 4096)).toString('utf8').trim();
  check(credential.length >= 20 && credential.length <= 2048 && /^[\x21-\x7e]+$/.test(credential), 'CLI_CREDENTIAL_INVALID');
  const invalidCredential = `coform-generated-invalid-${randomUUID()}`;
  const credentials = (reference: string) => reference === binding.credentialEnv ? credentialMode === 'cli' ? credential : invalidCredential : undefined;
  const prefix = `/repos/${encodeURIComponent(binding.owner)}/${encodeURIComponent(binding.repository)}`;
  const fetcher: GitHubFetch = async (input, init) => {
    lifetime.throwIfAborted();
    const target = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    check(target.origin === 'https://api.github.com' && !target.username && !target.password && !target.search && !target.hash, 'OUTBOUND_ORIGIN_DENIED');
    check(init?.method === 'GET' && init.redirect === 'manual' && init.signal && init.body === undefined, 'OUTBOUND_REQUEST_POLICY_DENIED');
    const suffix = target.pathname.slice(prefix.length);
    check(target.pathname.startsWith(prefix) && (suffix === '' || /^\/git\/(commits|trees|blobs)\/[a-f0-9]{40}$/.test(suffix)), 'OUTBOUND_REPOSITORY_PATH_DENIED');
    check(requests.length < limits.maximumGitHubRequests, 'OUTBOUND_REQUEST_LIMIT');
    const segments = suffix.split('/');
    const entry = { sequence: requests.length + 1, object: suffix ? segments[2]! : 'repository', ...(suffix ? { objectId: segments[3]! } : {}), credential: credentialMode, status: null as number | null }; requests.push(entry);
    const response = await globalThis.fetch(target, { ...init, signal: AbortSignal.any([init.signal, lifetime]) }); entry.status = response.status;
    return response;
  };
  const reader = createGitHubSourceReader({ credentials, fetch: fetcher });
  const direct = await reader.importMarkdown(binding, { commit, path }, lifetime);
  check(direct.commit === commit && direct.path === path && direct.blob === expectedBlob && direct.tree === expectedTree && direct.digest === expectedDigest && Buffer.from(direct.body).equals(localBytes), 'DIRECT_READER_SOURCE_MISMATCH');
  checks.push({ id: 'live-reader-matches-local-committed-blob-and-sha256', status: 'passed' });
  schema = `coform_github_live_${randomUUID().replaceAll('-', '')}`;
  database = await createDatabase({ url: cleanupDatabaseUrl, schema });
  const ownerToken = randomUUID(), otherToken = randomUUID(), origin = 'http://127.0.0.1';
  const app = await createApp({ database, webOrigin: origin, sessionTokens: { [ownerToken]: 'human-alex', [otherToken]: 'human-jordan' }, githubSources: { bindings: [binding] }, githubCredentials: credentials, githubFetch: fetcher });
  let cookie = '';
  async function login(token: string) {
    const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }), signal: lifetime });
    check(response.status === 200, 'SYNTHETIC_LOGIN_FAILED'); await response.arrayBuffer(); cookie = response.headers.get('set-cookie')?.split(';')[0] ?? ''; check(cookie, 'SYNTHETIC_SESSION_MISSING');
  }
  async function request<T>(id: string, endpoint: string, status: number, body?: unknown, key = randomUUID()): Promise<T> {
    lifetime.throwIfAborted();
    const response = await app.request(`/api${endpoint}`, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: lifetime });
    outcomes.push({ id, status: response.status }); check(response.status === status, 'API_STATUS_MISMATCH'); return await response.json() as T;
  }
  await login(ownerToken);
  const endpoint = `/engagements/${scope.engagementId}/sources`, input = { bindingId: binding.id, commit, path }, key = randomUUID();
  type Result = { source: SourceImport; artifact: ArtifactVersion };
  const imported = await request<Result>('import', `${endpoint}/github`, 201, input, key);
  const exact = (result: Result) => result.source.commit === commit && result.source.path === path && result.source.repositoryId === binding.repositoryId && result.source.blob === expectedBlob && result.source.tree === expectedTree && result.source.digest === expectedDigest && result.artifact.digest === expectedDigest && result.artifact.sourceImportId === result.source.id && Buffer.from(result.artifact.body).equals(localBytes);
  check(exact(imported), 'IMPORTED_SOURCE_MISMATCH'); report['imported'] = { sourceId: imported.source.id, artifactVersionId: imported.artifact.id, digest: imported.artifact.digest };
  check(exact(await request<Result>('authorized-source-retrieval', `/sources/${imported.source.id}`, 200)), 'AUTHORIZED_RETRIEVAL_MISMATCH');
  const { artifact } = await request<{ artifact: ArtifactVersion }>('authorized-artifact-retrieval', `/artifacts/${imported.artifact.id}`, 200);
  check(artifact.digest === expectedDigest && Buffer.from(artifact.body).equals(localBytes), 'ARTIFACT_RETRIEVAL_MISMATCH');
  const searchPath = `${endpoint}/search?q=${encodeURIComponent(path)}`;
  const found = await request<{ matches: Array<{ artifactVersionId: string; digest: string }> }>('authorized-search', searchPath, 200);
  check(found.matches.length === 1 && found.matches[0]?.artifactVersionId === imported.artifact.id && found.matches[0].digest === expectedDigest, 'AUTHORIZED_SEARCH_MISMATCH');
  for (const [id, duplicateKey] of [['same-command-replay', key], ['duplicate-import', randomUUID()]] as const) {
    const duplicate = await request<Result>(id, `${endpoint}/github`, 201, input, duplicateKey);
    check(exact(duplicate) && duplicate.source.id === imported.source.id && duplicate.artifact.id === imported.artifact.id, 'DUPLICATE_IMPORT_MISMATCH');
  }
  check((await listEntities(database, 'source-import')).length === 1 && (await listEntities(database, 'artifact')).length === 1, 'DUPLICATE_HISTORY_CREATED');
  checks.push({ id: 'real-api-import-current-retrieval-search-and-idempotent-duplicate', status: 'passed' });
  let before = requests.length;
  await request('outside-path-denied', `${endpoint}/github`, 403, { ...input, path: path === 'docs/unallowlisted-conformance.md' ? 'docs/another-unallowlisted.md' : 'docs/unallowlisted-conformance.md' });
  await login(otherToken);
  await request('outside-audience-source-denied', `/sources/${imported.source.id}`, 403);
  await request('outside-audience-artifact-denied', `/artifacts/${imported.artifact.id}`, 403);
  await request('outside-audience-import-denied', `${endpoint}/github`, 403, input);
  check((await request<{ matches: unknown[] }>('outside-audience-search-empty', searchPath, 200)).matches.length === 0, 'OUTSIDE_AUDIENCE_SEARCH_LEAK');
  check(requests.length === before, 'LOCAL_DENIAL_CONTACTED_GITHUB'); await login(ownerToken);
  checks.push({ id: 'outside-audience-and-path-denied-before-remote-request', status: 'passed' });
  before = requests.length;
  credentialMode = 'generated-invalid';
  try { await request('generated-invalid-credential-denies-retained-source', `/sources/${imported.source.id}`, 403); }
  finally { credentialMode = 'cli'; }
  check(requests.length === before + 1 && requests.at(-1)?.status === 401, 'ACTUAL_GITHUB_401_NOT_OBSERVED');
  check((await listEntities(database, 'source-revocation')).length === 0, 'AUTHENTICATION_FAILURE_CREATED_REVOCATION');
  check(exact(await request<Result>('original-credential-restored', `/sources/${imported.source.id}`, 200)), 'RESTORED_CREDENTIAL_READ_FAILED');
  checks.push({ id: 'actual-github-401-under-invalid-token-substitution-and-safe-recovery', status: 'passed' });
  await request('local-source-revoke', `/sources/${imported.source.id}/revoke`, 200, { reason: 'Synthetic local conformance actor revokes this disposable imported reference. No remote permission is changed.' });
  before = requests.length;
  await request('revoked-source-denied', `/sources/${imported.source.id}`, 403);
  await request('revoked-artifact-denied', `/artifacts/${imported.artifact.id}`, 403);
  await request('revoked-command-replay-denied', `${endpoint}/github`, 403, input, key);
  await request('revoked-new-import-denied', `${endpoint}/github`, 403, input);
  check((await request<{ matches: unknown[] }>('revoked-search-empty', searchPath, 200)).matches.length === 0, 'REVOKED_SEARCH_LEAK');
  check(requests.length === before, 'REVOKED_SOURCE_CONTACTED_GITHUB');
  const retained = await getEntity<ArtifactVersion>(database, 'artifact', imported.artifact.id);
  check(retained?.digest === expectedDigest && hash(retained.body) === expectedDigest && (await listEntities(database, 'source-import')).length === 1 && (await listEntities(database, 'source-revocation')).length === 1, 'REVOKED_HISTORY_NOT_RETAINED');
  check((await listEntities(database, 'run')).length === 0 && (await listEntities(database, 'requirement-acceptance')).length === 0, 'IMPORT_CREATED_EXECUTION_OR_ACCEPTANCE');
  checks.push({ id: 'local-revocation-denies-reads-search-and-reimport-with-immutable-history', status: 'passed' });
  check(!lifetime.aborted, 'LIVE_READ_DEADLINE_OR_INTERRUPTION');
  check(JSON.stringify(await sourceHashes()) === JSON.stringify(measuredSources), 'MEASURED_SOURCE_CHANGED');
  checks.push({ id: 'measured-source-unchanged', status: 'passed' });
} catch (error) {
  // Never print error messages, stacks, causes, response bodies or command errors.
  failureCode = error instanceof VerificationFailure ? error.code : 'UNEXPECTED_VERIFICATION_FAILURE';
} finally {
  credential = '';
  let cleanup = 'passed';
  if (database) {
    try { if (schema) await database.transaction(async sql => { await sql.query("SET LOCAL lock_timeout='5s'"); await sql.query("SET LOCAL statement_timeout='10s'"); await sql.query(`DROP SCHEMA "${schema}" CASCADE`); }); }
    catch { cleanup = 'failed'; failureCode ??= 'OWNED_SCHEMA_CLEANUP_FAILED'; }
    try { await database.close(); } catch { cleanup = 'failed'; failureCode ??= 'DATABASE_CLOSE_FAILED'; }
  } else if (schema && cleanupDatabaseUrl) {
    // createDatabase closes its pool on failed migration, but its newly-created
    // random schema can remain. Drop only that exact owned schema separately.
    try {
      const require = createRequire(new URL('../packages/persistence/package.json', import.meta.url));
      const postgres = require('postgres') as typeof import('../packages/persistence/node_modules/postgres');
      const sql = postgres(cleanupDatabaseUrl, { max: 1, connect_timeout: 5, onnotice: () => {} });
      try { await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { await sql.end({ timeout: 5 }); }
    } catch { cleanup = 'failed'; failureCode ??= 'OWNED_SCHEMA_CLEANUP_FAILED'; }
  }
  if (report) {
    Object.assign(report, { passed: !failureCode, checks, apiOutcomes: outcomes, githubRequests: requests, cleanup: { status: cleanup }, ...(failureCode ? { failureCode } : {}) });
    try { await mkdir(dirname(reportPath), { recursive: true }); await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 }); }
    catch { failureCode ??= 'SAFE_REPORT_WRITE_FAILED'; }
  }
}
console.log(JSON.stringify({ passed: !failureCode, checks: checks.length, githubRequests: requests.length, ...(report ? { report: reportPath } : {}), ...(failureCode ? { failureCode } : {}) }));
if (failureCode) process.exitCode = 1;
