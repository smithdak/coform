import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readPrivateRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { verifyArchive } from './archive.js';
import { applySubscriptionRecovery, inspectSubscriptionRecoveryContext, prepareSubscriptionRecovery, readSubscriptionRecoveryPlan, SubscriptionRecoveryRequestSchema } from './subscription-recovery.js';

const abort = new AbortController(), cancel = () => abort.abort(new Error('Operator cancelled subscription recovery'));
process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
let timer: ReturnType<typeof setTimeout> | undefined;
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { request: { type: 'string' }, directory: { type: 'string' }, accept: { type: 'string' }, quiesced: { type: 'boolean', default: false } } });
  if (positionals.length !== 1) throw new Error('Choose plan, apply or inspect');
  if (positionals[0] === 'plan') {
    if (!values.request || values.directory || values.accept) throw new Error('Plan requires only its private request file and stopped-writer attestation');
    const bytes = await readPrivateRecoveryRecord(resolve(values.request)); if (!bytes) throw new Error('Private request is missing');
    const request = SubscriptionRecoveryRequestSchema.parse(JSON.parse(bytes.toString('utf8')));
    timer = setTimeout(() => abort.abort(new Error('Subscription recovery deadline expired')), request.timeoutMs);
    const archive = await verifyArchive(request.archive, request.checksum, { deadline: Date.now() + request.timeoutMs, signal: abort.signal });
    const password = process.env[archive.configuration.database.passwordEnvironment]; if (!password) throw new Error('Private database credential is missing');
    const result = await prepareSubscriptionRecovery(request, { password, quiesced: values.quiesced, signal: abort.signal });
    console.log(JSON.stringify({ status: 'review-required', planDigest: result.planDigest, planFile: `${request.directory}/SUBSCRIPTION-RECOVERY-PLAN.json`, registrations: result.plan.metadata.registrations.length, activation: 'not-authorized' }));
  } else if (positionals[0] === 'apply' || positionals[0] === 'inspect') {
    if (!values.directory || !values.accept || values.request) throw new Error('Apply and inspect require exact plan directory and accepted digest');
    const input = { directory: resolve(values.directory), acceptedPlanDigest: values.accept };
    const { plan } = await readSubscriptionRecoveryPlan(input);
    timer = setTimeout(() => abort.abort(new Error('Subscription recovery deadline expired')), plan.request.timeoutMs);
    const password = process.env[plan.sourceConfiguration.database.passwordEnvironment]; if (!password) throw new Error('Private database credential is missing');
    if (positionals[0] === 'apply') {
      const result = await applySubscriptionRecovery({ ...input, quiesced: values.quiesced }, { password, signal: abort.signal });
      console.log(JSON.stringify({ status: result.status, planDigest: result.planDigest, retirementDigest: result.retirement.digest, restorationDigest: result.restoration.digest, requiresOwnerSignIn: true, activation: 'not-authorized' }));
    } else {
      const result = await inspectSubscriptionRecoveryContext(input, { password, limits: { maxEntities: plan.request.maxDatabaseEntries, maxBytes: plan.request.maxDatabaseBytes, deadline: Date.now() + plan.request.timeoutMs, signal: abort.signal } });
      console.log(JSON.stringify({ status: 'registration-restoration-verified', planDigest: result.planDigest, contextDigest: result.contextDigest, activation: 'not-authorized' }));
    }
  } else throw new Error('Choose plan, apply or inspect');
} catch {
  console.error('Subscription recovery refused or was interrupted. Inspect the private plan. Source credentials may already be permanently retired; keep services stopped and resume the exact accepted plan. Never restore rotating token files or remove retirement records.');
  process.exitCode = 1;
} finally { if (timer) clearTimeout(timer); process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
