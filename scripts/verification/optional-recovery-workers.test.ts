import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { parseEnv } from 'node:util';
import { withInstallationLifecycle } from '../installation-setup.js';
import { inspectHostSupervisor, validateHostProcessEvidence } from '../recovery/inventory-host.js';
import { optionalRecoveryWorkers } from './optional-recovery-workers.js';

const releasePackage = process.env['COFORM_OPTIONAL_RECOVERY_PACKAGE'], pnpmStoreDirectory = process.env['COFORM_OPTIONAL_RECOVERY_PNPM_STORE'];
test('actual optional supervisors remain observable, stop cleanly and poll only a synthetic empty queue', { skip: !releasePackage || !pnpmStoreDirectory, timeout: 180_000 }, async () => {
  const base = await mkdtemp('/tmp/coform-optional-processes-'); let prepared: Awaited<ReturnType<typeof optionalRecoveryWorkers>> | undefined;
  const requests: { method: string; path: string }[] = [], denied: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? '', role = /^\/api\/internal\/(engineering|delivery)\/jobs\?status=(queued|blocked)$/.exec(path)?.[1];
    requests.push({ method: request.method ?? '', path });
    if (request.method !== 'GET' || !role || request.headers.authorization !== `Bearer synthetic-original-${role}-authority`) { denied.push(path); response.writeHead(403).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jobs: [] }));
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const lifecycle = await withInstallationLifecycle('', { repositoryRoot: base, profile: 'private-team', controlDirectory: join(base, 'control') });
    prepared = await optionalRecoveryWorkers({ base, releasePackage: releasePackage!, pnpmStoreDirectory: pnpmStoreDirectory!, installationId: 'optional-worker-rehearsal', lifecycleEnvironment: Object.fromEntries(Object.entries(parseEnv(lifecycle.configuration)).filter((entry): entry is [string, string] => entry[1] !== undefined)), apiOrigin: `http://127.0.0.1:${address.port}`, scope: { organizationId: 'org-optional', workspaceId: 'workspace-optional', clientId: 'client-optional', clientSpaceId: 'space-optional', engagementId: 'eng-optional' }, buildImage: 'sha256:' + 'b'.repeat(64) });
    const selections = await prepared.startSource(); assert.deepEqual(selections.map(selection => selection.service), ['engineering', 'delivery']);
    const observations = await Promise.all(selections.map(selection => inspectHostSupervisor(selection, { deadline: Date.now() + 30_000 })));
    for (const [index, selection] of selections.entries()) assert.equal(await validateHostProcessEvidence(selection, observations[index]!.evidence, { deadline: Date.now() + 30_000 }), 'same-process');
    await prepared.stop();
    for (const [index, selection] of selections.entries()) assert.equal(await validateHostProcessEvidence(selection, observations[index]!.evidence, { deadline: Date.now() + 30_000 }), 'stopped');
    assert.equal(JSON.parse(prepared.apiEnvironment.COFORM_ENGINEERING_CONFIG).runtimes[0].enabled, false);
    assert.deepEqual(denied, []); assert.ok(requests.length >= 12); assert.ok(requests.every(request => request.method === 'GET'));
  } finally { await prepared?.stop(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(base, { recursive: true, force: true }); }
});
