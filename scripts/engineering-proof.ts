import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { runtimeConformanceCheckIds } from '../packages/contracts/src/index.js';

export const EngineeringBoundaryProofSchema = z.strictObject({
  version: z.literal(1), mode: z.literal('fixture'), profileVersion: z.literal('brokered-files@1'),
  adapterId: z.literal('deterministic-files'), adapterVersion: z.literal('fixture@1'),
  checkedAt: z.iso.datetime(), sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/), status: z.literal('passed'),
  passedTests: z.number().int().positive(), report: z.literal('artifacts/engineering-boundary-tests.json'),
  checks: z.array(z.strictObject({ id: z.enum(runtimeConformanceCheckIds), result: z.literal('passed') })).length(6),
}).refine((proof) => new Set(proof.checks.map((check) => check.id)).size === 6, 'Every declared fixture protocol check requires an observation');
export async function engineeringSourceFingerprint(): Promise<string> {
  const paths = ['pnpm-lock.yaml'];
  async function walk(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) paths.push(path);
      else throw new Error('Engineering proof sources must be ordinary repository files');
    }
  }
  for (const directory of ['packages/contracts/src', 'packages/domain/src', 'packages/domain/test', 'packages/delivery/src', 'packages/delivery/test',
    'packages/runtime-engineering/src', 'packages/runtime-engineering/test', 'apps/engineering-worker/src', 'apps/engineering-worker/test']) await walk(directory);
  const hash = createHash('sha256');
  for (const path of paths.sort()) hash.update(path).update('\0').update(await readFile(path)).update('\0');
  return hash.digest('hex');
}
