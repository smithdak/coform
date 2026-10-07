import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const identifier = z.string().uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const InstallationBindingSchema = z.strictObject({
  version: z.literal(1), installationId: identifier, generationId: identifier,
  controlDirectory: z.string().min(1), controlIdentity: z.string().regex(/^\d+:\d+$/),
  pollMs: z.number().int().min(50).max(5_000), shutdownTimeoutMs: z.number().int().min(100).max(30_000),
});
export type InstallationBinding = z.infer<typeof InstallationBindingSchema>;
const InstallationSchema = z.strictObject({ version: z.literal(1), installationId: identifier, initialGeneration: identifier, controlIdentity: z.string() });
const GenerationSchema = z.strictObject({ version: z.literal(1), installationId: identifier, generationId: identifier, previousGeneration: identifier.nullable() });
const SuccessorSchema = z.strictObject({ version: z.literal(1), generationId: identifier });
const ReceiptSchema = z.strictObject({ version: z.literal(1), operationId: identifier, evidenceDigest: digest });
export type LifecycleReceipt = z.infer<typeof ReceiptSchema>;

export class InstallationFencedError extends Error {
  readonly code = 'INSTALLATION_FENCED';
  constructor() { super('This installation generation is unavailable. Ask the installation operator to check recovery status.'); this.name = 'InstallationFencedError'; }
}
class InstallationInactiveError extends InstallationFencedError {}

function identity(stat: { dev: number; ino: number }) { return `${stat.dev}:${stat.ino}`; }
function owned(stat: { uid: number; mode: number }) {
  if (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw new Error('Installation control records must be private and operator-owned');
}
async function canonical(path: string) {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error('Installation control paths must be absolute and canonical');
  if (await realpath(path) !== path) throw new Error('Installation control paths cannot contain symbolic links');
}
async function directory(path: string) {
  await canonical(path);
  const stat = await lstat(path); owned(stat);
  if (!stat.isDirectory()) throw new Error('Installation control directory is not a directory');
  return stat;
}
async function syncDirectory(path: string) { const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY); try { await handle.sync(); } finally { await handle.close(); } }

async function readRecord<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  await directory(dirname(path));
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat(); owned(stat);
    // Interrupted publication remains unavailable until an operator retries it.
    if (!stat.isFile() || stat.size > 16_384 || stat.nlink !== 1) throw new Error('Invalid installation control record');
    return schema.parse(JSON.parse(await handle.readFile('utf8')));
  } finally { await handle.close(); }
}

async function removeTemporary(path: string) {
  try { await unlink(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
async function recoverPublication(path: string) {
  const final = await lstat(path); owned(final);
  if (!final.isFile() || final.size > 16_384) throw new Error('Invalid installation publication');
  if (final.nlink === 1) return;
  const aliases: string[] = [];
  const entries = await readdir(dirname(path));
  if (entries.length > 256) throw new Error('Installation publication directory exceeds its bound');
  for (const entry of entries) {
    if (!entry.startsWith(`${basename(path)}.pending-`)) continue;
    const candidate = join(dirname(path), entry);
    let stat;
    try { stat = await lstat(candidate); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    if (identity(stat) !== identity(final)) continue;
    owned(stat);
    if (!stat.isFile()) throw new Error('Invalid installation publication alias');
    aliases.push(candidate);
  }
  // A foreign hard link is never treated as an interrupted publication.
  if (aliases.length + 1 !== final.nlink) throw new Error('Installation control record has unknown aliases');
  for (const alias of aliases) await removeTemporary(alias);
  await syncDirectory(dirname(path));
}
async function optionalRecord<T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> {
  try { return await readRecord(path, schema); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}

/** Fully written records are published without overwriting a concurrent winner. */
async function publish(path: string, value: unknown) {
  await directory(dirname(path));
  const bytes = `${JSON.stringify(value)}\n`;
  const temporary = `${path}.pending-${randomUUID()}`;
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  try {
    try { await link(temporary, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      await recoverPublication(path);
      // Remove our alias before validating an existing winner. Never replace it.
      const existing = await readRecord(path, z.unknown());
      if (`${JSON.stringify(existing)}\n` !== bytes) throw new Error('Installation transition conflicts with an immutable record');
    }
  } finally { await removeTemporary(temporary); await syncDirectory(dirname(path)); }
}

async function privateDirectory(path: string) {
  try { await mkdir(path, { mode: 0o700 }); await syncDirectory(dirname(path)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  await directory(path);
}
const generationDirectory = (binding: InstallationBinding, generation = binding.generationId) => join(binding.controlDirectory, 'generations', generation);

async function control(binding: InstallationBinding) {
  InstallationBindingSchema.parse(binding);
  if (identity(await directory(binding.controlDirectory)) !== binding.controlIdentity) throw new Error('Installation control directory identity changed');
  const installation = await readRecord(join(binding.controlDirectory, 'installation.json'), InstallationSchema);
  if (installation.installationId !== binding.installationId || installation.controlIdentity !== binding.controlIdentity) throw new Error('Installation authority binding changed');
  await directory(join(binding.controlDirectory, 'generations'));
  return installation;
}

/** Create an inactive initial generation in a NEW control directory. */
export async function initializeInstallation(options: { controlDirectory: string; installationId: string; generationId: string; pollMs: number; shutdownTimeoutMs: number }): Promise<InstallationBinding> {
  InstallationBindingSchema.omit({ version: true, controlIdentity: true }).parse(options);
  if (!isAbsolute(options.controlDirectory) || resolve(options.controlDirectory) !== options.controlDirectory) throw new Error('Use an absolute installation control directory');
  await canonical(dirname(options.controlDirectory));
  await mkdir(options.controlDirectory, { mode: 0o700 });
  await syncDirectory(dirname(options.controlDirectory));
  const binding = InstallationBindingSchema.parse({ version: 1, ...options, controlIdentity: identity(await directory(options.controlDirectory)) });
  await publish(join(binding.controlDirectory, 'installation.json'), { version: 1, installationId: binding.installationId, initialGeneration: binding.generationId, controlIdentity: binding.controlIdentity });
  await privateDirectory(join(binding.controlDirectory, 'generations'));
  await privateDirectory(generationDirectory(binding));
  await publish(join(generationDirectory(binding), 'generation.json'), { version: 1, installationId: binding.installationId, generationId: binding.generationId, previousGeneration: null });
  return binding;
}

async function lineage(binding: InstallationBinding) {
  const installation = await control(binding);
  let id = binding.generationId;
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(id) || seen.size >= 64) throw new Error('Invalid or unsupported installation lineage');
    seen.add(id);
    await directory(generationDirectory(binding, id));
    const record = await readRecord(join(generationDirectory(binding, id), 'generation.json'), GenerationSchema);
    if (record.generationId !== id || record.installationId !== binding.installationId) throw new Error('Installation generation binding changed');
    if (!record.previousGeneration) {
      if (id !== installation.initialGeneration) throw new Error('Installation lineage does not reach the initial generation');
      break;
    }
    const previous = generationDirectory(binding, record.previousGeneration);
    await readRecord(join(previous, 'retired.json'), ReceiptSchema);
    const successor = await readRecord(join(previous, 'successor.json'), SuccessorSchema);
    if (successor.generationId !== id) throw new Error('Installation successor binding changed');
    id = record.previousGeneration;
  }
}

/** Retirement is permanent. Repeating the exact operation is idempotent. */
export async function retireGeneration(binding: InstallationBinding, receipt: LifecycleReceipt) {
  ReceiptSchema.parse(receipt); await lineage(binding);
  await publish(join(generationDirectory(binding), 'retired.json'), receipt);
}

/** Read-only evidence check for an offline cutover bound to one reviewed plan. */
export async function assertRetiredGeneration(binding: InstallationBinding, receipt: LifecycleReceipt): Promise<void> {
  ReceiptSchema.parse(receipt); await lineage(binding);
  const actual = await readRecord(join(generationDirectory(binding), 'retired.json'), ReceiptSchema);
  if (JSON.stringify(actual) !== JSON.stringify(receipt)) throw new Error('Installation retirement belongs to another recovery operation');
}

/** One retired generation can have exactly one successor, including on retry. */
export async function prepareGeneration(previous: InstallationBinding, generationId: string): Promise<InstallationBinding> {
  identifier.parse(generationId); await lineage(previous);
  await readRecord(join(generationDirectory(previous), 'retired.json'), ReceiptSchema);
  const binding = { ...previous, generationId };
  if (generationId === previous.generationId) throw new Error('A restored generation needs a new identity');
  await privateDirectory(generationDirectory(binding));
  await publish(join(generationDirectory(binding), 'generation.json'), { version: 1, installationId: binding.installationId, generationId, previousGeneration: previous.generationId });
  await publish(join(generationDirectory(previous), 'successor.json'), { version: 1, generationId });
  await lineage(binding);
  return binding;
}

/** Only the offline operator calls this after validating the evidence receipt. */
export async function activateGeneration(binding: InstallationBinding, receipt: LifecycleReceipt) {
  ReceiptSchema.parse(receipt); await lineage(binding);
  if (await optionalRecord(join(generationDirectory(binding), 'retired.json'), ReceiptSchema)) throw new Error('Retirement cannot be reversed');
  await publish(join(generationDirectory(binding), 'active.json'), receipt);
  // A concurrent retirement wins even when activation published successfully.
  await createInstallationGuard(binding).assertActive();
}

export async function writeInstallationBinding(path: string, binding: InstallationBinding): Promise<void> {
  await lineage(binding);
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error('Use an absolute installation binding path');
  await publish(path, InstallationBindingSchema.parse(binding));
}

export interface InstallationGuard {
  readonly binding: InstallationBinding;
  readonly signal: AbortSignal;
  assertActive(): Promise<void>;
  assertStartupAllowed(): Promise<void>;
  monitor(onFence: () => void | Promise<void>, options?: { allowMaintenance?: boolean; forceExit?: (code: number) => void }): () => void;
}

export function createInstallationGuard(input: InstallationBinding): InstallationGuard {
  const binding = InstallationBindingSchema.parse(input);
  const abort = new AbortController();
  async function check(active: boolean) {
    try {
      abort.signal.throwIfAborted();
      await lineage(binding);
      if (await optionalRecord(join(generationDirectory(binding), 'retired.json'), ReceiptSchema)) throw new InstallationFencedError();
      if (active && !await optionalRecord(join(generationDirectory(binding), 'active.json'), ReceiptSchema)) throw new InstallationInactiveError();
      // Retirement always dominates activation, including a concurrent transition.
      if (await optionalRecord(join(generationDirectory(binding), 'retired.json'), ReceiptSchema)) throw new InstallationFencedError();
    } catch (error) {
      // A maintenance API can reject requests while waiting for activation.
      if (error instanceof InstallationInactiveError) throw error;
      const failure = new InstallationFencedError(); abort.abort(failure); throw failure;
    }
  }
  return {
    binding, signal: abort.signal, assertActive: () => check(true), assertStartupAllowed: () => check(false),
    monitor(onFence, options = {}) {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let exitTimer: ReturnType<typeof setTimeout> | undefined;
      const tick = async () => {
        if (stopped) return;
        try { await check(!options.allowMaintenance); }
        catch {
          if (stopped) return;
          stopped = true;
          exitTimer = setTimeout(() => (options.forceExit ?? process.exit)(1), binding.shutdownTimeoutMs);
          exitTimer.unref();
          try { await onFence(); } catch { /* Remain fenced; the bounded shutdown deadline still applies. */ }
          // Do not cancel the deadline: native children or open sockets can keep
          // an apparently closed server alive after its close callback resolves.
          return;
        }
        if (!stopped) { timer = setTimeout(() => { void tick(); }, binding.pollMs); timer.unref(); }
      };
      void tick();
      return () => { stopped = true; if (timer) clearTimeout(timer); if (exitTimer) clearTimeout(exitTimer); };
    },
  };
}

/** Wrap interfaces whose methods already return promises (API clients/runtimes). */
export function guardAsyncMethods<T extends object>(guard: InstallationGuard | undefined, target: T): T {
  if (!guard) return target;
  return new Proxy(target, { get(object, property, receiver) {
    const method: unknown = Reflect.get(object, property, receiver);
    if (typeof method !== 'function') return method;
    return async (...args: unknown[]) => { await guard.assertActive(); return Reflect.apply(method, object, args); };
  } });
}

/** Private-team/production startup has no unguarded fallback. Legacy local dev does. */
export async function installationFromEnvironment(environment: NodeJS.ProcessEnv, options: { allowMaintenance?: boolean } = {}): Promise<InstallationGuard | undefined> {
  const profile = environment['COFORM_INSTALLATION_PROFILE'];
  if (profile && profile !== 'private-team' && profile !== 'development') throw new Error('Unknown COFORM_INSTALLATION_PROFILE');
  const required = profile === 'private-team' || environment['NODE_ENV'] === 'production' || Boolean(environment['COFORM_OIDC_CONFIG']);
  const path = environment['COFORM_INSTALLATION_BINDING'];
  if (!path) {
    if (required) throw new Error('Private-team startup requires COFORM_INSTALLATION_BINDING. See docs/installation-lifecycle.md.');
    return undefined;
  }
  await canonical(path);
  const guard = createInstallationGuard(await readRecord(path, InstallationBindingSchema));
  if (options.allowMaintenance) await guard.assertStartupAllowed(); else await guard.assertActive();
  return guard;
}
