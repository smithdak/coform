import { parseArgs } from 'node:util';
import { readPrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { prepareProviderSetup } from './plan.js';
import { verifyProviderProtocol } from './protocol.js';
import { runAccountProbe } from './probe.js';
import { publishProviderSetup } from './publish.js';

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, strict: true, options: { request: { type: 'string' }, directory: { type: 'string' }, 'session-file': { type: 'string' }, 'accept-plan': { type: 'string' }, 'accept-account': { type: 'string' }, 'settlement-file': { type: 'string' }, output: { type: 'string' }, 'allow-paid-provider-conformance': { type: 'boolean', default: false } } });
  const action = positionals[0], directory = values.directory;
  if (positionals.length !== 1 || !directory || !['prepare', 'protocol', 'account', 'publish'].includes(action ?? '')) throw new Error('Use prepare, protocol, account or publish with an explicit private --directory');
  if (action === 'account' && !values['allow-paid-provider-conformance']) throw new Error('Paid account conformance is disabled without explicit authorization');
  const cookie = async () => { if (!values['session-file']) throw new Error('A private --session-file containing one current coform_session cookie is required'); return (await readPrivate(values['session-file'], 1024)).trim(); };
  if (action === 'prepare') {
    if (!values.request) throw new Error('A private explicit --request JSON file is required');
    const plan = await prepareProviderSetup({ request: JSON.parse(await readPrivate(values.request, 100_000)), directory, cookie: await cookie() });
    console.log(JSON.stringify({ status: 'prepared-disabled', planDigest: plan.digest, expiresAt: plan.expiresAt, sourceFingerprint: plan.sourceFingerprint })); return;
  }
  if (action === 'protocol') { const proof = await verifyProviderProtocol(directory); console.log(JSON.stringify({ status: 'protocol-only', digest: proof.digest, passedTests: proof.passedTests, accountCalls: 0 })); return; }
  if (!values['accept-plan']) throw new Error('The reviewed --accept-plan digest is required');
  if (action === 'account') {
    const report = await runAccountProbe({ directory, cookie: await cookie(), acceptedPlanDigest: values['accept-plan'], allowPaid: values['allow-paid-provider-conformance'], readApiKey: async () => process.env['COFORM_PROVIDER_CONFORMANCE_OPENAI_API_KEY'] ?? '' });
    console.log(JSON.stringify({ status: report.status, accountDigest: report.digest, requests: report.requests, inputTokens: report.inputTokens, outputTokens: report.outputTokens, costMinor: null })); return;
  }
  if (!values.output || !values['accept-account'] || !values['settlement-file']) throw new Error('Publication requires --output, --accept-account and a private --settlement-file');
  const publication = await publishProviderSetup({ directory, outputDirectory: values.output, cookie: await cookie(), acceptedPlanDigest: values['accept-plan'], acceptedAccountDigest: values['accept-account'], settlement: JSON.parse(await readPrivate(values['settlement-file'], 100_000)) });
  console.log(JSON.stringify({ status: 'published-for-operator-review', digest: publication.digest, installed: false }));
}
// Raw provider, HTTP, filesystem and process errors can contain credentials or
// private source. CLI failures deliberately emit only this safe classification.
main().catch(() => { console.error('PROVIDER_SETUP_REFUSED: No installed configuration was changed. Review the command, private plan and retained evidence; an ACCOUNT-INTENT always requires external billing reconciliation before any new probe.'); process.exitCode = 1; });
