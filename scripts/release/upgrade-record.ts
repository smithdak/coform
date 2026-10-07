import { recoverInterruptedRecoveryPublication, writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { bounded, readRegular, type Limits } from './common.js';

/** Upgrade journals use the same no-overwrite, fsynced publication protocol as
 * restoration authority. A crash between link and temporary cleanup must remain
 * readable by status/stop/proof; unrelated hardlinks still fail closed. */
export const writeUpgradeRecord = writeImmutableRecoveryRecord;
export async function readUpgradeRecord(path: string, maximum: number, limits: Limits): Promise<Buffer> {
  bounded(limits); await recoverInterruptedRecoveryPublication(path); bounded(limits);
  return readRegular(path, maximum, limits);
}
