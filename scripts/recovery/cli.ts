import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { captureArchive, RecoveryConfigurationSchema, stageRestore, validateBindings, verifyArchive } from './archive.js';
import { postgresAdapter, rehearsePostgresRestore } from './postgres.js';
import { authorizeOfflineTargets } from './authorize-targets.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  config: { type: 'string' }, destination: { type: 'string' }, archive: { type: 'string' }, checksum: { type: 'string' }, revision: { type: 'string' },
  quiesced: { type: 'boolean', default: false }, 'postgres-container': { type: 'string' }, 'target-database': { type: 'string' },
} });
const requireValue = (key: keyof typeof values) => { const value = values[key]; if (typeof value !== 'string' || !value) throw new Error(`Provide --${key}`); return value; };
try {
  const command = positionals[0];
  if (positionals.length !== 1) throw new Error('Choose preflight, capture, verify, stage, authorize-targets, or rehearse-postgres');
  let result: unknown;
  if (command === 'verify') {
    const manifest = await verifyArchive(resolve(requireValue('archive')), requireValue('checksum'));
    result = { archiveId: manifest.archiveId, integrity: 'verified', activation: 'blocked' };
  } else if (command === 'stage') {
    result = await stageRestore({ archive: resolve(requireValue('archive')), destination: resolve(requireValue('destination')), manifestSha256: requireValue('checksum') });
  } else if (command === 'preflight' || command === 'capture') {
    const configuration = RecoveryConfigurationSchema.parse(JSON.parse(await readFile(resolve(requireValue('config')), 'utf8')));
    const password = process.env[configuration.database.passwordEnvironment];
    if (!password) throw new Error('The private PostgreSQL password environment variable is missing');
    const adapter = postgresAdapter({ configuration, password, ...(values['postgres-container'] ? { container: values['postgres-container'] } : {}) });
    if (command === 'preflight') { await validateBindings(configuration); await adapter.checkQuiescence(configuration); result = { preflight: 'passed', captureRequiresQuiescedAttestation: true }; }
    else result = await captureArchive({ configuration, destination: resolve(requireValue('destination')), sourceRevision: requireValue('revision'), quiesced: values.quiesced, adapter });
  } else if (command === 'authorize-targets') {
    const archive = resolve(requireValue('archive')); const manifest = await verifyArchive(archive, requireValue('checksum'));
    const password = process.env[manifest.configuration.database.passwordEnvironment];
    if (!password) throw new Error('The private PostgreSQL password environment variable is missing');
    const adapter = postgresAdapter({ configuration: manifest.configuration, password, ...(values['postgres-container'] ? { container: values['postgres-container'] } : {}) });
    result = await authorizeOfflineTargets({ archive, manifestSha256: requireValue('checksum'), staged: resolve(requireValue('destination')), quiesced: values.quiesced, checkQuiescence: configuration => adapter.checkQuiescence(configuration) });
  } else if (command === 'rehearse-postgres') {
    const archive = resolve(requireValue('archive')); const manifest = await verifyArchive(archive, requireValue('checksum'));
    const password = process.env[manifest.configuration.database.passwordEnvironment];
    if (!password) throw new Error('The private PostgreSQL password environment variable is missing');
    result = await rehearsePostgresRestore({ configuration: manifest.configuration, archiveDump: join(archive, 'postgres.dump'), targetDatabase: requireValue('target-database'), password, ...(values['postgres-container'] ? { container: values['postgres-container'] } : {}) });
  } else throw new Error('Choose preflight, capture, verify, stage, authorize-targets, or rehearse-postgres');
  console.log(JSON.stringify(result));
} catch {
  // Config validation and database errors may embed tokens or URLs. Keep the CLI failure public-safe.
  console.error('Recovery refused: configuration, quiescence, destination, tool, or integrity validation failed. No service was activated. Inspect the private configuration and docs/local-recovery.md.');
  if (positionals[0] === 'authorize-targets') console.error('Source retirement may already be durable. Keep services stopped and resume the same CUTOVER-PLAN.json; do not remove retirement markers to retry.');
  process.exitCode = 1;
}
