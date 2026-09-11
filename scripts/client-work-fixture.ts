import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from '../apps/api/src/app.js';
import { createRealtimeService } from '../apps/realtime/src/application.js';
import { cedarScope, northstarScope, seed } from '../apps/api/src/seed.js';
import { acceptRequirement } from '../apps/api/tests/fixtures/requirements.js';
import { createHarness } from '../apps/harness/src/bridge.js';
import { HarnessError, type NativeProvider, type NativeTurn } from '../apps/harness/src/types.js';
import { createDatabase, getEntity, putEntity } from '../packages/persistence/src/index.js';
import { ChannelSchema, MembershipSchema, type ArtifactVersion, type HarnessProvider, type SharedDocument, type WorkItem } from '../packages/contracts/src/index.js';

// Explicit browser fixture only: no environment file, database URL, provider key,
// native binary, Git command, installed configuration, or execution worker is used.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env['COFORM_FIXTURE_PORT'] ?? 3101);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('COFORM_FIXTURE_PORT must be an integer from 1024 to 65535.');
const origin = `http://127.0.0.1:${port}`;
const webDistDir = resolve(process.env['COFORM_FIXTURE_WEB_DIST'] ?? join(root, 'apps/web/dist'));
const realtimePort = process.env['COFORM_FIXTURE_REALTIME_PORT'] ? Number(process.env['COFORM_FIXTURE_REALTIME_PORT']) : undefined;
if (realtimePort !== undefined && (!Number.isInteger(realtimePort) || realtimePort < 1024 || realtimePort > 65535 || realtimePort === port)) throw new Error('COFORM_FIXTURE_REALTIME_PORT must be a separate integer port from 1024 to 65535.');
const accessPath = process.env['COFORM_FIXTURE_ACCESS_FILE'] ?? '/tmp/coform-client-work-access.json';
const fixtureId = randomUUID();
const tokens = { alex: randomBytes(32).toString('hex'), jordan: randomBytes(32).toString('hex'), morgan: randomBytes(32).toString('hex') };
const serviceToken = randomBytes(32).toString('hex');
const realtimeToken = randomBytes(32).toString('hex');
const directory = await mkdtemp(join(tmpdir(), 'coform-client-work-'));
const database = await createDatabase({});
let app: Awaited<ReturnType<typeof createApp>> | undefined;
let harness: Awaited<ReturnType<typeof createHarness>> | undefined;
let server: ReturnType<typeof serve> | undefined;
let realtime: ReturnType<typeof createRealtimeService> | undefined;
let accessWritten = false;
let closing: Promise<void> | undefined;

async function close() {
  closing ??= (async () => {
    let failed = false;
    // Keep the API and SQL available until fake invocations report actual stop.
    try { await harness?.close(); } catch { failed = true; }
    try { await realtime?.stop(); } catch { failed = true; }
    if (server) {
      try {
        const stopped = new Promise<void>((resolveClose, reject) => server!.close(error => error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolveClose()));
        if ('closeAllConnections' in server) server.closeAllConnections();
        await stopped;
      } catch { failed = true; }
    }
    try { await database.close(); } catch { failed = true; }
    if (accessWritten) {
      try {
        const saved = JSON.parse(await readFile(accessPath, 'utf8')) as { fixtureId?: string };
        if (saved.fixtureId === fixtureId) await rm(accessPath);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failed = true; }
    }
    try { await rm(directory, { recursive: true, force: true }); } catch { failed = true; }
    if (failed) throw new Error('Fixture cleanup was incomplete');
  })();
  return closing;
}

function checkRunning(turn: NativeTurn) { turn.signal.throwIfAborted(); }
async function runFixture(turn: NativeTurn) {
  checkRunning(turn);
  await turn.onSession(`fixture-native-${turn.session.id}`);
  const childId = `fixture-child:${turn.turnId}`;
  const toolId = `fixture-tool:${turn.turnId}`;
  const common = { turnId: turn.turnId, operation: 'event' as const };
  await turn.emit({ ...common, kind: 'plan', itemId: `fixture-plan:${turn.turnId}`, title: 'Inspect the fixture', text: 'Read the isolated source, review the proposed note, and report the result.', data: { fixture: true, steps: ['Read source', 'Review note', 'Report result'] }, status: 'completed' });
  await turn.emit({ ...common, kind: 'subagent', itemId: childId, title: 'Fixture review agent', text: 'A deterministic nested trace; no additional agent process is launched.', data: { fixture: true, provider: turn.session.provider }, status: 'running' });
  await turn.emit({ ...common, kind: 'reasoning', parentId: childId, itemId: `fixture-reasoning:${turn.turnId}`, title: 'Fixture review notes', text: 'This scripted review checks the local fixture file. It is test data, not a model reasoning trace.', data: { fixture: true }, status: 'completed' });
  const source = await readFile(join(turn.cwd, 'fixture-source.txt'), 'utf8');
  await turn.emit({ ...common, kind: 'tool', parentId: childId, itemId: toolId, title: 'Read fixture source', text: source, data: { fixture: true, tool: 'read_file', path: 'fixture-source.txt', result: source }, status: 'completed' });
  await turn.emit({ ...common, kind: 'assistant', itemId: `fixture-answer:${turn.turnId}`, title: 'Fixture assistant', text: 'Fixture response: ', data: { fixture: true }, status: 'running', operation: 'append' });
  if (/slow/i.test(turn.text)) {
    await turn.emit({ ...common, kind: 'status', title: 'Fixture waiting for interrupt', text: 'This deterministic invocation waits for its abort signal.', data: { fixture: true }, status: 'running' });
    await new Promise<void>((_resolve, reject) => {
      const abort = () => reject(turn.signal.reason ?? new Error('Fixture interrupted'));
      if (turn.signal.aborted) abort(); else turn.signal.addEventListener('abort', abort, { once: true });
    });
  }
  checkRunning(turn);
  let permitted = true;
  if (/approval/i.test(turn.text)) {
    const answer = await turn.approve({ kind: 'file-change', title: 'Approve fixture file change', description: 'Write fixture-note.txt inside this isolated temporary session directory.', data: { fixture: true, path: 'fixture-note.txt', proposedContent: 'The fixture note was reviewed.\n' } });
    permitted = answer.decision === 'approve';
    checkRunning(turn);
  }
  if (permitted) {
    await writeFile(join(turn.cwd, 'fixture-note.txt'), 'The fixture note was reviewed.\n');
    await turn.emit({ ...common, kind: 'file-change', parentId: childId, itemId: `fixture-file:${turn.turnId}`, title: 'Update fixture note', text: 'fixture-note.txt', data: { fixture: true, path: 'fixture-note.txt', diff: '--- /dev/null\n+++ b/fixture-note.txt\n@@ -0,0 +1 @@\n+The fixture note was reviewed.' }, status: 'completed' });
  } else {
    await turn.emit({ ...common, kind: 'status', title: 'Fixture change denied', text: 'The requested fixture file change was not applied.', data: { fixture: true }, status: 'cancelled' });
  }
  await turn.emit({ ...common, kind: 'subagent', itemId: childId, title: 'Fixture review agent', text: 'The deterministic fixture review finished.', data: { fixture: true }, status: 'completed', operation: 'replace' });
  await turn.emit({ ...common, kind: 'assistant', itemId: `fixture-answer:${turn.turnId}`, title: 'Fixture assistant', text: `Fixture response: ${turn.text}`, data: { fixture: true, applied: permitted }, status: 'completed', operation: 'replace' });
  await turn.emit({ ...common, kind: 'usage', title: 'Fixture usage record', text: 'No model was invoked; provider token usage is not measured.', data: { fixture: true, inputTokens: null, outputTokens: null }, status: 'completed' });
}

function provider(providerId: HarnessProvider): NativeProvider {
  const label = providerId === 'codex' ? 'Codex' : 'Claude';
  return {
    status: async () => ({ id: providerId, provider: providerId, name: `${label} fixture subscription`, status: 'ready', accountName: 'Isolated browser fixture', message: 'Deterministic injected provider. No native CLI or paid model is invoked.', modelCatalogStatus: 'available', models: [{ id: 'fixture-model', name: 'Deterministic fixture model', isDefault: true, defaultReasoningEffort: 'low', reasoningEfforts: [{ id: 'low', name: 'Fixture low' }, { id: 'high', name: 'Fixture high' }] }], defaultApprovalPolicy: providerId === 'codex' ? 'untrusted' : 'default', approvalPolicies: providerId === 'codex' ? [{ id: 'untrusted', name: 'Fixture review actions' }, { id: 'on-request', name: 'Fixture workspace access' }] : [{ id: 'default', name: 'Fixture review actions' }, { id: 'acceptEdits', name: 'Fixture file edits' }] }),
    run: runFixture,
    login: async () => ({ initial: { id: `fixture-login-${providerId}`, provider: providerId, status: 'complete', message: 'This isolated fixture is already connected. No external sign-in occurred.' }, cancel: async () => {} }),
  };
}

// The optional full-journey profile prepares real durable records through the
// public human protocol. It does not manufacture accepted artifacts, canonical
// document snapshots, work status transitions, or execution receipts.
async function prepareJourneyRecords() {
  if (!app) throw new Error('The fixture API is not ready');
  const fixtureApp = app;
  const cookies: string[] = [];
  async function read<T>(response: Response): Promise<T> {
    if (!response.ok) throw new Error(`Fixture preparation failed with HTTP ${response.status}`);
    return response.json() as Promise<T>;
  }
  async function login(token: string) {
    const response = await fixtureApp.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    await read(response);
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    if (!cookie?.startsWith('coform_session=')) throw new Error('Fixture preparation did not receive a session');
    cookies.push(cookie);
    return cookie;
  }
  try {
    const alexCookie = await login(tokens.alex);
    const jordanCookie = await login(tokens.jordan);
    const human = (path: string, method: string, body: unknown, cookie = alexCookie) => fixtureApp.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body) });
    const sessionToken = decodeURIComponent(alexCookie.slice('coform_session='.length));
    const canonical = await read<{ revision: number }>(await fixtureApp.request('/api/internal/documents/document-brief/state/initialize', { method: 'POST', headers: { Authorization: `Bearer ${realtimeToken}`, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ sessionToken }) }));
    const accepted = await read<{ document: SharedDocument; artifact: ArtifactVersion }>(await human('/api/documents/document-brief/accept', 'POST', { expectedRevision: canonical.revision }));
    if (!accepted.document.collaborationEnabled || accepted.artifact.documentId !== 'document-brief') throw new Error('The fixture brief was not durably accepted with collaboration enabled');
    const topics = [
      'Keep the campaign objective and its success conditions together so reviewers can assess the same brief.',
      'Separate a saved document from its accepted version. Later edits should remain visible without rewriting the decision.',
      'Preserve the conversation when opening a task, and keep the exact source available during review.',
      'Check the narrow-screen reading experience, including the reply composer and the route back to the latest message.',
      'Use explicit ownership and attributed evidence before making the final customer decision.',
      'Record open questions beside the brief so the next teammate can continue with the same context.',
    ];
    for (let index = 0; index < 36; index++) {
      await read(await human('/api/channels/channel-general/messages', 'POST', { body: `Fixture planning note ${index + 1}. ${topics[index % topics.length]}\n\nThis is human-authored sample conversation for reading-continuity verification; no agent was invoked.` }, index % 2 ? jordanCookie : alexCookie));
    }
    const condition = await acceptRequirement(human, northstarScope.engagementId, { sourceArtifactId: accepted.artifact.id, title: 'Fixture campaign review clarity', condition: 'The campaign review draft names its objective, owner, and explicit approval step.' });
    const reviewTaskIds: string[] = [];
    for (const title of ['Review the campaign approval outline', 'Review the mobile campaign handoff']) {
      const created = await read<{ workItem: WorkItem }>(await human('/api/engagements/eng-northstar/work-items', 'POST', { title: `Fixture: ${title}`, objective: 'Review a human-prepared candidate against the explicitly accepted campaign condition. This is isolated sample data.', assigneeId: 'human-jordan' }));
      const selected = await read<{ workItem: WorkItem }>(await human(`/api/work-items/${created.workItem.id}/requirements`, 'POST', { expectedRevision: created.workItem.revision, requirements: [condition.requirementRef] }));
      const submitted = await read<{ workItem: WorkItem }>(await human('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, title, body: 'Objective: prepare the campaign for review. Owner: the campaign delivery lead. Approval step: an independent reviewer records condition evidence before the customer decision.', mediaType: 'text/plain' }));
      if (submitted.workItem.status !== 'verifying') throw new Error('The fixture candidate did not reach the real review queue');
      reviewTaskIds.push(submitted.workItem.id);
    }
    return { acceptedDocumentId: accepted.document.id, reviewTaskIds, additionalConversationMessages: 36 };
  } finally {
    for (const cookie of cookies) await fixtureApp.request('/api/auth/session', { method: 'DELETE', headers: { Origin: origin, Cookie: cookie } });
  }
}

try {
  await readFile(join(webDistDir, 'index.html'), 'utf8');
  await seed(database);
  await database.transaction(async sql => {
    await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [cedarScope.engagementId]);
    const channel = ChannelSchema.parse(await getEntity(sql, 'channel', 'channel-cedar'));
    await putEntity(sql, 'channel', { ...channel, memberIds: [...channel.memberIds, 'human-alex'] });
    await putEntity(sql, 'membership', MembershipSchema.parse({ id: 'membership-fixture-alex-cedar', actorId: 'human-alex', scope: cedarScope, role: 'admin', channelIds: ['channel-cedar'], revision: 1 }), true);
  });
  const projects = [
    { id: 'northstar-fixture', name: 'Northstar fixture project', rootPath: join(directory, 'northstar'), scope: northstarScope },
    { id: 'cedar-fixture', name: 'Cedar fixture project', rootPath: join(directory, 'cedar'), scope: cedarScope },
  ];
  for (const project of projects) await mkdir(project.rootPath, { recursive: true, mode: 0o700 });
  harness = await createHarness({ directory: join(directory, 'harness'), projects }, {
    providers: { codex: provider('codex'), claude: provider('claude') },
    readBranches: async project => ({ projectId: project.id, branches: [{ name: 'fixture-main', commit: 'a'.repeat(40), current: true }, { name: 'fixture-feature', commit: 'b'.repeat(40), current: false }], currentBranch: 'fixture-main', headCommit: 'a'.repeat(40) }),
    createWorkspace: async (_project, path, selection) => { if (selection && !((selection.branch === 'fixture-main' && selection.baseCommit === 'a'.repeat(40)) || (selection.branch === 'fixture-feature' && selection.baseCommit === 'b'.repeat(40)))) throw new Error('The fixture checkout selection does not match its explicit branch catalog.'); await mkdir(path, { recursive: true, mode: 0o700 }); await writeFile(join(path, 'fixture-source.txt'), 'An isolated source file for client Work browser verification.\n'); },
    authority: async (_request, receipt) => {
      if (!app) throw new Error('Fixture API is not ready');
      const response = await app.request(`/api/internal/harness/attempts/${encodeURIComponent(receipt.attemptId)}/authority`, { headers: { Authorization: `Bearer ${serviceToken}` } });
      if (response.status !== 200) throw new HarnessError(403, 'EXECUTION_REVOKED', 'The actual fixture API denied this attempt.');
      const value = await response.json() as { authorized?: boolean; attemptId?: string; deadlineAt?: string };
      if (value.authorized !== true || value.attemptId !== receipt.attemptId || value.deadlineAt !== receipt.deadlineAt) throw new Error('The actual API returned mismatched authority');
    },
    reportStopped: async receipt => {
      if (!app) throw new Error('Fixture API is not ready');
      const response = await app.request(`/api/internal/harness/attempts/${encodeURIComponent(receipt.attemptId)}/receipt`, { method: 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': `stop:${receipt.attemptId}` }, body: JSON.stringify(receipt) });
      if (response.status !== 200) throw new Error('The actual fixture API did not acknowledge the exact stopped receipt');
    },
    reportWorkProgress: async report => {
      if (!app) throw new Error('Fixture API is not ready');
      const response = await app.request(`/api/internal/harness/attempts/${encodeURIComponent(report.attemptId)}/progress`, { method: 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': `work:${report.attemptId}:${report.sequence}` }, body: JSON.stringify(report) });
      if (response.status !== 200) throw Object.assign(new Error('The actual fixture API did not acknowledge the exact shared task update'), { permanent: [400, 403, 404, 409, 413].includes(response.status) });
    },
  });
  app = await createApp({ database, webOrigin: origin, webDistDir, serviceToken: realtimeToken, sessionTokens: { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan', [tokens.morgan]: 'human-morgan' }, providersConfigured: false,
    executionLimits: { runtimeLimitSeconds: 60_000, generationLimit: 200, concurrencyLimit: 4 },
    harness: { url: 'http://isolated-client-work-harness.invalid', token: serviceToken, request: async request => {
      try { return await harness!.dispatch(request); }
      catch (error) { if (error instanceof HarnessError) return { status: error.status, body: { error: { code: error.code, message: error.message } } }; throw error; }
    } },
  });
  await new Promise<void>((resolveReady, reject) => { server = serve({ fetch: app!.fetch, hostname: '127.0.0.1', port }, () => resolveReady()); server.once('error', reject); });
  let journeySeed: Awaited<ReturnType<typeof prepareJourneyRecords>> | undefined;
  if (realtimePort !== undefined) {
    realtime = createRealtimeService({ apiUrl: origin, serviceToken: realtimeToken, webOrigins: origin, host: '127.0.0.1', port: realtimePort });
    await realtime.start();
    journeySeed = await prepareJourneyRecords();
  }
  await writeFile(accessPath, JSON.stringify({ fixtureId, fixture: true, url: origin, tokens, ...(realtimePort ? { realtimeUrl: `ws://127.0.0.1:${realtimePort}/collaboration`, journeySeed } : {}), projects: projects.map(({ id, name, scope }) => ({ id, name, scope })) }, null, 2), { mode: 0o600, flag: 'wx' });
  accessWritten = true;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void close().then(() => process.exit(0), () => { console.error('Client Work fixture cleanup failed.'); process.exit(1); }); });
  console.log(`Isolated client Work fixture ready at ${origin}. Private access file: ${accessPath}. Deterministic providers only.`);
} catch {
  console.error(`Client Work fixture could not start. Check the built web app, unused port ${port}, and private access-file path. No credentials are logged.`);
  try { await close(); } catch { console.error('Client Work fixture cleanup failed.'); }
  process.exitCode = 1;
}
