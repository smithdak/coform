import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { SubscriptionConnectionRefSchema, type SubscriptionConnectionRef } from '../../packages/contracts/src/index.js';
import { restoreSubscriptionRegistrationMetadata } from '../../packages/subscription-auth/src/index.js';
import { command, type Limits } from '../release/common.js';
import { verifyBuiltRelease } from '../release/image.js';
import { syntheticSubscriptionAuth } from './subscription-fixture-auth.js';

const probeSchema = z.strictObject({ status: z.enum(['ready', 'disconnected', 'denied']), checkedOut: z.boolean(), connection: SubscriptionConnectionRefSchema.nullable() });
const recordSchema = z.object({ Id: z.string().regex(/^[a-f0-9]{64}$/), Name: z.string(), Image: z.string(), Config: z.object({ User: z.string(), Labels: z.record(z.string(), z.string()) }), HostConfig: z.object({ NetworkMode: z.string(), ReadonlyRootfs: z.boolean(), Privileged: z.boolean() }), Mounts: z.array(z.object({ Type: z.string(), Source: z.string(), Destination: z.string(), RW: z.boolean() })), State: z.object({ Running: z.boolean(), ExitCode: z.number() }) });

/** The old committed image reads only a fresh synthetic credential bind. No
 * installed account, provider request, or private session enters this test. */
export async function verifySubscriptionAuthContainer(input: { releasePackage: string; expectedImageId: string; expectedRevision: string }, limits: Limits) {
  if (process.getuid?.() !== 1000) throw new Error('This installed auth profile requires the actual operator UID 1000');
  const release = await verifyBuiltRelease(input.releasePackage, limits);
  assert.equal(release.imageId, input.expectedImageId);
  assert.equal(release.verification.revision, input.expectedRevision);
  const base = await mkdtemp(join(tmpdir(), 'coform-subscription-auth-container-'));
  const physical = await lstat(base); const source = join(base, 'source'), target = join(base, 'target'), dockerConfig = join(base, 'docker');
  await mkdir(dockerConfig, { mode: 0o700 });
  const operationId = randomUUID();
  const selection = { ownerId: 'synthetic-container-owner', connectionId: 'synthetic-container-account' };
  const containers: Array<{ id: string; name: string; directory: string }> = [];
  const pendingNames = new Set<string>();
  const docker = (args: string[], deadline = limits) => command('docker', ['--host', 'unix:///var/run/docker.sock', '--config', dockerConfig, ...args], deadline, { maximum: 20_000 });
  const find = async (id: string, deadline = limits) => (await docker(['container', 'ls', '--all', '--no-trunc', '--filter', `id=${id}`, '--format', '{{.ID}}'], deadline)).toString().trim();
  async function inspect(owned: typeof containers[number], deadline = limits) {
    const record = recordSchema.parse(JSON.parse((await docker(['inspect', '--type', 'container', owned.id], deadline)).toString())[0]);
    assert.equal(record.Id, owned.id); assert.equal(record.Name, `/${owned.name}`); assert.equal(record.Image, release.imageId);
    assert.equal(record.Config.User, '1000:1000'); assert.equal(record.Config.Labels['coform.fixture.subscription-auth'], operationId);
    assert.equal(record.HostConfig.NetworkMode, 'none'); assert.equal(record.HostConfig.ReadonlyRootfs, true); assert.equal(record.HostConfig.Privileged, false);
    const mounts = record.Mounts.filter(mount => mount.Type !== 'tmpfs');
    assert.deepEqual(mounts, [{ Type: 'bind', Source: owned.directory, Destination: owned.directory, RW: true }]);
    return record;
  }
  async function probe(directory: string, expected: SubscriptionConnectionRef) {
    // Token bytes stay inside this process and are never placed on stdout,
    // stderr, the command line, a receipt, or a provider request.
    const program = `import { createSubscriptionAuth } from '/app/packages/subscription-auth/src/index.ts';
const auth = createSubscriptionAuth({directory:${JSON.stringify(directory)}});
const selection=${JSON.stringify(selection)}, expectedConnection=${JSON.stringify(expected)};
let status='denied', connection=null, checkedOut=false;
try { const observed=await auth.observe(selection); status=observed.status==='ready'?'ready':observed.status==='disconnected'?'disconnected':'denied'; connection=observed.connection; } catch {}
try { const credential=await auth.accessToken({expectedConnection}); checkedOut=typeof credential.accessToken==='string'&&credential.accessToken.length>0; } catch {}
process.stdout.write(JSON.stringify({status,checkedOut,connection}));`;
    const name = `coform-subscription-auth-${randomUUID()}`;
    pendingNames.add(name);
    const id = (await docker(['create', '--name', name, '--label', `coform.fixture.subscription-auth=${operationId}`, '--pull', 'never', '--network', 'none', '--user', '1000:1000', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--memory', '256m', '--cpus', '1', '--tmpfs', '/tmp:rw,nosuid,nodev,size=16777216', '--mount', `type=bind,src=${directory},dst=${directory}`, '--env', 'NODE_ENV=production', '--env', 'TSX_DISABLE_CACHE=1', '--workdir', '/app', '--entrypoint', '/usr/local/bin/node', release.imageId, '--import', 'tsx', '--input-type=module', '-e', program])).toString().trim();
    assert.match(id, /^[a-f0-9]{64}$/); const owned = { id, name, directory }; containers.push(owned); pendingNames.delete(name);
    await inspect(owned);
    const output = probeSchema.parse(JSON.parse((await docker(['start', '--attach', id])).toString()));
    const finished = await inspect(owned); assert.equal(finished.State.Running, false); assert.equal(finished.State.ExitCode, 0);
    return output;
  }
  async function assertTokenless(directory: string) {
    const names = (await readdir(directory)).filter(name => name.startsWith('connection-') && name.endsWith('.json'));
    assert.equal(names.length, 1);
    const record = JSON.parse(await readFile(join(directory, names[0]!), 'utf8')) as Record<string, unknown>;
    for (const field of ['credentials', 'pending', 'transferPending']) assert.equal(Object.hasOwn(record, field), false);
    assert.equal(record['status'], 'disconnected'); assert.equal(record['refreshPending'], false);
  }
  let result;
  try {
    const old = syntheticSubscriptionAuth(source, selection);
    const ready = await old.connect();
    const before = await probe(source, ready.connection);
    assert.deepEqual(before, { status: 'ready', checkedOut: true, connection: ready.connection });
    const metadata = await old.auth.captureRecoveryMetadata();
    const retirement = await old.auth.retireForRecovery({ metadata, acceptedMetadataDigest: metadata.digest, operationId, destinationDirectory: target });
    await assertTokenless(source);
    const after = await probe(source, ready.connection);
    assert.equal(after.status, 'disconnected'); assert.equal(after.checkedOut, false);
    const restored = await restoreSubscriptionRegistrationMetadata({ metadata, acceptedMetadataDigest: metadata.digest, retirement, acceptedRetirementDigest: retirement.digest, directory: target, operationId });
    await assertTokenless(target);
    assert.notEqual(restored.destination.hostId, metadata.source.hostId);
    const restoredConnection = restored.registrations[0]!.connection;
    assert.notEqual(restoredConnection.digest, ready.connection.digest);
    assert.equal(restoredConnection.revision, ready.connection.revision + 1);
    const disconnected = await probe(target, restoredConnection);
    assert.deepEqual(disconnected, { status: 'disconnected', checkedOut: false, connection: restoredConnection });
    const replacement = syntheticSubscriptionAuth(target, selection);
    const renewed = await replacement.connect();
    assert.notEqual(renewed.connection.digest, ready.connection.digest);
    const stale = await probe(target, ready.connection), fresh = await probe(target, renewed.connection);
    assert.equal(stale.checkedOut, false); assert.equal(fresh.checkedOut, true); assert.equal(fresh.status, 'ready');
    result = { version: 1, status: 'passed', imageId: release.imageId, revision: release.verification.revision, imageReceiptDigest: release.digest,
      phases: { oldImageReady: before.checkedOut, oldImageDeniedAfterRedaction: !after.checkedOut, restoredTokenless: !disconnected.checkedOut, oldReferenceDeniedAfterFreshSignIn: !stale.checkedOut, newReferenceReadyAfterFreshSignIn: fresh.checkedOut },
      calls: { source: old.counts(), replacement: replacement.counts(), realProviderCalls: 0 },
      metadataDigest: metadata.digest, retirementDigest: retirement.digest, restorationDigest: restored.digest,
      limits: ['Signed synthetic OAuth only', 'Old committed image and current host recovery helper are different source versions', 'No installed data, remote revocation, live account or full recovery certification'],
      ownedContainers: containers.map(({ id, name }) => ({ id, name })), credentialRoot: base };
  } finally {
    const cleanup = { deadline: Date.now() + 30_000 };
    // Stop/remove only recorded fixture identities. Refusal retains credentials
    // privately for diagnosis rather than deleting a replacement object's mount.
    for (const name of pendingNames) assert.equal((await docker(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}'], cleanup)).toString().trim(), '', 'Unrecorded fixture container may exist; private fixture retained');
    for (const owned of containers) if (await find(owned.id, cleanup)) { await inspect(owned, cleanup); await docker(['rm', '--force', owned.id], cleanup); assert.equal(await find(owned.id, cleanup), ''); }
    const current = await lstat(base); assert.equal(current.dev, physical.dev); assert.equal(current.ino, physical.ino); assert.equal(current.uid, 1000);
    await rm(base, { recursive: true });
    await assert.rejects(lstat(base), { code: 'ENOENT' });
  }
  return { ...result, cleanup: { exactContainerIdsAbsent: true, privateFixtureDirectoryAbsent: true } };
}
