import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { rehearseSubscriptionInstallation } from './subscription-installation.js';
import { recoverInstalledSubscription } from './subscription-installation-recovery-activate.js';

const enabled = process.env['COFORM_TEST_SUBSCRIPTION_INSTALLATION_RECOVERY'] === '1';
const packageDirectory = process.env['COFORM_SUBSCRIPTION_INSTALLATION_PACKAGE'];
const upgradeCandidatePackage = process.env['COFORM_SUBSCRIPTION_UPGRADE_CANDIDATE_PACKAGE'];
if (enabled && !packageDirectory) throw new Error('Subscription recovery requires an explicit verified release package.');
// The interruption variant adds four bounded operator phases to the measured
// 955s ordinary recovery. Its declared outer budget is30min; each phase retains
// its120s limit and the ordinary profile keeps its20min budget.
test('installed subscription capture, fresh sign-in, consent, clean successor and repeat archive preserve unfinished authority', { skip: !enabled, timeout: upgradeCandidatePackage ? 1_860_000 : 1_260_000 }, async t => {
  const result = await rehearseSubscriptionInstallation({ packageDirectory: packageDirectory!, signal: t.signal,
    ...(upgradeCandidatePackage ? { recoveryTimeoutMs: 1_800_000 as const } : {}),
    onProgress: phase => t.diagnostic(`Subscription recovery: ${phase}`), recovery: input => recoverInstalledSubscription(input, upgradeCandidatePackage ? { upgradeCandidatePackage } : {}) });
  await mkdir(resolve('artifacts'), { recursive: true });
  await writeFile(resolve(process.env['COFORM_SUBSCRIPTION_INSTALLATION_RECOVERY_REPORT'] ?? 'artifacts/subscription-installation-recovery-report.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  t.diagnostic(JSON.stringify({ passed: true, durationMs: result.durationMs, cleanup: result.cleanup }));
});
