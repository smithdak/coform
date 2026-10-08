import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFile } from 'node:fs/promises';
import { verifySubscriptionEngineeringEngagement } from './subscription-engineering-engagement.js';

const database = process.env.COFORM_SUBSCRIPTION_ENGAGEMENT_TEST_DATABASE_URL;
test('fresh OIDC team reaches real subscription broker/Git candidate and fences revoked in-flight work without replay', { timeout: 200_000, skip: !database }, async t => {
  const report = await verifySubscriptionEngineeringEngagement(database!, { delivery: process.env.COFORM_SUBSCRIPTION_ENGAGEMENT_DELIVERY === '1' });
  assert.equal(report.passed, true);
  const output = process.env.COFORM_SUBSCRIPTION_ENGAGEMENT_REPORT;
  if (output) await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  t.diagnostic(JSON.stringify(report));
});
