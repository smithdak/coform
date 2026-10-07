import { parseArgs } from 'node:util';
import { readPrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { prepareDocumentProviderSetup } from './plan.js';
import { publishDocumentProviderSetup } from './publication.js';

async function main() {
  const { positionals, values } = parseArgs({ strict: true, allowPositionals: true, options: { request: { type: 'string' }, directory: { type: 'string' }, 'session-file': { type: 'string' }, 'accept-plan': { type: 'string' }, output: { type: 'string' } } });
  const action = positionals[0];
  if (positionals.length !== 1 || !['prepare', 'publish'].includes(action ?? '') || !values.directory || !values['session-file']) throw new Error('Select prepare or publish and private file paths');
  const cookie = (await readPrivate(values['session-file'], 1024)).trim();
  if (action === 'prepare') {
    if (!values.request) throw new Error('An explicit private request file is required');
    const plan = await prepareDocumentProviderSetup({ request: JSON.parse(await readPrivate(values.request, 100_000)), directory: values.directory, cookie });
    console.log(JSON.stringify({ status: 'prepared-for-human-review', digest: plan.digest, sourceFingerprint: plan.sourceFingerprint, expiresAt: plan.expiresAt, installed: false, providerCalls: 0 }));
    return;
  }
  if (!values.output || !values['accept-plan']) throw new Error('An explicit reviewed plan and fresh output directory are required');
  const result = await publishDocumentProviderSetup({ directory: values.directory, outputDirectory: values.output, acceptedPlanDigest: values['accept-plan'], cookie });
  console.log(JSON.stringify({ status: 'published-for-operator-installation', digest: result.digest, installed: false, providerCalls: 0, liveAccountConformance: result.liveAccountConformance }));
}
main().catch(() => { console.error('DOCUMENT_PROVIDER_SETUP_REFUSED: No installed services were changed or model requests made. Review private configuration, current authority and the exact plan.'); process.exitCode = 1; });
