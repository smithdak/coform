import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, readlink } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { z } from 'zod';
import { canonical } from './archive.js';
import type { InspectionLimits } from './inventory-compose.js';
import { InventoryDigestSchema, InventoryPathSchema, inventoryBounded, inventoryObjectDigest, inventoryParse, parseInventoryEnvironment, readInventoryFile } from './inventory-common.js';

export const HostSupervisorSelectionSchema = z.strictObject({ service: z.enum(['engineering', 'delivery']), pid: z.number().int().min(2), checkoutDirectory: InventoryPathSchema, environmentFiles: z.array(InventoryPathSchema).min(1).max(20) });
export type HostSupervisorSelection = z.infer<typeof HostSupervisorSelectionSchema>;
export const HostProcessEvidenceSchema = z.strictObject({ pid: z.number().int().min(2), startTime: z.string().regex(/^\d+$/), bootId: z.string().uuid(), uid: z.number().int().nonnegative(), cwd: InventoryPathSchema, command: z.array(z.string()).min(2).max(20), executable: z.strictObject({ path: InventoryPathSchema, identity: z.string(), sha256: InventoryDigestSchema }), environmentDigest: InventoryDigestSchema });
export type HostProcessEvidence = z.infer<typeof HostProcessEvidenceSchema>;
const relevant = (key: string) => key.startsWith('COFORM_') || key.startsWith('OPENAI_') || ['NODE_ENV', 'NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DATABASE_URL', 'PGLITE_DATA_DIR'].includes(key);
const processOverrides = ['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH'];

async function readProcess(path: string, maximum: number, limits: InspectionLimits): Promise<Buffer> {
  inventoryBounded(limits); const file = await open(path, 'r');
  try {
    const chunks: Buffer[] = []; let size = 0;
    for (;;) { inventoryBounded(limits); const buffer = Buffer.alloc(16_384); const { bytesRead } = await file.read(buffer); if (!bytesRead) break; size += bytesRead; if (size > maximum) throw new Error('Host supervisor observation exceeds its supported bound'); chunks.push(buffer.subarray(0, bytesRead)); }
    return Buffer.concat(chunks);
  } finally { await file.close(); }
}
async function processIdentity(pid: number, limits: InspectionLimits) {
  const stat = (await readProcess(`/proc/${pid}/stat`, 100_000, limits)).toString('utf8'); const end = stat.lastIndexOf(')'); const values = stat.slice(end + 2).split(' '); const startTime = values[19];
  if (end < 0 || !startTime || !/^\d+$/.test(startTime)) throw new Error('Host supervisor process identity is unavailable');
  const status = (await readProcess(`/proc/${pid}/status`, 100_000, limits)).toString('utf8'); const ids = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$/m.exec(status);
  if (!ids || ids.slice(1).some(value => Number(value) !== process.getuid?.())) throw new Error('Host supervisor must run under this recovery operator identity');
  const bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  return { startTime, bootId, uid: Number(ids[1]) };
}
async function executableEvidence(path: string, limits: InspectionLimits): Promise<HostProcessEvidence['executable']> {
  await canonical(path, false); const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat(); if (![0, process.getuid?.()].includes(before.uid) || (before.mode & 0o022) || before.size > 256_000_000) throw new Error('Host executable has unsupported ownership, permissions or size');
    const hash = createHash('sha256'); let size = 0; const buffer = Buffer.alloc(256 * 1024);
    for (;;) { inventoryBounded(limits); const { bytesRead } = await file.read(buffer); if (!bytesRead) break; size += bytesRead; if (size > before.size) throw new Error('Host executable changed while inspected'); hash.update(buffer.subarray(0, bytesRead)); }
    const after = await file.stat(), named = await lstat(path);
    if ([after, named].some(value => value.dev !== before.dev || value.ino !== before.ino || value.size !== before.size || value.mtimeMs !== before.mtimeMs || value.ctimeMs !== before.ctimeMs) || size !== before.size) throw new Error('Host executable changed while inspected');
    return { path, identity: `${before.dev}:${before.ino}`, sha256: hash.digest('hex') };
  } finally { await file.close(); }
}
function commandProfile(selection: HostSupervisorSelection, cwd: string, command: string[], executable: string): void {
  const packageDirectory = join(selection.checkoutDirectory, 'apps', `${selection.service}-worker`);
  if (!['node', 'nodejs'].includes(basename(executable)) || ![selection.checkoutDirectory, packageDirectory].includes(cwd)) throw new Error('Host supervisor does not use the supported Node service checkout');
  const entry = command.at(-1);
  if (!entry || resolve(cwd, entry) !== join(packageDirectory, 'src/server.ts')) throw new Error('Host supervisor command is not the selected service entrypoint');
  // Direct host supervisor and the pinned tsx CLI's Node child are supported.
  const flags = command.slice(1, -1);
  if (flags.length !== 2 && flags.length !== 4) throw new Error('Host supervisor uses an unsupported launch command');
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index], value = flags[index + 1]!;
    if (flag === '--import' && value === 'tsx' && flags.length === 2) continue;
    let loader: string; try { loader = value.startsWith('file:') ? new URL(value).pathname : value; } catch { throw new Error('Host supervisor uses an unsupported runtime loader'); }
    if (!['--import', '--require'].includes(flag ?? '') || !loader.startsWith(join(selection.checkoutDirectory, 'node_modules') + '/') || !/\/tsx\/dist\/(?:loader\.mjs|preflight\.cjs)$/.test(loader)) throw new Error('Host supervisor uses an unsupported runtime loader');
  }
}

/** Actual process observation, not reconstruction from a stopped worker's files.
 * Every effective authority value must also have an explicit durable source. */
async function inspectSupervisor(selection: HostSupervisorSelection, limits: InspectionLimits, compiledEnvironment?: Record<string, string>): Promise<{ evidence: HostProcessEvidence; environment: Record<string, string>; sourceFiles: { path: string; digest: string }[] }> {
  inventoryParse(HostSupervisorSelectionSchema, selection, 'host supervisor selection'); inventoryBounded(limits); await canonical(selection.checkoutDirectory, true);
  const first = await processIdentity(selection.pid, limits); const prefix = `/proc/${selection.pid}`;
  const cwd = await readlink(`${prefix}/cwd`), executable = await readlink(`${prefix}/exe`); await canonical(cwd, true);
  const command = (await readProcess(`${prefix}/cmdline`, 100_000, limits)).toString('utf8').split('\0').filter(Boolean); commandProfile(selection, cwd, command, executable);
  const environment: Record<string, string> = {}; const environmentBytes = await readProcess(`${prefix}/environ`, 5_000_000, limits); const observed = environmentBytes.toString('utf8').split('\0').filter(Boolean);
  for (const assignment of observed) { const split = assignment.indexOf('='); const key = assignment.slice(0, split); if (split < 1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error('Host supervisor environment is malformed'); if (relevant(key)) { if (Object.hasOwn(environment, key)) throw new Error('Host supervisor environment is ambiguous'); environment[key] = assignment.slice(split + 1); } }
  if (processOverrides.some(key => environment[key] !== undefined)) throw new Error('Host supervisor has unsupported process overrides');
  if (environment['NODE_ENV'] !== 'production') throw new Error('Host supervisor must use the supported production launcher');
  const sourceFiles: { path: string; digest: string }[] = [], source: Record<string, string> = {};
  if (compiledEnvironment && selection.environmentFiles.length !== 1) throw new Error('Compiled host observation requires its one exact activated environment file');
  for (const path of selection.environmentFiles) {
    const content = await readInventoryFile(path, limits); sourceFiles.push({ path, digest: createHash('sha256').update(content).digest('hex') });
    let declared: Record<string, string>;
    if (compiledEnvironment) {
      try { declared = z.record(z.string(), z.string()).parse(JSON.parse(content)); } catch { throw new Error('Invalid compiled host environment; private values are withheld'); }
      if (inventoryObjectDigest(declared) !== inventoryObjectDigest(compiledEnvironment)) throw new Error('Compiled host environment differs from its immutable activation plan');
    } else declared = parseInventoryEnvironment(content);
    for (const [key, value] of Object.entries(declared)) if (relevant(key)) { if (source[key] !== undefined && source[key] !== value) throw new Error('Host supervisor source files disagree about effective authority'); source[key] = value; }
  }
  for (const [key, value] of Object.entries(environment)) if (key !== 'NODE_ENV' && source[key] !== value) throw new Error('Host supervisor authority is not proven by its selected private source files');
  if (compiledEnvironment && inventoryObjectDigest(environment) !== inventoryObjectDigest(Object.fromEntries(Object.entries(compiledEnvironment).filter(([key]) => relevant(key))))) throw new Error('Actual restored host environment differs from its exact compiled service authority');
  const key = `COFORM_${selection.service.toUpperCase()}`;
  for (const name of [`${key}_SERVICE_TOKEN`, `${key}_CONFIG`, 'COFORM_API_URL', 'COFORM_INSTALLATION_BINDING', 'COFORM_INSTALLATION_CONTROL_DIRECTORY']) if (!environment[name]) throw new Error('Host supervisor is missing explicit installation or service authority');
  if (environment['COFORM_INSTALLATION_PROFILE'] !== 'private-team') throw new Error('Host supervisor must belong to the selected private-team installation');
  const runtime = await executableEvidence(executable, limits); const last = await processIdentity(selection.pid, limits);
  if (inventoryObjectDigest(first) !== inventoryObjectDigest(last) || await readlink(`${prefix}/cwd`) !== cwd || await readlink(`${prefix}/exe`) !== executable || (await readProcess(`${prefix}/cmdline`, 100_000, limits)).toString('utf8').split('\0').filter(Boolean).join('\0') !== command.join('\0') || !(await readProcess(`${prefix}/environ`, 5_000_000, limits)).equals(environmentBytes)) throw new Error('Host supervisor identity changed during inspection');
  return { evidence: HostProcessEvidenceSchema.parse({ pid: selection.pid, ...first, cwd, command, executable: runtime, environmentDigest: inventoryObjectDigest(environment) }), environment, sourceFiles };
}

/** Ordinary host launchers continue to prove authority from explicit dotenv files. */
export async function inspectHostSupervisor(selection: HostSupervisorSelection, limits: InspectionLimits) {
  return inspectSupervisor(selection, limits);
}

/** Restored supervisors use the exact JSON environment published by activation.
 * The caller supplies the environment from the immutable activation plan, never
 * values reconstructed from an unobserved or stopped process. */
export async function inspectCompiledHostSupervisor(selection: HostSupervisorSelection, compiledEnvironment: Record<string, string>, limits: InspectionLimits) {
  return inspectSupervisor(selection, limits, compiledEnvironment);
}

/** A stopped or reused PID is never adopted as a new authority observation. */
async function validateProcessEvidence(selection: HostSupervisorSelection, expected: HostProcessEvidence, limits: InspectionLimits, compiledEnvironment?: Record<string, string>): Promise<'same-process' | 'stopped'> {
  let identity: Awaited<ReturnType<typeof processIdentity>>;
  try { identity = await processIdentity(expected.pid, limits); } catch (error) { if (['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) return 'stopped'; throw error; }
  if (identity.bootId !== expected.bootId || identity.startTime !== expected.startTime) return 'stopped';
  const observed = await inspectSupervisor(selection, limits, compiledEnvironment);
  if (inventoryObjectDigest(observed.evidence) !== inventoryObjectDigest(expected)) throw new Error('Current host supervisor differs from the explicitly inspected authority');
  return 'same-process';
}

export async function validateHostProcessEvidence(selection: HostSupervisorSelection, expected: HostProcessEvidence, limits: InspectionLimits) {
  return validateProcessEvidence(selection, expected, limits);
}
export async function validateCompiledHostProcessEvidence(selection: HostSupervisorSelection, expected: HostProcessEvidence, compiledEnvironment: Record<string, string>, limits: InspectionLimits) {
  return validateProcessEvidence(selection, expected, limits, compiledEnvironment);
}
