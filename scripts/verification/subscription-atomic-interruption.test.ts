import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectionPath } from '../../packages/subscription-auth/src/records.js';
import { syntheticSubscriptionAuth } from './subscription-fixture-auth.js';

async function waitForClose(child: ChildProcess, timeoutMs = 5000) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Owned synthetic child failed to exit')), timeoutMs);
    child.once('close', () => { clearTimeout(timer); resolve(); });
  });
}

test('real SIGKILL leaves an exact fsynced redaction stage that retirement safely discards before resuming', { timeout: 30_000 }, async () => {
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-atomic-'));
  let child: ChildProcess | undefined;
  try {
    const directory = join(base, 'source'); await mkdir(directory, { mode: 0o700 });
    const selection = { ownerId: 'synthetic-owner', connectionId: 'synthetic-account' };
    const fixture = syntheticSubscriptionAuth(directory, selection); await fixture.connect();
    const metadata = await fixture.auth.captureRecoveryMetadata();
    const input = { metadata, acceptedMetadataDigest: metadata.digest, destinationDirectory: join(base, 'restored'), operationId: randomUUID() };
    await assert.rejects(fixture.auth.retireForRecovery(input, { afterIntent: async () => { throw new Error('fixture-after-intent'); } }), /fixture-after-intent/);
    const originalPath = connectionPath(directory, selection), original = await readFile(originalPath);
    const store = new URL('../../packages/subscription-auth/src/store.ts', import.meta.url).href;
    // This is the actual atomic writer. Its first check is after file fsync and
    // close but before rename. No exception/finally cleanup runs after SIGKILL.
    const script = `import {atomicPrivate} from ${JSON.stringify(store)};
      import {readFile} from 'node:fs/promises';
      const path=${JSON.stringify(originalPath)};
      const {credentials,pending,transferPending,...registration}=JSON.parse(await readFile(path,'utf8'));
      let checks=0;
      await atomicPrivate(path,{...registration,status:'disconnected',refreshPending:false,remoteRevocation:'not-requested'},()=>{
        if(++checks===1){process.send({phase:'stage-fsynced',pid:process.pid});Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);}
      });`;
    child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)), env: { PATH: process.env.PATH }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Synthetic atomic stage was not reached')), 10_000);
      child!.once('error', () => { clearTimeout(timer); reject(new Error('Synthetic child spawn failed')); });
      child!.once('exit', () => { clearTimeout(timer); reject(new Error('Synthetic child exited before the stage')); });
      child!.once('message', value => {
        clearTimeout(timer); assert.deepEqual(value, { phase: 'stage-fsynced', pid: child!.pid }); resolve();
      });
    });
    const closed = waitForClose(child); child.kill('SIGKILL'); await closed;
    assert.equal(child.signalCode, 'SIGKILL');
    const prefix = `.write-${createHash('sha256').update(originalPath).digest('hex')}-`;
    const stages = (await readdir(directory)).filter(name => name.startsWith(prefix)); assert.equal(stages.length, 1);
    const stage = join(directory, stages[0]!); assert.equal((await stat(stage)).mode & 0o777, 0o600);
    assert.deepEqual(await readFile(originalPath), original);
    const stagedBytes = await readFile(stage), staged = JSON.parse(stagedBytes.toString('utf8'));
    assert.equal(staged.status, 'disconnected'); assert.equal(staged.credentials, undefined); assert.equal(staged.ownerId, selection.ownerId);
    await assert.rejects(fixture.auth.retireForRecovery({ ...input, operationId: randomUUID() }), /SUBSCRIPTION_RECOVERY_ALREADY_RETIRED/);
    assert.deepEqual(await readFile(stage), stagedBytes, 'Rejected operation must not discard another operation’s staged bytes');
    const receipt = await fixture.auth.retireForRecovery(input);
    assert.deepEqual(await fixture.auth.inspectRecoveryRetirement(), receipt);
    await assert.rejects(stat(stage), { code: 'ENOENT' });
    assert.equal((await readdir(directory)).some(name => name.startsWith('.write-')), false);
    const final = JSON.parse(await readFile(originalPath, 'utf8')); assert.equal(final.credentials, undefined); assert.equal(final.status, 'disconnected');
    await assert.rejects(fixture.auth.observe(selection), /SUBSCRIPTION_STORE_RETIRED/);
    assert.deepEqual(fixture.counts(), { syntheticExchanges: 1, syntheticRefreshes: 0, realAccountCalls: 0 });
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { const closed = waitForClose(child); child.kill('SIGKILL'); await closed; }
    await rm(base, { recursive: true, force: true });
  }
});

test('eight private-team registrations retire within the existing authority deadline without account calls', { timeout: 45_000 }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-eight-'));
  try {
    const directory = join(base, 'source'); await mkdir(directory, { mode: 0o700 });
    const fixtures = [];
    for (let index = 0; index < 8; index++) {
      const fixture = syntheticSubscriptionAuth(directory, { ownerId: `owner-${index}`, connectionId: `account-${index}` });
      await fixture.connect(); fixtures.push(fixture);
    }
    const auth = fixtures[0]!.auth, metadata = await auth.captureRecoveryMetadata(); assert.equal(metadata.registrations.length, 8);
    const startedAt = performance.now();
    const receipt = await auth.retireForRecovery({ metadata, acceptedMetadataDigest: metadata.digest, destinationDirectory: join(base, 'restored'), operationId: randomUUID() });
    const durationMs = performance.now() - startedAt; assert.ok(durationMs < 30_000);
    assert.deepEqual(await auth.inspectRecoveryRetirement(), receipt);
    assert.equal(fixtures.reduce((sum, fixture) => sum + fixture.counts().realAccountCalls, 0), 0);
    t.diagnostic(JSON.stringify({ registrations: 8, retirementDurationMs: durationMs, existingAuthorityDeadlineMs: 30_000, realAccountCalls: 0, scope: 'measured private-team example; no 128-registration capacity claim' }));
  } finally { await rm(base, { recursive: true, force: true }); }
});
