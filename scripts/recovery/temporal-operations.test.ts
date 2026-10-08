import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { digest } from '../release/common.js';
import { eventNanoseconds } from '../release/activation-container-guards.js';
import { withRecoveryLocks } from './authorize-targets.js';
import { applyTemporalOperation, initializeTemporalJournal, inspectTemporalOperationJournal, prepareTemporalOperation, resolveTemporalNoEffect, withTemporalWriterBarrier, type TemporalOperationDependencies } from './temporal-operations.js';
import { assertTemporalServiceLaunchAllowed } from './temporal-operation-records.js';
import { assertTemporalContainerPolicy, expectedTemporalHostConfig, type TemporalContainerObservation } from './temporal-operation-container.js';
import { RECOVERY_TEMPORAL_IMAGE } from './activation-temporal-container.js';

const limits = () => ({ deadline: Date.now() + 30_000 });
async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'coform-temporal-protocol-')), staged = join(base, 'staged'), directory = join(base, 'journal');
  await mkdir(staged, { mode: 0o700 }); await mkdir(join(base, 'app'), { mode: 0o700 });
  await writeFile(join(staged, 'ACTIVATION-VERIFIED.json'), '{}\n', { mode: 0o600 });
  const id = 'a'.repeat(64), imageId = 'sha256:' + 'b'.repeat(64), planDigest = 'c'.repeat(64), namespaceId = randomUUID(), generationId = randomUUID();
  let active = true, effects = 0;
  let observation: TemporalContainerObservation = { execution: { containerId: id, createdAt: new Date(Date.now() - 10000).toISOString(), restarted: 0, state: { Status: 'running', Running: true, Paused: false, Restarting: false, Dead: false, Pid: 1234, StartedAt: new Date(Date.now() - 5000).toISOString(), FinishedAt: '0001-01-01T00:00:00Z', ExitCode: 0, Error: '', OOMKilled: false } }, authorityDigest: 'd'.repeat(64), sqlite: { identity: '1:2:3', uid: process.getuid!(), mode: 0o100600 }, imageId };
  let events = [{ id: 'e'.repeat(64), action: 'die', timeNano: String(BigInt(Date.now() - 1000) * 1000000n) }];
  const current = { planDigest, evidence: { temporal: { containerId: id, imageId, namespaceId } }, plan: { request: { staged }, replacement: { generationId, controlDirectory: join(base, 'control') }, application: { directory: join(base, 'app') }, sourceConfiguration: { roots: [] } } } as unknown as Awaited<ReturnType<NonNullable<TemporalOperationDependencies['authority']>>>;
  const deps: TemporalOperationDependencies = {
    authority: async (_staged, _limits, options) => { if (options?.requireActive !== false && !active) throw new Error('retired generation'); return current; },
    inspect: async () => structuredClone(observation), writers: async () => {},
    namespace: async () => ({ namespaceId, namespace: 'coform-recovery-' + generationId, planDigest, retentionSeconds: 86400, workflowsObserved: '2' }),
    events: async () => structuredClone(events),
    effect: async action => {
      effects++;
      observation.execution.state = { ...observation.execution.state, Status: action === 'stop' ? 'exited' : 'running', Running: action === 'reopen', Pid: action === 'stop' ? 0 : 5678, ...(action === 'stop' ? { FinishedAt: new Date().toISOString() } : { StartedAt: new Date().toISOString() }) };
      events.push({ id, action: action === 'stop' ? 'die' : 'start', timeNano: String(eventNanoseconds(action === 'stop' ? observation.execution.state.FinishedAt : observation.execution.state.StartedAt)) });
    },
  };
  const prepare = (action: 'stop' | 'reopen') => prepareTemporalOperation({ version: 1, staged, directory, action, reviewer: 'fixture operator' }, limits(), deps);
  const apply = (acceptedPlanDigest: string, faults: TemporalOperationDependencies = {}) => applyTemporalOperation({ directory, acceptedPlanDigest, quiesced: true }, limits(), { ...deps, ...faults });
  return { base, staged, directory, deps, prepare, apply, effects: () => effects, retire: () => { active = false; }, change: (value: Partial<TemporalContainerObservation>) => { observation = { ...observation, ...value }; }, evict: () => { events = [{ id: 'f'.repeat(64), action: 'die', timeNano: String(BigInt(Date.now()) * 1000000n) }]; } };
}

test('lost committed stop and reopen responses observe one exact effect and keep nonempty namespace history', async () => {
  const f = await fixture();
  try {
    const stop = await f.prepare('stop');
    await assert.rejects(inspectTemporalOperationJournal(f.staged, limits(), f.deps), /pending/);
    await assert.rejects(assertTemporalServiceLaunchAllowed(f.staged, limits()), /pending or stopped/);
    await assert.rejects(f.apply(stop.digest, { afterEffect: async () => { throw new Error('lost stop response'); } }), /lost stop/);
    assert.equal(f.effects(), 1);
    const stopped = await f.apply(stop.digest); assert.equal(stopped.execution.state.Status, 'exited'); assert.equal(f.effects(), 1);
    assert.equal((await inspectTemporalOperationJournal(f.staged, limits(), f.deps))?.execution.state.Status, 'exited');
    const reopen = await f.prepare('reopen');
    await assert.rejects(f.apply(reopen.digest, { afterEffect: async () => { throw new Error('lost reopen response'); } }), /lost reopen/);
    const running = await f.apply(reopen.digest); assert.equal(f.effects(), 2); assert.equal(running.namespace?.workflowsObserved, '2');
    f.evict(); assert.equal((await f.apply(reopen.digest)).digest, running.digest); assert.equal(f.effects(), 2);
    await assertTemporalServiceLaunchAllowed(f.staged, limits());
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('journal initialization is observable before stopping live optional supervisors and creates no operation', async () => {
  const f = await fixture();
  try {
    const input = { version: 1 as const, staged: f.staged, directory: f.directory, reviewer: 'fixture operator' };
    const binding = await initializeTemporalJournal(input, limits(), { ...f.deps, writers: async () => { throw new Error('writers are intentionally live'); } });
    assert.equal((await initializeTemporalJournal(input, limits(), f.deps)).digest, binding.digest);
    const inspection = await inspectTemporalOperationJournal(f.staged, limits(), f.deps);
    assert.equal(inspection?.receiptDigest, null); assert.equal(inspection?.execution.state.Status, 'running'); assert.equal(f.effects(), 0);
    await assertTemporalServiceLaunchAllowed(f.staged, limits());
    const stop = await f.prepare('stop'); assert.equal(stop.sequence, 1); await f.apply(stop.digest);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('pre-effect interruption requires exact zero-start proof and a newly reviewed plan', async () => {
  const f = await fixture();
  try {
    await f.apply((await f.prepare('stop')).digest);
    const reopen = await f.prepare('reopen');
    await assert.rejects(f.apply(reopen.digest, { afterIntent: async () => { throw new Error('before Docker'); } }), /before Docker/);
    await assert.rejects(f.apply(reopen.digest), /remains uncertain/); assert.equal(f.effects(), 1);
    const closed = await resolveTemporalNoEffect({ directory: f.directory, acceptedPlanDigest: reopen.digest, quiesced: true }, limits(), f.deps);
    assert.equal(closed.outcome, 'not-performed'); assert.equal(f.effects(), 1);
    const next = await f.prepare('reopen'); assert.notEqual(next.digest, reopen.digest); assert.equal(next.previousReceiptDigest, closed.digest);
    await f.apply(next.digest); assert.equal(f.effects(), 2);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('quiet maintenance still uses the complete bounded retained cursor rather than a recent-time cutoff', async () => {
  const f = await fixture();
  try {
    await f.apply((await f.prepare('stop')).digest); const plan = await f.prepare('reopen');
    let initialQuery: string | undefined;
    const inspectEvents: NonNullable<TemporalOperationDependencies['events']> = async (since, bounds) => {
      initialQuery ??= since;
      // Simulate a daemon whose retained events all predate a one-minute cutoff.
      if (since.includes('T')) return [];
      return f.deps.events!(since, bounds);
    };
    const receipt = await f.apply(plan.digest, { events: inspectEvents });
    assert.equal(initialQuery, '0'); assert.equal(receipt.execution.state.Status, 'running');
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('uncertain start with evicted history never repeats, resolves, or enters backup inventory', async () => {
  const f = await fixture();
  try {
    await f.apply((await f.prepare('stop')).digest); const plan = await f.prepare('reopen');
    await assert.rejects(f.apply(plan.digest, { afterEffect: async () => { throw new Error('lost response'); } }), /lost response/);
    f.evict(); await assert.rejects(f.apply(plan.digest), /cursor is no longer retained/);
    await assert.rejects(resolveTemporalNoEffect({ directory: f.directory, acceptedPlanDigest: plan.digest, quiesced: true }, limits(), f.deps), /changed/);
    await assert.rejects(inspectTemporalOperationJournal(f.staged, limits(), f.deps), /pending/); assert.equal(f.effects(), 2);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('retired generation can stop and inspect, but cannot reopen; authority drift never gains another effect', async () => {
  const f = await fixture();
  try {
    const stop = await f.prepare('stop'); f.retire(); await f.apply(stop.digest);
    await inspectTemporalOperationJournal(f.staged, limits(), f.deps);
    await assert.rejects(f.prepare('reopen'), /retired/);
    f.change({ authorityDigest: 'f'.repeat(64) }); await assert.rejects(f.apply(stop.digest), /authority/); assert.equal(f.effects(), 1);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('retirement after accepted reopen intent but before Docker cannot reach the effect site', async () => {
  const f = await fixture();
  try {
    await f.apply((await f.prepare('stop')).digest); const reopen = await f.prepare('reopen');
    await assert.rejects(f.apply(reopen.digest, { afterIntent: async () => { f.retire(); } }), /retired/);
    assert.equal(f.effects(), 1); await assert.rejects(f.apply(reopen.digest), /retired/);
    await assert.rejects(inspectTemporalOperationJournal(f.staged, limits(), f.deps), /pending/);
  } finally { await rm(f.base, { recursive: true, force: true }); }
});

test('Temporal barrier excludes a supported launcher until operation observation finishes', async () => {
  const f = await fixture(), launcher = join(f.base, 'runner-launch'); await mkdir(launcher, { mode: 0o700 }); await mkdir(f.directory, { mode: 0o700 });
  await writeFile(join(f.staged, 'CONTAINER-SELECTED-runner.json'), JSON.stringify({ directory: launcher }), { mode: 0o600 });
  let unlock!: () => void, atBarrier!: () => void, launched = false;
  const held = new Promise<void>(resolve => { atBarrier = resolve; }), release = new Promise<void>(resolve => { unlock = resolve; });
  try {
    const controlling = withTemporalWriterBarrier(f.staged, f.directory, limits(), async () => { atBarrier(); await release; });
    await held;
    const launching = withRecoveryLocks([join(launcher, 'container.lock')], async () => { launched = true; }, limits());
    await setTimeout(100); assert.equal(launched, false); unlock(); await controlling; await launching; assert.equal(launched, true);
  } finally { unlock(); await rm(f.base, { recursive: true, force: true }); }
});

test('complete supported Docker policy rejects extra capabilities, mounts, environment and unknown host settings', () => {
  const containerId = 'a'.repeat(64), imageId = 'sha256:' + 'b'.repeat(64), generationId = randomUUID();
  const binding = { name: 'coform-recovery-' + generationId, directory: '/tmp/private-temporal', directoryIdentity: '1:2', address: '127.0.0.1:17233', generationId, operationId: randomUUID(), planDigest: 'c'.repeat(64) };
  const imageConfig = { Env: ['PATH=/bin'], Entrypoint: ['temporal'], WorkingDir: '/', Labels: { source: 'pinned image' } }, uid = process.getuid!(), gid = process.getgid!();
  const actual = { Id: containerId, Name: '/' + binding.name, Image: imageId, Created: '2026-01-01T00:00:00Z', RestartCount: 0, State: { Status: 'running', Running: true, Paused: false, Restarting: false, Dead: false, Pid: 123, StartedAt: '2026-01-01T00:01:00Z', FinishedAt: '0001-01-01T00:00:00Z' },
    Config: { Hostname: containerId.slice(0, 12), Domainname: '', User: `${uid}:${gid}`, AttachStdin: false, AttachStdout: true, AttachStderr: true, ExposedPorts: { '7233/tcp': {} }, Tty: false, OpenStdin: false, StdinOnce: false, Env: ['USER=coform-recovery', ...imageConfig.Env], Cmd: ['--disable-config-file', '--disable-config-env', 'server', 'start-dev', '--ip', '0.0.0.0', '--db-filename', '/recovery/temporal.db', '--headless'], Image: RECOVERY_TEMPORAL_IMAGE, Volumes: null, WorkingDir: '/', Entrypoint: ['temporal'], Labels: { ...imageConfig.Labels, 'coform.recovery.plan': binding.planDigest, 'coform.recovery.operation': binding.operationId, 'coform.recovery.generation': generationId } },
    HostConfig: expectedTemporalHostConfig(binding, 'host', null, []), Mounts: [{ Type: 'bind', Source: binding.directory, Destination: '/recovery', RW: true, Propagation: 'rprivate' }], NetworkSettings: { Networks: { bridge: { Aliases: null, DriverOpts: null } } } };
  const input = { binding, containerId, imageId, imageConfig, uid, gid }; assertTemporalContainerPolicy(actual, input);
  for (const field of Object.keys(actual.HostConfig)) {
    const changed = structuredClone(actual) as typeof actual & { HostConfig: Record<string, unknown> }; changed.HostConfig[field] = { unexpected: true };
    assert.throws(() => assertTemporalContainerPolicy(changed, input), /policy|configuration|unsupported|complete/);
  }
  assert.throws(() => assertTemporalContainerPolicy({ ...actual, HostConfig: { ...actual.HostConfig, FuturePrivilege: true } }, input), /complete/);
  assert.throws(() => assertTemporalContainerPolicy({ ...actual, Config: { ...actual.Config, Env: [...actual.Config.Env, 'EVIL=1'] } }, input), /complete/);
  const docker28 = { ...actual, Config: { ...actual.Config, OnBuild: null }, HostConfig: { ...actual.HostConfig, OomKillDisable: null, MaskedPaths: ['/proc/asound', '/proc/acpi', '/proc/interrupts', '/proc/kcore', '/proc/keys', '/proc/latency_stats', '/proc/timer_list', '/proc/timer_stats', '/proc/sched_debug', '/proc/scsi', '/sys/firmware', '/sys/devices/virtual/powercap'] } };
  const modernObservation = assertTemporalContainerPolicy(actual, input), legacyObservation = assertTemporalContainerPolicy(docker28, input);
  assert.notEqual(modernObservation.authorityDigest, legacyObservation.authorityDigest, 'accepted stock representations retain their distinct raw authority');
  assert.notEqual(assertTemporalContainerPolicy({ ...actual, Config: docker28.Config }, input).authorityDigest, modernObservation.authorityDigest, 'OnBuild null remains distinct from omitted metadata');
  assert.notEqual(assertTemporalContainerPolicy({ ...actual, HostConfig: { ...actual.HostConfig, OomKillDisable: null } }, input).authorityDigest, modernObservation.authorityDigest, 'unspecified OOM policy remains distinct from explicit false');
  assert.notEqual(assertTemporalContainerPolicy({ ...actual, HostConfig: { ...actual.HostConfig, MaskedPaths: [...actual.HostConfig.MaskedPaths].reverse() } }, input).authorityDigest, modernObservation.authorityDigest, 'even order-only changes remain bound by the retained raw authority');
  for (const paths of [docker28.HostConfig.MaskedPaths.slice(1), [...docker28.HostConfig.MaskedPaths, '/private/additional-mask'], [...docker28.HostConfig.MaskedPaths.slice(1), docker28.HostConfig.MaskedPaths[1]], [...docker28.HostConfig.MaskedPaths.slice(1), null]]) {
    assert.throws(() => assertTemporalContainerPolicy({ ...docker28, HostConfig: { ...docker28.HostConfig, MaskedPaths: paths } }, input), /HostConfig\.MaskedPaths/);
  }
  assert.throws(() => assertTemporalContainerPolicy({ ...docker28, HostConfig: { ...docker28.HostConfig, OomKillDisable: true } }, input), /HostConfig\.OomKillDisable/);
  for (const OnBuild of [[], ['RUN unapproved'], false]) assert.throws(() => assertTemporalContainerPolicy({ ...docker28, Config: { ...docker28.Config, OnBuild } }, input), /Config\.OnBuild/);
  assert.throws(() => assertTemporalContainerPolicy({ ...actual, HostConfig: { ...actual.HostConfig, Init: false } }, input), /HostConfig\.Init/);
  const privateValue = 'private-example-do-not-disclose';
  assert.throws(() => assertTemporalContainerPolicy({ ...actual,
    Config: { ...actual.Config, Env: [...actual.Config.Env, `TOKEN=${privateValue}`], [privateValue]: true },
    HostConfig: { ...actual.HostConfig, OomKillDisable: true, Mounts: [{ Source: `/private/${privateValue}` }] },
  }, input), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /Config\.Env/);
    assert.match(error.message, /Config\.<unexpected-field>/);
    assert.match(error.message, /HostConfig\.OomKillDisable/);
    assert.match(error.message, /HostConfig\.Mounts/);
    assert.equal(error.message.includes(privateValue), false);
    return true;
  });
  const missingPolicyField: Record<string, unknown> = structuredClone(actual.HostConfig);
  delete missingPolicyField['CpuRealtimePeriod'];
  assert.throws(() => assertTemporalContainerPolicy({ ...actual, HostConfig: missingPolicyField }, input), /HostConfig\.CpuRealtimePeriod/);
  assert.throws(() => assertTemporalContainerPolicy({ ...actual, Id: 'f'.repeat(64) }, input), /complete/);
  assert.equal(digest(actual.HostConfig), digest(expectedTemporalHostConfig(binding, 'host', null, [])));
});
