import assert from 'node:assert/strict';
import { chmod, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { InstallationActivationPlan } from './activation-plan.js';
import { activationDigest } from './activation-state.js';
import { inventoryDigest, readInventoryFile } from './inventory-common.js';
import { inventoryFixture } from './inventory-fixture.js';
import { inspectSuccessorTargetConfigurations } from './inventory-successor-targets.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { digest as engineeringDigest } from '../provider-setup/plan.js';
import { restoredPath } from './activation-inventory.js';

test('retains only exact committed optional target configurations and refuses drift or partial publication', async () => {
  const fixture = await inventoryFixture();
  try {
    const staged = join(fixture.base, 'optional-targets'), directory = join(staged, 'restored-configuration');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const configurations = await Promise.all((['engineering', 'delivery'] as const).map(async kind => ({ sourcePath: fixture.configuration.configuration[kind][0]!, kind, configuration: JSON.parse(await readFile(fixture.configuration.configuration[kind][0]!, 'utf8')) as unknown })));
    // The upstream activation validator supplies the complete verified plan.
    // This fixture isolates its target-receipt/configuration integrity links.
    const plan = { request: { staged }, sourceConfiguration: fixture.configuration, configuration: { files: configurations.map(entry => ({ relativePath: `${entry.kind}.configuration.json`, content: JSON.stringify(entry.configuration) })) } } as InstallationActivationPlan;
    const activation = { format: 'coform-target-cutover-committed@1', staged }, payload = { format: 'coform-offline-cutover@1', activation };
    const fingerprint = inventoryDigest(JSON.stringify(payload)), targets = { version: 1, planDigest: activationDigest(plan), targets: 2, planFingerprint: fingerprint, stableInventoryDigest: 'a'.repeat(64) };
    const records: Record<string, unknown> = { 'ACTIVATION-VERIFIED.json': { targetReceiptDigest: activationDigest(targets) }, 'ACTIVATION-TARGETS.json': targets, 'CUTOVER-PLAN.json': { ...payload, fingerprint }, 'DATA-TARGETS-AUTHORIZED.json': activation, 'RESTORED-WORKER-CONFIGURATIONS.json': { planFingerprint: fingerprint, configurations }, ...Object.fromEntries(configurations.map((entry, index) => [`restored-configuration/${entry.kind}-${index}.json`, entry.configuration])) };
    const save = (name: string, value: unknown) => writeFile(join(staged, name), JSON.stringify(value) + '\n', { mode: 0o600 });
    for (const [name, value] of Object.entries(records)) await save(name, value);
    const read = (path: string) => readInventoryFile(path, { deadline: Date.now() + 30_000 });
    assert.equal(await inspectSuccessorTargetConfigurations(plan, read), directory);
    await save('restored-configuration/engineering-0.json', { changed: true });
    await assert.rejects(inspectSuccessorTargetConfigurations(plan, read), /bytes differ/);
    await save('restored-configuration/engineering-0.json', records['restored-configuration/engineering-0.json']);
    await save('restored-configuration/interrupted.pending', {});
    await assert.rejects(inspectSuccessorTargetConfigurations(plan, read), /omitted or interrupted/);
    await rm(join(directory, 'interrupted.pending'));
    await save('RESTORED-WORKER-CONFIGURATIONS.json', { planFingerprint: fingerprint, configurations: configurations.slice(0, 1) });
    await assert.rejects(inspectSuccessorTargetConfigurations(plan, read), /current compiled worker bindings/);
    await save('RESTORED-WORKER-CONFIGURATIONS.json', records['RESTORED-WORKER-CONFIGURATIONS.json']);
    await save('ACTIVATION-TARGETS.json', { ...targets, targets: 1 });
    await assert.rejects(inspectSuccessorTargetConfigurations(plan, read), /verified activation/);
  } finally { await fixture.cleanup(); }
});

test('fresh engineering certificate preserves historical target bytes and authorizes only its exact provider replacement', async () => {
  const fixture = await inventoryFixture();
  try {
    const sourcePath = fixture.configuration.configuration.engineering[0]!, staged = join(fixture.base, 'certificate-targets'), directory = join(staged, 'restored-configuration');
    const original = EngineeringWorkerConfigSchema.parse(JSON.parse(await readFile(sourcePath, 'utf8')));
    const prior = { runtimeId: 'old-subscription-runtime', runtimeRevision: 1, adapterVersion: 'openai-chatgpt-plan-brokered-files@1', repositoryId: original.repositories[0]!.id,
      provider: { provider: 'openai', authentication: 'chatgpt-plan', connection: { id: 'connection', ownerId: 'owner', revision: 2, digest: 'a'.repeat(64) }, model: 'synthetic-model', maxSteps: 3, maxResponseBytes: 100_000 } };
    const worker = EngineeringWorkerConfigSchema.parse({ ...original, providers: [prior] });
    await writeFile(sourcePath, JSON.stringify(worker), { mode: 0o600 });
    await chmod(sourcePath, 0o600);
    for (const root of fixture.configuration.roots) {
      const path = restoredPath(fixture.configuration, staged, root.path); await mkdir(join(staged, 'roots'), { recursive: true, mode: 0o700 }); await cp(root.path, path, { recursive: true });
    }
    await mkdir(directory, { mode: 0o700 });
    const remap = (path: string) => restoredPath(fixture.configuration, staged, path);
    const historical = EngineeringWorkerConfigSchema.parse({ ...worker, dataRoot: remap(worker.dataRoot), candidateJournalRoot: remap(worker.candidateJournalRoot), repositories: worker.repositories.map(repository => ({ ...repository, rootPath: remap(repository.rootPath), effectLockPath: remap(repository.effectLockPath) })) });
    const provider = { ...prior.provider, connection: { ...prior.provider.connection, revision: 4, digest: 'b'.repeat(64) } };
    const certificate = { sourceWorkerDigest: engineeringDigest(worker), previousRuntimeId: prior.runtimeId, repositoryId: prior.repositoryId, provider, runtime: { id: 'fresh-subscription-runtime', revision: 1, adapterVersion: prior.adapterVersion } };
    const compiled = { ...historical, providers: [{ ...historical.providers![0], runtimeId: certificate.runtime.id, provider }] };
    // As above, isolate cutover integrity under an already validated full plan;
    // this abbreviated certificate is not publishable activation authority.
    const plan = { request: { staged }, sourceConfiguration: { ...fixture.configuration, configuration: { ...fixture.configuration.configuration, delivery: [] } }, subscription: { engineering: { certificate } }, configuration: { files: [{ relativePath: 'engineering.configuration.json', content: JSON.stringify(compiled) }] } } as unknown as InstallationActivationPlan;
    const activation = { format: 'coform-target-cutover-committed@1', staged }, payload = { format: 'coform-offline-cutover@1', activation }, fingerprint = inventoryDigest(JSON.stringify(payload));
    const targets = { version: 1, planDigest: activationDigest(plan), targets: 1, planFingerprint: fingerprint, stableInventoryDigest: 'a'.repeat(64) };
    const configurations = [{ sourcePath, kind: 'engineering', configuration: historical }];
    const records = { 'ACTIVATION-VERIFIED.json': { targetReceiptDigest: activationDigest(targets) }, 'ACTIVATION-TARGETS.json': targets, 'CUTOVER-PLAN.json': { ...payload, fingerprint }, 'DATA-TARGETS-AUTHORIZED.json': activation, 'RESTORED-WORKER-CONFIGURATIONS.json': { planFingerprint: fingerprint, configurations }, 'restored-configuration/engineering-0.json': historical };
    for (const [name, value] of Object.entries(records)) await writeFile(join(staged, name), JSON.stringify(value) + '\n', { mode: 0o600 });
    const before = await readFile(join(staged, 'RESTORED-WORKER-CONFIGURATIONS.json'));
    const read = (path: string) => readInventoryFile(path, { deadline: Date.now() + 30_000 });
    assert.equal(await inspectSuccessorTargetConfigurations(plan, read), directory);
    assert.deepEqual(await readFile(join(staged, 'RESTORED-WORKER-CONFIGURATIONS.json')), before);
    // Updating the old receipt to the new provider is not an allowed migration.
    await writeFile(join(directory, 'engineering-0.json'), JSON.stringify(compiled), { mode: 0o600 });
    await assert.rejects(inspectSuccessorTargetConfigurations(plan, read), /bytes differ/);
    await writeFile(join(directory, 'engineering-0.json'), JSON.stringify(historical), { mode: 0o600 });
    await writeFile(remap(sourcePath), JSON.stringify({ ...worker, committer: { ...worker.committer, committerName: 'changed' } }), { mode: 0o600 });
    await assert.rejects(inspectSuccessorTargetConfigurations(plan, read), /certificate source/);
  } finally { await fixture.cleanup(); }
});
