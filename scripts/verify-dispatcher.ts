import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const stories = [
  { script: 'scripts/verify-dispatcher-budget-restart.ts', record: 'artifacts/dispatcher-budget-restart-verification.json' },
  { script: 'scripts/verify-dispatcher-ambiguity.ts', record: 'artifacts/dispatcher-ambiguity-verification.json' },
  { script: 'scripts/verify-dispatcher-authority.ts', record: 'artifacts/dispatcher-authority-verification.json' },
];
const startedAt = new Date().toISOString();
const results: Array<{ script: string; record: string; recordDigest: string; verifiedAt: string }> = [];
for (const story of stories) {
  const began = Date.now();
  console.log(JSON.stringify({ event: 'dispatcher.verification-started', script: story.script }));
  await new Promise<void>((fulfilled, rejected) => {
    const child = spawn(process.execPath, ['--import', 'tsx', resolve(root, story.script)], {
      cwd: root, env: process.env, stdio: 'inherit', shell: false,
    });
    child.once('error', rejected);
    child.once('exit', (code, signal) => code === 0
      ? fulfilled()
      : rejected(new Error(`${story.script} failed (${signal ?? code}); inspect its retained failure record.`)));
  });
  const bytes = await readFile(resolve(root, story.record));
  const record = JSON.parse(bytes.toString()) as { status?: unknown; verifiedAt?: unknown; cleanup?: Record<string, unknown> };
  assert.equal(record.status, 'passed', story.record);
  assert.equal(typeof record.verifiedAt, 'string', 'Every story must write a new dated proof.');
  assert.ok(Date.parse(record.verifiedAt as string) >= began, 'An older proof cannot establish this run.');
  assert.ok(record.cleanup && Object.keys(record.cleanup).length > 0 && Object.values(record.cleanup).every((value) => value === true), 'Every isolated story must complete its recorded cleanup.');
  results.push({ ...story, recordDigest: createHash('sha256').update(bytes).digest('hex'), verifiedAt: record.verifiedAt as string });
}
const result = { status: 'passed', startedAt, verifiedAt: new Date().toISOString(), stories: results,
  scope: 'Sequential isolated PostgreSQL/API/Temporal/runner recovery and queued-authority stories; no installation upgrade or browser gate is implied.' };
await mkdir(resolve(root, 'artifacts'), { recursive: true });
await writeFile(resolve(root, 'artifacts/dispatcher-recovery-verification.json'), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
