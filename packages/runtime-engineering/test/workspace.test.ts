import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile, link, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalEnvironmentLock } from '@coform/delivery';
import { engineeringDigest } from '@coform/domain';
import { engineeringFixture, engineeringRequest, type EngineeringFixture } from '../../domain/src/engineering-fixture.js';
import { createEngineeringWorkspaceStore, runDeterministicEngineeringFixture, type EngineeringWorkspaceConfig } from '../src/index.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
async function setup(options: { observe?: EngineeringWorkspaceConfig['observeDurableBoundary']; fixture?: EngineeringFixture } = {}) {
  const parent = await mkdtemp(join(tmpdir(), 'coform-engineering-')); roots.push(parent);
  const fixture = options.fixture ?? await engineeringFixture();
  const root = join(parent, 'workspaces');
  let current = fixture;
  let toolEffectsAllowed = true;
  const config: EngineeringWorkspaceConfig = { root, withWorkspaceLock: createLocalEnvironmentLock(join(parent, 'locks')),
    loadAuthority: async () => ({ ...structuredClone(current), toolEffectsAllowed }), loadBase: async () => ({ baseCommit: fixture.attempt.baseCommit, files: structuredClone(fixture.files) }),
    now: () => current.now, ...(options.observe ? { observeDurableBoundary: options.observe } : {}) };
  const store = await createEngineeringWorkspaceStore(config);
  const input = async (id: string, action: Parameters<typeof engineeringRequest>[1], supplied = current) => {
    const result = await engineeringRequest(supplied, action); result.request.id = id; return result;
  };
  const read = async (id = 'read') => { const { request, action } = await input(id, { operation: 'repository.readFiles', paths: ['src/client.js'] }); return store.execute(request, action); };
  const edit = async (id = 'edit', content = 'export const label = "Changed";') => input(id, { operation: 'workspace.applyChanges', edits: [{ path: 'src/client.js', expectedDigest: await engineeringDigest(fixture.files[1]!.body), content }] });
  const directory = async () => join(root, (await readdir(root)).find((name) => /^[a-f0-9]{64}$/.test(name))!);
  return { parent, root, fixture, config, store, input, read, edit, directory, freeze: () => { toolEffectsAllowed = false; }, set: (next: EngineeringFixture) => { current = next; } };
}

describe('authorized durable engineering file broker', () => {
  it('executes the explicit fixture against real files, exports an attributed checkpoint, and replays without another edit', async () => {
    const test = await setup();
    const input = { attempt: test.fixture.attempt, tools: test.store, replacements: [{ path: 'src/client.js', content: 'export const label = "Changed";' }] };
    const result = await runDeterministicEngineeringFixture(input);
    expect(result.mode).toBe('fixture'); expect(result.checkpoint.sourceDigest).not.toBe(result.patchArtifact.digest);
    expect(JSON.parse(result.patchArtifact.body).changes).toEqual([{ path: 'src/client.js', expectedDigest: hash(test.fixture.files[1]!.body), content: input.replacements[0]!.content }]);
    const exported = await test.store.exportCheckpoint(result.request, result.action);
    expect(exported.files.find((file) => file.path === 'src/client.js')?.body).toBe(input.replacements[0]!.content);
    test.set({ ...test.fixture, attempt: { ...test.fixture.attempt, checkpointId: result.checkpoint.id, checkpointDigest: result.checkpoint.digest } });
    expect(await test.store.execute(result.request, result.action)).toEqual({ operation: 'workspace.checkpoint', checkpoint: result.checkpoint, patchArtifact: result.patchArtifact });
    expect(await runDeterministicEngineeringFixture(input)).toEqual(result);
    expect((await readdir(join(await test.directory(), 'operations'))).length).toBe(3);
  });
  it('denies revoked, forbidden, and stale requests before source changes', async () => {
    const test = await setup(); await test.read();
    const forbidden = await test.input('forbidden', { operation: 'workspace.applyChanges', edits: [{ path: 'operator/policy.json', expectedDigest: null, content: '{}' }] });
    await expect(test.store.execute(forbidden.request, forbidden.action)).rejects.toMatchObject({ code: 'GRANT_DENIED' });
    const edit = await test.edit(); await test.store.execute(edit.request, edit.action);
    const stale = await test.edit('stale'); await expect(test.store.execute(stale.request, stale.action)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const changed = await test.read('changed'); expect(changed.operation === 'repository.readFiles' && changed.files[0]?.content).toContain('Changed');
    test.set({ ...test.fixture, memberships: [] });
    await expect(test.store.execute(edit.request, edit.action)).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect((await readdir(join(await test.directory(), 'operations'))).length).toBe(3);
  });
  it('serializes two stores with a real cross-process lock and only one stale-anchor edit wins', async () => {
    const test = await setup(); const other = await createEngineeringWorkspaceStore(test.config); await test.read();
    const first = await test.edit('first', 'first'); const second = await test.edit('second', 'second');
    const settled = await Promise.allSettled([test.store.execute(first.request, first.action), other.execute(second.request, second.action)]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
  });
  it('permits immutable checkpoint export but denies new tools after publication freezes source', async () => {
    const test = await setup();
    const result = await runDeterministicEngineeringFixture({ attempt: test.fixture.attempt, tools: test.store, replacements: [{ path: 'src/client.js', content: 'changed' }] });
    test.set({ ...test.fixture, attempt: { ...test.fixture.attempt, checkpointId: result.checkpoint.id, checkpointDigest: result.checkpoint.digest } });
    test.freeze();
    await expect(test.store.exportCheckpoint(result.request, result.action)).resolves.toMatchObject({ checkpoint: result.checkpoint });
    await expect(test.read('after-freeze')).rejects.toMatchObject({ code: 'CHECKPOINT_FROZEN' });
    expect((await readdir(join(await test.directory(), 'operations'))).length).toBe(3);
  });
  it.each(['prepared', 'generation', 'published'] as const)('recovers interruption after %s from the original command without exposing a partial edit', async (boundary) => {
    let armed = false;
    const test = await setup({ observe: async (observed) => { if (armed && observed === boundary) { armed = false; throw new Error('simulated supervisor interruption'); } } });
    await test.read(); const directory = await test.directory(); const before = JSON.parse(await readFile(join(directory, 'current.json'), 'utf8'));
    const edit = await test.edit(); armed = true;
    await expect(test.store.execute(edit.request, edit.action)).rejects.toThrow('simulated supervisor interruption');
    const interrupted = JSON.parse(await readFile(join(directory, 'current.json'), 'utf8'));
    expect(interrupted.sourceDigest === before.sourceDigest).toBe(boundary !== 'published');
    const restarted = await createEngineeringWorkspaceStore({ ...test.config, observeDurableBoundary: async () => undefined });
    const recovered = await restarted.execute(edit.request, edit.action); expect(recovered.operation).toBe('workspace.applyChanges');
    const replay = await restarted.execute(edit.request, edit.action); expect(replay).toEqual(recovered);
    const altered = await test.edit('edit', 'different body'); await expect(restarted.execute(altered.request, altered.action)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it('settles its receipt but withholds read contents when authority is revoked after pointer publication', async () => {
    let revoke = false; let test: Awaited<ReturnType<typeof setup>>;
    test = await setup({ observe: async (boundary) => { if (revoke && boundary === 'published') test.set({ ...test.fixture, memberships: [] }); } });
    revoke = true;
    await expect(test.read()).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    const operation = JSON.parse(await readFile(join(await test.directory(), 'operations', `${hash('read')}.json`), 'utf8'));
    expect(operation.status).toBe('confirmed');
  });
  it('checks the fixed deadline again after loading source and aborts before workspace publication', async () => {
    const test = await setup();
    const store = await createEngineeringWorkspaceStore({ ...test.config, loadBase: async () => {
      test.set({ ...test.fixture, now: test.fixture.attempt.deadlineAt });
      return { baseCommit: test.fixture.attempt.baseCommit, files: test.fixture.files };
    } });
    const read = await test.input('expired', { operation: 'repository.readFiles', paths: ['src/client.js'] });
    await expect(store.execute(read.request, read.action)).rejects.toMatchObject({ code: 'STALE_FENCE' });
    expect(await readdir(test.root)).toEqual([]);
  });
  it('rejects symlink ancestors before creating directories and refuses missing or linked source files', async () => {
    const test = await setup(); const target = join(test.parent, 'target'); await mkdir(target, { mode: 0o700 }); await mkdir(join(target, 'existing'), { mode: 0o700 });
    await symlink(target, join(test.parent, 'link'));
    await expect(createEngineeringWorkspaceStore({ ...test.config, root: join(test.parent, 'link', 'existing', 'new') })).rejects.toMatchObject({ code: 'UNSAFE_STORAGE' });
    expect(await readdir(join(target, 'existing'))).toEqual([]);
    await test.read(); const directory = await test.directory(); const state = JSON.parse(await readFile(join(directory, 'current.json'), 'utf8'));
    const source = join(directory, 'generations', state.sourceDigest, 'files', 'src', 'client.js');
    await link(source, join(test.parent, 'linked'));
    await expect(test.read('linked')).rejects.toMatchObject({ code: 'UNSAFE_STORAGE' });
    await rm(join(test.parent, 'linked')); await rm(join(directory, 'generations', state.sourceDigest, 'files'), { recursive: true });
    await expect(test.read('missing')).rejects.toThrow();
    expect(await readdir(join(directory, 'generations', state.sourceDigest))).toEqual(['manifest.json']);
  });
  it('rejects corrupted checkpoint content during replay and supervisor export', async () => {
    const test = await setup(); const result = await runDeterministicEngineeringFixture({ attempt: test.fixture.attempt, tools: test.store, replacements: [{ path: 'src/client.js', content: 'changed' }] });
    const path = join(await test.directory(), 'operations', `${hash(result.request.id)}.json`);
    const journal = JSON.parse(await readFile(path, 'utf8')); journal.result.patchArtifact.body = 'corrupt-but-valid-JSON-string';
    await writeFile(path, JSON.stringify(journal));
    await expect(test.store.execute(result.request, result.action)).rejects.toMatchObject({ code: 'IMMUTABLE_VERSION' });
    await expect(test.store.exportCheckpoint(result.request, result.action)).rejects.toMatchObject({ code: 'IMMUTABLE_VERSION' });
  });
  it('removes only abandoned atomic replacements after verifying and replaying the canonical receipt', async () => {
    const test = await setup(); await test.read(); const directory = await test.directory();
    const temp = join(directory, 'operations', `${hash('read')}.json.pending-${randomUUID()}`);
    await writeFile(temp, '{partial', { mode: 0o600 });
    await test.read(); expect(await readdir(join(directory, 'operations'))).toEqual([`${hash('read')}.json`]);
    await expect(test.read('next')).resolves.toMatchObject({ operation: 'repository.readFiles' });
  });
  it('binds the base generation into immutable identity and never resets a workspace with missing command history', async () => {
    const test = await setup(); await test.read(); const edit = await test.edit(); await test.store.execute(edit.request, edit.action);
    const directory = await test.directory(); const path = join(directory, 'current.json'); const state = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...state, baseSourceDigest: state.sourceDigest }));
    await expect(test.read('base-corrupt')).rejects.toMatchObject({ code: 'INTEGRITY_FAILURE' });
    await writeFile(path, JSON.stringify(state)); await rm(join(directory, 'operations', `${hash('edit')}.json`));
    await expect(test.read('history-missing')).rejects.toMatchObject({ code: 'INCOMPLETE_WORKSPACE' });
  });
  it('rejects cross-client or worker substitution and cannot create files after pre-abort', async () => {
    const test = await setup(); const read = await test.input('read', { operation: 'repository.readFiles', paths: ['src/client.js'] });
    await expect(test.store.execute({ ...read.request, workerId: 'other-worker' }, read.action)).rejects.toMatchObject({ code: 'STALE_FENCE' });
    await expect(test.store.execute({ ...read.request, scope: { ...read.request.scope, clientId: 'other-client' } }, read.action)).rejects.toMatchObject({ code: 'STALE_FENCE' });
    await expect(test.store.execute(read.request, read.action, AbortSignal.abort(new Error('stopped')))).rejects.toThrow('stopped');
    expect(await readdir(test.root)).toEqual([]);
  });
  it('counts abandoned storage against the allowance and leaves interrupted initialization blocked', async () => {
    const test = await setup(); await test.read(); const directory = await test.directory();
    const orphan = join(directory, 'abandoned.data'); await writeFile(orphan, '', { mode: 0o600 }); await truncate(orphan, 64_000_001);
    const edit = await test.edit(); await expect(test.store.execute(edit.request, edit.action)).rejects.toMatchObject({ code: 'STORAGE_LIMIT' });
    await rm(directory, { recursive: true }); await mkdir(`${directory}.pending`, { mode: 0o700 });
    await expect(test.read()).rejects.toMatchObject({ code: 'INCOMPLETE_WORKSPACE' });
    expect(await readdir(test.root)).toEqual([`${directory.split('/').at(-1)}.pending`]);
  });
  it.each(['generation', 'published'])('recovers after an actual supervisor SIGKILL at %s and kernel lock release', async (boundary) => {
    const test = await setup();
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./crash-driver.ts', import.meta.url)), test.parent, boundary], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; let errors = '';
    child.stdout.on('data', (value: Buffer) => { output += value.toString(); if (output.includes('kill-boundary')) child.kill('SIGKILL'); });
    child.stderr.on('data', (value: Buffer) => { errors += value.toString(); });
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Crash driver timeout: ${errors.slice(0, 1_000)}`)); }, 15_000);
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    });
    expect(exit, errors).toEqual({ code: null, signal: 'SIGKILL' });
    const edit = await test.edit('crash-edit', 'child changed');
    await expect(test.store.execute(edit.request, edit.action)).resolves.toMatchObject({ operation: 'workspace.applyChanges' });
    const read = await test.read('after-kill'); expect(read.operation === 'repository.readFiles' && read.files[0]?.content).toBe('child changed');
  });
});
