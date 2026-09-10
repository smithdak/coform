import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, test, vi } from 'vitest';
import { ensureWorkspace, planWorkspace } from '../src/workspace.js';
import type { captureNative } from '../src/process.js';

const directories: string[] = [];
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'coform-harness-workspace-test-')); directories.push(directory);
  const root = join(directory, 'repo'), common = join(root, '.git'), target = join(directory, 'checkout');
  await mkdir(common, { recursive: true });
  let currentHead = 'a'.repeat(40), targetHead = currentHead, detached = true;
  const capture = vi.fn<typeof captureNative>(async (_binary, args) => {
    if (args.includes('rev-parse')) {
      const path = args[args.indexOf('-C') + 1]!;
      return { code: 0, stdout: `${path}\n${common}\n${path === root ? currentHead : targetHead}\n`, stderr: '' };
    }
    if (args.includes('add')) { targetHead = args.at(-1)!; await mkdir(target); throw new Error('Injected lost Git acknowledgement after checkout'); }
    if (args.includes('list')) return { code: 0, stdout: `worktree ${target}\0HEAD ${targetHead}\0${detached ? 'detached' : 'branch refs/heads/changed'}\0\0`, stderr: '' };
    throw new Error('Unexpected injected Git command');
  });
  const plan = await planWorkspace(root, target, {}, capture);
  return { plan, capture, target, root, changeHead: () => { currentHead = 'b'.repeat(40); }, changeTarget: () => { targetHead = 'c'.repeat(40); }, attach: () => { detached = false; } };
}

test('a saved base survives source advancement and a lost checkout acknowledgement without a second add', async () => {
  const f = await fixture(); f.changeHead();
  await ensureWorkspace(f.plan, {}, f.capture); await ensureWorkspace(f.plan, {}, f.capture);
  const adds = f.capture.mock.calls.filter(call => call[1].includes('add'));
  expect(adds).toHaveLength(1); expect(adds[0]?.[1].at(-1)).toBe('a'.repeat(40));
});
test('a mismatched existing checkout is preserved and cannot be adopted as the saved workspace', async () => {
  const f = await fixture(); await ensureWorkspace(f.plan, {}, f.capture); f.changeTarget();
  await expect(ensureWorkspace(f.plan, {}, f.capture)).rejects.toMatchObject({ code: 'WORKSPACE_UNAVAILABLE' });
  expect(f.capture.mock.calls.filter(call => call[1].includes('add'))).toHaveLength(1);
});
test('an attached worktree or symlink is rejected without a new checkout or destructive repair', async () => {
  const f = await fixture(); await ensureWorkspace(f.plan, {}, f.capture); f.attach();
  await expect(ensureWorkspace(f.plan, {}, f.capture)).rejects.toMatchObject({ code: 'WORKSPACE_UNAVAILABLE' });
  const second = await fixture(); await symlink(second.root, second.target);
  await expect(ensureWorkspace(second.plan, {}, second.capture)).rejects.toMatchObject({ code: 'WORKSPACE_UNAVAILABLE' });
  expect(second.capture.mock.calls.filter(call => call[1].includes('add'))).toHaveLength(0);
});
