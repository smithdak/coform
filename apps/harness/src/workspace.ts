import { lstat, realpath } from 'node:fs/promises';
import { captureNative } from './process.js';
import { HarnessError } from './types.js';
import { HarnessBranchesSchema, type HarnessBranches } from '@coform/contracts';

export interface WorkspacePlan { rootPath: string; commonPath: string; baseCommit: string; path: string }
type Capture = typeof captureNative;
const unavailable = () => new HarnessError(409, 'WORKSPACE_UNAVAILABLE', 'The saved checkout could not be verified. Check the connected repository and its worktree registration before retrying this same request.');
async function identity(path: string, env: NodeJS.ProcessEnv, capture: Capture) {
  const result = await capture('git', ['-C', path, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', 'HEAD^{commit}'], env);
  const [rootPath, commonPath, baseCommit, extra] = result.stdout.trim().split('\n');
  if (result.code !== 0 || !rootPath || !commonPath || !baseCommit || extra || !/^[a-f0-9]{40,64}$/.test(baseCommit)) throw unavailable();
  return { rootPath: await realpath(rootPath), commonPath: await realpath(commonPath), baseCommit };
}
export async function workspaceBranches(rootPath: string, projectId: string, env: NodeJS.ProcessEnv, capture: Capture = captureNative): Promise<HarnessBranches> {
  const source = await identity(await realpath(rootPath), env, capture);
  if (source.rootPath !== await realpath(rootPath)) throw unavailable();
  const result = await capture('git', ['-C', source.rootPath, 'for-each-ref', '--format=%(refname:strip=2)%00%(objectname)%00%(HEAD)', 'refs/heads/'], env);
  if (result.code !== 0) throw unavailable();
  const branches = result.stdout.split('\n').filter(Boolean).map(line => {
    const [name, commit, head, extra] = line.split('\0');
    if (!name || !commit || extra !== undefined) throw unavailable();
    return { name, commit, current: head?.trim() === '*' };
  });
  const currentBranch = branches.find(branch => branch.current)?.name;
  return HarnessBranchesSchema.parse({ projectId, branches, ...(currentBranch ? { currentBranch } : {}), headCommit: source.baseCommit });
}
export async function planWorkspace(rootPath: string, path: string, env: NodeJS.ProcessEnv, capture: Capture = captureNative, selection?: { branch: string; baseCommit: string }): Promise<WorkspacePlan> {
  const source = await identity(await realpath(rootPath), env, capture);
  if (source.rootPath !== await realpath(rootPath)) throw unavailable();
  if (selection) {
    const catalog = await workspaceBranches(rootPath, '', env, capture);
    const branch = catalog.branches.find(branch => branch.name === selection.branch);
    if (!branch || branch.commit !== selection.baseCommit) throw new HarnessError(409, 'BRANCH_CHANGED', 'The selected branch changed or is no longer available. Refresh the branches and review its current commit before creating a session.');
    source.baseCommit = branch.commit;
  }
  return { ...source, path };
}
export async function ensureWorkspace(plan: WorkspacePlan, env: NodeJS.ProcessEnv, capture: Capture = captureNative) {
  const source = await identity(plan.rootPath, env, capture);
  if (source.rootPath !== plan.rootPath || source.commonPath !== plan.commonPath) throw unavailable();
  async function verifyExisting() {
    let info;
    try { info = await lstat(plan.path); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(plan.path) !== plan.path) throw unavailable();
    const target = await identity(plan.path, env, capture);
    if (target.rootPath !== plan.path || target.commonPath !== plan.commonPath || target.baseCommit !== plan.baseCommit) throw unavailable();
    const listed = await capture('git', ['-C', plan.rootPath, 'worktree', 'list', '--porcelain', '-z'], env);
    const exact = listed.stdout.split('\0\0').some(record => {
      const fields = record.split('\0');
      return fields.includes(`worktree ${plan.path}`) && fields.includes(`HEAD ${plan.baseCommit}`) && fields.includes('detached');
    });
    if (listed.code !== 0 || !exact) throw unavailable();
    return true;
  }
  if (await verifyExisting()) return;
  try {
    await capture('git', ['-c', 'core.hooksPath=/dev/null', '-C', plan.rootPath, 'worktree', 'add', '--detach', plan.path, plan.baseCommit], env, 45_000);
  } catch { /* Verify whether Git committed the exact checkout before failing. */ }
  // A timeout may have followed Git's committed registration. Reuse only the
  // exact saved detached checkout, never delete or reset an unexpected path.
  if (!await verifyExisting()) throw unavailable();
}
