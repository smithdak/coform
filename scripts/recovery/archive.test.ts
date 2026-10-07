import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureArchive, RecoveryConfigurationSchema, stageRestore, validateBindings, verifyArchive } from './archive.js';
import { fixture } from './fixtures.js';
import { restoredPath, verifyPristineRestore } from './activation-inventory.js';
import { activateGeneration, initializeInstallation, retireGeneration, writeInstallationBinding } from '../../packages/installation/src/index.js';


test('recovered PostgreSQL identifiers remain eligible for a subsequent archive without widening unrelated IDs', () => {
  const name = RecoveryConfigurationSchema.shape.database.shape.name;
  for (const value of ['coform', 'coform-team', 'coform_restore_0123456789abcdef', 'a'.repeat(63)]) assert.equal(name.parse(value), value);
  for (const value of ['a'.repeat(64), 'unsafe name', 'coform;drop', 'coform/other', 'coform\n', 'UPPER', '_leading', '']) assert.equal(name.safeParse(value).success, false);
  assert.equal(RecoveryConfigurationSchema.shape.installationId.safeParse('installation_with_underscore').success, false);
  assert.equal(RecoveryConfigurationSchema.shape.roots.element.shape.id.safeParse('root_with_underscore').success, false);
});

test('captures all state, credentials and historical uncertainty privately; restores identical bytes only into quarantine', async () => {
  const value = await fixture();
  try {
    let checks = 0; value.adapter.checkQuiescence = async () => { checks++; };
    const receipt = await captureArchive(value); assert.equal(checks, 2);
    assert.equal(JSON.stringify(receipt).includes('PRIVATE'), false);
    const manifest = await verifyArchive(value.destination, receipt.manifestSha256);
    assert.equal(manifest.configuration.installationId, 'recovery-test');
    assert.equal((await lstat(value.destination)).mode & 0o777, 0o700);
    for (const entry of manifest.entries) if (entry.type === 'file') assert.equal((await lstat(join(value.destination, entry.path))).mode & 0o077, 0);
    const destination = join(value.base, 'restored');
    assert.equal((await stageRestore({ archive: value.destination, destination, manifestSha256: receipt.manifestSha256 })).activation, 'blocked');
    for (const [file, content] of Object.entries(value.files)) assert.equal(await readFile(join(destination, 'roots/state', file), 'utf8'), content);
    const record = JSON.parse(await readFile(join(destination, 'RESTORE-NOT-ACTIVATED.json'), 'utf8'));
    assert.equal(record.originalRoots[0].path, value.state); assert.equal(record.activation, 'blocked');
    assert.equal(await readFile(join(value.state, 'candidate-journal/intent.json'), 'utf8'), value.files['candidate-journal/intent.json']);
  } finally { await value.cleanup(); }
});

test('captures an explicit private configuration file beside checkout symlinks without traversing or changing siblings', async () => {
  const value = await fixture();
  try {
    const checkout = join(value.base, 'checkout'); await mkdir(checkout, { mode: 0o700 });
    const external = join(value.base, 'dependency-cache'); await mkdir(external);
    await writeFile(join(external, 'not-installed-data'), 'Do not capture checkout dependencies');
    await symlink(external, join(checkout, 'node_modules'));
    const environment = join(checkout, '.env');
    const body = await readFile(value.configuration.configuration.environment[0]!, 'utf8');
    await writeFile(environment, body, { mode: 0o600 });
    value.configuration.configuration.environment = [environment];
    value.configuration.roots.push({ id: 'checkout-env', path: environment, components: ['configuration'] });
    const before = await lstat(environment);
    const captured = await captureArchive(value);
    const manifest = await verifyArchive(value.destination, captured.manifestSha256);
    const entry = manifest.entries.find(item => item.path === 'roots/checkout-env');
    assert.equal(entry?.type, 'file');
    assert.equal(manifest.entries.some(item => item.path.includes('node_modules') || item.path.includes('not-installed-data')), false);
    const staged = join(value.base, 'restored');
    await stageRestore({ archive: value.destination, destination: staged, manifestSha256: captured.manifestSha256 });
    assert.equal(restoredPath(value.configuration, staged, environment), join(staged, 'roots/checkout-env'));
    assert.equal(await readFile(join(staged, 'roots/checkout-env'), 'utf8'), body);
    assert.equal((await lstat(join(staged, 'roots/checkout-env'))).mode & 0o777, 0o600);
    await verifyPristineRestore({ archive: value.destination, staged, manifestSha256: captured.manifestSha256, limits: { deadline: Date.now() + 20_000, maxBytes: 10_000_000, maxEntities: 1000 } });
    assert.equal((await lstat(environment)).ino, before.ino);
    assert.equal(await readFile(environment, 'utf8'), body);
    assert.equal((await lstat(join(checkout, 'node_modules'))).isSymbolicLink(), true);
    assert.equal(await readFile(join(external, 'not-installed-data'), 'utf8'), 'Do not capture checkout dependencies');
    await chmod(environment, 0o644);
    await assert.rejects(validateBindings(value.configuration), /Standalone configuration files must be private/);
    await chmod(environment, 0o600);
    await assert.rejects(validateBindings({ ...value.configuration, roots: [{ ...value.configuration.roots[0]!, path: environment }] }), /wrong file type/);
    await rm(environment); await symlink(value.configuration.configuration.harness[0]!, environment);
    await assert.rejects(validateBindings(value.configuration), /link/);
  } finally { await value.cleanup(); }
});

test('standalone configuration changes during backup prevent publishing an apparently complete archive', async () => {
  const value = await fixture();
  try {
    const environment = join(value.base, '.env');
    await writeFile(environment, await readFile(value.configuration.configuration.environment[0]!), { mode: 0o600 });
    value.configuration.configuration.environment = [environment];
    value.configuration.roots.push({ id: 'private-env', path: environment, components: ['configuration'] });
    value.adapter.dumpDatabase = async (_config, path) => {
      await writeFile(path, 'PGDMP fixture');
      await writeFile(environment, '\n# changed after file capture\n', { flag: 'a' });
    };
    await assert.rejects(captureArchive(value), /changed during database capture/);
    await assert.rejects(lstat(value.destination), { code: 'ENOENT' });
    assert.equal((await readdir(value.base)).some(name => name.startsWith('.coform-backup-')), false);
  } finally { await value.cleanup(); }
});

test('binds private-team archives to external lifecycle authority without copying it', async () => {
  const value = await fixture();
  try {
    const binding = await initializeInstallation({ controlDirectory: join(value.base, 'control'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 100, shutdownTimeoutMs: 1000 });
    const bindingFile = join(binding.controlDirectory, 'binding.json');
    await writeInstallationBinding(bindingFile, binding);
    await activateGeneration(binding, { version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
    await writeFile(value.configuration.configuration.environment[0]!, `\nCOFORM_INSTALLATION_PROFILE=private-team\nCOFORM_INSTALLATION_BINDING=${bindingFile}\nCOFORM_OIDC_CONFIG='{"private":"retained"}'\n`, { flag: 'a' });
    await assert.rejects(validateBindings(value.configuration), /explicit external installation/);
    value.configuration.lifecycle = { bindingFile, binding };
    const captured = await captureArchive(value);
    const manifest = await verifyArchive(value.destination, captured.manifestSha256);
    assert.deepEqual(manifest.configuration.lifecycle, { bindingFile, binding });
    assert.equal(manifest.entries.some(entry => entry.path.includes('retired.json') || entry.path.includes('active.json')), false);
    await assert.rejects(validateBindings({ ...value.configuration, lifecycle: { bindingFile, binding: { ...binding, generationId: randomUUID() } } }), /manifest differs/);
    await assert.rejects(validateBindings({ ...value.configuration, roots: [{ ...value.configuration.roots[0]!, path: value.base }] }), /outside captured/);
  } finally { await value.cleanup(); }
});

test('refuses publication when the external generation retires during capture', async () => {
  const value = await fixture();
  try {
    const binding = await initializeInstallation({ controlDirectory: join(value.base, 'control'), installationId: randomUUID(), generationId: randomUUID(), pollMs: 100, shutdownTimeoutMs: 1000 });
    const bindingFile = join(binding.controlDirectory, 'binding.json'); await writeInstallationBinding(bindingFile, binding);
    await activateGeneration(binding, { version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
    await writeFile(value.configuration.configuration.environment[0]!, `\nCOFORM_INSTALLATION_BINDING=${bindingFile}\n`, { flag: 'a' });
    value.configuration.lifecycle = { bindingFile, binding };
    value.adapter.dumpDatabase = async (_config, target) => { await writeFile(target, 'PGDMP fixture'); await retireGeneration(binding, { version: 1, operationId: randomUUID(), evidenceDigest: 'b'.repeat(64) }); };
    await assert.rejects(captureArchive(value), /installation generation is unavailable/);
    await assert.rejects(lstat(value.destination), { code: 'ENOENT' });
  } finally { await value.cleanup(); }
});

test('detects files changed during database capture and never publishes a partial archive', async () => {
  const value = await fixture();
  try {
    value.adapter.dumpDatabase = async (_config, path) => { await writeFile(path, 'PGDMP fixture'); await writeFile(join(value.state, 'runner/run.json'), 'changed'); };
    await assert.rejects(captureArchive(value), /changed during database/);
    assert.deepEqual(await readdir(value.base), ['state']);
  } finally { await value.cleanup(); }
});

test('rejects absent attestation, active-writer checks and invalid database dumps', async () => {
  const value = await fixture();
  try {
    await assert.rejects(captureArchive({ ...value, quiesced: false }), /attest/);
    value.adapter.checkQuiescence = async () => { throw new Error('writer active'); };
    await assert.rejects(captureArchive(value), /writer active/);
    value.adapter.checkQuiescence = async () => {};
    value.adapter.dumpDatabase = async (_config, path) => { await writeFile(path, 'plain SQL is unsupported'); };
    await assert.rejects(captureArchive(value), /custom archive format/);
    assert.deepEqual(await readdir(value.base), ['state']);
  } finally { await value.cleanup(); }
});

test('refuses links, hard links, external Git stores and unknown configured durable roots', async () => {
  const value = await fixture();
  try {
    const path = join(value.state, 'artifacts/link');
    await symlink('/etc/passwd', path); await assert.rejects(captureArchive(value), /link/); await rm(path);
    await link(join(value.state, 'artifacts/blob'), path); await assert.rejects(captureArchive(value), /Hard-linked/); await rm(path);
    await mkdir(join(value.state, 'repository/.git/objects/info')); await writeFile(join(value.state, 'repository/.git/objects/info/alternates'), '/external/objects');
    await assert.rejects(captureArchive(value), /alternate/); await rm(join(value.state, 'repository/.git/objects/info/alternates'));
    await writeFile(value.configuration.configuration.environment[0]!, '\nCOFORM_UNKNOWN_ROOT=/not-captured\n', { flag: 'a' });
    await assert.rejects(validateBindings(value.configuration), /unrecognized/);
  } finally { await value.cleanup(); }
});

test('rejects missing worker roots and namespace/database binding mismatches', async () => {
  const value = await fixture();
  try {
    await assert.rejects(validateBindings({ ...value.configuration, temporal: { ...value.configuration.temporal, namespace: 'different' } }), /Temporal storage identity/);
    await assert.rejects(validateBindings({ ...value.configuration, database: { ...value.configuration.database, port: 5433 } }), /capture port/);
    await rm(join(value.state, 'staging'), { recursive: true }); await assert.rejects(validateBindings(value.configuration), /ENOENT/);
  } finally { await value.cleanup(); }
});

test('inline or shadowed installed component declarations cannot hide absent worker configurations', async () => {
  const value = await fixture();
  try {
    const env = value.configuration.configuration.environment[0]!;
    await writeFile(env, '\nCOFORM_HARNESS_CONFIG={"directory":"/not-in-inventory"}\n', { flag: 'a' });
    await assert.rejects(validateBindings(value.configuration), /Inline worker configuration/);
    const original = await readFile(env, 'utf8'); await writeFile(env, original.replace('COFORM_HARNESS_CONFIG={"directory":"/not-in-inventory"}', 'COFORM_ENGINEERING_CONFIG={"repositories":[],"runtimes":[],"conformance":[]}'));
    const absent = structuredClone(value.configuration);
    absent.roots[0]!.components = absent.roots[0]!.components.filter(component => component !== 'engineering');
    absent.configuration.engineering = []; absent.absent = [{ component: 'engineering', reason: 'not-installed' }];
    // Remove dependent delivery metadata for this isolated declaration check.
    absent.configuration.delivery = []; absent.roots[0]!.components = absent.roots[0]!.components.filter(component => component !== 'delivery'); absent.absent.push({ component: 'delivery', reason: 'not-installed' });
    await assert.rejects(validateBindings(absent), /cannot be declared absent/);
    await writeFile(env, original.replace('COFORM_HARNESS_CONFIG={"directory":"/not-in-inventory"}', 'COFORM_DELIVERY_BINDINGS={}'));
    await assert.rejects(validateBindings(absent), /cannot be declared absent/);
  } finally { await value.cleanup(); }
});

test('archive verification refuses payload permissions broadened after capture', async () => {
  const value = await fixture();
  try {
    const receipt = await captureArchive(value);
    await chmod(join(value.destination, 'roots/state/harness/account.json'), 0o644);
    await assert.rejects(verifyArchive(value.destination, receipt.manifestSha256), /permissions must remain private/);
  } finally { await value.cleanup(); }
});

test('archive checksum is pinned outside the archive; corrupt, extra and malicious entries fail before restore', async () => {
  const value = await fixture();
  try {
    const receipt = await captureArchive(value);
    const path = join(value.destination, 'roots/state/artifacts/blob');
    await writeFile(path, 'tampered'); await assert.rejects(verifyArchive(value.destination, receipt.manifestSha256), /checksum/);
    await writeFile(path, value.files['artifacts/blob']);
    await writeFile(join(value.destination, 'unrecorded'), 'data'); await assert.rejects(verifyArchive(value.destination, receipt.manifestSha256), /unrecorded/); await rm(join(value.destination, 'unrecorded'));
    const manifest = JSON.parse(await readFile(join(value.destination, 'manifest.json'), 'utf8')); manifest.entries[0].path = '../escape';
    const encoded = JSON.stringify(manifest); const checksum = createHash('sha256').update(encoded).digest('hex');
    await writeFile(join(value.destination, 'manifest.json'), encoded); await writeFile(join(value.destination, 'manifest.sha256'), checksum + '\n');
    await assert.rejects(verifyArchive(value.destination, receipt.manifestSha256), /manifest checksum/);
    await assert.rejects(verifyArchive(value.destination, checksum));
  } finally { await value.cleanup(); }
});

test('refuses existing destinations, source overlap, unsafe parent permissions and symlink ancestors', async () => {
  const value = await fixture();
  try {
    await assert.rejects(captureArchive({ ...value, destination: join(value.state, 'archive') }), /overlaps/);
    await assert.rejects(captureArchive({ ...value, destination: value.state }), /exists/);
    const receipt = await captureArchive(value);
    await assert.rejects(stageRestore({ archive: value.destination, destination: join(value.state, 'restore'), manifestSha256: receipt.manifestSha256 }), /overlaps/);
    const publicDirectory = join(value.base, 'public'); await mkdir(publicDirectory, { mode: 0o755 });
    await assert.rejects(stageRestore({ archive: value.destination, destination: join(publicDirectory, 'restore'), manifestSha256: receipt.manifestSha256 }), /0700/);
    const alias = join(value.base, 'alias'); await symlink(value.base, alias);
    await assert.rejects(stageRestore({ archive: value.destination, destination: join(alias, 'restore'), manifestSha256: receipt.manifestSha256 }), /link/);
  } finally { await value.cleanup(); }
});

test('bounds aggregate archive size and declares every component', async () => {
  const value = await fixture();
  try {
    await assert.rejects(captureArchive({ ...value, configuration: { ...value.configuration, limits: { ...value.configuration.limits, maxBytes: 10 } } }), /limit/);
    assert.equal(RecoveryConfigurationSchema.safeParse({ ...value.configuration, roots: [{ ...value.configuration.roots[0], components: ['artifacts'] }] }).success, false);
  } finally { await value.cleanup(); }
});

test('caller deadline and cancellation shorten archive capture and leave no partial publication', async () => {
  const value = await fixture();
  try {
    let dumps = 0;
    await assert.rejects(captureArchive({ ...value, limits: { deadline: Date.now() - 1 } }), /time limit/);
    const controller = new AbortController();
    value.adapter.checkQuiescence = async () => { controller.abort(new Error('cancel before source inventory')); };
    value.adapter.dumpDatabase = async () => { dumps++; };
    await assert.rejects(captureArchive({ ...value, limits: { signal: controller.signal } }), /cancel before source inventory/);
    assert.equal(dumps, 0);
    const large = join(value.state, 'artifacts', 'inventory-cancellation'); await mkdir(large);
    for (let i = 0; i < 200; i++) await writeFile(join(large, `entry-${i}`), 'bounded source entry');
    const walking = new AbortController(); let cancellation: ReturnType<typeof setTimeout> | undefined;
    value.adapter.checkQuiescence = async () => { cancellation = setTimeout(() => walking.abort(new Error('cancel during source inventory')), 10); };
    try { await assert.rejects(captureArchive({ ...value, limits: { signal: walking.signal } }), /cancel during source inventory/); }
    finally { clearTimeout(cancellation); }
    assert.equal(dumps, 0, 'Cancellation interrupts the inventory before database capture');
    const duringCopy = new AbortController();
    value.adapter.checkQuiescence = async () => {};
    value.adapter.dumpDatabase = async (_config, destination) => { dumps++; await writeFile(destination, 'PGDMP fixture'); duringCopy.abort(new Error('cancel after copied roots')); };
    await assert.rejects(captureArchive({ ...value, limits: { deadline: Date.now() + 10_000, signal: duringCopy.signal } }), /cancel after copied roots/);
    assert.equal(dumps, 1);
    assert.deepEqual(await readdir(value.base), ['state']);
    assert.equal(await readFile(join(value.state, 'artifacts/blob'), 'utf8'), value.files['artifacts/blob']);
  } finally { await value.cleanup(); }
});
