import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { InstallationActivationPlan } from './activation-plan.js';
import { activationDigest } from './activation-state.js';
import { canonical } from './archive.js';
import { InventoryDigestSchema, InventoryPathSchema, inventoryDigest, inventoryObjectDigest, inventoryParse } from './inventory-common.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { digest as engineeringDigest } from '../provider-setup/plan.js';
import { restoredPath } from './activation-inventory.js';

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
  const expected = await Promise.all(installed.map(async kind => {
    const sourcePaths = plan.sourceConfiguration.configuration[kind], compiled = plan.configuration.files.find(file => file.relativePath === `${kind}.configuration.json`);
    if (sourcePaths.length !== 1 || !compiled) throw new Error('Optional successor requires one exact compiled configuration per installed role');
    const configuration = JSON.parse(compiled.content) as unknown;
    if (kind === 'engineering' && plan.subscription?.engineering) {
      // Physical cutover retains the original archived provider declaration.
      // The separately accepted certificate changes only its one provider;
      // neither that historical receipt nor its physical paths are rewritten.
      const certificate = plan.subscription.engineering.certificate;
      const original = EngineeringWorkerConfigSchema.parse(JSON.parse(await read(restoredPath(plan.sourceConfiguration, staged, sourcePaths[0]!))));
      if (engineeringDigest(original) !== certificate.sourceWorkerDigest) throw new Error('Historical engineering target differs from the accepted certificate source');
      const remap = (path: string) => restoredPath(plan.sourceConfiguration, staged, path);
      const historical = EngineeringWorkerConfigSchema.parse({ ...original, dataRoot: remap(original.dataRoot), candidateJournalRoot: remap(original.candidateJournalRoot), repositories: original.repositories.map(repository => ({ ...repository, rootPath: remap(repository.rootPath), effectLockPath: remap(repository.effectLockPath) })) });
      const matched = historical.providers?.filter(provider => provider.runtimeId === certificate.previousRuntimeId && provider.repositoryId === certificate.repositoryId);
      if (matched?.length !== 1) throw new Error('Historical engineering target lacks its exact replaced provider');
      const current = EngineeringWorkerConfigSchema.parse({ ...historical, providers: historical.providers!.map(provider => provider === matched[0] ? { ...provider, runtimeId: certificate.runtime.id, runtimeRevision: certificate.runtime.revision, adapterVersion: certificate.runtime.adapterVersion, provider: certificate.provider } : provider) });
      if (inventoryObjectDigest(current) !== inventoryObjectDigest(configuration)) throw new Error('Compiled engineering target changed beyond its exact certificate replacement');
      return { sourcePath: sourcePaths[0]!, kind, configuration: historical };
    }
    return { sourcePath: sourcePaths[0]!, kind, configuration };
  }));
  if (recorded.planFingerprint !== fingerprint || inventoryObjectDigest(recorded.configurations) !== inventoryObjectDigest(expected)) throw new Error('Retained target configuration differs from the current compiled worker bindings');
  const directory = join(staged, 'restored-configuration'); await canonical(directory, true);
  const names = expected.map((entry, index) => `${entry.kind}-${index}.json`);
  if (inventoryObjectDigest((await readdir(directory)).sort()) !== inventoryObjectDigest([...names].sort())) throw new Error('Restored target configuration contains omitted or interrupted files');
  for (const [index, entry] of expected.entries()) if (inventoryObjectDigest(JSON.parse(await read(join(directory, names[index]!)))) !== inventoryObjectDigest(entry.configuration)) throw new Error('Retained target configuration bytes differ from the exact compiled binding');
  return directory;
}
