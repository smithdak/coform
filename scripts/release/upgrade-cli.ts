import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { readRegular } from './common.js';
import { prepareUpgradePlan } from './upgrade-plan.js';
import { checkpointUpgrade, type UpgradeOperationOptions } from './upgrade-checkpoint.js';
import { certifyOriginalReleaseRestore, inspectUpgradeCandidate, startUpgradeCandidate, stopUpgradeCandidate, verifyUpgradeCandidate } from './upgrade-candidate.js';
import { approveUpgradePromotion } from './upgrade-promotion.js';

export async function upgradeCli(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: { request: { type: 'string' }, directory: { type: 'string' }, 'accept-digest': { type: 'string' }, reviewer: { type: 'string' }, quiesced: { type: 'boolean', default: false }, 'postgres-container': { type: 'string' }, 'timeout-seconds': { type: 'string', default: '300' } } });
  const seconds = Number(values['timeout-seconds']);
  if (positionals.length !== 1 || !Number.isInteger(seconds) || seconds < 1 || seconds > 3600) throw new Error('Use upgrade plan|checkpoint|start|status|stop|verify|approve-promotion|restore-proof with a bounded timeout');
  const controller = new AbortController(), abort = () => controller.abort(); process.once('SIGINT', abort); process.once('SIGTERM', abort);
  const limits = { deadline: Date.now() + seconds * 1000, signal: controller.signal, maxRows: 100_000, maxBytes: 100_000_000 };
  const options: UpgradeOperationOptions = { limits, ...(values['postgres-container'] ? { postgresContainer: values['postgres-container'] } : {}) };
  try {
    if (positionals[0] === 'plan') {
      if (!values.request) throw new Error('Upgrade plan requires an explicit private --request JSON file');
      const result = await prepareUpgradePlan(JSON.parse((await readRegular(values.request, 5_000_000, limits)).toString()), limits);
      return { operationId: result.operationId, planDigest: result.digest, currentRevision: result.current.manifest.revision, candidateRevision: result.candidate.manifest.revision, status: result.status };
    }
    if (!values.directory) throw new Error('Upgrade operation requires its exact private --directory');
    switch (positionals[0]) {
      case 'checkpoint': {
        const result = await checkpointUpgrade({ directory: values.directory, acceptedPlanDigest: values['accept-digest'] ?? '', quiesced: values.quiesced }, options);
        return { operationId: result.operationId, checkpointDigest: result.digest, archiveDigest: result.archiveDigest, status: result.state };
      }
      case 'start': return startUpgradeCandidate({ directory: values.directory, acceptedCheckpointDigest: values['accept-digest'] ?? '' }, options);
      case 'status': return inspectUpgradeCandidate(values.directory, limits);
      case 'stop': { const result = await stopUpgradeCandidate(values.directory, limits); return { containerId: result.containerId, stopped: result.stopped }; }
      case 'verify': { const result = await verifyUpgradeCandidate(values.directory, options); return { verificationDigest: result.digest, imageId: result.imageId, forwardPreservation: result.forwardPreservation, originalRestoreBridge: result.originalRestoreBridge, reopening: result.reopening }; }
      case 'approve-promotion': { const result = await approveUpgradePromotion({ directory: values.directory, acceptedVerificationDigest: values['accept-digest'] ?? '', reviewer: values.reviewer ?? '' }, options); return { approvalDigest: result.digest, imageId: result.imageId, action: result.action, originalRestoreBridge: result.originalRestoreBridge }; }
      case 'restore-proof': { const result = await certifyOriginalReleaseRestore(values.directory, options); return { operationId: result.operationId, receiptDigest: result.digest, originalRevision: result.originalRevision, archiveDigest: result.archiveDigest, next: result.next }; }
      default: throw new Error('Unknown upgrade operation');
    }
  } finally { process.removeListener('SIGINT', abort); process.removeListener('SIGTERM', abort); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await upgradeCli(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error instanceof z.ZodError || error instanceof SyntaxError ? 'Invalid private upgrade configuration or evidence; details withheld' : error instanceof Error ? error.message : 'Upgrade operation refused'); process.exitCode = 1; }
}
