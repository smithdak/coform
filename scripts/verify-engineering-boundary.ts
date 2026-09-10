import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { runtimeConformanceCheckIds } from '../packages/contracts/src/index.js';
import { EngineeringBoundaryProofSchema, engineeringSourceFingerprint } from './engineering-proof.js';

const run = promisify(execFile);
const sourceFingerprint = await engineeringSourceFingerprint();
await mkdir('artifacts', { recursive: true });
await run('pnpm', ['--filter', '@coform/runtime-engineering', '--filter', '@coform/engineering-worker', '--filter', '@coform/delivery', '--filter', '@coform/domain', 'typecheck'], { timeout: 120_000, maxBuffer: 2_000_000 });
await run('pnpm', ['exec', 'vitest', 'run', 'packages/domain/test/engineering.test.ts', 'packages/domain/test/budget.test.ts', 'packages/domain/test/requirements.test.ts',
  'packages/runtime-engineering/test/workspace.test.ts', 'packages/delivery/test/engineering-candidates.test.ts', 'apps/engineering-worker/test/worker.test.ts',
  '--reporter=json', '--outputFile=artifacts/engineering-boundary-tests.json'], { timeout: 240_000, maxBuffer: 4_000_000 });
const result = z.object({ success: z.literal(true), numPassedTests: z.number().int().positive(), numFailedTests: z.literal(0), numPendingTests: z.literal(0) })
  .parse(JSON.parse(await readFile('artifacts/engineering-boundary-tests.json', 'utf8')));
if (sourceFingerprint !== await engineeringSourceFingerprint()) throw new Error('Engineering sources changed during verification; rerun against a stable source version');
const proof = EngineeringBoundaryProofSchema.parse({ version: 1, mode: 'fixture', profileVersion: 'brokered-files@1', adapterId: 'deterministic-files', adapterVersion: 'fixture@1',
  checkedAt: new Date().toISOString(), sourceFingerprint, status: 'passed', passedTests: result.numPassedTests, report: 'artifacts/engineering-boundary-tests.json',
  checks: runtimeConformanceCheckIds.map((id) => ({ id, result: 'passed' })) });
await writeFile('artifacts/engineering-boundary-verification.json', JSON.stringify(proof, null, 2) + '\n');
console.log(JSON.stringify({ status: proof.status, mode: proof.mode, profile: proof.profileVersion, passedTests: proof.passedTests, sourceFingerprint }));
