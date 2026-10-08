import { parseArgs } from 'node:util';
import { readPrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { prepareProviderSetup } from './plan.js';
import { verifyProviderProtocol } from './protocol.js';
import { runAccountProbe } from './probe.js';
import { publishProviderSetup } from './publish.js';
import { prepareSubscriptionEngineering } from './subscription-plan.js';
import { verifySubscriptionProtocol } from './subscription-protocol.js';
import { runSubscriptionAccountProbe } from './subscription-probe.js';
import { publishSubscriptionEngineering } from './subscription-publish.js';
import { prepareSubscriptionRecoveryEngineering } from './subscription-recovery-plan.js';
import { runSubscriptionRecoveryEngineeringProbe, verifySubscriptionRecoveryEngineeringProtocol } from './subscription-recovery-probe.js';
import { publishSubscriptionRecoveryEngineering } from './subscription-recovery-publish.js';

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, strict: true, options: { request: { type: 'string' }, directory: { type: 'string' }, 'session-file': { type: 'string' }, 'database-password-file': { type: 'string' }, 'accept-plan': { type: 'string' }, 'accept-account': { type: 'string' }, 'settlement-file': { type: 'string' }, output: { type: 'string' }, 'allow-paid-provider-conformance': { type: 'boolean', default: false }, 'allow-subscription-conformance': { type: 'boolean', default: false } } });
  const action = positionals[0], directory = values.directory;
  if (positionals.length !== 1 || !directory || !['prepare', 'protocol', 'account', 'publish', 'subscription-prepare', 'subscription-protocol', 'subscription-account', 'subscription-publish', 'subscription-recovery-prepare', 'subscription-recovery-protocol', 'subscription-recovery-account', 'subscription-recovery-publish'].includes(action ?? '')) throw new Error('Use a selected preparation, protocol, account or publication action with an explicit private --directory');
  if (action === 'account' && !values['allow-paid-provider-conformance']) throw new Error('Paid account conformance is disabled without explicit authorization');
  const cookie = async () => { if (!values['session-file']) throw new Error('A private --session-file containing one current coform_session cookie is required'); return (await readPrivate(values['session-file'], 1024)).trim(); };
  if (action?.startsWith('subscription-recovery-')) {
    if (values['allow-paid-provider-conformance'] || values['settlement-file'] || values['session-file'] || values.output) throw new Error('Recovery conformance requires its stopped-source authority and additive certificate only');
    if (action === 'subscription-recovery-account' && !values['allow-subscription-conformance']) throw new Error('Recovered account conformance requires explicit plan quota authorization');
    if (action === 'subscription-recovery-protocol') { const proof = await verifySubscriptionRecoveryEngineeringProtocol(directory); console.log(JSON.stringify({ status: 'protocol-only', digest: proof.digest, passedTests: proof.passedTests, accountCalls: 0 })); return; }
    if (!values['database-password-file']) throw new Error('An explicit private source database password file is required');
    const password = (await readPrivate(values['database-password-file'], 8192)).trim(); if (!password) throw new Error('The explicit database credential is empty');
    const options = { password, limits: { maxEntities: 100_000, maxBytes: 8_000_000, deadline: Date.now() + 180_000 } };
    if (action === 'subscription-recovery-prepare') {
      if (!values.request) throw new Error('A private recovery engineering request file is required');
      const plan = await prepareSubscriptionRecoveryEngineering({ request: JSON.parse(await readPrivate(values.request, 100_000)), directory, ...options });
      console.log(JSON.stringify({ status: 'prepared-not-installed', planDigest: plan.digest, expiresAt: plan.expiresAt, sourceFingerprint: plan.sourceFingerprint })); return;
    }
    if (!values['accept-plan']) throw new Error('The exact reviewed recovery engineering plan digest is required');
    if (action === 'subscription-recovery-account') {
      const report = await runSubscriptionRecoveryEngineeringProbe({ directory, acceptedPlanDigest: values['accept-plan'], allowSubscriptionUsage: values['allow-subscription-conformance'], ...options });
      console.log(JSON.stringify({ status: report.status, accountDigest: report.digest, requests: report.requests, inputTokens: report.inputTokens, outputTokens: report.outputTokens, costMinor: null, planAllowance: report.planAllowance })); return;
    }
    if (!values['accept-account']) throw new Error('The exact reviewed recovered-account evidence digest is required');
    const certificate = await publishSubscriptionRecoveryEngineering({ directory, acceptedPlanDigest: values['accept-plan'], acceptedAccountDigest: values['accept-account'], ...options });
    console.log(JSON.stringify({ status: 'certificate-for-activation-review', digest: certificate.digest, runtimeId: certificate.runtime.id, installed: false })); return;
  }
  if (action?.startsWith('subscription-')) {
    if (values['allow-paid-provider-conformance'] || values['settlement-file']) throw new Error('Subscription setup cannot use paid-account authority or settlement');
    if (action === 'subscription-account' && !values['allow-subscription-conformance']) throw new Error('Subscription account conformance requires explicit plan quota authorization');
    if (action === 'subscription-prepare') {
      if (!values.request) throw new Error('A private subscription request file is required');
      const plan = await prepareSubscriptionEngineering({ request: JSON.parse(await readPrivate(values.request, 100_000)), directory, cookie: await cookie() });
      console.log(JSON.stringify({ status: 'prepared-disabled', planDigest: plan.digest, expiresAt: plan.expiresAt, sourceFingerprint: plan.sourceFingerprint })); return;
    }
    if (action === 'subscription-protocol') { const proof = await verifySubscriptionProtocol(directory); console.log(JSON.stringify({ status: 'protocol-only', digest: proof.digest, passedTests: proof.passedTests, accountCalls: 0 })); return; }
    if (!values['accept-plan']) throw new Error('The reviewed subscription plan digest is required');
    if (action === 'subscription-account') {
      const report = await runSubscriptionAccountProbe({ directory, cookie: await cookie(), acceptedPlanDigest: values['accept-plan'], allowSubscriptionUsage: values['allow-subscription-conformance'] });
      console.log(JSON.stringify({ status: report.status, accountDigest: report.digest, requests: report.requests, inputTokens: report.inputTokens, outputTokens: report.outputTokens, costMinor: null, planAllowance: report.planAllowance })); return;
    }
    if (!values.output || !values['accept-account']) throw new Error('Subscription publication requires output and reviewed account digest');
    const publication = await publishSubscriptionEngineering({ directory, outputDirectory: values.output, cookie: await cookie(), acceptedPlanDigest: values['accept-plan'], acceptedAccountDigest: values['accept-account'] });
    console.log(JSON.stringify({ status: 'published-for-operator-review', digest: publication.digest, installed: false })); return;
  }
  if (values['allow-subscription-conformance']) throw new Error('Subscription authorization cannot enable an API-key action');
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
main().catch(() => { console.error(process.argv.some(value => value.startsWith('subscription-'))
  ? 'SUBSCRIPTION_SETUP_REFUSED: No installed configuration was changed. Review the private plan and retained intent; interrupted subscription quota usage is unknown and this intent cannot dispatch again.'
  : 'PROVIDER_SETUP_REFUSED: No installed configuration was changed. Review the command, private plan and retained evidence; an ACCOUNT-INTENT always requires external billing reconciliation before any new probe.'); process.exitCode = 1; });
