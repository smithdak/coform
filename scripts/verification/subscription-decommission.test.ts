import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { decommissionInstalledSubscription } from './subscription-decommission.js';
import { rehearseSubscriptionInstallation } from './subscription-installation.js';

const enabled = process.env['COFORM_TEST_SUBSCRIPTION_DECOMMISSION'] === '1';
const packageDirectory = process.env['COFORM_SUBSCRIPTION_INSTALLATION_PACKAGE'];
if (enabled && !packageDirectory) throw new Error('Installed subscription decommission requires an explicit matching verified release package.');
test('installed settled subscription decommission retains an auditable archive and permanent fences through interrupted removal', { skip: !enabled, timeout: 660_000 }, async t => {
  const result = await rehearseSubscriptionInstallation({ packageDirectory: packageDirectory!, signal: t.signal,
    onProgress: phase => t.diagnostic(`Subscription decommission: ${phase}`), settledMaintenance: decommissionInstalledSubscription });
  await mkdir(resolve('artifacts'), { recursive: true });
  await writeFile(resolve(process.env['COFORM_SUBSCRIPTION_DECOMMISSION_REPORT'] ?? 'artifacts/subscription-decommission-report.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  t.diagnostic(JSON.stringify({ passed: true, durationMs: result.durationMs, cleanup: result.cleanup }));
});
