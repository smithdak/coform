import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { RecoveryConfigurationSchema } from './archive.js';
import { inventoryParse, readInventoryFile } from './inventory-common.js';
import { ComposeInventorySelectionSchema } from './inventory-profile.js';
import { validateRecoveryInspection, writeComposeInventory } from './inventory.js';

const abort = new AbortController();
const cancel = () => abort.abort(new Error('Operator cancelled recovery inventory'));
process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { selection: { type: 'string' }, config: { type: 'string' }, stopped: { type: 'boolean', default: false } } });
  if (positionals.length !== 1) throw new Error('Choose generate, refresh or check');
  const operation = { signal: abort.signal, deadline: Date.now() + 600_000 };
  if (positionals[0] === 'generate' || positionals[0] === 'refresh') {
    if (!values.selection || values.config || values.stopped) throw new Error('Generation requires one private selection file');
    const raw: unknown = JSON.parse(await readInventoryFile(resolve(values.selection), operation));
    const result = raw && typeof raw === 'object' && 'profile' in raw && raw.profile === 'linux-recovery-containers@1'
      ? await (await import('./inventory-successor.js')).writeSuccessorInventory(inventoryParse((await import('./inventory-successor-profile.js')).RecoveryContainerInventorySelectionSchema, raw, 'successor inventory selection'), positionals[0], {}, operation)
      : await writeComposeInventory(inventoryParse(ComposeInventorySelectionSchema, raw, 'Compose inventory selection'), positionals[0], {}, operation);
    console.log(JSON.stringify({ status: 'inspected', inspectionId: result.inspectionId, snapshots: result.snapshots, sourceFiles: result.sourceFiles }));
  } else if (positionals[0] === 'check') {
    if (!values.config || values.selection) throw new Error('Check requires one private recovery configuration');
    const configuration = inventoryParse(RecoveryConfigurationSchema, JSON.parse(await readInventoryFile(resolve(values.config), operation)), 'recovery configuration');
    if (!configuration.inspection) throw new Error('This configuration has no current inspection manifest');
    await validateRecoveryInspection(configuration, operation, { requireStopped: values.stopped });
    console.log(JSON.stringify({ status: 'current-inspection-verified', selectedWriters: values.stopped ? 'stopped' : 'observed-or-stopped', quiescence: 'not-certified' }));
  } else throw new Error('Choose generate, refresh or check');
} catch {
  console.error('Recovery inventory refused or was interrupted. Inspect the private selection and docs/recovery-inventory.md. Keep any pending marker; explicitly refresh after resolving the current source authority. Private settings are withheld.');
  process.exitCode = 1;
} finally { process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
