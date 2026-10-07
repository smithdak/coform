import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { availableParallelism, cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { serve } from '@hono/node-server';
import { createDatabase, getEntity, listEntities, putEntity } from '../packages/persistence/src/index.js';
import { createApp } from '../apps/api/src/app.js';
import { northstarScope } from '../apps/api/src/seed.js';
import type { Actor, Channel, Membership, MessageRevision, WorkItem } from '../packages/contracts/src/index.js';

// Only an explicitly supplied database is used. Every record lives in a fresh
// schema owned by this invocation, which is dropped even on a failed limit.
const url = process.env['TEST_DATABASE_URL'];
if (!url || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)) throw new Error('Set TEST_DATABASE_URL to a disposable local PostgreSQL instance.');
const schema = `coform_load_${randomUUID().replaceAll('-', '')}`;
const profile = { users: 12, concurrentRequests: 12, roundsPerUser: 20, messages: 1_000, workItems: 200 };
const limits = { p95Ms: 1_000, p99Ms: 2_500, errors: 0 };
const output = resolve(process.env['COFORM_LOAD_REPORT'] ?? 'artifacts/release-load-report.json');
const measuredSources = ['apps/api/src/app.ts', 'apps/api/src/snapshot.ts', 'apps/api/src/workspace-management.ts', 'packages/persistence/src/index.ts', 'scripts/verify-load.ts'];
const fingerprint = async () => Object.fromEntries(await Promise.all(measuredSources.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
const sourceHashes = await fingerprint();
const database = await createDatabase({ url, schema });
let server: ReturnType<typeof serve> | undefined;
const measurements: { operation: string; ms: number; status: number; expectedStatus: number; bytes: number }[] = [];
const syntheticTokens = Object.fromEntries(Array.from({ length: profile.users }, (_, i) => [`load-${randomUUID()}`, `load-person-${i}`]));
try {
  const app = await createApp({ database, sessionTokens: syntheticTokens, webOrigin: 'http://127.0.0.1', providersConfigured: false });
  const channels = await listEntities<Channel>(database, 'channel', northstarScope.engagementId);
  const actors = Object.values(syntheticTokens);
  const timestamp = new Date().toISOString();
  const template = (await getEntity<WorkItem>(database, 'work', 'work-discovery'))!;
  if (!template) throw new Error('The isolated load fixture could not initialize.');
  await database.transaction(async sql => {
    for (const [index, id] of actors.entries()) {
      await putEntity(sql, 'actor', { id, kind: 'human', name: `Load participant ${index + 1}`, role: 'Team member', availability: 'active' } satisfies Actor, true);
      await putEntity(sql, 'membership', { id: `load-membership-${index}`, actorId: id, scope: northstarScope, role: 'member', channelIds: channels.map(channel => channel.id), revision: 1 } satisfies Membership, true);
    }
    for (const channel of channels) await putEntity(sql, 'channel', { ...channel, memberIds: [...channel.memberIds, ...actors] });
    for (let index = 0; index < profile.messages; index++) {
      const id = `load-message-${index}`;
      const message: MessageRevision = { id, scope: northstarScope, channelId: 'channel-general', threadId: id, revision: 1,
        author: { id: actors[index % actors.length]!, kind: 'human' }, body: `Representative project history ${index + 1}: requirements, review notes, and follow-up work.`,
        mentions: index % 10 === 0 ? [actors[(index + 1) % actors.length]!] : [], createdAt: timestamp, causalDepth: 0 };
      await putEntity(sql, 'message', message, true); await putEntity(sql, 'message-revision', { ...message, id: `${id}:1`, messageId: id }, true);
    }
    for (let index = 0; index < profile.workItems; index++) await putEntity(sql, 'work', { ...template, id: `load-work-${index}`, title: `Representative task ${index + 1}`,
      status: 'proposed', assignee: { id: actors[index % actors.length]!, kind: 'human' }, accountableOwner: { id: 'human-alex', kind: 'human' }, createdAt: timestamp, updatedAt: timestamp } satisfies WorkItem, true);
  });
  await new Promise<void>((ready, reject) => {
    server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => ready());
    server.once('error', reject);
  });
  const address = server!.address();
  if (!address || typeof address === 'string') throw new Error('The isolated load server has no TCP address.');
  const origin = `http://127.0.0.1:${address.port}`;
  const cookies: string[] = [];
  for (const token of Object.keys(syntheticTokens)) {
    const response = await fetch(`${origin}/api/auth/session`, { method: 'POST', headers: { Origin: 'http://127.0.0.1', 'Content-Type': 'application/json' }, body: JSON.stringify({ token }), signal: AbortSignal.timeout(10_000) });
    await response.arrayBuffer();
    if (response.status !== 200 || !response.headers.get('set-cookie')) throw new Error('An isolated load participant could not sign in.');
    cookies.push(response.headers.get('set-cookie')!.split(';')[0]!);
  }
  const operations = [
    { name: 'workspace', path: '/api/engagements/eng-northstar', status: 200 },
    { name: 'conversation', path: '/api/channels/channel-general/messages', status: 200 },
    { name: 'inbox', path: '/api/client-spaces/space-northstar/inbox', status: 200 },
    { name: 'post-message', path: '/api/channels/channel-general/messages', status: 201 },
    { name: 'denied-other-client', path: '/api/engagements/eng-cedar', status: 403 },
  ];
  const started = performance.now();
  await Promise.all(cookies.map(async (cookie, participant) => {
    for (let round = 0; round < profile.roundsPerUser; round++) {
      const operation = operations[(round + participant) % operations.length]!;
      const begin = performance.now(); let status = 0; let bytes = 0;
      try {
        const response = await fetch(`${origin}${operation.path}`, { method: operation.status === 201 ? 'POST' : 'GET',
          headers: { Cookie: cookie, Origin: 'http://127.0.0.1', 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
          ...(operation.status === 201 ? { body: JSON.stringify({ body: `Concurrent load update ${participant}:${round}`, mentions: [] }) } : {}), signal: AbortSignal.timeout(30_000) });
        const body = await response.text(); status = response.status; bytes = Buffer.byteLength(body);
        if (operation.status === 403 && body.includes('Cedar')) status = -1;
      } catch { /* Transport failure is retained as status zero, never omitted. */ }
      measurements.push({ operation: operation.name, ms: performance.now() - begin, status, expectedStatus: operation.status, bytes });
    }
  }));
  const elapsedMs = performance.now() - started;
  const percentile = (values: number[], fraction: number) => Math.round(values.toSorted((a, b) => a - b)[Math.max(0, Math.ceil(values.length * fraction) - 1)]!);
  const results = operations.map(operation => {
    const rows = measurements.filter(value => value.operation === operation.name);
    return { operation: operation.name, requests: rows.length, errors: rows.filter(value => value.status !== value.expectedStatus).length,
      p50Ms: percentile(rows.map(value => value.ms), .5), p95Ms: percentile(rows.map(value => value.ms), .95), p99Ms: percentile(rows.map(value => value.ms), .99),
      maxResponseBytes: Math.max(...rows.map(value => value.bytes)) };
  });
  const sourcesUnchanged = JSON.stringify(sourceHashes) === JSON.stringify(await fingerprint());
  const passed = sourcesUnchanged && results.every(result => result.errors === limits.errors && result.p95Ms <= limits.p95Ms && result.p99Ms <= limits.p99Ms);
  const [version] = await database.query<{ version: string }>('SELECT version()');
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({ schemaVersion: 1, recordedAt: new Date().toISOString(), profile, limits, passed, sourceHashes, sourcesUnchanged, durationMs: Math.round(elapsedMs),
    requests: measurements.length, requestsPerSecond: Number((measurements.length / elapsedMs * 1000).toFixed(2)), results,
    environment: { node: process.version, platform: process.platform, architecture: process.arch, availableParallelism: availableParallelism(), cpu: cpus()[0]?.model, memoryBytes: totalmem(), postgres: version?.version },
    limitsOfEvidence: ['Synthetic authenticated users and history in an isolated schema; no installed workspace records.', 'Loopback HTTP and real PostgreSQL; excludes browser rendering, internet latency, OIDC tenant latency, and model execution.', 'This profile does not establish provider spend, agent scheduling fairness, or production capacity.'] }, null, 2) + '\n');
  console.log(JSON.stringify({ passed, requests: measurements.length, results, report: output }));
  if (!passed) process.exitCode = 1;
} finally {
  if (server) {
    const stopped = new Promise<void>((done, reject) => server!.close(error => error ? reject(error) : done()));
    if ('closeAllConnections' in server) server.closeAllConnections();
    await stopped;
  }
  try { await database.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await database.close(); }
}
