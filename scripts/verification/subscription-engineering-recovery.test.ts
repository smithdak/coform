import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { rehearseSubscriptionInstallation } from './subscription-installation.js';
import { prepareSubscriptionEngineeringRecoverySource } from './subscription-engineering-recovery-source.js';
import { recoverInstalledSubscriptionEngineering } from './subscription-engineering-recovery.js';

const enabled = process.env['COFORM_TEST_SUBSCRIPTION_ENGINEERING_RECOVERY'] === '1';
const packageDirectory = process.env['COFORM_SUBSCRIPTION_INSTALLATION_PACKAGE'];
const storeDirectory = process.env['COFORM_SUBSCRIPTION_ENGINEERING_PNPM_STORE'];
if (enabled && (!packageDirectory || !storeDirectory)) throw new Error('Engineering recovery requires an explicit verified release package and offline pnpm store.');
test('installed subscription engineering recovery preserves authority and produces one newly consented brokered Git candidate', { skip: !enabled, timeout: 1_860_000 }, async t => {
  // Prospective profile: prior installed recovery plus offline host preparation
  // (120s), certificate/context checks (120s), three host starts (60s each)
  // and one bounded broker run (65s), within30min. Per-operation limits stay fixed.
  let source: Awaited<ReturnType<typeof prepareSubscriptionEngineeringRecoverySource>> | undefined;
  const result = await rehearseSubscriptionInstallation({ packageDirectory: packageDirectory!, signal: t.signal, recoveryTimeoutMs: 1_800_000,
    onProgress: phase => t.diagnostic(`Subscription engineering recovery: ${phase}`),
    extendSource: async context => { source = await prepareSubscriptionEngineeringRecoverySource(context, resolve(storeDirectory!)); return source.selection; },
    recovery: async context => { assert.ok(source); return recoverInstalledSubscriptionEngineering(context, source); },
  });
  await mkdir(resolve('artifacts'), { recursive: true });
  await writeFile(resolve(process.env['COFORM_SUBSCRIPTION_ENGINEERING_RECOVERY_REPORT'] ?? 'artifacts/subscription-engineering-recovery-report.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  t.diagnostic(JSON.stringify({ passed: true, durationMs: result.durationMs, cleanup: result.cleanup }));
});
