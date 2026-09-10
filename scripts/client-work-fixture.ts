import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from '../apps/api/src/app.js';
import { cedarScope, northstarScope, seed } from '../apps/api/src/seed.js';
import { createHarness } from '../apps/harness/src/bridge.js';
import { HarnessError, type NativeProvider, type NativeTurn } from '../apps/harness/src/types.js';
import { createDatabase, getEntity, putEntity } from '../packages/persistence/src/index.js';
import { ChannelSchema, MembershipSchema, type HarnessProvider } from '../packages/contracts/src/index.js';

// Explicit browser fixture only: no environment file, database URL, provider key,
// native binary, Git command, installed configuration, or execution worker is used.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const origin = 'http://127.0.0.1:3101';
const accessPath = '/tmp/coform-client-work-access.json';
const fixtureId = randomUUID();
const tokens = { alex: randomBytes(32).toString('hex'), jordan: randomBytes(32).toString('hex') };
const serviceToken = randomBytes(32).toString('hex');
const directory = await mkdtemp(join(tmpdir(), 'coform-client-work-'));
const database = await createDatabase({});
let app: Awaited<ReturnType<typeof createApp>> | undefined;
let harness: Awaited<ReturnType<typeof createHarness>> | undefined;
let server: ReturnType<typeof serve> | undefined;
let accessWritten = false;
let closing: Promise<void> | undefined;

async function close() {
  closing ??= (async () => {
    let failed = false;
    // Keep the API and SQL available until fake invocations report actual stop.
    try { await harness?.close(); } catch { failed = true; }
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
    status: async () => ({ id: providerId, provider: providerId, name: `${label} fixture subscription`, status: 'ready', accountName: 'Isolated browser fixture', message: 'Deterministic injected provider. No native CLI or paid model is invoked.', models: [{ id: 'fixture-model', name: 'Deterministic fixture model' }] }),
    run: runFixture,
    login: async () => ({ initial: { id: `fixture-login-${providerId}`, provider: providerId, status: 'complete', message: 'This isolated fixture is already connected. No external sign-in occurred.' }, cancel: async () => {} }),
  };
}

try {
  await readFile(join(root, 'apps/web/dist/index.html'), 'utf8');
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
    createWorkspace: async (_project, path) => { await mkdir(path, { recursive: true, mode: 0o700 }); await writeFile(join(path, 'fixture-source.txt'), 'An isolated source file for client Work browser verification.\n'); },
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
  });
  app = await createApp({ database, webOrigin: origin, webDistDir: join(root, 'apps/web/dist'), sessionTokens: { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan' }, providersConfigured: false,
    executionLimits: { runtimeLimitSeconds: 60_000, generationLimit: 200, concurrencyLimit: 4 },
    harness: { url: 'http://isolated-client-work-harness.invalid', token: serviceToken, request: async request => {
      try { return await harness!.dispatch(request); }
      catch (error) { if (error instanceof HarnessError) return { status: error.status, body: { error: { code: error.code, message: error.message } } }; throw error; }
    } },
  });
  await new Promise<void>((resolveReady, reject) => { server = serve({ fetch: app!.fetch, hostname: '127.0.0.1', port: 3101 }, () => resolveReady()); server.once('error', reject); });
  await writeFile(accessPath, JSON.stringify({ fixtureId, fixture: true, url: origin, tokens, projects: projects.map(({ id, name, scope }) => ({ id, name, scope })) }, null, 2), { mode: 0o600, flag: 'wx' });
  accessWritten = true;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void close().then(() => process.exit(0), () => { console.error('Client Work fixture cleanup failed.'); process.exit(1); }); });
  console.log(`Isolated client Work fixture ready at ${origin}. Private access file: ${accessPath}. Deterministic providers only.`);
} catch {
  console.error('Client Work fixture could not start. Check the built web app, unused port 3101, and private access-file path. No credentials are logged.');
  try { await close(); } catch { console.error('Client Work fixture cleanup failed.'); }
  process.exitCode = 1;
}
