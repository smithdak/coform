import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { rehearseSubscriptionInstallation } from './subscription-installation.js';
import { recoverInstalledSubscription } from './subscription-installation-recovery-activate.js';

const enabled = process.env['COFORM_TEST_SUBSCRIPTION_INSTALLATION_RECOVERY'] === '1';
const packageDirectory = process.env['COFORM_SUBSCRIPTION_INSTALLATION_PACKAGE'];
if (enabled && !packageDirectory) throw new Error('Subscription recovery requires an explicit verified release package.');
test('installed subscription capture, fresh sign-in, consent, clean successor and repeat archive preserve unfinished authority', { skip: !enabled, timeout: 1_260_000 }, async t => {
  const result = await rehearseSubscriptionInstallation({ packageDirectory: packageDirectory!, signal: t.signal,
    onProgress: phase => t.diagnostic(`Subscription recovery: ${phase}`), recovery: recoverInstalledSubscription });
  await mkdir(resolve('artifacts'), { recursive: true });
  await writeFile(resolve(process.env['COFORM_SUBSCRIPTION_INSTALLATION_RECOVERY_REPORT'] ?? 'artifacts/subscription-installation-recovery-report.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  t.diagnostic(JSON.stringify({ passed: true, durationMs: result.durationMs, cleanup: result.cleanup }));
});
