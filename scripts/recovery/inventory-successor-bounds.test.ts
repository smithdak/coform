import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fixture } from './fixtures.js';
import { inventoryDigest, inventoryObjectDigest } from './inventory-common.js';
import { assertSuccessorAuthorityCount, successorAuthorityCollector } from './inventory-successor-bounds.js';
import { SuccessorAuthoritySchema, successorCore } from './inventory-successor-profile.js';
import { SuccessorInspectionManifestSchema, validateSuccessorInspection } from './inventory-successor.js';

test('observed host source files share the generation count, byte, identity and time limits', async () => {
  const base = await mkdtemp(join(tmpdir(), 'coform-successor-bounds-')), limits = { deadline: Date.now() + 30_000 };
  try {
    const first = join(base, 'first.json'), host = join(base, 'host.json');
    await writeFile(first, '1234', { mode: 0o600 }); await writeFile(host, '5678', { mode: 0o600 });
    const observation = [{ path: host, digest: inventoryDigest('5678') }];
    const count = successorAuthorityCollector({ maxEntries: 1, maxBytes: 100 }, limits);
    await count.read(first);
    await assert.rejects(count.observe(observation), /bounded record limit/);
    assert.equal(count.sourceFiles.length, 1);
    const bytes = successorAuthorityCollector({ maxEntries: 10, maxBytes: 7 }, limits);
    await bytes.read(first);
    await assert.rejects(bytes.observe(observation), /bounded regular files/);
    const exact = successorAuthorityCollector({ maxEntries: 2, maxBytes: 8 }, limits);
    await exact.read(first); await exact.observe(observation);
    assert.deepEqual(exact.sourceFiles.map(file => file.path), [first, host]);
    const forged = successorAuthorityCollector({ maxEntries: 10, maxBytes: 100 }, limits);
    await assert.rejects(forged.observe([{ path: host, digest: '0'.repeat(64) }]), /differs from its current/);
    const changed = successorAuthorityCollector({ maxEntries: 10, maxBytes: 100 }, limits);
    await changed.read(host); await writeFile(host, 'changed');
    await assert.rejects(changed.observe([{ path: host, digest: inventoryDigest('changed') }]), /changed between/);
    await assert.rejects(successorAuthorityCollector({ maxEntries: 10, maxBytes: 100 }, { deadline: 0 }).observe(observation), /deadline/);
    const controller = new AbortController(); controller.abort(new Error('cancelled bounded inspection'));
    await assert.rejects(successorAuthorityCollector({ maxEntries: 10, maxBytes: 100 }, { ...limits, signal: controller.signal }).observe(observation), /cancelled bounded inspection/);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('20,000 authority records remain admissible while record 20,001 and lower caller limits refuse', () => {
  const files = Array.from({ length: 20_000 }, (_, index) => ({ path: `/private/epoch-${index}.json`, digest: 'a'.repeat(64) }));
  assert.equal(SuccessorAuthoritySchema.shape.sourceFiles.parse(files).length, 20_000);
  assert.throws(() => SuccessorAuthoritySchema.shape.sourceFiles.parse([...files, { path: '/private/extra.json', digest: 'a'.repeat(64) }]));
  assert.doesNotThrow(() => assertSuccessorAuthorityCount(20_000, { maxEntries: 1_000_000 }));
  assert.throws(() => assertSuccessorAuthorityCount(20_001, { maxEntries: 1_000_000 }), /bounded record limit/);
  assert.doesNotThrow(() => assertSuccessorAuthorityCount(37, { maxEntries: 37 }));
  assert.throws(() => assertSuccessorAuthorityCount(38, { maxEntries: 37 }), /bounded record limit/);
});

test('retained manifest enforces current caller record limits before source reads or infrastructure inspection', async () => {
  const source = await fixture();
  try {
    const directory = join(source.base, 'inspection'); await mkdir(directory, { mode: 0o700 });
    const configuration = { ...source.configuration, roots: [...source.configuration.roots, { id: 'inspection', path: directory, components: ['configuration' as const] }], inspection: { manifestFile: join(directory, 'inspection.json') }, limits: { ...source.configuration.limits, maxEntries: 2 } };
    const manifest = SuccessorInspectionManifestSchema.parse({
      version: 1, profile: 'linux-recovery-containers@1', inspectionId: randomUUID(), observedAt: new Date().toISOString(), configurationDigest: inventoryObjectDigest(configuration),
      selection: { version: 1, profile: 'linux-recovery-containers@1', staged: join(source.base, 'unopened-staged'), directory, launchDirectories: Object.fromEntries(successorCore.map(role => [role, join(source.base, role)])), postgresContainer: 'unopened-postgres', hostSupervisors: [], databasePasswordEnvironment: 'COFORM_BACKUP_PASSWORD', limits: source.configuration.limits },
      snapshots: Array.from({ length: 11 }, (_, index) => ({ path: join(directory, `unopened-snapshot-${index}`), digest: 'b'.repeat(64) })),
      authority: { activationPlanDigest: 'a'.repeat(64), generationId: randomUUID(), sourceRevision: source.sourceRevision, database: { systemIdentifier: '1', oid: '2', name: 'coform', schemaVersion: 4 }, containers: [...successorCore, 'postgres', 'temporal'].map((service, index) => ({ service, identity: `unopened-${service}`, id: String(index + 1).repeat(64), authorityDigest: 'c'.repeat(64) })), roots: [{ path: source.state, identity: 'unused', mode: 0o40700, uid: process.getuid!() }], hosts: [], sourceFiles: Array.from({ length: 3 }, (_, index) => ({ path: join(source.base, `unopened-source-${index}`), digest: 'd'.repeat(64) })) },
    });
    await writeFile(configuration.inspection.manifestFile, JSON.stringify(manifest), { mode: 0o600 });
    await assert.rejects(validateSuccessorInspection(configuration), /bounded record limit/);
    const tooSmall = { ...configuration, limits: { ...configuration.limits, maxBytes: 16 } };
    await assert.rejects(validateSuccessorInspection(tooSmall), /bounded regular files/);
  } finally { await source.cleanup(); }
});

test('host observations cannot exceed the absolute 100MB read budget even with a larger capture budget', async () => {
  const base = await mkdtemp(join(tmpdir(), 'coform-successor-byte-bound-'));
  try {
    const content = 'x'.repeat(20_000_000), digest = inventoryDigest(content);
    const collector = successorAuthorityCollector({ maxEntries: 20_000, maxBytes: 1_000_000_000 }, { deadline: Date.now() + 30_000 });
    for (let index = 0; index < 5; index++) {
      const path = join(base, `${index}.json`); await writeFile(path, content, { mode: 0o600 }); await collector.observe([{ path, digest }]);
    }
    const extra = join(base, 'extra.json'); await writeFile(extra, 'x', { mode: 0o600 });
    await assert.rejects(collector.observe([{ path: extra, digest: inventoryDigest('x') }]), /bounded regular files/);
    assert.equal(collector.sourceFiles.length, 5);
  } finally { await rm(base, { recursive: true, force: true }); }
});
