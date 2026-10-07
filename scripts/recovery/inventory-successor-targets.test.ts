import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { InstallationActivationPlan } from './activation-plan.js';
import { activationDigest } from './activation-state.js';
import { inventoryDigest, readInventoryFile } from './inventory-common.js';
import { inventoryFixture } from './inventory-fixture.js';
import { inspectSuccessorTargetConfigurations } from './inventory-successor-targets.js';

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
