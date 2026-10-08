import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readPrivateRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { verifyArchive } from './archive.js';
import { applyDisposal } from './disposal.js';
import { DisposalRequestSchema, prepareDisposal, readDisposalPlan } from './disposal-plan.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { request: { type: 'string' }, directory: { type: 'string' }, accept: { type: 'string' }, quiesced: { type: 'boolean', default: false } } });
const abort = new AbortController(); const cancel = () => abort.abort(new Error('Operator cancelled decommissioning'));
process.once('SIGINT', cancel); process.once('SIGTERM', cancel); let timer: ReturnType<typeof setTimeout> | undefined;
const required = (key: 'request' | 'directory' | 'accept') => { const value = values[key]; if (!value) throw new Error('Required private decommission option missing'); return value; };
try {
  if (positionals.length !== 1) throw new Error('Choose plan, inspect or apply');
  if (positionals[0] === 'plan') {
    const bytes = await readPrivateRecoveryRecord(resolve(required('request'))); if (!bytes) throw new Error('Private decommission request missing');
    const request = DisposalRequestSchema.parse(JSON.parse(bytes.toString('utf8'))); timer = setTimeout(cancel, request.timeoutMs);
    const password = process.env[request.configuration.database.passwordEnvironment]; if (!password) throw new Error('Private database credential missing');
    const result = await prepareDisposal(request, { password, quiesced: values.quiesced, signal: abort.signal });
    console.log(JSON.stringify({ status: 'review-required', planDigest: result.digest, planFile: `${request.directory}/DISPOSAL-PLAN.json`, removableRoots: result.plan.targets.filter(target => target.disposition === 'remove-operational-copy').map(target => target.id), retainedTargets: result.plan.targets.filter(target => target.disposition === 'retain-delivered-target-or-effect-authority').map(target => target.id), stoppedContainers: result.plan.containers.length, archiveDigest: result.plan.archiveDigest, sourceRetired: false, ...(result.plan.subscription ? { subscription: { action: 'local-credential-redaction', registrations: result.plan.subscription.metadata.registrations.length, retainedCredentialDirectory: result.plan.subscription.metadata.source.directory, remoteRevocation: 'not-requested' } } : {}) }));
  } else if (positionals[0] === 'inspect') {
    const result = await readDisposalPlan(resolve(required('directory'))); timer = setTimeout(cancel, result.plan.request.timeoutMs);
    await verifyArchive(result.plan.archive, result.plan.archiveDigest, { deadline: Date.now() + result.plan.request.timeoutMs, signal: abort.signal });
    console.log(JSON.stringify({ status: 'retained-archive-verified', planDigest: result.digest, operationId: result.plan.operationId, archiveDigest: result.plan.archiveDigest, removal: result.plan.removal, ...(result.plan.subscription ? { retainedCredentialDirectory: result.plan.subscription.metadata.source.directory } : {}), retainedTargets: result.plan.targets.filter(target => target.disposition === 'retain-delivered-target-or-effect-authority').map(target => target.id) }));
  } else if (positionals[0] === 'apply') {
    const directory = resolve(required('directory')), { plan } = await readDisposalPlan(directory); timer = setTimeout(cancel, plan.request.timeoutMs);
    const password = process.env[plan.request.configuration.database.passwordEnvironment]; if (!password) throw new Error('Private database credential missing');
    console.log(JSON.stringify(await applyDisposal({ directory, acceptedPlanDigest: required('accept'), quiesced: values.quiesced }, { password, signal: abort.signal })));
  } else throw new Error('Choose plan, inspect or apply');
} catch {
  console.error('Decommissioning refused or was interrupted. Inspect the private plan and docs/retention-and-decommission.md. Retirement may already be permanent: keep services stopped and resume the exact accepted plan. Never remove tombstones, replace target paths, or replay provider work.');
  process.exitCode = 1;
} finally { if (timer) clearTimeout(timer); process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
