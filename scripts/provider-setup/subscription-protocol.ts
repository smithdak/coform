import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, relative, resolve } from 'node:path';
import { chmod } from 'node:fs/promises';
import { z } from 'zod';
import { readPrivate, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { digest, sha } from './plan.js';
import { protocolSuites } from './protocol.js';
import { readSubscriptionPlan, subscriptionSetupSourceFingerprint } from './subscription-plan.js';

export const subscriptionProtocolSuites = [...protocolSuites, 'packages/runtime-subscription/src/runtime.test.ts', 'packages/subscription-auth/test/auth.test.ts', 'packages/subscription-worker/src/index.test.ts'] as const;
const owners = ['packages/runtime-api', 'packages/domain', 'packages/runtime-engineering', 'packages/delivery', 'apps/engineering-worker', 'packages/runtime-subscription', 'packages/subscription-auth', 'packages/subscription-worker'];
const bodySchema = z.strictObject({ version: z.literal(1), kind: z.literal('injected-subscription-protocol-only'), planDigest: sha, sourceFingerprint: sha, checkedAt: z.iso.datetime(), suites: z.array(z.string()), passedTests: z.number().int().positive(), testReportDigest: sha, accountCalls: z.literal(0) });
export const SubscriptionProtocolSchema = bodySchema.extend({ digest: sha }).refine(value => { const { digest: expected, ...body } = value; return digest(body) === expected && digest(value.suites) === digest(subscriptionProtocolSuites); }, 'Subscription protocol identity mismatch');
const retainedSchema = bodySchema.extend({ digest: sha }).refine(value => { const { digest: expected, ...body } = value; return digest(body) === expected; }, 'Retained subscription protocol digest differs');
/** Reads previously accepted v1 proof by its pinned digest. It cannot prepare or
 * publish new conformance: current-source and freshness gates remain below. */
export async function readRetainedSubscriptionProtocol(directory: string, plan: { digest: string; sourceFingerprint: string }, acceptedProtocolDigest: string, check: () => void = () => {}) {
  const read = async (path: string, limit: number) => { check(); const value = await readPrivate(path, limit); check(); return value; };
  sha.parse(plan.digest); sha.parse(plan.sourceFingerprint); sha.parse(acceptedProtocolDigest);
  const proof = retainedSchema.parse(JSON.parse(await read(join(directory, 'protocol.json'), 100_000)));
  if (proof.digest !== acceptedProtocolDigest || proof.planDigest !== plan.digest || proof.sourceFingerprint !== plan.sourceFingerprint) throw new Error('Retained subscription protocol belongs to another accepted certificate');
  const reports = z.array(z.unknown()).length(owners.length).parse(JSON.parse(await read(join(directory, 'protocol-tests.json'), 12_000_000)));
  if (digest(reports) !== proof.testReportDigest) throw new Error('Retained subscription protocol reports changed');
  const files = ['protocol.json', 'protocol-tests.json'];
  for (const [index, owner] of owners.entries()) {
    const name = `protocol-${owner.replaceAll('/', '-')}.json`;
    if (digest(JSON.parse(await read(join(directory, name), 2_000_000))) !== digest(reports[index])) throw new Error('An individual retained subscription protocol report changed');
    files.push(name);
  }
  return { proof, evidenceFiles: files.map(file => join(directory, file)) };
}
export async function verifySubscriptionProtocol(directory: string) {
  return verifySubscriptionProtocolForPlan(directory, await readSubscriptionPlan(directory));
}
/** A caller must first validate its own immutable preparation authority. This
 * runner proves only the fixed local suites, never account or admission rights. */
export async function verifySubscriptionProtocolForPlan(directory: string, plan: { digest: string; sourceFingerprint: string }) {
  sha.parse(plan.digest); sha.parse(plan.sourceFingerprint);
  if (plan.sourceFingerprint !== await subscriptionSetupSourceFingerprint()) throw new Error('Current source-bound subscription preparation is required');
  const reports: unknown[] = [];
  try {
    for (const owner of owners) {
      const privateReport = join(directory, `protocol-${owner.replaceAll('/', '-')}.json`);
      await promisify(execFile)('pnpm', ['exec', 'vitest', 'run', ...subscriptionProtocolSuites.filter(suite => suite.startsWith(owner + '/')).map(suite => relative(owner, suite)), '--reporter=json', `--outputFile=${privateReport}`], {
        cwd: resolve(owner), timeout: 90_000, maxBuffer: 2_000_000, env: { PATH: process.env['PATH'], LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TMPDIR: process.env['TMPDIR'] ?? '/tmp' },
      });
      await chmod(privateReport, 0o600); reports.push(JSON.parse(await readPrivate(privateReport, 2_000_000)));
    }
  } catch { throw new Error('The subscription protocol suite failed; inspect its private test report'); }
  const parsed = reports.map(value => z.object({ success: z.literal(true), numPassedTests: z.number().int().positive(), numFailedTests: z.literal(0), numPendingTests: z.literal(0), testResults: z.array(z.object({ name: z.string(), status: z.literal('passed') })) }).parse(value));
  const observed = parsed.flatMap(value => value.testResults);
  if (subscriptionProtocolSuites.some(suite => !observed.some(test => test.name === resolve(suite))) || observed.length !== subscriptionProtocolSuites.length) throw new Error('The complete selected subscription protocol suite did not execute');
  await writePrivate(join(directory, 'protocol-tests.json'), JSON.stringify(reports));
  if (plan.sourceFingerprint !== await subscriptionSetupSourceFingerprint()) throw new Error('Source changed during subscription protocol verification');
  const body = bodySchema.parse({ version: 1, kind: 'injected-subscription-protocol-only', planDigest: plan.digest, sourceFingerprint: plan.sourceFingerprint, checkedAt: new Date().toISOString(), suites: subscriptionProtocolSuites, passedTests: parsed.reduce((sum, value) => sum + value.numPassedTests, 0), testReportDigest: digest(reports), accountCalls: 0 });
  const proof = SubscriptionProtocolSchema.parse({ ...body, digest: digest(body) });
  await writePrivate(join(directory, 'protocol.json'), JSON.stringify(proof, null, 2) + '\n'); return proof;
}
export async function readSubscriptionProtocol(directory: string) {
  return readSubscriptionProtocolForPlan(directory, await readSubscriptionPlan(directory));
}
export async function readSubscriptionProtocolForPlan(directory: string, plan: { digest: string; sourceFingerprint: string }) {
  sha.parse(plan.digest); sha.parse(plan.sourceFingerprint);
  if (plan.sourceFingerprint !== await subscriptionSetupSourceFingerprint()) throw new Error('Current source-bound subscription preparation is required');
  const proof = SubscriptionProtocolSchema.parse(JSON.parse(await readPrivate(join(directory, 'protocol.json'), 100_000)));
  if (proof.planDigest !== plan.digest || proof.sourceFingerprint !== plan.sourceFingerprint || Date.now() - Date.parse(proof.checkedAt) > 86_400_000) throw new Error('Current source-bound subscription protocol evidence is required');
  const report = JSON.parse(await readPrivate(join(directory, 'protocol-tests.json'), 12_000_000)) as unknown;
  if (digest(report) !== proof.testReportDigest) throw new Error('Retained subscription protocol evidence changed');
  return proof;
}
