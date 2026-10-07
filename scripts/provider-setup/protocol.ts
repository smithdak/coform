import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join, relative, resolve } from 'node:path';
import { chmod } from 'node:fs/promises';
import { z } from 'zod';
import { readPrivate, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { digest, providerSetupSourceFingerprint, readPlan, sha } from './plan.js';

export const protocolSuites = [
  'packages/runtime-api/src/engineering.test.ts', 'packages/domain/test/engineering.test.ts',
  'packages/domain/test/budget.test.ts', 'packages/domain/test/requirements.test.ts',
  'packages/runtime-engineering/test/workspace.test.ts', 'packages/delivery/test/engineering-candidates.test.ts',
  'apps/engineering-worker/test/worker.test.ts',
] as const;
const packages = ['packages/runtime-api', 'packages/domain', 'packages/runtime-engineering', 'packages/delivery', 'apps/engineering-worker'];
const bodySchema = z.strictObject({ version: z.literal(1), kind: z.literal('injected-protocol-only'), planDigest: sha, sourceFingerprint: sha, checkedAt: z.iso.datetime(), suites: z.array(z.string()), passedTests: z.number().int().positive(), testReportDigest: sha, accountCalls: z.literal(0) });
export const ProtocolProofSchema = bodySchema.extend({ digest: sha }).refine(value => { const { digest: expected, ...body } = value; return digest(body) === expected && digest(value.suites) === digest(protocolSuites); }, 'Protocol proof differs from the pinned suite');
export async function verifyProviderProtocol(directory: string) {
  const plan = await readPlan(directory), report = join(directory, 'protocol-tests.json');
  const reports: unknown[] = [];
  // The report is private evidence, never application authority. No account environment is forwarded.
  try {
    for (const owner of packages) {
      const privateReport = join(directory, `protocol-${owner.replaceAll('/', '-')}.json`);
      await promisify(execFile)('pnpm', ['exec', 'vitest', 'run', ...protocolSuites.filter(suite => suite.startsWith(owner + '/')).map(suite => relative(owner, suite)), '--reporter=json', `--outputFile=${privateReport}`], {
        cwd: resolve(owner), timeout: 60_000, maxBuffer: 2_000_000, env: { PATH: process.env['PATH'], LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TMPDIR: process.env['TMPDIR'] ?? '/tmp' },
      });
      await chmod(privateReport, 0o600);
      reports.push(JSON.parse(await readPrivate(privateReport, 2_000_000)));
    }
  } catch { throw new Error('The bounded provider protocol suite failed; inspect its private test report'); }
  const parsed = reports.map(value => z.object({ success: z.literal(true), numPassedTests: z.number().int().positive(), numFailedTests: z.literal(0), numPendingTests: z.literal(0), testResults: z.array(z.object({ name: z.string(), status: z.literal('passed') })) }).parse(value));
  const observed = parsed.flatMap(value => value.testResults);
  if (protocolSuites.some(suite => !observed.some(test => test.name === resolve(suite))) || observed.length !== protocolSuites.length) throw new Error('The expected complete provider protocol suite did not run');
  await writePrivate(report, JSON.stringify(reports));
  if (plan.sourceFingerprint !== await providerSetupSourceFingerprint()) throw new Error('Source changed during protocol verification');
  const body = bodySchema.parse({ version: 1, kind: 'injected-protocol-only', planDigest: plan.digest, sourceFingerprint: plan.sourceFingerprint, checkedAt: new Date().toISOString(), suites: protocolSuites, passedTests: parsed.reduce((count, value) => count + value.numPassedTests, 0), testReportDigest: digest(reports), accountCalls: 0 });
  const proof = ProtocolProofSchema.parse({ ...body, digest: digest(body) });
  await writePrivate(join(directory, 'protocol.json'), JSON.stringify(proof, null, 2) + '\n'); return proof;
}
export async function readProtocol(directory: string) {
  const plan = await readPlan(directory), proof = ProtocolProofSchema.parse(JSON.parse(await readPrivate(join(directory, 'protocol.json'), 100_000)));
  if (proof.planDigest !== plan.digest || proof.sourceFingerprint !== plan.sourceFingerprint || Date.now() - Date.parse(proof.checkedAt) > 86_400_000) throw new Error('Current source-bound protocol evidence is required');
  const report = JSON.parse(await readPrivate(join(directory, 'protocol-tests.json'), 8_000_000)) as unknown;
  if (digest(report) !== proof.testReportDigest) throw new Error('The observed protocol test report changed');
  return proof;
}
