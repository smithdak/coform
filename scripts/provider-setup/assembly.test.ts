import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';
import { assembleProviderPublication } from './assembly.js';
import { digest, hash, ProviderSetupRequestSchema } from './plan.js';
import { AccountProbeReportSchema, finalProbeText } from './probe.js';
import { EngineeringConfigurationSchema, engineeringSpecPayload } from '../../packages/contracts/src/index.js';
import { assertEngineeringEligibility, engineeringDigest } from '../../packages/domain/src/engineering.js';
import { engineeringFixture } from '../../packages/domain/src/engineering-fixture.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { createApp } from '../../apps/api/src/app.js';
import { createDatabase, listEntities } from '../../packages/persistence/src/index.js';

test('pure synthetic publication assembly is compatible with real schemas, engineering admission validation and API startup', async () => {
  // Deliberately synthetic construction, never passed through the live publisher
  // and never written as account certification or installed configuration.
  const fixture = await engineeringFixture(new Date().toISOString()), operationId = randomUUID(), ownerId = fixture.spec.work.accountableOwner.id, agentId = fixture.spec.work.assignee.id;
  const request = ProviderSetupRequestSchema.parse({ version: 1, apiOrigin: 'https://assembly.example', recoveryInventoryFile: '/private/recovery.json', scope: fixture.spec.scope, ownerId, agentId,
    repository: { id: fixture.repository.id, baseCommit: fixture.repository.baseCommit, pathPolicy: fixture.repository.pathPolicy, name: 'Synthetic assembly repository', rootPath: '/private/repository', ref: 'refs/heads/main', effectLockPath: '/private/locks/repository.lock' },
    runtimeId: fixture.runtime.id, provider: { provider: 'openai', model: 'synthetic-never-live', maxSteps: 4, maxOutputTokens: 512, reservationMinor: 50 },
    worker: { installationId: randomUUID(), dataRoot: '/private/worker', candidateJournalRoot: '/private/candidate-journal', committer: { committerName: 'Synthetic supervisor', committerEmail: 'synthetic@example.invalid' } },
    conformanceAllowance: { currency: 'USD', reservedMinor: 100, accountLimitAcknowledgement: 'separately-authorized-provider-account-limit-required', deadlineSeconds: 60 },
  });
  const plan = { operationId, request, digest: 'a'.repeat(64), installation: { configurationDigest: 'b'.repeat(64), inspectionDigest: 'c'.repeat(64), binding: { version: 1 as const, installationId: request.worker.installationId, generationId: randomUUID(), controlDirectory: '/private/control', controlIdentity: '1:2', pollMs: 250, shutdownTimeoutMs: 5000 }, bindingFile: '/private/control/binding.json', apiContainerId: 'd'.repeat(64), hostApiUrl: 'http://127.0.0.1:33001', observation: 'injected-containers' as const } };
  const body = { version: 1, kind: 'injected-protocol-only', planDigest: plan.digest, protocolDigest: 'e'.repeat(64), sourceFingerprint: 'f'.repeat(64), localProbeId: `provider-probe-${operationId}`, observedAt: fixture.now, status: 'passed', requests: 3, providerResponseIds: [], responseIdsDigest: digest([]), steps: 3, inputTokens: 36, outputTokens: 24, costMinor: null, reservedMinor: 100, currency: 'USD', sourceDigest: hash(finalProbeText), observations: ['exact-synthetic-read-edit', 'only-read-and-apply-tools', 'tokens-reported-price-unknown'] };
  const account = AccountProbeReportSchema.parse({ ...body, digest: digest(body) });
  const token = '1'.repeat(64), outputDirectory = '/private/new-registration';
  const assembled = assembleProviderPublication({ plan, account, protocol: { digest: account.protocolDigest }, settlement: { syntheticAssemblyOnly: true }, outputDirectory, token });
  assert.equal(assembled.publication.installed, false); assert.equal(assembled.publication.businessAcceptance, 'none');
  assert.equal(JSON.parse(assembled.files['account-report.json']!).kind, 'injected-protocol-only');
  const configuration = EngineeringConfigurationSchema.parse(JSON.parse(assembled.files['api.json']!)), worker = EngineeringWorkerConfigSchema.parse(JSON.parse(assembled.files['worker.json']!));
  const apiEnvironment = parseEnv(assembled.files['api.env']!), workerEnvironment = parseEnv(assembled.files['worker.env']!);
  assert.deepEqual(JSON.parse(apiEnvironment['COFORM_ENGINEERING_CONFIG']!), configuration);
  assert.equal(workerEnvironment['COFORM_ENGINEERING_CONFIG'], outputDirectory + '/worker.json');
  assert.equal(workerEnvironment['COFORM_API_URL'], plan.installation.hostApiUrl);
  assert.equal(workerEnvironment['COFORM_INSTALLATION_PROFILE'], 'private-team'); assert.equal(workerEnvironment['COFORM_INSTALLATION_BINDING'], plan.installation.bindingFile);
  assert.equal(workerEnvironment['COFORM_ENGINEERING_SERVICE_TOKEN'], token); assert.equal(apiEnvironment['COFORM_ENGINEERING_SERVICE_TOKEN'], token);
  for (const environment of [apiEnvironment, workerEnvironment]) { assert.equal(environment['COFORM_ENGINEERING_OPENAI_API_KEY'], undefined); assert.equal(environment['COFORM_SERVICE_TOKEN'], undefined); assert.equal(environment['DATABASE_URL'], undefined); }
  assert.deepEqual(JSON.parse(assembled.files['provider.compose.json']!), { services: { api: { env_file: [outputDirectory + '/api.env'] } } });
  const runtime = configuration.runtimes[0]!, conformance = configuration.conformance[0]!;
  assert.deepEqual(worker.providers?.[0]?.provider, runtime.provider); assert.equal(worker.providers?.[0]?.adapterVersion, runtime.adapterVersion); assert.equal(worker.providers?.[0]?.repositoryId, configuration.repositories[0]?.id);
  fixture.runtime = runtime; fixture.conformance = conformance.record; fixture.conformanceEvidence = conformance.evidence;
  fixture.spec = { ...fixture.spec, requiredCapabilities: runtime.capabilities }; fixture.spec.digest = await engineeringDigest(engineeringSpecPayload(fixture.spec));
  fixture.reservation = { ...fixture.reservation, costMinor: request.provider.reservationMinor, moneyStatus: 'reserved' }; fixture.budget = { ...fixture.budget, reservedMinor: request.provider.reservationMinor };
  await assertEngineeringEligibility(fixture);
  await assert.rejects(assertEngineeringEligibility({ ...fixture, conformance: { ...fixture.conformance, provider: { ...request.provider, model: 'changed-model' } } }));
  await assert.rejects(assertEngineeringEligibility({ ...fixture, acceptedRequirements: [] }));
  const database = await createDatabase();
  try {
    const app = await createApp({ database, seedSample: false, sessionTokens: {}, engineering: configuration, engineeringServiceToken: token, webOrigin: request.apiOrigin });
    const response = await app.request('/api/internal/engineering/jobs', { headers: { Authorization: `Bearer ${workerEnvironment['COFORM_ENGINEERING_SERVICE_TOKEN']}` } });
    assert.equal(response.status, 200); assert.deepEqual(await response.json(), { jobs: [] });
    assert.equal((await listEntities(database, 'work')).length, 0); assert.equal((await listEntities(database, 'run')).length, 0); assert.equal((await listEntities(database, 'budget-reservation')).length, 0);
  } finally { await database.close(); }
});
