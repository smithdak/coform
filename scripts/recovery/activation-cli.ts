import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readPrivateRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { verifyArchive } from './archive.js';
import { applyInstallationActivation } from './activation.js';
import { InstallationActivationRequestSchema, prepareInstallationActivation, readActivationPlan } from './activation-plan.js';
import { runActivatedService } from './activation-service.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { request: { type: 'string' }, staged: { type: 'string' }, accept: { type: 'string' }, service: { type: 'string' }, quiesced: { type: 'boolean', default: false } } });
let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
const abort = new AbortController(); const cancel = () => abort.abort(new Error('Operator cancelled installation recovery'));
process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
const required = (name: 'request' | 'staged' | 'accept' | 'service'): string => { const value = values[name]; if (!value) throw new Error('A required activation option is missing'); return value; };
try {
  if (positionals.length !== 1) throw new Error('Choose plan, apply, or service');
  if (positionals[0] === 'plan') {
    const bytes = await readPrivateRecoveryRecord(resolve(required('request')));
    if (!bytes) throw new Error('A private activation request file is required');
    const request = InstallationActivationRequestSchema.parse(JSON.parse(bytes.toString('utf8')));
    deadlineTimer = setTimeout(() => abort.abort(new Error('Activation command deadline expired')), request.timeoutMs);
    const archive = await verifyArchive(request.archive, request.checksum, { deadline: Date.now() + request.timeoutMs, signal: abort.signal });
    const password = process.env[archive.configuration.database.passwordEnvironment]; if (!password) throw new Error('The private database credential is missing');
    const result = await prepareInstallationActivation(request, { password, quiesced: values.quiesced, signal: abort.signal });
    console.log(JSON.stringify({ status: 'review-required', planDigest: result.planDigest, planFile: `${request.staged}/ACTIVATION-PLAN.json`, restoredScopes: result.plan.database.restoredScopeDigests.length, lostSourceEntities: result.plan.database.lostSourceEntities.length, currentAccountingRecords: result.plan.database.currentAccounting.length, activation: 'not-authorized' }));
  } else if (positionals[0] === 'apply') {
    const staged = resolve(required('staged')), plan = await readActivationPlan(staged); if (!plan) throw new Error('The private activation plan is missing');
    deadlineTimer = setTimeout(() => abort.abort(new Error('Activation command deadline expired')), plan.request.timeoutMs);
    const password = process.env[plan.sourceConfiguration.database.passwordEnvironment]; if (!password) throw new Error('The private database credential is missing');
    console.log(JSON.stringify(await applyInstallationActivation({ staged, acceptedPlanDigest: required('accept'), quiesced: values.quiesced }, { password, signal: abort.signal })));
  } else if (positionals[0] === 'service') {
    process.off('SIGINT', cancel); process.off('SIGTERM', cancel);
    await runActivatedService(resolve(required('staged')), required('service'));
  } else throw new Error('Choose plan, apply, or service');
} catch {
  console.error('Installation recovery refused or was interrupted. Inspect the private plan and docs/recovery-activation.md. Source retirement may already be permanent; keep services stopped and resume this same plan. Do not remove fences or repeat provider work.');
  process.exitCode = 1;
} finally { if (deadlineTimer) clearTimeout(deadlineTimer); process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
