import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute, posix } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { LOCAL_RECOVERY_DOCKER } from './docker-transport.js';

const absolute = z.string().max(4096).refine(path => isAbsolute(path) && posix.resolve(path) === path && path !== '/' && !/[\x00-\x1f\\]/.test(path));
export const ComposeContainerSchema = z.object({
  Id: z.string().regex(/^[a-f0-9]{64}$/), Name: z.string().regex(/^\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/), Image: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  Config: z.object({ Env: z.array(z.string().max(1_000_000)).max(1000), WorkingDir: z.union([absolute, z.literal(''), z.literal('/')]), Cmd: z.array(z.string()).nullable(), Entrypoint: z.array(z.string()).nullable(), User: z.string(), Labels: z.record(z.string(), z.string()).nullable() }).passthrough(),
  HostConfig: z.object({ Privileged: z.boolean(), NetworkMode: z.string(), Binds: z.array(z.string()).nullable().optional(), PortBindings: z.record(z.string(), z.array(z.object({ HostIp: z.string(), HostPort: z.string() })).nullable()) }).passthrough(),
  NetworkSettings: z.object({ Networks: z.record(z.string(), z.object({ Aliases: z.array(z.string()).nullable(), DriverOpts: z.record(z.string(), z.string()).nullable().optional() })) }),
  Mounts: z.array(z.object({ Type: z.enum(['bind', 'volume', 'tmpfs']), Source: z.string(), Destination: absolute, RW: z.boolean(), Name: z.string().optional(), Driver: z.string().optional() })).max(100),
  State: z.object({ Status: z.string() }),
});
export type ComposeContainer = z.infer<typeof ComposeContainerSchema>;
export type InspectionLimits = { deadline: number; signal?: AbortSignal };
const execute = promisify(execFile);
const inside = (parent: string, path: string) => path === parent || path.startsWith(parent + '/');

/** Inspect only explicit local identities. No shell interpolation, remote Docker
 * context, service mutation, or credential-bearing diagnostic output. */
export async function inspectComposeContainer(identity: string, limits: InspectionLimits): Promise<ComposeContainer> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(identity)) throw new Error('Use an explicit container name or ID');
  limits.signal?.throwIfAborted(); if (Date.now() >= limits.deadline) throw new Error('Installation inventory inspection deadline expired');
  try {
    const result = await execute('docker', [...LOCAL_RECOVERY_DOCKER, 'inspect', '--type', 'container', identity], { timeout: Math.min(10_000, Math.max(1, limits.deadline - Date.now())), maxBuffer: 10_000_000, ...(limits.signal ? { signal: limits.signal } : {}), env: { PATH: process.env['PATH'], LANG: 'C' } });
    const values = z.array(ComposeContainerSchema).length(1).parse(JSON.parse(result.stdout));
    limits.signal?.throwIfAborted(); if (Date.now() >= limits.deadline) throw new Error();
    return values[0]!;
  } catch { throw new Error('Installation container inspection failed; verify its local identity and private settings'); }
}

export function containerEnvironment(container: ComposeContainer): Record<string, string> {
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const assignment of container.Config.Env) {
    const split = assignment.indexOf('='); const key = assignment.slice(0, split);
    if (split < 1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || Object.hasOwn(result, key) || assignment.includes('\0')) throw new Error('Container has ambiguous or unsupported environment assignments');
    result[key] = assignment.slice(split + 1);
  }
  return result;
}

/** Resolve in this service's own mount namespace, never a global prefix map.
 * Nested mounts outside the selected store are harmless; nested mounts inside
 * it require a separate certified inventory instead of silently omitting bytes. */
export function resolveContainerStore(container: ComposeContainer, runtimePath: string): { path: string; mount: ComposeContainer['Mounts'][number] } {
  absolute.parse(runtimePath);
  const candidates = container.Mounts.filter(mount => inside(mount.Destination, runtimePath)).sort((a, b) => b.Destination.length - a.Destination.length);
  const mount = candidates[0];
  if (!mount || candidates.filter(value => value.Destination === mount.Destination).length !== 1 || mount.Type === 'tmpfs' || (mount.Type === 'volume' && mount.Driver !== 'local') || !mount.RW) throw new Error('Durable data must resolve to one writable local filesystem mount');
  absolute.parse(mount.Source);
  if (container.Mounts.some(value => value !== mount && inside(runtimePath, value.Destination))) throw new Error('Nested mounts inside a durable store require a separately declared recovery profile');
  return { path: posix.join(mount.Source, posix.relative(mount.Destination, runtimePath)), mount };
}

export function loopbackContainerPort(container: ComposeContainer, port: number): number {
  const bindings = container.HostConfig.PortBindings[`${port}/tcp`];
  if (bindings?.length !== 1 || bindings[0]!.HostIp !== '127.0.0.1' || !/^[1-9][0-9]{0,4}$/.test(bindings[0]!.HostPort) || Number(bindings[0]!.HostPort) > 65535) throw new Error('The supported storage endpoint needs one explicit loopback port');
  return Number(bindings[0]!.HostPort);
}

/** State and Docker's generated resolver paths may change after a stop/restart.
 * Authority, image, process configuration, ports and physical mounts may not. */
export function composeContainerDigest(container: ComposeContainer): string {
  const parsed = ComposeContainerSchema.parse(container);
  const sortObject = (value: unknown): unknown => Array.isArray(value) ? value.map(sortObject) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sortObject(item)])) : value;
  return createHash('sha256').update(JSON.stringify(sortObject({ Id: parsed.Id, Name: parsed.Name, Image: parsed.Image, Config: { ...parsed.Config, Env: [...parsed.Config.Env].sort() }, HostConfig: parsed.HostConfig, NetworkSettings: parsed.NetworkSettings, Mounts: [...parsed.Mounts].sort((a, b) => a.Destination.localeCompare(b.Destination)) }))).digest('hex');
}

export function assertComposeService(container: ComposeContainer, input: { project: string; service: string }): void {
  const labels = container.Config.Labels;
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(input.project) || labels?.['com.docker.compose.project'] !== input.project || labels?.['com.docker.compose.service'] !== input.service || labels?.['com.docker.compose.oneoff']?.toLowerCase() !== 'false' || container.HostConfig.Privileged || ['host', 'container', 'none'].some(value => container.HostConfig.NetworkMode === value || container.HostConfig.NetworkMode.startsWith(value + ':'))) throw new Error('Container does not match the selected private Compose service');
}
