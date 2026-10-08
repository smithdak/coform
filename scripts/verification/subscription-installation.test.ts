import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { rehearseSubscriptionInstallation } from './subscription-installation.js';

const packageDirectory = process.env['COFORM_SUBSCRIPTION_INSTALLATION_PACKAGE'];
const enabled = process.env['COFORM_TEST_SUBSCRIPTION_INSTALLATION'] === '1';
if (enabled && !packageDirectory) throw new Error('The explicit subscription installation test requires its verified release package.');
test('actual installed subscription runner preserves review and revocation boundaries with synthetic Responses only', { skip: !enabled, timeout: 420_000 }, async t => {
  const result = await rehearseSubscriptionInstallation({ packageDirectory: packageDirectory!, signal: t.signal, onProgress: phase => t.diagnostic(`Subscription installation: ${phase}`) });
  await mkdir(resolve('artifacts'), { recursive: true });
  await writeFile(resolve(process.env['COFORM_SUBSCRIPTION_INSTALLATION_REPORT'] ?? 'artifacts/subscription-installation-report.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  t.diagnostic(JSON.stringify({ passed: true, durationMs: result.durationMs, cleanup: result.cleanup }));
});
