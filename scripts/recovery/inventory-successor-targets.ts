import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { InstallationActivationPlan } from './activation-plan.js';
import { activationDigest } from './activation-state.js';
import { canonical } from './archive.js';
import { InventoryDigestSchema, InventoryPathSchema, inventoryDigest, inventoryObjectDigest, inventoryParse } from './inventory-common.js';

const roles = ['engineering', 'delivery'] as const;
const receiptSchema = z.strictObject({ version: z.literal(1), planDigest: InventoryDigestSchema, targets: z.number().int().positive(), planFingerprint: InventoryDigestSchema, stableInventoryDigest: InventoryDigestSchema });
const configurationsSchema = z.strictObject({ planFingerprint: InventoryDigestSchema, configurations: z.array(z.strictObject({ sourcePath: InventoryPathSchema, kind: z.enum(roles), configuration: z.unknown() })).min(1).max(2) });

/** These legacy cutover files remain retained evidence. Current service authority
 * comes exclusively from the immutable activation plan's compiled configuration. */
export async function inspectSuccessorTargetConfigurations(plan: InstallationActivationPlan, read: (path: string) => Promise<string>): Promise<string | undefined> {
  const installed = roles.filter(role => plan.sourceConfiguration.configuration[role].length > 0);
  if (!installed.length) return undefined;
  const staged = plan.request.staged, planDigest = activationDigest(plan);
  const verified = z.object({ targetReceiptDigest: InventoryDigestSchema }).parse(JSON.parse(await read(join(staged, 'ACTIVATION-VERIFIED.json'))));
  const targets = inventoryParse(receiptSchema, JSON.parse(await read(join(staged, 'ACTIVATION-TARGETS.json'))), 'activated physical target receipt');
  if (targets.planDigest !== planDigest || activationDigest(targets) !== verified.targetReceiptDigest) throw new Error('Optional successor targets differ from the verified activation');
  const cutover = z.object({ fingerprint: InventoryDigestSchema }).passthrough().parse(JSON.parse(await read(join(staged, 'CUTOVER-PLAN.json'))));
  const { fingerprint, ...payload } = cutover;
  if (fingerprint !== targets.planFingerprint || inventoryDigest(JSON.stringify(payload)) !== fingerprint) throw new Error('Optional target cutover differs from its committed fingerprint');
  const authorized = JSON.parse(await read(join(staged, 'DATA-TARGETS-AUTHORIZED.json'))) as unknown;
  if (inventoryObjectDigest(authorized) !== inventoryObjectDigest(payload['activation'])) throw new Error('Optional target authorization differs from its committed cutover');
  const recorded = inventoryParse(configurationsSchema, JSON.parse(await read(join(staged, 'RESTORED-WORKER-CONFIGURATIONS.json'))), 'restored target configurations');
  const expected = installed.map(kind => {
    const sourcePaths = plan.sourceConfiguration.configuration[kind], compiled = plan.configuration.files.find(file => file.relativePath === `${kind}.configuration.json`);
    if (sourcePaths.length !== 1 || !compiled) throw new Error('Optional successor requires one exact compiled configuration per installed role');
    return { sourcePath: sourcePaths[0]!, kind, configuration: JSON.parse(compiled.content) as unknown };
  });
  if (recorded.planFingerprint !== fingerprint || inventoryObjectDigest(recorded.configurations) !== inventoryObjectDigest(expected)) throw new Error('Retained target configuration differs from the current compiled worker bindings');
  const directory = join(staged, 'restored-configuration'); await canonical(directory, true);
  const names = expected.map((entry, index) => `${entry.kind}-${index}.json`);
  if (inventoryObjectDigest((await readdir(directory)).sort()) !== inventoryObjectDigest([...names].sort())) throw new Error('Restored target configuration contains omitted or interrupted files');
  for (const [index, entry] of expected.entries()) if (inventoryObjectDigest(JSON.parse(await read(join(directory, names[index]!)))) !== inventoryObjectDigest(entry.configuration)) throw new Error('Retained target configuration bytes differ from the exact compiled binding');
  return directory;
}
