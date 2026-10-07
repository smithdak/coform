import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { z } from 'zod';
import { canonical } from './archive.js';
import type { ActivationLimits } from './activation-state.js';
import { LOCAL_RECOVERY_DOCKER } from './docker-transport.js';

export const RECOVERY_TEMPORAL_IMAGE = 'temporalio/temporal:1.6.1@sha256:0936c35553b2d8d13c368e44f2628d4d12d4d53d45046f0673c4726499e9a3c0';
export const RecoveryTemporalContainerSchema = z.strictObject({
  name: z.string().regex(/^coform-recovery-[a-f0-9-]{36}$/), directory: z.string(), directoryIdentity: z.string().regex(/^\d+:\d+$/),
  address: z.string().regex(/^127\.0\.0\.1:[1-9]\d{0,4}$/).refine(value => Number(value.split(':')[1]) <= 65535),
  generationId: z.string().uuid(), operationId: z.string().uuid(), planDigest: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(value => value.name === `coform-recovery-${value.generationId}`);
export type RecoveryTemporalContainer = z.infer<typeof RecoveryTemporalContainerSchema>;
export type RecoveryTemporalContainerReceipt = { containerId: string; imageId: string; directoryIdentity: string; address: string; planDigest: string };
const command = ['--disable-config-file', '--disable-config-env', 'server', 'start-dev', '--ip', '0.0.0.0', '--db-filename', '/recovery/temporal.db', '--headless'];

/** Docker errors deliberately omit stderr, which may contain local private paths. */
async function docker(args: string[], limits: ActivationLimits): Promise<{ code: number | null; output: string }> {
  limits.signal?.throwIfAborted();
  if (Date.now() >= limits.deadline) throw new Error('Temporal container activation deadline expired');
  return new Promise((resolve, reject) => {
    const child = spawn('docker', [...LOCAL_RECOVERY_DOCKER, ...args], { shell: false, env: { PATH: process.env['PATH'], LANG: 'C' }, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '', failed = false;
    const kill = () => { failed = true; child.kill('SIGKILL'); };
    const timer = setTimeout(kill, Math.min(30_000, Math.max(1, limits.deadline - Date.now())));
    limits.signal?.addEventListener('abort', kill, { once: true });
    const clean = () => { clearTimeout(timer); limits.signal?.removeEventListener('abort', kill); };
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); if (Buffer.byteLength(output) > 1_000_000) kill(); });
    child.once('error', () => { clean(); reject(new Error('Temporal container command could not start')); });
    child.once('close', code => { clean(); if (failed) reject(new Error('Temporal container command interrupted or exceeded its bound')); else resolve({ code, output }); });
  });
}

const InspectSchema = z.object({
  Id: z.string(), Image: z.string(),
  State: z.object({ Status: z.enum(['created', 'running', 'paused', 'restarting', 'removing', 'exited', 'dead']) }),
  Config: z.object({ User: z.string(), Env: z.array(z.string()), Labels: z.record(z.string(), z.string()).nullable(), Cmd: z.array(z.string()), Entrypoint: z.array(z.string()) }),
  Mounts: z.array(z.object({ Type: z.string(), Source: z.string(), Destination: z.string(), RW: z.boolean() })),
  HostConfig: z.object({ Privileged: z.boolean(), NetworkMode: z.string(), Memory: z.number(), NanoCpus: z.number(), PortBindings: z.record(z.string(), z.array(z.object({ HostIp: z.string(), HostPort: z.string() })).nullable()) }),
});
async function inspect(binding: RecoveryTemporalContainer, limits: ActivationLimits) {
  await canonical(binding.directory, true);
  const directory = await lstat(binding.directory);
  if (`${directory.dev}:${directory.ino}` !== binding.directoryIdentity || directory.uid !== process.getuid?.() || (directory.mode & 0o077) !== 0) throw new Error('Restored Temporal directory identity or private ownership changed');
  const result = await docker(['inspect', '--type', 'container', binding.name], limits);
  if (result.code !== 0) return undefined;
  const inspected = InspectSchema.parse(JSON.parse(result.output)[0]);
  const image = await docker(['image', 'inspect', RECOVERY_TEMPORAL_IMAGE, '--format', '{{.Id}}'], limits);
  if (image.code !== 0 || !/^sha256:[a-f0-9]{64}$/.test(image.output.trim())) throw new Error('The pinned recovery Temporal image is unavailable locally');
  const labels = inspected.Config.Labels;
  const mounts = inspected.Mounts;
  const ports = inspected.HostConfig.PortBindings;
  const expectedPort = binding.address.split(':')[1]!;
  // Numeric operator IDs need not exist in the image's passwd database. Go's
  // resource detection requires USER in that case; never inherit a host value.
  if (inspected.Config.Env.filter(value => value.startsWith('USER=')).join() !== 'USER=coform-recovery') throw new Error('Temporal container differs from its reviewed process environment');
  if (inspected.Image !== image.output.trim() || JSON.stringify(inspected.Config.Cmd) !== JSON.stringify(command) || JSON.stringify(inspected.Config.Entrypoint) !== '["temporal"]' || inspected.HostConfig.Privileged || !['default', 'bridge'].includes(inspected.HostConfig.NetworkMode) || inspected.HostConfig.Memory !== 536870912 || inspected.HostConfig.NanoCpus !== 1_000_000_000 || inspected.Config.User !== `${process.getuid!()}:${process.getgid!()}` || labels?.['coform.recovery.plan'] !== binding.planDigest || labels?.['coform.recovery.operation'] !== binding.operationId || labels?.['coform.recovery.generation'] !== binding.generationId || mounts.length !== 1 || mounts[0]!.Type !== 'bind' || mounts[0]!.Source !== binding.directory || mounts[0]!.Destination !== '/recovery' || !mounts[0]!.RW || Object.keys(ports).length !== 1 || ports['7233/tcp']?.length !== 1 || ports['7233/tcp']![0]!.HostIp !== '127.0.0.1' || ports['7233/tcp']![0]!.HostPort !== expectedPort) throw new Error('Temporal container differs from its reviewed image, authority, private mount or loopback endpoint');
  return inspected;
}

/** Starts only a new, operator-owned recovery server; never touches an existing
 * installed container, pulls an image, starts a worker, or deletes persistent data. */
export async function startRecoveryTemporalContainer(input: RecoveryTemporalContainer, limits: ActivationLimits): Promise<RecoveryTemporalContainerReceipt> {
  const binding = RecoveryTemporalContainerSchema.parse(input);
  let current = await inspect(binding, limits);
  if (!current) {
    const result = await docker(['create', '--pull', 'never', '--name', binding.name, '--user', `${process.getuid!()}:${process.getgid!()}`, '--env', 'USER=coform-recovery', '--memory', '512m', '--cpus', '1', '--publish', `${binding.address}:7233`, '--mount', `type=bind,src=${binding.directory},dst=/recovery`, '--label', `coform.recovery.plan=${binding.planDigest}`, '--label', `coform.recovery.operation=${binding.operationId}`, '--label', `coform.recovery.generation=${binding.generationId}`, RECOVERY_TEMPORAL_IMAGE, ...command], limits);
    current = await inspect(binding, limits);
    if (!current || result.code !== 0 && current.State.Status !== 'created') throw new Error('Recovery Temporal container was not created under its exact binding');
  }
  if (['created', 'exited'].includes(current.State.Status)) {
    if ((await docker(['start', current.Id], limits)).code !== 0) throw new Error('Recovery Temporal container could not start');
    current = await inspect(binding, limits);
  }
  if (!current || current.State.Status !== 'running') throw new Error('Recovery Temporal container is not running');
  return { containerId: current.Id, imageId: current.Image, directoryIdentity: binding.directoryIdentity, address: binding.address, planDigest: binding.planDigest };
}

/** Safe abort leaves persistent restored files and lifecycle fencing intact. */
export async function stopRecoveryTemporalContainer(input: RecoveryTemporalContainer, limits: ActivationLimits): Promise<void> {
  const binding = RecoveryTemporalContainerSchema.parse(input);
  const current = await inspect(binding, limits);
  if (!current || current.State.Status === 'exited' || current.State.Status === 'created') return;
  if (current.State.Status !== 'running' || (await docker(['stop', '--time', '5', current.Id], limits)).code !== 0) throw new Error('Owned recovery Temporal server did not stop within its bound');
}

/** Read-only identity check used before deciding whether Temporal may have
 * legitimately changed the pristine SQLite copy on an interrupted activation. */
export async function inspectRecoveryTemporalContainer(input: RecoveryTemporalContainer, limits: ActivationLimits): Promise<{ status: string; containerId: string } | undefined> {
  const current = await inspect(RecoveryTemporalContainerSchema.parse(input), limits);
  return current ? { status: current.State.Status, containerId: current.Id } : undefined;
}
