import { parseArgs } from 'node:util';
import { readPrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { prepareDeliverySetup } from './plan.js';
import { publishDeliverySetup } from './publication.js';

async function main() {
  const { positionals, values } = parseArgs({ strict: true, allowPositionals: true, options: { request: { type: 'string' }, directory: { type: 'string' }, 'session-file': { type: 'string' }, 'accept-plan': { type: 'string' }, output: { type: 'string' } } });
  const action = positionals[0];
  if (positionals.length !== 1 || !['prepare', 'publish'].includes(action ?? '') || !values.directory || !values['session-file']) throw new Error('Use prepare or publish with an explicit private directory and current session file');
  const cookie = (await readPrivate(values['session-file'], 1024)).trim();
  if (action === 'prepare') {
    if (!values.request) throw new Error('Explicit private request file required');
    const plan = await prepareDeliverySetup({ request: JSON.parse(await readPrivate(values.request, 100_000)), directory: values.directory, cookie });
    console.log(JSON.stringify({ status: 'prepared-for-human-review', digest: plan.digest, sourceFingerprint: plan.sourceFingerprint, expiresAt: plan.expiresAt, installed: false })); return;
  }
  if (!values.output || !values['accept-plan']) throw new Error('Explicit review digest and new publication directory required');
  const receipt = await publishDeliverySetup({ directory: values.directory, outputDirectory: values.output, acceptedPlanDigest: values['accept-plan'], cookie });
  console.log(JSON.stringify({ status: 'published-for-operator-installation', digest: receipt.digest, installed: false, providerCalls: 0 }));
}
// Process, HTTP and filesystem errors can contain private values. Never print
// them or raw request/session/environment/configuration objects at this boundary.
main().catch(() => { console.error('DELIVERY_SETUP_REFUSED: No installed configuration was changed. Review the private request, current inventory, permissions and plan.'); process.exitCode = 1; });
