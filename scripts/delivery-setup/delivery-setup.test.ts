import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, cp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify, parseEnv } from 'node:util';
import { createDatabase, listEntities, putEntity, type Database } from '../../packages/persistence/src/index.js';
import { EngineeringConfigurationSchema } from '../../packages/contracts/src/index.js';
import { retireGeneration } from '../../packages/installation/src/index.js';
import { engineeringFixture } from '../../packages/domain/src/engineering-fixture.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { DeliveryConfigurationSchema, browserRequirementVersions, issueTrackerProfile } from '../../packages/delivery/src/index.js';
import { inventoryFixture } from '../recovery/inventory-fixture.js';
import { writeComposeInventory } from '../recovery/inventory.js';
import { currentDeliveryAuthority, deliverySetupSourceFingerprint, prepareDeliverySetup, readDeliveryPlan, recheckDeliveryPlan, separatePaths } from './plan.js';
import { assembleDeliveryConfiguration, publishDeliverySetup } from './publication.js';
import { DeliverySetupRequestSchema, digest, type DeliverySetupRequest } from './schema.js';
import { freshDeliveryTeam } from './fixture.js';

const run = promisify(execFile);
test('CLI and path boundary refuse incomplete or overlapping installation input', async () => {
  assert.throws(() => separatePaths(['/tmp/new'], ['/tmp/new/old']));
  assert.throws(() => separatePaths(['/tmp/new', '/tmp/new/staging'], []));
  const failure = await run('node', ['--import', 'tsx', 'scripts/delivery-setup/cli.ts', 'publish'], { env: { PATH: process.env['PATH'] } }).then(() => undefined, error => error as { code: number; stdout: string; stderr: string });
  assert.equal(failure?.code, 1); assert.equal(failure?.stdout, ''); assert.match(failure?.stderr ?? '', /^DELIVERY_SETUP_REFUSED:/);
});

test('fresh signed-OIDC PostgreSQL team reviews and publishes first delivery config without decisions or effects', { timeout: 120_000, skip: !process.env['COFORM_DELIVERY_SETUP_TEST_DATABASE_URL'] }, async t => {
  const inventory = await inventoryFixture(), schema = `delivery_setup_${randomUUID().replaceAll('-', '')}`; let database: Database | undefined;
  try {
    database = await createDatabase({ url: process.env['COFORM_DELIVERY_SETUP_TEST_DATABASE_URL']!, schema });
    const team = await freshDeliveryTeam(database), protocol = await engineeringFixture(new Date().toISOString());
    const repositoryPath = join(inventory.state, 'repository'); await rm(repositoryPath, { recursive: true }); await cp('examples/issue-tracker', repositoryPath, { recursive: true }); await chmod(repositoryPath, 0o700);
    const git = async (...args: string[]) => (await run('git', ['-C', repositoryPath, ...args], { timeout: 5000, env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Disposable operator', GIT_AUTHOR_EMAIL: 'operator@example.invalid', GIT_COMMITTER_NAME: 'Disposable operator', GIT_COMMITTER_EMAIL: 'operator@example.invalid' } })).stdout.trim();
    await git('init', '-q', '-b', 'main'); await git('add', '.'); await git('commit', '-qm', 'Isolated representative application'); const baseCommit = await git('rev-parse', 'HEAD');
    const repositoryId = `repository-${randomUUID()}`, runtime = { ...protocol.runtime, id: `runtime-${randomUUID()}`, scope: team.scope };
    // Fixture registration only. This test creates no provider conformance claim.
    const engineering = EngineeringConfigurationSchema.parse({ repositories: [{ id: repositoryId, name: 'Fresh issue tracker', scope: team.scope, revision: 1, baseCommit, pathPolicy: { version: 'issue-files@1', allowedPaths: ['src/client.js'], protectedPaths: ['build.mjs'] } }], runtimes: [runtime], conformance: [] });
    const worker = EngineeringWorkerConfigSchema.parse({ version: 1, installationId: inventory.lifecycle.binding.installationId, dataRoot: join(inventory.state, 'engineering'), candidateJournalRoot: join(inventory.state, 'candidate-journal'), committer: { committerName: 'Fresh operator', committerEmail: 'operator@example.invalid' }, repositories: [{ id: repositoryId, scope: team.scope, revision: 1, rootPath: repositoryPath, ref: 'refs/heads/main', baseCommit, effectLockPath: join(inventory.state, 'engineering', 'effect.lock') }], fixtures: [{ runtimeId: runtime.id, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion, repositoryId, replacements: [{ path: 'src/client.js', content: 'synthetic fixture only' }] }] });
    await writeFile(inventory.configuration.configuration.engineering[0]!, JSON.stringify(worker));
    await chmod(worker.repositories[0]!.effectLockPath, 0o600);
    for (const path of [worker.dataRoot, worker.candidateJournalRoot]) await chmod(path, 0o700);
    await inventory.host('engineering'); // Observed synthetic idle process; no worker dispatch.
    inventory.environments['api']!['COFORM_ENGINEERING_CONFIG'] = JSON.stringify(engineering); inventory.environments['api']!['WEB_ORIGIN'] = team.origin;
    inventory.selection.sourceCheckoutDirectory = process.cwd(); inventory.selection.sourceRevision = (await run('git', ['rev-parse', 'HEAD'])).stdout.trim();
    await writeComposeInventory(inventory.selection, 'generate', inventory.dependencies);
    await team.configure(engineering);
    const dataRoot = join(inventory.base, 'fresh-delivery'), stagingRoot = join(inventory.base, 'fresh-staging');
    for (const path of [dataRoot, stagingRoot]) await mkdir(path, { mode: 0o700 });
    const request: DeliverySetupRequest = { version: 1, apiOrigin: team.origin, previewOrigin: 'https://preview.delivery-setup.example', scope: team.scope, ownerId: team.owner.id, agentId: team.agent.agent.id, recoveryInventoryFile: join(inventory.selection.directory, 'recovery.json'), repositoryId, runtimeId: runtime.id, environment: { id: `environment-${randomUUID()}`, name: 'Private issue tracker staging', rootPath: stagingRoot }, worker: { id: `delivery-${randomUUID()}`, dataRoot, previewPort: 3004 }, profile: 'protected-issue-tracker@1' };
    const directory = join(inventory.base, 'review'), cookie = team.cookie, transport = team.transport, inventoryDependencies = inventory.dependencies;
    const plan = await prepareDeliverySetup({ request, directory, cookie, transport, inventoryDependencies });
    assert.equal(plan.installation.observation, 'injected-containers'); assert.equal(plan.installation.engineeringJournalRoot, worker.candidateJournalRoot);
    const review = assembleDeliveryConfiguration(plan); assert.deepEqual(JSON.parse(await readFile(join(directory, 'review-api.json'), 'utf8')), review.configuration);
    const verifierId = `service-delivery-verifier-${plan.operationId}`;
    assert.deepEqual(review.worker.environments[0]!.requirementVersions, browserRequirementVersions(issueTrackerProfile(verifierId)));
    assert.equal(review.configuration.environments[0]!.verifierActorId, verifierId);
    await t.test('current full scope, permission and registration changes fail closed', async () => {
      for (const altered of [{ ...request, scope: { ...team.scope, clientId: 'wrong-client' } }, { ...request, ownerId: 'other-owner' }, { ...request, agentId: 'other-agent' }]) await assert.rejects(currentDeliveryAuthority(altered, plan.installation, cookie, transport));
      assert.equal(DeliverySetupRequestSchema.safeParse({ ...request, verifierActorId: team.owner.id }).success, false);
      for (const previewOrigin of [team.origin, 'https://delivery-setup.example:4443', 'http://127.0.0.2:3004', 'http://preview.example', 'https://preview.example/path', 'https://user:secret@preview.example']) assert.equal(DeliverySetupRequestSchema.safeParse({ ...request, previewOrigin }).success, false, previewOrigin);
      assert.equal(DeliverySetupRequestSchema.safeParse({ ...request, apiOrigin: 'http://127.0.0.1:3001', previewOrigin: 'http://127.0.0.2:3004' }).success, true);
      await putEntity(database!, 'membership', { ...team.agent.membership, revision: team.agent.membership.revision + 1 });
      await assert.rejects(recheckDeliveryPlan(plan, cookie, transport, inventoryDependencies), /authority changed/); await putEntity(database!, 'membership', team.agent.membership);
      await team.configure({ ...engineering, runtimes: [{ ...runtime, revision: runtime.revision + 1 }] });
      await assert.rejects(recheckDeliveryPlan(plan, cookie, transport, inventoryDependencies), /registration differs/); await team.configure(engineering);
    });
    await t.test('new storage remains empty, private, physically identical and disjoint', async () => {
      await writeFile(join(stagingRoot, 'unreviewed-release'), 'retained'); await assert.rejects(recheckDeliveryPlan(plan, cookie, transport, inventoryDependencies), /empty private/); await rm(join(stagingRoot, 'unreviewed-release'));
      await rename(stagingRoot, `${stagingRoot}-old`); await mkdir(stagingRoot, { mode: 0o700 }); await assert.rejects(recheckDeliveryPlan(plan, cookie, transport, inventoryDependencies), /authority changed/); await rm(stagingRoot, { recursive: true }); await rename(`${stagingRoot}-old`, stagingRoot);
      await chmod(dataRoot, 0o755); await assert.rejects(recheckDeliveryPlan(plan, cookie, transport, inventoryDependencies), /private supervisor/); await chmod(dataRoot, 0o700);
      const alias = join(inventory.base, 'alias'); await symlink(stagingRoot, alias); await assert.rejects(prepareDeliverySetup({ request: { ...request, environment: { ...request.environment, rootPath: alias } }, directory: join(inventory.base, 'alias-plan'), cookie, transport, inventoryDependencies })); await rm(alias);
      await writeFile(join(repositoryPath, 'src/client.js'), '// changed exact commit\n'); await git('add', '.'); await git('commit', '-qm', 'Changed authority'); await assert.rejects(recheckDeliveryPlan(plan, cookie, transport, inventoryDependencies)); await git('reset', '--hard', baseCommit);
    });
    await t.test('effective container and worker configuration drift requires a new reviewed inventory', async () => {
      inventory.environments['api']!['COFORM_DELIVERY_SERVICE_TOKEN'] = 'existing-delivery-secret'; await assert.rejects(recheckDeliveryPlan(plan, cookie, transport, inventoryDependencies), /Current container authority/); delete inventory.environments['api']!['COFORM_DELIVERY_SERVICE_TOKEN'];
      const file = inventory.configuration.configuration.engineering[0]!, original = await readFile(file);
      await writeFile(file, JSON.stringify({ ...worker, candidateJournalRoot: dataRoot })); await assert.rejects(recheckDeliveryPlan(plan, cookie, transport, inventoryDependencies), /source authority changed/); await writeFile(file, original);
      const id = inventory.containers['fixture-api']!.Id; inventory.containers['fixture-api']!.Id = 'f'.repeat(64); await assert.rejects(recheckDeliveryPlan(plan, cookie, transport, inventoryDependencies), /Current container authority/); inventory.containers['fixture-api']!.Id = id;
    });
    await t.test('exact review digest and retained source fingerprint precede publication', async () => {
      await assert.rejects(publishDeliverySetup({ directory, outputDirectory: join(inventory.base, 'wrong-digest'), acceptedPlanDigest: 'a'.repeat(64), cookie, transport, inventoryDependencies }), /Exact reviewed/);
      const file = join(directory, 'plan.json'), original = await readFile(file), { digest: _old, ...body } = plan, changed = { ...body, sourceFingerprint: 'a'.repeat(64) };
      await writeFile(file, JSON.stringify({ ...changed, digest: digest(changed) })); await assert.rejects(readDeliveryPlan(directory), /source changed/); await writeFile(file, original);
    });
    const outputDirectory = join(inventory.base, 'publication');
    const publication = await publishDeliverySetup({ directory, outputDirectory, acceptedPlanDigest: plan.digest, cookie, transport, inventoryDependencies });
    assert.equal(publication.installed, false); assert.equal(publication.providerCalls, 0); assert.equal(publication.businessAcceptance, 'none');
    const config = DeliveryConfigurationSchema.parse(JSON.parse(await readFile(join(outputDirectory, 'api.json'), 'utf8'))), emittedWorker = DeliveryWorkerConfigSchema.parse(JSON.parse(await readFile(join(outputDirectory, 'worker.json'), 'utf8')));
    const apiEnv = parseEnv(await readFile(join(outputDirectory, 'api.env'), 'utf8')), workerEnv = parseEnv(await readFile(join(outputDirectory, 'worker.env'), 'utf8'));
    assert.deepEqual(Object.keys(apiEnv).sort(), ['COFORM_DELIVERY_BINDINGS', 'COFORM_DELIVERY_SERVICE_TOKEN']);
    assert.equal(workerEnv['COFORM_DELIVERY_SERVICE_TOKEN'], apiEnv['COFORM_DELIVERY_SERVICE_TOKEN']); assert.equal(workerEnv['COFORM_INSTALLATION_BINDING'], plan.installation.bindingFile); assert.equal(workerEnv['COFORM_INSTALLATION_CONTROL_DIRECTORY'], plan.installation.binding.controlDirectory);
    assert.equal(emittedWorker.engineeringJournalRoot, worker.candidateJournalRoot); assert.equal(emittedWorker.repositories[0]!.effectLockPath, worker.repositories[0]!.effectLockPath);
    assert.equal(config.previewOrigin, request.previewOrigin); assert.deepEqual(emittedWorker.preview, { host: '127.0.0.2', port: 3004 });
    const overlay = JSON.parse(await readFile(join(outputDirectory, 'delivery.compose.json'), 'utf8')) as { services: Record<string, unknown> }; assert.deepEqual(Object.keys(overlay.services), ['api']);
    for (const name of await readdir(outputDirectory)) { const bytes = await readFile(join(outputDirectory, name), 'utf8'); assert.equal(bytes.includes(cookie), false); assert.equal(bytes.includes('fixture-engineering-token'), false); assert.equal(bytes.includes('PRIVATE_PASSWORD'), false); assert.equal(bytes.includes('OPENAI_API_KEY'), false); }
    // Real API initialization/read authentication consumes the published shapes.
    await team.configure(engineering, config, apiEnv['COFORM_DELIVERY_SERVICE_TOKEN']);
    const listed = await team.request(`/api/engagements/${team.scope.engagementId}/delivery`, { headers: { Cookie: cookie } }); assert.equal(listed.status, 200);
    const view = await listed.json() as { repositories: unknown[]; environments: unknown[]; jobs: unknown[] }; assert.deepEqual(view.repositories, config.repositories); assert.deepEqual(view.environments, config.environments); assert.deepEqual(view.jobs, []);
    const queue = await team.request('/api/internal/delivery/jobs', { headers: { Authorization: `Bearer ${workerEnv['COFORM_DELIVERY_SERVICE_TOKEN']}` } }); assert.equal(queue.status, 200); assert.deepEqual(await queue.json(), { jobs: [] });
    await assert.rejects(recheckDeliveryPlan(plan, cookie, transport, inventoryDependencies), /unconfigured delivery/);
    for (const kind of ['work', 'run', 'budget-reservation', 'delivery-job', 'delivery-receipt', 'artifact', 'requirement-decision']) assert.equal((await listEntities(database, kind)).length, 0, kind);
    assert.equal(await git('rev-parse', 'HEAD'), baseCommit); assert.deepEqual(await readdir(stagingRoot), []); assert.deepEqual(await readdir(dataRoot), []);
    assert.equal(await deliverySetupSourceFingerprint(), plan.sourceFingerprint);
    await t.test('a current global delivery credential refuses fresh registration even outside the selected engagement', async () => {
      await team.configure(engineering);
      inventory.environments['api']!['COFORM_DELIVERY_SERVICE_TOKEN'] = 'already-installed-elsewhere';
      await writeComposeInventory(inventory.selection, 'refresh', inventory.dependencies);
      await assert.rejects(prepareDeliverySetup({ request, directory: join(inventory.base, 'existing-registration'), cookie, transport, inventoryDependencies }), /replace existing delivery/);
      delete inventory.environments['api']!['COFORM_DELIVERY_SERVICE_TOKEN'];
      await writeComposeInventory(inventory.selection, 'refresh', inventory.dependencies);
    });
    await t.test('retired lifecycle authority cannot configure a new delivery worker', async () => {
      await retireGeneration(inventory.lifecycle.binding, { version: 1, operationId: randomUUID(), evidenceDigest: 'a'.repeat(64) });
      await assert.rejects(prepareDeliverySetup({ request, directory: join(inventory.base, 'retired-registration'), cookie, transport, inventoryDependencies }));
    });
    t.diagnostic(JSON.stringify({ evidence: 'fresh-team-delivery-registration', sourceFingerprint: plan.sourceFingerprint, apiConfigurationDigest: publication.configurationDigest, workerDigest: publication.workerDigest, technicalChecks: publication.technicalRequirements.length, providerCalls: 0, installedChanges: 0, decisionsCreated: 0 }));
  } finally {
    if (database) { try { await database.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await database.close(); } }
    await inventory.cleanup();
  }
});
