import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { link, lstat, open, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createSubscriptionAuth, startSubscriptionLoopback, inspectSubscriptionInterruptedWrites, quarantineSubscriptionInterruptedWrite, SubscriptionInterruptedWritesSchema, type SubscriptionAuth, type SubscriptionConnectionRef } from '../../packages/subscription-auth/src/index.js';
import { atomicPrivate, privateDirectory, withStoreLock } from '../../packages/subscription-auth/src/store.js';
import { listSubscriptionModels } from '../../packages/runtime-subscription/src/index.js';
import { SubscriptionConnectionObservationSchema, SubscriptionConnectionRefSchema, SubscriptionModelChoiceSchema } from '../../packages/contracts/src/index.js';
import { prepareSubscriptionWorker, readOperatorFile, SubscriptionSetupSelectionSchema } from './prepare.js';

export const SubscriptionOwnerReceiptSchema = z.strictObject({ version: z.literal(1), connection: SubscriptionConnectionRefSchema,
  label: z.string().min(1).max(200), models: z.array(SubscriptionModelChoiceSchema).min(1).max(100) });
export type CliDependencies = {
  auth?: SubscriptionAuth;
  openBrowser?: (url: string, signal: AbortSignal) => Promise<void>;
  catalog?: typeof listSubscriptionModels;
  stdout?: (message: string) => void;
};
function error(code: string): never { throw new Error(code); }
async function publishReceipt(path: string, value: unknown) {
  if (resolve(path) !== path) error('SUBSCRIPTION_RECEIPT_PATH_MUST_BE_ABSOLUTE');
  const { realpath } = await import('node:fs/promises');
  const parent = await lstat(dirname(path));
  if (await realpath(dirname(path)) !== dirname(path) || !parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid?.() || (parent.mode & 0o777) !== 0o700) error('SUBSCRIPTION_RECEIPT_PRIVATE_DIRECTORY_REQUIRED');
  try { await lstat(path); error('SUBSCRIPTION_RECEIPT_ALREADY_EXISTS'); }
  catch (failure) { if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure; }
  const temp = `${path}.tmp-${randomUUID()}`;
  const file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(`${JSON.stringify(SubscriptionOwnerReceiptSchema.parse(value), null, 2)}\n`); await file.sync(); await file.close();
    await link(temp, path); await unlink(temp);
    const directory = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await directory.sync(); } finally { await directory.close(); }
  } finally { await file.close().catch(() => undefined); await unlink(temp).catch((failure: NodeJS.ErrnoException) => { if (failure.code !== 'ENOENT') throw failure; }); }
}
async function openBrowser(url: string, signal: AbortSignal) {
  if (process.platform !== 'linux') error('SUBSCRIPTION_LINUX_BROWSER_REQUIRED');
  const parsed = new URL(url);
  if (parsed.origin !== 'https://auth.openai.com' || parsed.pathname !== '/api/accounts/authorize') error('SUBSCRIPTION_BROWSER_URL_REFUSED');
  // Authorization URLs can contain an ID-token hint. Never print them, or inherit provider/service secrets into the opener.
  const env: NodeJS.ProcessEnv = { PATH: '/usr/local/bin:/usr/bin:/bin', BROWSER: '' };
  for (const key of ['HOME', 'USER', 'LOGNAME', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'LANG']) if (process.env[key]) env[key] = process.env[key];
  await new Promise<void>((done, reject) => {
    const child = spawn('/usr/bin/xdg-open', [url], { env, stdio: 'ignore', signal, timeout: 15_000 });
    child.once('error', () => reject(new Error('SUBSCRIPTION_BROWSER_UNAVAILABLE')));
    child.once('close', (code) => code === 0 ? done() : reject(new Error('SUBSCRIPTION_BROWSER_UNAVAILABLE')));
  });
}
async function publishInspection(path: string, value: unknown) {
  if (resolve(path) !== path) error('SUBSCRIPTION_RECEIPT_PATH_MUST_BE_ABSOLUTE'); await privateDirectory(dirname(path));
  return withStoreLock(dirname(path), `inspection:${path}`, undefined, async check => {
    try { await lstat(path); error('SUBSCRIPTION_RECEIPT_ALREADY_EXISTS'); } catch (failure) { if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure; }
    await atomicPrivate(path, SubscriptionInterruptedWritesSchema.parse(value), check);
  }, false);
}
export async function runSubscriptionSetup(argv: string[], dependencies: CliDependencies = {}) {
  const parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
    directory: { type: 'string' }, owner: { type: 'string' }, connection: { type: 'string' }, label: { type: 'string' },
    receipt: { type: 'string' }, file: { type: 'string' }, 'accepted-digest': { type: 'string' }, reconsent: { type: 'boolean' },
    selection: { type: 'string' }, model: { type: 'string' }, purposes: { type: 'string' }, agents: { type: 'string' }, output: { type: 'string' },
    name: { type: 'string' }, quiesced: { type: 'boolean' },
  } });
  if (parsed.positionals.length !== 1 || !parsed.values.directory || resolve(parsed.values.directory) !== parsed.values.directory) error('SUBSCRIPTION_EXPLICIT_PRIVATE_DIRECTORY_REQUIRED');
  const command = parsed.positionals[0]!;
  const auth = dependencies.auth ?? createSubscriptionAuth({ directory: parsed.values.directory });
  const output = dependencies.stdout ?? ((value: string) => process.stdout.write(`${value}\n`));
  if (command === 'interrupted-writes') {
    const result = await inspectSubscriptionInterruptedWrites({ directory: parsed.values.directory });
    if (parsed.values.output) await publishInspection(parsed.values.output, result);
    output(JSON.stringify(result)); return result;
  }
  if (command === 'quarantine-write') {
    const inspection = SubscriptionInterruptedWritesSchema.parse(JSON.parse(await readOperatorFile(parsed.values.file ?? error('SUBSCRIPTION_QUARANTINE_REVIEW_REQUIRED'), true)));
    if (inspection.store.directory !== parsed.values.directory) error('SUBSCRIPTION_QUARANTINE_STORE_CHANGED');
    const result = await quarantineSubscriptionInterruptedWrite({ inspection, name: parsed.values.name ?? error('SUBSCRIPTION_QUARANTINE_REVIEW_REQUIRED'),
      destination: parsed.values.output ?? error('SUBSCRIPTION_OUTPUT_REQUIRED'), quiesced: parsed.values.quiesced === true });
    output(JSON.stringify(result)); return result;
  }
  if (command === 'host') { const result = { version: 1, hostId: await auth.initializeHost() }; output(JSON.stringify(result)); return result; }
  if (command === 'prepare-worker') {
    const result = await prepareSubscriptionWorker({ auth, directory: parsed.values.directory, connectionId: parsed.values.connection ?? error('SUBSCRIPTION_CONNECTION_REQUIRED'),
      selectionFile: parsed.values.selection ?? error('SUBSCRIPTION_SELECTION_REQUIRED'), model: parsed.values.model ?? error('SUBSCRIPTION_MODEL_REQUIRED'),
      purposes: (parsed.values.purposes ?? error('SUBSCRIPTION_PURPOSES_REQUIRED')).split(','), output: parsed.values.output ?? error('SUBSCRIPTION_OUTPUT_REQUIRED'),
      ...(parsed.values.agents ? { agents: parsed.values.agents.split(',') } : {}) }, dependencies.catalog ?? listSubscriptionModels);
    output(JSON.stringify(result)); return result;
  }
  const downloadedOwner = parsed.values.selection ? SubscriptionSetupSelectionSchema.parse(JSON.parse(await readOperatorFile(parsed.values.selection))).ownerId : undefined;
  if (parsed.values.owner && downloadedOwner && parsed.values.owner !== downloadedOwner) error('SUBSCRIPTION_OWNER_MISMATCH');
  const selection = { ownerId: parsed.values.owner ?? downloadedOwner ?? error('SUBSCRIPTION_OWNER_REQUIRED'), connectionId: parsed.values.connection ?? error('SUBSCRIPTION_CONNECTION_REQUIRED') };
  if (command === 'connect') {
    const controller = new AbortController(); const cancel = () => controller.abort();
    process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
    let listener: Awaited<ReturnType<typeof startSubscriptionLoopback>> | undefined;
    try {
      listener = await startSubscriptionLoopback(auth, { ...selection, label: parsed.values.label ?? 'ChatGPT account', ...(parsed.values.reconsent ? { reconsent: true } : {}) }, { signal: controller.signal });
      await (dependencies.openBrowser ?? openBrowser)(listener.authorizationUrl, controller.signal);
      const result = SubscriptionConnectionObservationSchema.parse(await listener.completed);
      output(JSON.stringify(result)); return result;
    } finally { await listener?.close(); process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
  }
  if (command === 'status') { const result = SubscriptionConnectionObservationSchema.parse(await auth.observe(selection)); output(JSON.stringify(result)); return result; }
  if (command === 'disconnect') { const result = await auth.disconnect(selection); output(JSON.stringify(result)); return result; }
  if (command === 'export') {
    const path = parsed.values.file ?? error('SUBSCRIPTION_TRANSFER_FILE_REQUIRED'); const current = await auth.observe(selection);
    const result = await auth.exportForTransfer({ expectedConnection: current.connection, path }); output(JSON.stringify(result)); return result;
  }
  if (command === 'import') {
    const path = parsed.values.file ?? error('SUBSCRIPTION_TRANSFER_FILE_REQUIRED'); const acceptedTransferDigest = parsed.values['accepted-digest'] ?? error('SUBSCRIPTION_TRANSFER_DIGEST_REQUIRED');
    const result = await auth.importTransfer({ ...selection, path, acceptedTransferDigest }); output(JSON.stringify(result)); return result;
  }
  if (command === 'catalog') {
    const current = SubscriptionConnectionObservationSchema.parse(await auth.observe(selection));
    if (current.status !== 'ready' || !current.planUsageEnabled) error('SUBSCRIPTION_REAUTHORIZATION_REQUIRED');
    const expectedConnection: SubscriptionConnectionRef = current.connection;
    const authorize = async () => {
      const observed = SubscriptionConnectionObservationSchema.parse(await auth.observe(selection));
      if (observed.status !== 'ready' || !observed.planUsageEnabled || JSON.stringify(observed.connection) !== JSON.stringify(expectedConnection)) error('SUBSCRIPTION_AUTHORITY_CHANGED');
    };
    const models = await (dependencies.catalog ?? listSubscriptionModels)({ expectedConnection, credential: (signal) => auth.accessToken({ expectedConnection, signal }), authorize }, AbortSignal.timeout(20_000));
    await authorize();
    const result = SubscriptionOwnerReceiptSchema.parse({ version: 1, connection: expectedConnection, label: current.label ?? 'ChatGPT account', models });
    if (parsed.values.receipt) await publishReceipt(parsed.values.receipt, result);
    output(JSON.stringify(result)); return result;
  }
  error('SUBSCRIPTION_COMMAND_INVALID');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runSubscriptionSetup(process.argv.slice(2)).catch((failure: unknown) => {
    const candidate = failure instanceof Error ? failure.message : '';
    process.stderr.write(`${/^SUBSCRIPTION_[A-Z_]+$/.test(candidate) ? candidate : 'SUBSCRIPTION_COMMAND_FAILED'}\n`); process.exitCode = 1;
  });
}
