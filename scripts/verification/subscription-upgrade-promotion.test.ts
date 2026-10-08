import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { rehearseSubscriptionInstallation } from './subscription-installation.js';
import { promoteInstalledSubscription } from './subscription-upgrade-promotion.js';

const enabled = process.env['COFORM_TEST_SUBSCRIPTION_UPGRADE_PROMOTION'] === '1';
const packageDirectory = process.env['COFORM_SUBSCRIPTION_INSTALLATION_PACKAGE'];
const candidatePackage = process.env['COFORM_SUBSCRIPTION_UPGRADE_CANDIDATE_PACKAGE'];
if (enabled && (!packageDirectory || !candidatePackage)) throw new Error('Subscription promotion requires explicit verified original and candidate release packages.');
test('installed subscription promotion preserves current authority and unfinished usage through maintenance, reopening and a new archive', { skip: !enabled, timeout: 1_260_000 }, async t => {
  const result = await rehearseSubscriptionInstallation({ packageDirectory: packageDirectory!, signal: t.signal,
    onProgress: phase => t.diagnostic(`Subscription promotion: ${phase}`), recovery: input => promoteInstalledSubscription(input, candidatePackage!) });
  await mkdir(resolve('artifacts'), { recursive: true });
  await writeFile(resolve(process.env['COFORM_SUBSCRIPTION_UPGRADE_PROMOTION_REPORT'] ?? 'artifacts/subscription-upgrade-promotion-report.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  t.diagnostic(JSON.stringify({ passed: true, durationMs: result.durationMs, cleanup: result.cleanup }));
});
