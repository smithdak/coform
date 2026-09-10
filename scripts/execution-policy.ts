import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BudgetProjectionSchema } from '../packages/contracts/src/index.js';

// Operator command for the private evaluation profile; never enables a provider or resets usage.
process.loadEnvFile('.env');
const [operation, engagementId, filename] = process.argv.slice(2);
assert.ok((operation === 'show' && engagementId && !filename) || (operation === 'set' && engagementId && filename), 'Use: execution-policy.ts show ENGAGEMENT_ID | set ENGAGEMENT_ID POLICY_JSON');
const base = process.env['COFORM_API_URL'] ?? 'http://127.0.0.1:3001';
assert.ok(['localhost', '127.0.0.1'].includes(new URL(base).hostname), 'This operator helper supports the private loopback installation');
const access = JSON.parse(await readFile('data/local-access.json', 'utf8')) as { tokens: { alex: string } };
const login = await fetch(`${base}/api/auth/session`, {
  method: 'POST', headers: { Origin: new URL(base).origin, 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: access.tokens.alex }), signal: AbortSignal.timeout(15_000),
});
assert.equal(login.status, 200, 'The installation administrator must authenticate');
const cookie = login.headers.get('set-cookie')?.split(';')[0];
assert.ok(cookie);
const path = `${base}/api/engagements/${encodeURIComponent(engagementId!)}/budget`;
async function readBudget() {
  const response = await fetch(path, { headers: { Cookie: cookie!, 'Cache-Control': 'no-store' }, signal: AbortSignal.timeout(15_000) });
  assert.equal(response.status, 200, 'The administrator must have access to this engagement budget');
  return BudgetProjectionSchema.parse(await response.json());
}
if (operation === 'show') {
  const { budget } = await readBudget();
  console.log(JSON.stringify({ expectedRevision: budget.revision, limitMinor: budget.limitMinor, runtimeLimitSeconds: budget.runtimeLimitSeconds, generationLimit: budget.generationLimit, concurrencyLimit: budget.concurrencyLimit }, null, 2));
} else {
  const input: unknown = JSON.parse(await readFile(filename!, 'utf8'));
  assert.ok(input && typeof input === 'object' && !Array.isArray(input), 'The policy must be a JSON object');
  const expected = ['expectedRevision', 'limitMinor', 'runtimeLimitSeconds', 'generationLimit', 'concurrencyLimit'];
  assert.deepEqual(Object.keys(input).sort(), expected.sort(), 'Supply exactly the revision and four limits from the show command');
  for (const amount of Object.values(input)) assert.ok(Number.isSafeInteger(amount) && amount >= 0, 'Every policy value must be a bounded nonnegative integer');
  const response = await fetch(`${path}/policy`, {
    method: 'PUT', headers: { Cookie: cookie!, Origin: new URL(base).origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify(input), signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const failure = await response.json() as { error?: { code?: string; message?: string } };
    throw new Error(`Policy was not updated (${response.status} ${failure.error?.code ?? 'rejected'}): ${failure.error?.message ?? 'Inspect current authority and revision'}`);
  }
  console.log(JSON.stringify(await readBudget(), null, 2));
}
