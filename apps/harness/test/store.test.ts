import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { HarnessStore, type SessionRecord } from '../src/store.js';

vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

test('streamed appends do not reread growing history; restart validates the retained log once', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-harness-log-test-'));
  try {
    const store = new HarnessStore(directory); await store.initialize();
    const now = new Date().toISOString();
    const record: SessionRecord = { session: { id: 'log-fixture', ownerId: 'fake-human', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' }, title: 'Injected log fixture', provider: 'codex', connectionId: 'codex', projectId: 'fake-project', status: 'idle', revision: 1, createdAt: now, updatedAt: now, lastSequence: 0 }, workspacePath: join(directory, 'unused-workspace'), approvals: [], executionReceipts: [] };
    await mkdir(record.workspacePath); await store.save(record);
    vi.mocked(readFile).mockClear();
    for (let index = 0; index < 100; index++) await store.exclusive(record.session.id, () => store.append(record, { kind: 'provider', title: `Frame ${index}`, operation: 'event', data: { retained: 'x'.repeat(1024), index } }));
    const logReads = () => vi.mocked(readFile).mock.calls.filter(call => String(call[0]).endsWith('/events.jsonl'));
    expect(logReads()).toHaveLength(1);
    const restarted = new HarnessStore(directory); await restarted.initialize();
    expect(logReads()).toHaveLength(2);
    const current = await restarted.load(record.session.id, record.session.ownerId, record.session.scope);
    expect(current.session.lastSequence).toBe(100);
    await restarted.exclusive(current.session.id, () => restarted.append(current, { kind: 'provider', title: 'After restart', operation: 'event' }));
    expect(logReads()).toHaveLength(2);
    expect((await restarted.events(current.session.id)).map(event => event.sequence)).toEqual(Array.from({ length: 101 }, (_, index) => index + 1));
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 15_000);
