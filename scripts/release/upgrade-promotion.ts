import { join } from 'node:path';
import { z } from 'zod';
import { captureSourceInventory } from '../recovery/archive.js';
import { withRecoveryLocks } from '../recovery/authorize-targets.js';
import { bounded, digest } from './common.js';
import { verifyBuiltRelease } from './image.js';
import { inspectUpgradeCandidate } from './upgrade-candidate.js';
import { assertUpgradeOriginalAuthority, captureUpgradeSchema, captureUpgradeSourceDatabase, readUpgradeCheckpoint, readUpgradePlan, upgradeSourceAdapter, type UpgradeOperationOptions } from './upgrade-checkpoint.js';
import { readUpgradeRecord, writeUpgradeRecord } from './upgrade-record.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const verifiedPayload = z.strictObject({
  version: z.literal(1), planDigest: hash, checkpointDigest: hash, intentDigest: hash, containerId: hash,
  imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/), health: z.literal('maintenanceProtocol1-ready-false'),
  routes: z.literal('auth-business-streaming-closed'), forwardPreservation: z.literal('all-state-except-entity-updated-at-unchanged'),
  postStateDigest: hash, originalRestoreBridge: z.enum(['eligible-for-separate-proof', 'refused-state-changed']),
  reopening: z.literal('requires-explicit-human-decision-and-reviewed-service-replacement'),
});
const verifiedSchema = verifiedPayload.extend({ digest: hash }).refine(value => { const { digest: expected, ...body } = value; return digest(body) === expected; }, 'Candidate verification receipt digest mismatch');

/** This records a human decision and creates reviewable Compose overrides only.
 * It does not replace installed containers, reopen the API, or start workers.
 * Approval irrevocably closes the pre-opening original-release bridge, even if
 * the later manual application is interrupted. Use forward repair thereafter. */
export async function approveUpgradePromotion(input: { directory: string; acceptedVerificationDigest: string; reviewer: string }, options: UpgradeOperationOptions) {
  if (!input.reviewer.trim() || input.reviewer.length > 200 || /[\r\n\0]/.test(input.reviewer)) throw new Error('Explicit promotion reviewer identity is required');
  const plan = await readUpgradePlan(input.directory, options.limits);
  return withRecoveryLocks([join(input.directory, 'upgrade.lock')], async held => {
    const verified = verifiedSchema.parse(JSON.parse((await readUpgradeRecord(join(input.directory, 'CANDIDATE-VERIFIED.json'), 100_000, options.limits)).toString()));
    const checkpoint = await readUpgradeCheckpoint(plan, options.limits), candidate = await inspectUpgradeCandidate(input.directory, options.limits);
    if (verified.digest !== input.acceptedVerificationDigest || verified.planDigest !== plan.digest || verified.checkpointDigest !== checkpoint.digest || verified.imageId !== plan.candidate.image.imageId || verified.containerId !== candidate.containerId || !['created', 'exited', 'dead'].includes(candidate.state)) throw new Error('Promotion requires exact approval of this verified stopped candidate');
    await assertUpgradeOriginalAuthority(plan, options); await upgradeSourceAdapter(plan, options).checkQuiescence(plan.sourceConfiguration);
    if ((await captureUpgradeSourceDatabase(plan, options)).digest !== verified.postStateDigest || digest(await captureUpgradeSchema(plan, options)) !== digest(checkpoint.schema) || digest(await captureSourceInventory(plan.sourceConfiguration, options.limits)) !== digest(checkpoint.inventory)) throw new Error('Installation changed after candidate verification; promotion approval refused');
    if (digest(await verifyBuiltRelease(plan.request.candidatePackage, options.limits)) !== digest(plan.candidate.image)) throw new Error('Reviewed candidate image changed');
    const overlay = (maintenance: boolean) => ({ services: Object.fromEntries(['api', 'runner', 'realtime', 'workflow-worker'].map(service => [service, { image: plan.candidate.image.imageId, pull_policy: 'never', ...(service === 'api' && maintenance ? { environment: { COFORM_INSTALLATION_MAINTENANCE: 'true' } } : {}) }])) });
    const maintenance = overlay(true), reopen = overlay(false);
    const body = { version: 1, operationId: plan.operationId, planDigest: plan.digest, verificationDigest: verified.digest, postStateDigest: verified.postStateDigest, imageId: verified.imageId, reviewer: input.reviewer, operatorUid: process.getuid!(), originalRestoreBridge: 'permanently-closed', maintenanceOverlayDigest: digest(maintenance), reopenOverlayDigest: digest(reopen), action: 'review-only; no-installed-container-mutation', application: 'explicit-compose-api-replacement-in-maintenance; separate-human-reopening; workers-remain-stopped' };
    const receipt = { ...body, digest: digest(body) }; held(); bounded(options.limits);
    await writeUpgradeRecord(join(input.directory, 'PROMOTION-APPROVED.json'), receipt);
    await writeUpgradeRecord(join(input.directory, 'promotion-maintenance.compose.json'), maintenance);
    await writeUpgradeRecord(join(input.directory, 'reopen-api.compose.json'), reopen);
    return receipt;
  }, options.limits);
}
