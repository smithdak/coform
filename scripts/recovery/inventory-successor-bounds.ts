import type { InspectionLimits } from './inventory-compose.js';
import { inventoryBounded, inventoryDigest, readInventoryFile } from './inventory-common.js';

export const maximumSuccessorAuthorityFiles = 20_000;
export type SuccessorAuthorityFile = { path: string; digest: string };
type Settings = { maxEntries: number; maxBytes: number };

export function assertSuccessorAuthorityCount(count: number, settings: Pick<Settings, 'maxEntries'>) {
  if (count > Math.min(settings.maxEntries, maximumSuccessorAuthorityFiles)) throw new Error('Successor current authority exceeds its bounded record limit');
}

/** Count every read, including host-reported files. A repeated path must retain
 * the same digest; external observation never bypasses private file or byte checks. */
export function successorAuthorityCollector(settings: Settings, limits: InspectionLimits) {
  const entries: SuccessorAuthorityFile[] = [], known = new Map<string, string>();
  let bytes = 0;
  const maximumBytes = Math.min(settings.maxBytes, 100_000_000);
  async function read(path: string) {
    inventoryBounded(limits); assertSuccessorAuthorityCount(entries.length + 1, settings);
    const content = await readInventoryFile(path, limits, Math.min(20_000_000, maximumBytes - bytes));
    bytes += Buffer.byteLength(content);
    if (bytes > maximumBytes) throw new Error('Successor current authority exceeds its bounded inspection limit');
    const digest = inventoryDigest(content), previous = known.get(path);
    if (previous && previous !== digest) throw new Error('Successor authority changed between its recorded observations');
    known.set(path, digest); entries.push({ path, digest }); return content;
  }
  async function observe(files: readonly SuccessorAuthorityFile[]) {
    inventoryBounded(limits); assertSuccessorAuthorityCount(entries.length + files.length, settings);
    for (const file of files) if (inventoryDigest(await read(file.path)) !== file.digest) throw new Error('Observed host authority differs from its current private source file');
  }
  return { sourceFiles: entries as readonly SuccessorAuthorityFile[], read, observe };
}
