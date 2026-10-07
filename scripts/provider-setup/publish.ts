import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { privateDirectory, readPrivate, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { digest, readPlan, recheckPlan, sha, type ProductTransport } from './plan.js';
import { AccountProbeReportSchema } from './probe.js';
import { readProtocol } from './protocol.js';
import { assembleProviderPublication } from './assembly.js';

export const ProbeSettlementSchema = z.strictObject({ version: z.literal(1), accountReportDigest: sha, currency: z.string().regex(/^[A-Z]{3}$/), costMinor: z.number().int().nonnegative(), providerReceiptSha256: sha, reviewedBy: z.string().min(1).max(200) });
/** Publishes new private review files only. Operator installation/restart and all
 * business conditions, work grants and delivery decisions remain separate. */
export async function publishProviderSetup(input: { directory: string; outputDirectory: string; cookie: string; acceptedPlanDigest: string; acceptedAccountDigest: string; settlement: unknown; transport?: ProductTransport }) {
  const plan = await readPlan(input.directory), protocol = await readProtocol(input.directory);
  const account = AccountProbeReportSchema.parse(JSON.parse(await readPrivate(join(input.directory, 'account-report.json'), 100_000)));
  const intent = JSON.parse(await readPrivate(join(input.directory, 'ACCOUNT-INTENT.json'), 100_000)) as Record<string, unknown>;
  const settlement = ProbeSettlementSchema.parse(input.settlement);
  if (plan.digest !== input.acceptedPlanDigest || account.digest !== input.acceptedAccountDigest || account.kind !== 'actual-provider-account' || account.planDigest !== plan.digest || account.protocolDigest !== protocol.digest || account.sourceFingerprint !== plan.sourceFingerprint || account.localProbeId !== `provider-probe-${plan.operationId}` || account.requests !== account.steps || account.requests > plan.request.provider.maxSteps || account.costMinor !== null || account.reservedMinor !== plan.request.conformanceAllowance.reservedMinor || account.currency !== plan.request.conformanceAllowance.currency || plan.installation.observation !== 'actual-containers') throw new Error('Exact real account capability evidence and reviewed plan are required');
  const expectedIntent = { version: 1, kind: 'actual-provider-account', planDigest: plan.digest, protocolDigest: protocol.digest, localProbeId: account.localProbeId, ...plan.request.conformanceAllowance, costMinor: null, retry: 'never-redispatch-this-intent' };
  if (digest(intent) !== digest(expectedIntent)) throw new Error('Retained provider dispatch intent changed');
  for (const [index, providerResponseId] of account.providerResponseIds.entries()) {
    const sequence = index + 1, clientRequestId = `${account.localProbeId}-${sequence}`;
    const request = JSON.parse(await readPrivate(join(input.directory, `REQUEST-${sequence}.json`), 10_000)) as unknown;
    const response = JSON.parse(await readPrivate(join(input.directory, `RESPONSE-${sequence}.json`), 10_000)) as unknown;
    if (digest(request) !== digest({ version: 1, planDigest: plan.digest, sequence, clientRequestId }) || digest(response) !== digest({ version: 1, planDigest: plan.digest, sequence, clientRequestId, providerResponseId })) throw new Error('Retained provider request or response identity changed');
  }
  if (settlement.accountReportDigest !== account.digest || settlement.currency !== account.currency || settlement.costMinor > account.reservedMinor || settlement.reviewedBy !== plan.request.ownerId) throw new Error('An exact operator-reviewed billing receipt within the separate allowance is required');
  await recheckPlan(plan, input.cookie, input.transport);
  const assembled = assembleProviderPublication({ plan, account, protocol, settlement, outputDirectory: input.outputDirectory, token: randomBytes(32).toString('hex') });
  await privateDirectory(dirname(input.outputDirectory), false); await mkdir(input.outputDirectory, { mode: 0o700 }); await privateDirectory(input.outputDirectory, false);
  for (const [name, body] of Object.entries(assembled.files)) await writePrivate(join(input.outputDirectory, name), body);
  return assembled.publication;
}
