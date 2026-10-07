import { dirname, join } from 'node:path';
import type { InstallationActivationPlan } from './activation-plan.js';
import { activationDigest } from './activation-state.js';
import { ComposeContainerSchema, composeContainerDigest, type ComposeContainer, type InspectionLimits } from './inventory-compose.js';
import { inventoryDigest, inventoryParse, readInventoryFile } from './inventory-common.js';

/** Existing cluster bytes do not authorize a new PostgreSQL image or container.
 * Prove continuity from the exact source observation accepted by activation,
 * before publishing the successor's own current observation. */
export async function assertSuccessorPostgresContinuity(
  plan: Pick<InstallationActivationPlan, 'sourceConfiguration' | 'sourceInventory' | 'sourceInventoryDigest'>,
  actual: ComposeContainer,
  limits: InspectionLimits,
): Promise<void> {
  const pointer = plan.sourceConfiguration.inspection;
  if (!pointer || activationDigest(plan.sourceInventory) !== plan.sourceInventoryDigest) throw new Error('Successor PostgreSQL requires its exact activated source inspection');
  const directory = dirname(pointer.manifestFile);
  const root = plan.sourceConfiguration.roots.find(root => root.path === directory && root.components.join(',') === 'configuration');
  if (!root || pointer.manifestFile !== join(directory, 'inspection.json')) throw new Error('Activated PostgreSQL inspection has no exact private source root');
  const entry = plan.sourceInventory.find(entry => entry.path === `roots/${root.id}/container-postgres.json`);
  const content = await readInventoryFile(join(directory, 'container-postgres.json'), limits, 10_000_000);
  if (!entry || entry.type !== 'file' || entry.size !== Buffer.byteLength(content) || entry.sha256 !== inventoryDigest(content)) throw new Error('Original PostgreSQL observation changed after activation review');
  const original = inventoryParse(ComposeContainerSchema, JSON.parse(content), 'activated PostgreSQL observation');
  if (original.Id !== actual.Id || original.Image !== actual.Image || composeContainerDigest(original) !== composeContainerDigest(actual)) throw new Error('Successor PostgreSQL container, image or authority differs from the exact activated source');
}
