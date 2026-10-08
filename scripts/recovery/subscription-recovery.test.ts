import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, cp, lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createSubscriptionAuth, SubscriptionRetirementReceiptSchema } from '../../packages/subscription-auth/src/index.js';
import { connectionPath } from '../../packages/subscription-auth/src/records.js';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { syntheticSubscriptionAuth } from '../verification/subscription-fixture-auth.js';
import { captureArchive, RecoveryConfigurationSchema, stageRestore } from './archive.js';
import { ApplicationEvidenceSchema } from './activation-application.js';
import { activationDigest, ActivationSnapshotSchema } from './activation-state.js';
import { inventoryFixture } from './inventory-fixture.js';
import { restoredPath } from './activation-inventory.js';
import { writeComposeInventory } from './inventory.js';
import { SubscriptionWorkerConfigurationSchema } from '../../packages/subscription-worker/src/index.js';
import { prepareSubscriptionWorker } from '../subscription-setup/prepare.js';
import { assertSubscriptionActivationCurrent, assertSubscriptionEngineeringNarrowing, assertSubscriptionRunnerNarrowing, prepareSubscriptionActivation, SubscriptionActivationEvidenceSchema } from './subscription-activation.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { EngineeringConfigurationSchema } from '../../packages/contracts/src/index.js';
import { engineeringFixture } from '../../packages/domain/src/engineering-fixture.js';
import { providerEngineeringCapabilities } from '../../packages/runtime-engineering/src/provider.js';
import { digest as engineeringDigest } from '../provider-setup/plan.js';
import { SubscriptionRecoveryEngineeringPlanBodySchema, SubscriptionRecoveryEngineeringPlanSchema } from '../provider-setup/subscription-recovery-schema.js';
import { writeRetainedSubscriptionEngineeringRecords } from '../provider-setup/subscription-recovery-current-fixture.js';
import { encodeInventoryEnvironment, parseInventoryEnvironment } from './inventory-common.js';
import { compileRecoveryConfiguration, readRecoveryDispatcher, type RecoveryConfigurationInput } from './activation-configuration.js';
import { replacementDispatcher } from './activation-dispatcher.js';
import { applySubscriptionRecovery, inspectSubscriptionRecoveryContext, prepareSubscriptionRecovery, type SubscriptionRecoveryDependencies, type SubscriptionRecoveryRequest } from './subscription-recovery.js';

/** Real private stores, signed synthetic OAuth and archive bytes. PostgreSQL,
 * application attestation and stopped-writer observations are explicit test
 * seams here; the separate installed fixture proves those production adapters. */
async function fixture() {
  const f = await inventoryFixture(), selection = { ownerId: 'owner', connectionId: 'connection' }, credentials = join(f.base, 'credentials');
  const synthetic = syntheticSubscriptionAuth(credentials, selection), connected = await synthetic.connect();
  const declaration = { version: 1, connections: [{ connection: connected.connection, bindings: [{ scope: { organizationId: 'o', workspaceId: 'w', clientId: 'c', clientSpaceId: 's', engagementId: 'e' }, agentIds: ['agent'], purposes: ['document'], models: ['synthetic-model'] }] }] };
  Object.assign(f.environments['runner']!, { COFORM_SUBSCRIPTION_CONFIG: JSON.stringify(declaration), COFORM_SUBSCRIPTION_DATA_DIR: credentials });
  Object.assign(f.environments['api']!, { WEB_ORIGIN: 'http://127.0.0.1:33001', COFORM_OIDC_CONFIG: JSON.stringify({ issuer: 'https://identity.example.test', clientId: 'fixture', clientSecret: 'PRIVATE_CLIENT_SECRET', redirectUri: 'http://127.0.0.1:33001/api/auth/oidc/callback', bootstrapEmail: 'owner@example.test' }) });
  f.containers[f.selection.containers.runner]!.Mounts.push({ Type: 'bind', Source: credentials, Destination: credentials, RW: true });
  const generated = await writeComposeInventory(f.selection, 'generate', f.dependencies);
  const { inspection: _inspection, ...configuration } = generated.configuration;
  const captured = await captureArchive({ configuration, destination: f.destination, sourceRevision: f.sourceRevision, quiesced: true, adapter: f.adapter });
  const staged = join(f.base, 'staged'); await stageRestore({ archive: f.destination, manifestSha256: captured.manifestSha256, destination: staged });
  const web = join(f.base, 'web'); await mkdir(web, { mode: 0o700 }); await writeFile(join(web, 'index.html'), 'synthetic build');
  const application = ApplicationEvidenceSchema.parse({ directory: f.selection.sourceCheckoutDirectory, directoryIdentity: 'synthetic:application', revision: f.sourceRevision, sourceInventoryDigest: 'a'.repeat(64), sourceFiles: 1, sourceBytes: 1, lockfileDigest: 'b'.repeat(64), dependencyVerification: 'lockfile-only', runtime: { path: process.execPath, identity: 'synthetic:runtime', version: process.version, sha256: 'c'.repeat(64), bytes: 1 }, webDistDirectory: web, webDirectoryIdentity: 'synthetic:web', webInventoryDigest: 'd'.repeat(64), webFiles: 1, webBytes: 1 });
  const state = ActivationSnapshotSchema.parse({ version: 1, database: { systemIdentifier: '1', oid: '2', name: 'coform', schemaVersion: 4 }, entities: [], identities: [], relational: ['schema_migrations', 'sessions', 'login_transactions', 'identities', 'invitations', 'outbox', 'command_receipts', 'document_updates', 'operation_journal', 'dispatcher_consumers', 'dispatcher_pending_work'].map(table => ({ table, rows: 0, sha256: activationDigest([]) })), outboxFrontier: '0' });
  let writerChecks = 0;
  const dependencies: SubscriptionRecoveryDependencies = { inspectApplication: async () => structuredClone(application), snapshot: async () => structuredClone(state), quiescence: async () => { writerChecks++; } };
  const request: SubscriptionRecoveryRequest = { version: 1, archive: f.destination, checksum: captured.manifestSha256, staged, directory: join(f.base, 'subscription-recovery'), targetCredentialDirectory: join(f.base, 'restored-credentials'), sourceApplicationDirectory: application.directory, sourceWebDistDirectory: web, timeoutMs: 30_000, maxDatabaseEntries: 1000, maxDatabaseBytes: 1_000_000 };
  const options = { password: 'synthetic-unused', quiesced: true };
  const limits = () => ({ maxEntities: 1000, maxBytes: 1_000_000, deadline: Date.now() + 30_000 });
  return { ...f, inspectionDirectory: f.selection.directory, request, options, dependencies, selection, credentials, synthetic, connected, declaration: SubscriptionWorkerConfigurationSchema.parse(declaration), configuration, application, state, writerChecks: () => writerChecks, limits };
}

test('reviewed prelude retries lost effects, leaves source generation active and requires actual target sign-in', { timeout: 30_000 }, async () => {
  const f = await fixture();
  try {
    const sourceFile = connectionPath(f.credentials, f.selection), original = await readFile(sourceFile);
    const reviewed = await prepareSubscriptionRecovery(f.request, f.options, f.dependencies);
    assert.deepEqual(await readFile(sourceFile), original); assert.equal((await f.synthetic.auth.observe(f.selection)).status, 'ready');
    const input = { directory: f.request.directory, acceptedPlanDigest: reviewed.planDigest, quiesced: true };
    await assert.rejects(applySubscriptionRecovery(input, { ...f.options, afterPhase: async phase => { if (phase === 'retired') throw new Error('lost retirement response'); } }, f.dependencies), /lost retirement response/);
    await assert.rejects(f.synthetic.auth.observe(f.selection), /SUBSCRIPTION_STORE_RETIRED/);
    await assert.rejects(lstat(f.request.targetCredentialDirectory), { code: 'ENOENT' });
    const result = await applySubscriptionRecovery(input, f.options, f.dependencies);
    assert.equal(result.status, 'disconnected');
    assert.deepEqual(await applySubscriptionRecovery(input, f.options, f.dependencies), result);
    const target = createSubscriptionAuth({ directory: f.request.targetCredentialDirectory });
    const disconnected = await target.observe(f.selection); assert.equal(disconnected.status, 'disconnected');
    assert.equal(disconnected.connection.revision, f.connected.connection.revision + 1);
    assert.notEqual(disconnected.connection.digest, f.connected.connection.digest);
    await createInstallationGuard(f.lifecycle.binding).assertActive();
    const before = await inspectSubscriptionRecoveryContext(input, { password: f.options.password, limits: f.limits() }, f.dependencies);
    const fresh = syntheticSubscriptionAuth(f.request.targetCredentialDirectory, f.selection), ready = await fresh.connect();
    assert.equal(ready.status, 'ready'); assert.ok(ready.connection.revision > disconnected.connection.revision);
    const after = await inspectSubscriptionRecoveryContext(input, { password: f.options.password, limits: f.limits() }, f.dependencies);
    assert.equal(after.contextDigest, before.contextDigest); assert.equal(after.plan.sourceSnapshotDigest, activationDigest(f.state));
    const setupSelection = join(f.base, 'setup-selection.json'), prepared = join(f.base, 'fresh-prepared');
    await writeFile(setupSelection, JSON.stringify({ version: 1, ownerId: f.selection.ownerId, scope: f.declaration.connections[0]!.bindings[0]!.scope, agentIds: ['agent'] }), { mode: 0o600 });
    await prepareSubscriptionWorker({ auth: fresh.auth, directory: f.request.targetCredentialDirectory, connectionId: f.selection.connectionId, selectionFile: setupSelection, model: 'synthetic-model', purposes: ['document'], output: prepared }, async () => [{ id: 'synthetic-model', label: 'Synthetic model' }]);
    const activation = await prepareSubscriptionActivation(after, { runnerPreparedDirectory: prepared, sourceRunner: f.declaration, limits: f.limits() });
    assert.deepEqual(activation.runner.configuration.connections[0]!.connection, ready.connection);
    await assertSubscriptionActivationCurrent(activation, f.limits());
    const binding = { ...f.lifecycle.binding, generationId: randomUUID() };
    const environmentFiles = { api: [join(f.inspectionDirectory, 'api.env')], runner: [join(f.inspectionDirectory, 'runner.env')], workflow: [join(f.inspectionDirectory, 'workflow.env')], realtime: [join(f.inspectionDirectory, 'realtime.env')] };
    const compilation: RecoveryConfigurationInput = { sourceConfiguration: f.configuration, staged: f.request.staged, binding, bindingFile: join(binding.controlDirectory, `replacement-${binding.generationId}.json`), webDistDirectory: f.request.sourceWebDistDirectory,
      replacementDatabaseUrl: 'postgres://coform:synthetic@127.0.0.1:35432/coform_restore_fixture', temporalAddress: '127.0.0.1:37234', dispatcher: replacementDispatcher(await readRecoveryDispatcher(f.configuration, environmentFiles.workflow, f.limits()), binding.generationId),
      endpoints: { api: 'http://127.0.0.1:33101', runner: 'http://127.0.0.1:33103', realtime: 'http://127.0.0.1:33102' }, environmentFiles, subscription: activation };
    const compiled = await compileRecoveryConfiguration(compilation, f.limits());
    for (const service of compiled.services) {
      assert.equal(service.environment['COFORM_SUBSCRIPTION_DATA_DIR'], service.name === 'runner' ? f.request.targetCredentialDirectory : undefined);
      assert.equal(service.environment['COFORM_SUBSCRIPTION_CONFIG'], service.name === 'runner' ? JSON.stringify(activation.runner.configuration) : undefined);
    }
    assert.equal(JSON.stringify(compiled).includes(f.connected.connection.digest), false);
    await assert.rejects(lstat(join(f.request.staged, 'activation-configuration')), { code: 'ENOENT' });
    for (const change of ['agent', 'purpose', 'scope', 'model', 'owner'] as const) {
      const changed = structuredClone(activation.runner.configuration), entry = changed.connections[0]!, binding = entry.bindings[0]!;
      if (change === 'agent') binding.agentIds.push('unreviewed-agent');
      if (change === 'purpose') binding.purposes.push('participation');
      if (change === 'scope') binding.scope.engagementId = 'different-engagement';
      if (change === 'model') binding.models.push('different-model');
      if (change === 'owner') entry.connection.ownerId = 'different-owner';
      assert.throws(() => assertSubscriptionRunnerNarrowing(f.declaration, changed), /broadens|retain its owner/);
    }
    await assert.rejects(target.accessToken({ expectedConnection: f.connected.connection }), /SUBSCRIPTION_AUTHORITY_CHANGED/);
    await assert.rejects(applySubscriptionRecovery(input, f.options, f.dependencies), /SUBSCRIPTION_RECOVERY_DESTINATION_CHANGED/);
    await fresh.auth.disconnect(f.selection);
    await assert.rejects(assertSubscriptionActivationCurrent(activation, f.limits()), /changed after review/);
    await assert.rejects(compileRecoveryConfiguration(compilation, f.limits()), /changed after review/);
    await fresh.connect();
    await assert.rejects(assertSubscriptionActivationCurrent(activation, f.limits()), /changed after review/);
    assert.ok(f.writerChecks() >= 8);
  } finally { await f.cleanup(); }
});

test('wrong acceptance, changed source accounting or changed artifact bytes refuse before retirement', { timeout: 30_000 }, async () => {
  const f = await fixture();
  try {
    const reviewed = await prepareSubscriptionRecovery(f.request, f.options, f.dependencies);
    const input = { directory: f.request.directory, acceptedPlanDigest: reviewed.planDigest, quiesced: true };
    await assert.rejects(applySubscriptionRecovery({ ...input, acceptedPlanDigest: '0'.repeat(64) }, f.options, f.dependencies), /acceptance differs/);
    await assert.rejects(prepareSubscriptionRecovery({ ...f.request, targetCredentialDirectory: join(f.base, 'unreviewed-target') }, f.options, f.dependencies), /retry differs/);
    const conflictingPhase = join(f.request.directory, 'SUBSCRIPTION-RETIRED.json');
    const conflict = { version: 1, operationId: randomUUID(), metadataDigest: reviewed.plan.metadata.digest, source: reviewed.plan.metadata.source, destinationDirectory: f.request.targetCredentialDirectory, retiredAt: new Date().toISOString(), remoteRevocation: 'not-requested' };
    await writeFile(conflictingPhase, JSON.stringify(SubscriptionRetirementReceiptSchema.parse({ ...conflict, digest: activationDigest(conflict) })), { mode: 0o600 });
    await assert.rejects(applySubscriptionRecovery(input, f.options, f.dependencies), /Retained subscription phase/);
    assert.equal((await f.synthetic.auth.observe(f.selection)).status, 'ready');
    await assert.rejects(lstat(join(f.credentials, 'retirement-intent.json')), { code: 'ENOENT' }); await unlink(conflictingPhase);
    f.state.outboxFrontier = '1';
    await assert.rejects(applySubscriptionRecovery(input, f.options, f.dependencies), /authority or accounting changed/); f.state.outboxFrontier = '0';
    f.state.entities.push({ kind: 'membership', id: 'changed-membership', body: { id: 'changed-membership', revokedAt: new Date().toISOString() } });
    await assert.rejects(applySubscriptionRecovery(input, f.options, f.dependencies), /authority or accounting changed/); f.state.entities.pop();
    const stagedFile = join(restoredPath(f.configuration, f.request.staged, f.rootApi), 'artifacts', 'unreviewed-staged-file');
    await writeFile(stagedFile, 'changed restored content');
    await assert.rejects(applySubscriptionRecovery(input, f.options, f.dependencies), /Restored bytes or execution modes differ/);
    await unlink(stagedFile);
    const path = join(f.rootApi, 'artifacts', 'new-after-review'); await writeFile(path, 'changed');
    await assert.rejects(applySubscriptionRecovery(input, f.options, f.dependencies), /Source files changed/);
    assert.equal((await f.synthetic.auth.observe(f.selection)).status, 'ready');
    await assert.rejects(lstat(join(f.credentials, 'retirement-intent.json')), { code: 'ENOENT' });
    await assert.rejects(lstat(f.request.targetCredentialDirectory), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});

test('exact partial retirement intent resumes, while target physical replacement cannot supply recovery context', { timeout: 30_000 }, async () => {
  const f = await fixture();
  try {
    const reviewed = await prepareSubscriptionRecovery(f.request, f.options, f.dependencies), { plan } = reviewed;
    const input = { directory: f.request.directory, acceptedPlanDigest: reviewed.planDigest, quiesced: true };
    await assert.rejects(f.synthetic.auth.retireForRecovery({ metadata: plan.metadata, acceptedMetadataDigest: plan.metadata.digest, operationId: plan.operationId, destinationDirectory: plan.request.targetCredentialDirectory }, { afterIntent: async () => { throw new Error('interrupted intent'); } }), /interrupted intent/);
    const result = await applySubscriptionRecovery(input, f.options, f.dependencies); assert.equal(result.status, 'disconnected');
    const saved = join(f.base, 'saved-target'); await rename(f.request.targetCredentialDirectory, saved); await cp(saved, f.request.targetCredentialDirectory, { recursive: true });
    await assert.rejects(inspectSubscriptionRecoveryContext(input, { password: f.options.password, limits: f.limits() }, f.dependencies), /SUBSCRIPTION_RECOVERY_ORIGIN_CHANGED|physical host or registration set changed/);
    assert.equal(await readFile(join(f.request.directory, 'SUBSCRIPTION-RESTORED.json'), 'utf8'), JSON.stringify(result.restoration) + '\n');
  } finally { await f.cleanup(); }
});

test('compiler consumes pinned synthetic engineering certificate while preserving history, private credentials and physical remapping', { timeout: 30_000 }, async () => {
  const f = await fixture();
  try {
    const domain = await engineeringFixture(new Date().toISOString()), scope = f.declaration.connections[0]!.bindings[0]!.scope;
    const workerPath = join(f.base, 'state', 'configuration', 'engineering.json'), environmentPath = join(f.base, 'state', 'configuration', 'engineering.env');
    const oldWorker = EngineeringWorkerConfigSchema.parse(JSON.parse(await readFile(workerPath, 'utf8')));
    const oldProvider = { provider: 'openai' as const, authentication: 'chatgpt-plan' as const, connection: f.connected.connection, model: 'synthetic-model', maxSteps: 4, maxResponseBytes: 100_000 };
    const runtime = { ...domain.runtime, id: 'old-subscription-runtime', scope, mode: 'provider', adapterId: 'openai-chatgpt-plan-brokered-files', adapterVersion: 'openai-chatgpt-plan-brokered-files@1', provider: oldProvider, capabilities: providerEngineeringCapabilities };
    const worker = EngineeringWorkerConfigSchema.parse({ ...oldWorker, installationId: f.configuration.installationId, fixtures: [], repositories: oldWorker.repositories.map(value => ({ ...value, scope })), providers: [{ runtimeId: runtime.id, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion, repositoryId: oldWorker.repositories[0]!.id, provider: oldProvider }] });
    const metadata = EngineeringConfigurationSchema.parse({ repositories: [{ ...domain.repository, id: worker.repositories[0]!.id, name: 'Synthetic recovered repository', scope, baseCommit: worker.repositories[0]!.baseCommit }], runtimes: [runtime], conformance: [{ record: domain.conformance, evidence: domain.conformanceEvidence }] });
    const engineeringDeclaration = SubscriptionWorkerConfigurationSchema.parse({ ...f.declaration, connections: f.declaration.connections.map(value => ({ ...value, bindings: value.bindings.map(binding => ({ ...binding, purposes: ['engineering'] })) })) });
    await writeFile(workerPath, JSON.stringify(worker)); await chmod(workerPath, 0o600);
    await writeFile(environmentPath, encodeInventoryEnvironment({ COFORM_ENGINEERING_CONFIG: workerPath, COFORM_SUBSCRIPTION_CONFIG: JSON.stringify(engineeringDeclaration), COFORM_SUBSCRIPTION_DATA_DIR: f.credentials }), { mode: 0o600 });
    const apiPath = join(f.inspectionDirectory, 'api.env'), api = parseInventoryEnvironment(await readFile(apiPath, 'utf8'));
    await writeFile(apiPath, encodeInventoryEnvironment({ ...api, COFORM_ENGINEERING_CONFIG: JSON.stringify(metadata), COFORM_ENGINEERING_SERVICE_TOKEN: 'synthetic-old-service' }));
    const configuration = RecoveryConfigurationSchema.parse({ ...f.configuration, absent: f.configuration.absent.filter(value => !['engineering', 'repositories'].includes(value.component)), configuration: { ...f.configuration.configuration, engineering: [workerPath], environment: [...f.configuration.configuration.environment, environmentPath] }, roots: [...f.configuration.roots,
      { id: 'engineering-data', path: worker.dataRoot, components: ['engineering'] }, { id: 'engineering-journal', path: worker.candidateJournalRoot, components: ['engineering'] }, { id: 'engineering-repository', path: worker.repositories[0]!.rootPath, components: ['repositories'] },
      { id: 'engineering-configuration', path: workerPath, components: ['configuration'] }, { id: 'engineering-environment', path: environmentPath, components: ['configuration'] }] });
    const archive = join(f.base, 'engineering-archive'), staged = join(f.base, 'engineering-staged');
    const captured = await captureArchive({ configuration, destination: archive, sourceRevision: f.sourceRevision, quiesced: true, adapter: f.adapter });
    await stageRestore({ archive, manifestSha256: captured.manifestSha256, destination: staged });
    const request = { ...f.request, archive, checksum: captured.manifestSha256, staged };
    const reviewed = await prepareSubscriptionRecovery(request, f.options, f.dependencies), input = { directory: request.directory, acceptedPlanDigest: reviewed.planDigest, quiesced: true };
    await applySubscriptionRecovery(input, f.options, f.dependencies);
    const fresh = syntheticSubscriptionAuth(request.targetCredentialDirectory, f.selection), ready = await fresh.connect();
    const context = await inspectSubscriptionRecoveryContext(input, { password: f.options.password, limits: f.limits() }, f.dependencies);
    const setupSelection = join(f.base, 'engineering-selection.json'); await writeFile(setupSelection, JSON.stringify({ version: 1, ownerId: f.selection.ownerId, scope, agentIds: ['agent'] }), { mode: 0o600 });
    const runnerPrepared = join(f.base, 'runner-prepared'), engineeringPrepared = join(f.base, 'engineering-prepared');
    for (const [output, purposes] of [[runnerPrepared, ['document']], [engineeringPrepared, ['engineering']]] as const) await prepareSubscriptionWorker({ auth: fresh.auth, directory: request.targetCredentialDirectory, connectionId: f.selection.connectionId, selectionFile: setupSelection, model: 'synthetic-model', purposes: [...purposes], output }, async () => [{ id: 'synthetic-model', label: 'Synthetic model' }]);
    const runnerEvidence = await prepareSubscriptionActivation(context, { runnerPreparedDirectory: runnerPrepared, sourceRunner: f.declaration, limits: f.limits() });
    const preparedConfiguration = SubscriptionWorkerConfigurationSchema.parse(JSON.parse(await readFile(join(engineeringPrepared, 'configuration.json'), 'utf8'))), preparedManifest = await readFile(join(engineeringPrepared, 'PREPARED.json'), 'utf8');
    const certificateDirectory = join(f.base, 'engineering-certificate'); await mkdir(certificateDirectory, { mode: 0o700 });
    // This validates compiler/retained-proof composition, not certificate
    // publication or real account capability. Account/protocol rows are marked
    // synthetic by the helper and exist only in this disposable fixture.
    const date = new Date().toISOString(), body = SubscriptionRecoveryEngineeringPlanBodySchema.parse({ version: 1, kind: 'subscription-recovery-engineering', operationId: randomUUID(), createdAt: date, expiresAt: new Date(Date.now() + 60_000).toISOString(),
      request: { version: 1, recovery: runnerEvidence.recovery, scope, ownerId: f.selection.ownerId, agentId: 'agent', repositoryId: worker.repositories[0]!.id, previousRuntimeId: runtime.id, runtimeId: 'fresh-subscription-runtime', environmentFiles: { api: [apiPath], engineering: [environmentPath] }, preparedSubscriptionDirectory: engineeringPrepared, conformanceAllowance: { attempts: 1, deadlineSeconds: 60, acknowledgement: 'consume-selected-chatgpt-plan-allowance' } },
      authority: { contextDigest: context.contextDigest, sourceSnapshotDigest: context.plan.sourceSnapshotDigest, owner: { ...domain.memberships[0], actorId: f.selection.ownerId, scope }, agent: { ...domain.memberships[1], actorId: 'agent', scope } },
      prepared: { configurationDigest: engineeringDigest(preparedConfiguration), manifestDigest: engineeringDigest(preparedManifest), credentialDirectory: request.targetCredentialDirectory }, provider: { ...oldProvider, connection: ready.connection }, sourceConfiguration: metadata, sourceWorker: worker, sourceEnvironmentDigest: '1'.repeat(64), repository: { sourceIdentityDigest: '2'.repeat(64), restoredIdentityDigest: '3'.repeat(64), configurationDigest: '4'.repeat(64), pristineInventoryDigest: context.plan.pristine.inventoryDigest }, sourceFingerprint: '5'.repeat(64), authorityObservation: 'actual-recovery' });
    const certificatePlan = SubscriptionRecoveryEngineeringPlanSchema.parse({ ...body, digest: engineeringDigest(body) });
    const retained = await writeRetainedSubscriptionEngineeringRecords(certificateDirectory, certificatePlan, date);
    const { digest: _prior, ...prior } = runnerEvidence, payload = { ...prior, engineering: { directory: certificateDirectory, certificate: retained.assembled.certificate, prepared: { directory: engineeringPrepared, manifestDigest: activationDigest(preparedManifest), configuration: preparedConfiguration } } };
    const evidence = SubscriptionActivationEvidenceSchema.parse({ ...payload, digest: activationDigest(payload) });
    assertSubscriptionEngineeringNarrowing(engineeringDeclaration, preparedConfiguration, evidence.engineering!.certificate); await assertSubscriptionActivationCurrent(evidence, f.limits());
    const environmentFiles = { api: [apiPath], runner: [join(f.inspectionDirectory, 'runner.env')], workflow: [join(f.inspectionDirectory, 'workflow.env')], realtime: [join(f.inspectionDirectory, 'realtime.env')], engineering: [environmentPath] }, binding = { ...f.lifecycle.binding, generationId: randomUUID() };
    const compilation: RecoveryConfigurationInput = { sourceConfiguration: configuration, staged, binding, bindingFile: join(binding.controlDirectory, 'fresh-engineering.binding.json'), webDistDirectory: request.sourceWebDistDirectory, replacementDatabaseUrl: 'postgres://coform:synthetic@127.0.0.1:35432/coform_restore_fixture', temporalAddress: '127.0.0.1:37234', dispatcher: replacementDispatcher(await readRecoveryDispatcher(configuration, environmentFiles.workflow, f.limits()), binding.generationId), endpoints: { api: 'http://127.0.0.1:33101', runner: 'http://127.0.0.1:33103', realtime: 'http://127.0.0.1:33102' }, environmentFiles, subscription: evidence };
    const compiled = await compileRecoveryConfiguration(compilation, f.limits()), services = Object.fromEntries(compiled.services.map(service => [service.name, service.environment]));
    const current = EngineeringConfigurationSchema.parse(JSON.parse(services['api']!['COFORM_ENGINEERING_CONFIG']!));
    assert.equal(current.runtimes[0]!.enabled, false); assert.equal(current.runtimes.at(-1)!.id, 'fresh-subscription-runtime'); assert.deepEqual(current.conformance.slice(0, metadata.conformance.length), metadata.conformance);
    assert.equal(services['api']!['COFORM_SUBSCRIPTION_DATA_DIR'], undefined); assert.equal(services['engineering']!['COFORM_ENGINEERING_OPENAI_API_KEY'], undefined);
    assert.equal(services['engineering']!['COFORM_SUBSCRIPTION_DATA_DIR'], request.targetCredentialDirectory); assert.deepEqual(JSON.parse(services['engineering']!['COFORM_SUBSCRIPTION_CONFIG']!), preparedConfiguration);
    const currentWorker = EngineeringWorkerConfigSchema.parse(JSON.parse(compiled.files.find(file => file.relativePath === 'engineering.configuration.json')!.content));
    assert.equal(currentWorker.providers![0]!.runtimeId, 'fresh-subscription-runtime'); assert.equal(currentWorker.repositories[0]!.rootPath, restoredPath(configuration, staged, worker.repositories[0]!.rootPath)); assert.deepEqual(JSON.parse(await readFile(workerPath, 'utf8')), worker);
    await assert.rejects(compileRecoveryConfiguration({ ...compilation, subscription: runnerEvidence }, f.limits()), /fresh conformance certificate/);
    const broad = structuredClone(preparedConfiguration); broad.connections[0]!.bindings[0]!.agentIds.push('unreviewed-agent'); assert.throws(() => assertSubscriptionEngineeringNarrowing(engineeringDeclaration, broad, evidence.engineering!.certificate), /broadens/);
    await writeFile(join(certificateDirectory, 'REQUEST-1.json'), '{}'); await assert.rejects(compileRecoveryConfiguration(compilation, f.limits()), /provenance/);
  } finally { await f.cleanup(); }
});
