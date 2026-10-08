import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { readPrivateRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { applyTemporalOperation, initializeTemporalJournal, inspectTemporalOperationJournal, prepareTemporalOperation, resolveTemporalNoEffect, TemporalJournalInitializationSchema, TemporalOperationRequestSchema } from './temporal-operations.js';
import { readTemporalJournal } from './temporal-operation-records.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { request: { type: 'string' }, directory: { type: 'string' }, accept: { type: 'string' }, quiesced: { type: 'boolean', default: false }, 'timeout-ms': { type: 'string', default: '120000' } } });
const abort = new AbortController(), cancel = () => abort.abort(new Error('Temporal operator command cancelled'));
process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
let timer: ReturnType<typeof setTimeout> | undefined;
const required = (name: 'request' | 'directory' | 'accept') => { const value = values[name]; if (!value) throw new Error('Required Temporal operator option is missing'); return value; };
try {
  const timeout = Number(values['timeout-ms']);
  if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 300000 || positionals.length !== 1) throw new Error('Use one supported operation and a bounded timeout');
  const limits = { deadline: Date.now() + timeout, signal: abort.signal }; timer = setTimeout(cancel, timeout);
  const action = positionals[0];
  if (action === 'initialize' || action === 'plan') {
    const bytes = await readPrivateRecoveryRecord(resolve(required('request'))); if (!bytes) throw new Error('A private Temporal operation request is required');
    if (action === 'initialize') {
      const binding = await initializeTemporalJournal(TemporalJournalInitializationSchema.parse(JSON.parse(bytes.toString())), limits);
      console.log(JSON.stringify({ status: 'original-execution-recorded', bindingDigest: binding.digest, effect: 'not-authorized' }));
    } else {
      const plan = await prepareTemporalOperation(TemporalOperationRequestSchema.parse(JSON.parse(bytes.toString())), limits);
      console.log(JSON.stringify({ status: 'review-required', action: plan.action, sequence: plan.sequence, planDigest: plan.digest, effect: 'not-authorized' }));
    }
  } else if (action === 'apply' || action === 'observe' || action === 'resolve-no-effect') {
    const input = { directory: resolve(required('directory')), acceptedPlanDigest: required('accept'), quiesced: values.quiesced };
    if (action === 'observe') {
      const history = await readTemporalJournal(input.directory, limits);
      if (!history.current?.intent && !history.current?.receipt) throw new Error('Observation requires an already accepted intent; it never authorizes an effect');
    }
    const receipt = await (action === 'resolve-no-effect' ? resolveTemporalNoEffect : applyTemporalOperation)(input, limits);
    console.log(JSON.stringify({ status: receipt.execution.state.Status, action: receipt.action, outcome: receipt.outcome, sequence: receipt.sequence, planDigest: receipt.planDigest, receiptDigest: receipt.digest, namespace: receipt.namespace ? 'existing-identity-verified' : 'unchanged' }));
  } else if (action === 'status') {
    const directory = resolve(required('directory')), history = await readTemporalJournal(directory, limits), plan = history.current?.plan;
    if (plan && !history.current?.receipt) console.log(JSON.stringify({ status: 'pending-review-or-observation', action: plan.action, sequence: plan.sequence, planDigest: plan.digest, effect: 'not-repeated' }));
    else {
      const current = await inspectTemporalOperationJournal(history.binding.staged, limits);
      console.log(JSON.stringify({ status: current!.execution.state.Status, sequence: plan?.sequence ?? 0, planDigest: plan?.digest ?? null, receiptDigest: current!.receiptDigest }));
    }
  } else throw new Error('Choose initialize, plan, apply, observe, resolve-no-effect or status');
} catch {
  console.error('Temporal operation refused or remains uncertain. Keep workers stopped, retain the exact private plan and journal, and inspect docs/recovery-successor-inventory.md. Do not restart Docker manually, delete receipts, create another container, or replay provider work.');
  process.exitCode = 1;
} finally { if (timer) clearTimeout(timer); process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
