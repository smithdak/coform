import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { bounded, command, digest, type Limits } from '../release/common.js';
import { canonical } from './archive.js';
import { LOCAL_RECOVERY_DOCKER } from './docker-transport.js';
import { RECOVERY_TEMPORAL_IMAGE, RecoveryTemporalContainerSchema, type RecoveryTemporalContainer } from './activation-temporal-container.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const TemporalExecutionSchema = z.strictObject({
  containerId: hash, createdAt: z.string(), restarted: z.literal(0),
  state: z.object({ Status: z.enum(['running', 'exited']), Running: z.boolean(), Paused: z.literal(false), Restarting: z.literal(false), Dead: z.literal(false), Pid: z.number().int().nonnegative(), StartedAt: z.string(), FinishedAt: z.string() }).passthrough(),
});
export type TemporalExecution = z.infer<typeof TemporalExecutionSchema>;
export const TemporalSqliteIdentitySchema = z.strictObject({ identity: z.string(), uid: z.number().int(), mode: z.number().int() });
export type TemporalSqliteIdentity = z.infer<typeof TemporalSqliteIdentitySchema>;
export type TemporalContainerObservation = { execution: TemporalExecution; authorityDigest: string; sqlite: TemporalSqliteIdentity; imageId: string };
export const temporalDocker = (args: string[], limits: Limits) => command('docker', [...LOCAL_RECOVERY_DOCKER, ...args], { ...limits, deadline: Math.min(limits.deadline, Date.now() + 30_000) }, { maximum: 2_000_000 });

const masked = ['/proc/acpi', '/proc/asound', '/proc/interrupts', '/proc/kcore', '/proc/keys', '/proc/latency_stats', '/proc/sched_debug', '/proc/scsi', '/proc/timer_list', '/proc/timer_stats', '/sys/devices/virtual/powercap', '/sys/firmware'];
const readonly = ['/proc/bus', '/proc/fs', '/proc/irq', '/proc/sys', '/proc/sysrq-trigger'];
function supportedMaskedPaths(value: unknown): value is string[] {
  // Docker 28 lists this same stock set in a different order:
  // https://github.com/moby/moby/blob/v28.0.4/oci/defaults.go#L190-L204
  // Missing, duplicate, additional, or non-string entries remain unsupported.
  return Array.isArray(value) && value.length === masked.length && new Set(value).size === masked.length && value.every(path => typeof path === 'string' && masked.includes(path));
}
/** Enumerate the complete supported Docker policy. Unknown keys fail closed;
 * an operator cannot bless additional mounts, capabilities, namespaces or devices
 * merely by recording whatever happens to be installed. */
export function expectedTemporalHostConfig(binding: RecoveryTemporalContainer, cgroupns: 'host' | 'private', dns: null | [], ulimits: null | []) {
  return {
    Binds: null, ContainerIDFile: '', LogConfig: { Type: 'json-file', Config: {} }, NetworkMode: 'bridge',
    PortBindings: { '7233/tcp': [{ HostIp: '127.0.0.1', HostPort: binding.address.split(':')[1] }] },
    RestartPolicy: { Name: 'no', MaximumRetryCount: 0 }, AutoRemove: false, VolumeDriver: '', VolumesFrom: null,
    ConsoleSize: [0, 0], CapAdd: null, CapDrop: null, CgroupnsMode: cgroupns, Dns: dns, DnsOptions: [], DnsSearch: [], ExtraHosts: null, GroupAdd: null,
    IpcMode: 'private', Cgroup: '', Links: null, OomScoreAdj: 0, PidMode: '', Privileged: false, PublishAllPorts: false, ReadonlyRootfs: false,
    SecurityOpt: null, UTSMode: '', UsernsMode: '', ShmSize: 67108864, Runtime: 'runc', Isolation: '', CpuShares: 0,
    Memory: 536870912, NanoCpus: 1_000_000_000, CgroupParent: '', BlkioWeight: 0, BlkioWeightDevice: [], BlkioDeviceReadBps: [], BlkioDeviceWriteBps: [], BlkioDeviceReadIOps: [], BlkioDeviceWriteIOps: [],
    CpuPeriod: 0, CpuQuota: 0, CpuRealtimePeriod: 0, CpuRealtimeRuntime: 0, CpusetCpus: '', CpusetMems: '', Devices: [], DeviceCgroupRules: null, DeviceRequests: null,
    MemoryReservation: 0, MemorySwap: 1073741824, MemorySwappiness: null, OomKillDisable: false, PidsLimit: null, Ulimits: ulimits,
    CpuCount: 0, CpuPercent: 0, IOMaximumIOps: 0, IOMaximumBandwidth: 0,
    Mounts: [{ Type: 'bind', Source: binding.directory, Target: '/recovery' }], MaskedPaths: masked, ReadonlyPaths: readonly,
  };
}
const inspectSchema = z.object({
  Id: hash, Name: z.string(), Image: z.string(), Created: z.string(), RestartCount: z.number(), State: z.record(z.string(), z.unknown()),
  Config: z.record(z.string(), z.unknown()), HostConfig: z.record(z.string(), z.unknown()), Mounts: z.array(z.record(z.string(), z.unknown())),
  NetworkSettings: z.object({ Networks: z.record(z.string(), z.record(z.string(), z.unknown())) }),
});
function policyDifferences(prefix: string, actual: Record<string, unknown>, expected: Record<string, unknown>, diagnosticOnlyFields: readonly string[]): string[] {
  // Only static, locally defined field names are disclosed. Values and unknown
  // remote field names may contain credentials or private paths.
  const differences = Object.keys(expected).filter(key => !Object.hasOwn(actual, key) || digest(actual[key]) !== digest(expected[key])).map(key => `${prefix}.${key}`);
  differences.push(...diagnosticOnlyFields.filter(key => Object.hasOwn(actual, key) && !Object.hasOwn(expected, key)).map(key => `${prefix}.${key}`));
  if (Object.keys(actual).some(key => !Object.hasOwn(expected, key) && !diagnosticOnlyFields.includes(key))) differences.push(`${prefix}.<unexpected-field>`);
  return differences;
}
export function assertTemporalContainerPolicy(raw: unknown, input: { binding: RecoveryTemporalContainer; containerId: string; imageId: string; imageConfig: Record<string, unknown>; uid: number; gid: number }) {
  const actual = inspectSchema.parse(raw), { binding } = input, host = actual.HostConfig;
  const cgroupns = host['CgroupnsMode'];
  if (!['host', 'private'].includes(String(cgroupns)) || host['Dns'] !== null && digest(host['Dns']) !== digest([]) || host['Ulimits'] !== null && digest(host['Ulimits']) !== digest([])) throw new Error('Temporal container uses an unsupported Docker host policy');
  const expectedHost = {
    ...expectedTemporalHostConfig(binding, cgroupns as 'host' | 'private', host['Dns'] as null | [], host['Ulimits'] as null | []),
    // Docker 28 uses a nullable *bool; unspecified and false both leave the
    // kernel OOM killer enabled. True and every other representation fail.
    // https://github.com/moby/moby/blob/v28.0.4/daemon/daemon_unix.go#L349-L352
    // https://github.com/moby/moby/blob/v28.0.4/daemon/daemon_unix.go#L439-L445
    OomKillDisable: host['OomKillDisable'] === null ? null : false,
    MaskedPaths: supportedMaskedPaths(host['MaskedPaths']) ? host['MaskedPaths'] : masked,
  };
  const image = z.object({ Env: z.array(z.string()), Entrypoint: z.array(z.string()), WorkingDir: z.string(), Labels: z.record(z.string(), z.string()) }).parse(input.imageConfig);
  const expectedConfig = {
    Hostname: input.containerId.slice(0, 12), Domainname: '', User: `${input.uid}:${input.gid}`, AttachStdin: false, AttachStdout: true, AttachStderr: true,
    ExposedPorts: { '7233/tcp': {} }, Tty: false, OpenStdin: false, StdinOnce: false,
    Env: ['USER=coform-recovery', ...image.Env],
    Cmd: ['--disable-config-file', '--disable-config-env', 'server', 'start-dev', '--ip', '0.0.0.0', '--db-filename', '/recovery/temporal.db', '--headless'],
    Image: RECOVERY_TEMPORAL_IMAGE, Volumes: null, WorkingDir: image.WorkingDir, Entrypoint: image.Entrypoint,
    Labels: { ...image.Labels, 'coform.recovery.plan': binding.planDigest, 'coform.recovery.operation': binding.operationId, 'coform.recovery.generation': binding.generationId },
    // Docker 28 emits this unused build metadata as null; newer versions omit
    // it. No build instructions (including an empty array) are adopted here.
    // https://github.com/moby/moby/blob/v28.0.4/api/types/container/config.go#L62
    ...(actual.Config['OnBuild'] === null ? { OnBuild: null } : {}),
  };
  const networks = Object.entries(actual.NetworkSettings.Networks);
  // Optional/legacy keys absent from the expected shape are named only to
  // explain a refusal; this diagnostic list grants no additional allowance.
  const differences = [
    ...policyDifferences('Config', actual.Config, expectedConfig, ['Healthcheck', 'ArgsEscaped', 'NetworkDisabled', 'MacAddress', 'OnBuild', 'StopSignal', 'StopTimeout', 'Shell']),
    ...policyDifferences('HostConfig', host, expectedHost, ['Annotations', 'KernelMemory', 'KernelMemoryTCP', 'StorageOpt', 'Tmpfs', 'Sysctls', 'Init']),
  ];
  if (actual.Id !== input.containerId || actual.Image !== input.imageId || actual.Name !== '/' + binding.name) differences.push('Identity');
  if (actual.Mounts.length !== 1 || actual.Mounts[0]!['Type'] !== 'bind' || actual.Mounts[0]!['Source'] !== binding.directory || actual.Mounts[0]!['Destination'] !== '/recovery' || actual.Mounts[0]!['RW'] !== true || actual.Mounts[0]!['Propagation'] !== 'rprivate') differences.push('Mounts');
  if (networks.length !== 1 || networks[0]![0] !== 'bridge' || networks[0]![1]['Aliases'] !== null || networks[0]![1]['DriverOpts'] !== null) differences.push('NetworkSettings');
  if (differences.length) throw new Error(`Temporal container differs from the complete supported image, process, network or host policy: ${differences.join(', ')}`);
  const execution = TemporalExecutionSchema.parse({ containerId: actual.Id, createdAt: actual.Created, restarted: actual.RestartCount, state: actual.State });
  if (execution.state.Running !== (execution.state.Status === 'running') || execution.state.Status === 'exited' && execution.state.Pid !== 0 || execution.state.Status === 'running' && execution.state.Pid <= 0) throw new Error('Temporal execution state is inconsistent');
  return { execution, authorityDigest: digest({ Id: actual.Id, Name: actual.Name, Image: actual.Image, Config: actual.Config, HostConfig: host, Mounts: actual.Mounts }), imageId: actual.Image };
}
export async function inspectTemporalOperationContainer(bindingInput: RecoveryTemporalContainer, expected: { containerId: string; imageId: string }, limits: Limits): Promise<TemporalContainerObservation> {
  bounded(limits); const binding = RecoveryTemporalContainerSchema.parse(bindingInput);
  await canonical(binding.directory, true); const directory = await lstat(binding.directory);
  if (`${directory.dev}:${directory.ino}` !== binding.directoryIdentity || directory.uid !== process.getuid?.() || directory.mode & 0o077) throw new Error('Activated Temporal directory identity or private ownership changed');
  const file = join(binding.directory, 'temporal.db'); await canonical(file);
  const sqlite = await lstat(file);
  if (!sqlite.isFile() || sqlite.nlink !== 1 || sqlite.uid !== process.getuid?.() || sqlite.mode & 0o022 || sqlite.birthtimeMs <= 0) throw new Error('Activated Temporal SQLite identity or ownership is unsupported');
  const image = z.array(z.object({ Id: z.literal(expected.imageId), Config: z.record(z.string(), z.unknown()) })).length(1).parse(JSON.parse((await temporalDocker(['image', 'inspect', RECOVERY_TEMPORAL_IMAGE], limits)).toString()))[0]!;
  const actual = z.array(z.unknown()).length(1).parse(JSON.parse((await temporalDocker(['inspect', '--type', 'container', expected.containerId], limits)).toString()))[0];
  const observed = assertTemporalContainerPolicy(actual, { binding, ...expected, imageConfig: image.Config, uid: process.getuid!(), gid: process.getgid!() });
  bounded(limits);
  return { ...observed, sqlite: { identity: `${sqlite.dev}:${sqlite.ino}:${sqlite.birthtimeMs}`, uid: sqlite.uid, mode: sqlite.mode } };
}
