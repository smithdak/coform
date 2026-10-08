import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { composeContainerDigest, containerEnvironment, inspectComposeContainer } from '../recovery/inventory-compose.js';
import { type ContainerActivationPlan } from '../release/activation-container.js';
import { removeRecordedFixtureContainer } from './owned-container-cleanup.js';
import type { SubscriptionInstallationRecoveryContext } from './subscription-installation.js';

/** This is deliberately not a production launch receipt. It uses the same
 * compiled authority only after the reviewed clean runner is stopped, adding
 * one explicit, immutable fixture transport mount and NODE_OPTIONS. */
export async function prepareSyntheticRecoveredRunner(input: SubscriptionInstallationRecoveryContext, plan: ContainerActivationPlan) {
  assert.equal(plan.service, 'runner'); assert.equal(plan.release.imageId, input.receipt.imageId);
  const name = `coform-subscription-fixture-${randomUUID()}`, directory = join(input.base, 'restored-responses-fixture');
  await mkdir(directory, { mode: 0o700 });
  await copyFile('scripts/verification/subscription-installation-recovery-preload.ts', join(directory, 'fixture.ts'));
  const apiOrigin = plan.environment['COFORM_API_URL']; assert.ok(apiOrigin);
  await writeFile(join(directory, 'profile.json'), JSON.stringify({ version: 1, phase: 'restored', apiOrigin, maximumResponses: 1 }), { mode: 0o600 });
  const environment = { ...plan.environment, NODE_OPTIONS: '--import tsx --import /coform-subscription-fixture/fixture.ts' };
  assert.equal(plan.environment['NODE_OPTIONS'], undefined);
  const envFile = join(input.base, 'restored-runner.private.env'), cidFile = join(input.base, 'restored-fixture-runner.cid');
  const mounts = [...plan.mounts.map(({ source, target, writable }) => ({ source, target, writable })), { source: directory, target: '/coform-subscription-fixture', writable: false }].sort((a, b) => a.target.localeCompare(b.target));
  let id: string | undefined, authority: string | undefined;
  const bounds = () => ({ deadline: Math.min(input.deadline, Date.now() + 60_000), signal: input.signal });
  async function inspect(cleanup = false) {
    assert.ok(id);
    const actual = await inspectComposeContainer(id, cleanup ? { deadline: Date.now() + 60_000 } : bounds());
    assert.equal(actual.Id, id); assert.equal(actual.Name, '/' + name); assert.equal(actual.Image, plan.release.imageId);
    assert.deepEqual({ ...containerEnvironment(actual) }, environment); assert.deepEqual(actual.Config.Cmd, plan.command);
    assert.equal(actual.Config.User, 'node'); assert.equal(actual.Config.WorkingDir, '/app'); assert.equal(actual.Config.Entrypoint?.length ?? 0, 0);
    assert.equal(actual.Config.Labels?.['coform.fixture.subscription'], plan.digest);
    assert.equal(actual.HostConfig.NetworkMode, 'host'); assert.equal(actual.HostConfig.ReadonlyRootfs, true); assert.equal(actual.HostConfig.Privileged, false);
    assert.deepEqual(actual.HostConfig.RestartPolicy, { Name: 'no', MaximumRetryCount: 0 }); assert.deepEqual(actual.HostConfig.CapDrop, ['ALL']); assert.deepEqual(actual.HostConfig.SecurityOpt, ['no-new-privileges']);
    assert.deepEqual(actual.HostConfig.PortBindings, {}); assert.deepEqual(actual.HostConfig.Tmpfs, { '/tmp': 'rw,noexec,nosuid,nodev,size=16m,mode=1777' });
    assert.deepEqual(actual.Mounts.filter(mount => mount.Type !== 'tmpfs').map(mount => { assert.equal(mount.Type, 'bind'); return { source: mount.Source, target: mount.Destination, writable: mount.RW }; }).sort((a, b) => a.target.localeCompare(b.target)), mounts);
    if (authority) assert.equal(composeContainerDigest(actual), authority);
    return actual;
  }
  async function cleanup() {
    try {
      await removeRecordedFixtureContainer({ name, recordedId: async () => {
        if (id) return id;
        try { const recorded = (await readFile(cidFile, 'utf8')).trim(); assert.match(recorded, /^[a-f0-9]{64}$/); id = recorded; return id; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
      }, docker: async (...args) => ({ stdout: await input.docker(args, true), stderr: '' }), validate: async () => { await inspect(true); } });
    } catch (error) { input.retainForInspection('synthetic-successor-runner-cleanup-unconfirmed'); throw error; }
  }
  async function start() {
    assert.equal(id, undefined, 'A fixture runner is started once, without automatic replay');
    await writeFile(envFile, Object.entries(environment).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}\n`).join(''), { mode: 0o600 });
    try {
      const args = ['create', '--pull', 'never', '--name', name, '--cidfile', cidFile, '--label', `coform.fixture.subscription=${plan.digest}`, '--user', 'node', '--workdir', '/app', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--network', 'host', '--env-file', envFile];
      for (const mount of mounts) args.push('--mount', `type=bind,src=${mount.source},dst=${mount.target}${mount.writable ? '' : ',readonly'}`);
      id = (await input.docker([...args, plan.release.imageId, ...plan.command])).trim(); assert.match(id, /^[a-f0-9]{64}$/);
      assert.equal((await readFile(cidFile, 'utf8')).trim(), id);
      const created = await inspect(); assert.equal(created.State.Status, 'created'); authority = composeContainerDigest(created);
      await input.docker(['start', id]); await inspect();
      return id;
    } finally { await rm(envFile, { force: true }); }
  }
  return { name, start, cleanup, inspect, record: () => ({ name, id, authorityDigest: authority, productionLaunchReceipt: false, adapter: 'declared-synthetic-Responses-only' }) };
}
