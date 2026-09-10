import { createHash } from 'node:crypto';
import { lstat, mkdir, open, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { ArtifactVersionSchema, EngineeringConfigurationSchema, RuntimeConformanceSchema, RuntimeRegistrationSchema } from '../packages/contracts/src/index.js';
import { DeliveryConfigurationSchema, protectedStaticProfileDigest, requiredStaticChecks, syncDirectory } from '../packages/delivery/src/index.js';
import { EngineeringWorkerConfigSchema } from '../apps/engineering-worker/src/config.js';
import { DeliveryWorkerConfigSchema } from '../apps/delivery-worker/src/config.js';
import { EngineeringBoundaryProofSchema, engineeringSourceFingerprint } from './engineering-proof.js';
import { createEngineeringFixture } from './engineering-fixture.js';

const installationRoot = resolve('data/business-acceptance');
try {
  const existing = await lstat(installationRoot);
  if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error('The business acceptance installation path must be an ordinary directory');
  try { await readFile(join(installationRoot, 'fixture.json')); }
  catch { throw new Error('An incomplete business acceptance installation exists; it is preserved for operator inspection and will not be reset'); }
  console.log('Existing business acceptance fixture preserved; repositories, credentials, operation journals, and staging pointers were not changed.');
  process.exit(0);
} catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }

const proof = EngineeringBoundaryProofSchema.parse(JSON.parse(await readFile('artifacts/engineering-boundary-verification.json', 'utf8')));
const age = Date.now() - Date.parse(proof.checkedAt);
if (age < 0 || age > 86_400_000 || proof.sourceFingerprint !== await engineeringSourceFingerprint()) {
  throw new Error('Run verify:engineering-boundary against the current stable source before registering this fixture runtime');
}

// Read previous installation records, never rewrite or rotate them.
const originalDeliveryEnvironment = parseEnv(await readFile('data/delivery/api.env', 'utf8'));
const originalDeliveryMetadata = DeliveryConfigurationSchema.parse(JSON.parse(originalDeliveryEnvironment['COFORM_DELIVERY_BINDINGS'] ?? 'null'));
const originalDeliveryWorker = DeliveryWorkerConfigSchema.parse(JSON.parse(await readFile('data/delivery/worker.json', 'utf8')));
const priorEnvironment = parseEnv(await readFile('data/engineering/api.env', 'utf8'));
const priorEngineering = EngineeringConfigurationSchema.parse(JSON.parse(priorEnvironment['COFORM_ENGINEERING_CONFIG'] ?? 'null'));
const priorDelivery = DeliveryConfigurationSchema.parse(JSON.parse(priorEnvironment['COFORM_DELIVERY_BINDINGS'] ?? 'null'));
const priorEngineeringWorker = EngineeringWorkerConfigSchema.parse(JSON.parse(await readFile('data/engineering/worker.json', 'utf8')));
const priorDeliveryWorker = DeliveryWorkerConfigSchema.parse(JSON.parse(await readFile('data/engineering/delivery-worker.json', 'utf8')));
const engineeringToken = priorEnvironment['COFORM_ENGINEERING_SERVICE_TOKEN'];
const deliveryToken = priorEnvironment['COFORM_DELIVERY_SERVICE_TOKEN'];
if (!engineeringToken || !deliveryToken || deliveryToken !== originalDeliveryEnvironment['COFORM_DELIVERY_SERVICE_TOKEN'] || engineeringToken === deliveryToken) {
  throw new Error('Existing engineering and delivery credentials must be present, separate, and consistent; this setup never rotates them');
}
if (priorDeliveryWorker.engineeringJournalRoot !== priorEngineeringWorker.candidateJournalRoot) {
  throw new Error('Existing engineering and delivery supervisors must share their historical candidate journal root');
}
if (originalDeliveryWorker.dataRoot !== priorDeliveryWorker.dataRoot || originalDeliveryWorker.buildImage !== priorDeliveryWorker.buildImage ||
  JSON.stringify(originalDeliveryWorker.preview) !== JSON.stringify(priorDeliveryWorker.preview) || originalDeliveryMetadata.previewOrigin !== priorDelivery.previewOrigin) {
  throw new Error('Existing delivery state, pinned build image, and preview endpoint disagree; reconcile operator configuration without replacing historical state');
}

function merge<T extends { id: string }>(prior: readonly T[], extra: readonly T[], label: string): T[] {
  const values = new Map(prior.map((entry) => [entry.id, entry]));
  for (const entry of extra) {
    const original = values.get(entry.id);
    if (original && JSON.stringify(original) !== JSON.stringify(entry)) throw new Error(`Conflicting ${label} identity ${entry.id}; historical configuration will not be overwritten`);
    values.set(entry.id, entry);
  }
  return [...values.values()];
}
const previousDelivery = DeliveryConfigurationSchema.parse({ ...priorDelivery,
  repositories: merge(priorDelivery.repositories, originalDeliveryMetadata.repositories, 'delivery repository'),
  environments: merge(priorDelivery.environments, originalDeliveryMetadata.environments, 'delivery environment'),
});
const previousDeliveryWorker = DeliveryWorkerConfigSchema.parse({ ...priorDeliveryWorker,
  repositories: merge(priorDeliveryWorker.repositories, originalDeliveryWorker.repositories, 'physical delivery repository'),
  environments: merge(priorDeliveryWorker.environments, originalDeliveryWorker.environments, 'physical delivery environment'),
});

await mkdir(installationRoot, { mode: 0o700 });
await syncDirectory(resolve('data'));
const scope = { organizationId: 'org-coform', workspaceId: 'workspace-studio', clientId: 'client-northstar', clientSpaceId: 'space-northstar', engagementId: 'eng-northstar' };
const fixtures = [
  { ...await createEngineeringFixture(join(installationRoot, 'repository'), scope), repositoryId: 'repository-business-acceptance', environmentId: 'environment-business-acceptance-staging', name: 'Business acceptance fixture', stagingDirectory: 'staging' },
  { ...await createEngineeringFixture(join(installationRoot, 'browser-repository'), scope), repositoryId: 'repository-business-acceptance-browser', environmentId: 'environment-business-acceptance-browser-staging', name: 'Business acceptance browser fixture', stagingDirectory: 'browser-staging' },
];
const runtimeId = 'runtime-business-acceptance-fixture';
const conformanceId = `conformance-business-${proof.sourceFingerprint.slice(0, 32)}`;
const capabilities = { structuredOutput: true, interrupt: true, resume: 'artifact-checkpoint', toolAuthorization: 'pre-execution', usage: 'unavailable', isolationProfiles: ['brokered-files@1'] };
const runtime = RuntimeRegistrationSchema.parse({ id: runtimeId, scope, revision: 1, adapterId: proof.adapterId, adapterVersion: proof.adapterVersion,
  mode: 'fixture', enabled: true, capabilities, conformanceId, profileVersion: proof.profileVersion });
const evidenceBody = JSON.stringify({ runtimeId, adapterVersion: runtime.adapterVersion, mode: 'fixture', evidenceKind: 'fixture-protocol',
  profileVersion: proof.profileVersion, executionSource: 'deterministic-fixture', checks: proof.checks });
const evidence = ArtifactVersionSchema.parse({ id: `${conformanceId}-evidence`, scope, revision: 1, sourceRevision: 1,
  digest: createHash('sha256').update(evidenceBody).digest('hex'), body: evidenceBody, mediaType: 'application/vnd.coform.runtime-conformance+json',
  createdBy: { id: 'service-engineering-verification', kind: 'service' }, createdAt: proof.checkedAt,
  audience: ['human-alex', 'human-jordan', 'agent-analyst'], durable: true });
const conformance = RuntimeConformanceSchema.parse({ id: conformanceId, scope, runtimeId, adapterVersion: runtime.adapterVersion,
  mode: 'fixture', evidenceKind: 'fixture-protocol', profileVersion: proof.profileVersion, testedCapabilities: runtime.capabilities,
  checks: proof.checks, evidenceArtifactIds: [evidence.id], observedAt: proof.checkedAt,
  expiresAt: new Date(Date.parse(proof.checkedAt) + 7 * 86_400_000).toISOString(), recordedBy: evidence.createdBy });
const engineering = EngineeringConfigurationSchema.parse({
  repositories: merge(priorEngineering.repositories, fixtures.map((entry) => ({ id: entry.repositoryId, name: entry.name, scope, revision: 1, baseCommit: entry.baseCommit, pathPolicy: entry.pathPolicy })), 'engineering repository'),
  runtimes: merge(priorEngineering.runtimes, [runtime], 'runtime'),
  conformance: [...priorEngineering.conformance, { record: conformance, evidence: [evidence] }],
});
if (new Set(engineering.conformance.map((entry) => entry.record.id)).size !== engineering.conformance.length) throw new Error('A conformance identity must not replace a historical registration');
const policy = { revision: 1, requirementVersions: [...requiredStaticChecks], planRevision: 1, policyVersion: 'business-acceptance-staging@1',
  verificationProfileDigest: protectedStaticProfileDigest(fixtures[0]!.profile) };
const delivery = DeliveryConfigurationSchema.parse({ ...previousDelivery,
  repositories: merge(previousDelivery.repositories, fixtures.map((entry) => ({ id: entry.repositoryId, name: entry.name, scope, revision: 1, baseCommit: entry.baseCommit })), 'delivery repository'),
  environments: merge(previousDelivery.environments, fixtures.map((entry) => ({ id: entry.environmentId, name: `${entry.name} staging`, scope, ...policy,
    verifierActorId: entry.profile.verifierActorId, requiredText: entry.profile.requiredText, navigationPath: entry.profile.navigationPath })), 'delivery environment'),
});
const candidateJournalRoot = priorEngineeringWorker.candidateJournalRoot;
const worker = EngineeringWorkerConfigSchema.parse({ ...priorEngineeringWorker,
  repositories: merge(priorEngineeringWorker.repositories, fixtures.map((entry) => ({ id: entry.repositoryId, scope, rootPath: entry.repositoryPath,
    ref: 'refs/heads/main', revision: 1, baseCommit: entry.baseCommit, effectLockPath: entry.effectLockPath })), 'engineering physical repository'),
  fixtures: [...priorEngineeringWorker.fixtures, ...fixtures.map((entry) => ({ runtimeId, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion,
    repositoryId: entry.repositoryId, replacements: entry.replacements }))],
});
const deliveryWorker = DeliveryWorkerConfigSchema.parse({ ...previousDeliveryWorker, engineeringJournalRoot: candidateJournalRoot,
  repositories: merge(previousDeliveryWorker.repositories, fixtures.map((entry) => ({ id: entry.repositoryId, scope, rootPath: entry.repositoryPath,
    ref: 'refs/heads/main', revision: 1, effectLockPath: entry.effectLockPath })), 'delivery physical repository'),
  environments: merge(previousDeliveryWorker.environments, fixtures.map((entry) => ({ id: entry.environmentId, scope,
    rootPath: join(installationRoot, entry.stagingDirectory), ...policy, profile: entry.profile })), 'delivery physical environment'),
});
// A changed source during fixture creation cannot publish a newly enabled runtime registration.
if (proof.sourceFingerprint !== await engineeringSourceFingerprint()) throw new Error('Engineering source changed during setup; incomplete new installation is preserved and must not be activated');

const writePrivate = async (name: string, body: string) => {
  const handle = await open(join(installationRoot, name), 'wx', 0o600);
  try { await handle.writeFile(body); await handle.sync(); } finally { await handle.close(); }
  await syncDirectory(installationRoot);
};
const env = (key: string, value: string) => {
  if (/['\r\n]/.test(value)) throw new Error(`The local fixture cannot serialize ${key} into a quoted environment value`);
  return `${key}='${value}'\n`;
};
await writePrivate('worker.json', JSON.stringify(worker, null, 2) + '\n');
await writePrivate('delivery-worker.json', JSON.stringify(deliveryWorker, null, 2) + '\n');
await writePrivate('worker.env', env('COFORM_API_URL', 'http://127.0.0.1:3001') + env('COFORM_ENGINEERING_SERVICE_TOKEN', engineeringToken) + env('COFORM_ENGINEERING_CONFIG', join(installationRoot, 'worker.json')));
await writePrivate('delivery-worker.env', env('COFORM_API_URL', 'http://127.0.0.1:3001') + env('COFORM_DELIVERY_SERVICE_TOKEN', deliveryToken) + env('COFORM_DELIVERY_CONFIG', join(installationRoot, 'delivery-worker.json')));
await writePrivate('conformance-proof.json', JSON.stringify(proof, null, 2) + '\n');
await writePrivate('api.env', env('COFORM_ENGINEERING_SERVICE_TOKEN', engineeringToken) + env('COFORM_ENGINEERING_CONFIG', JSON.stringify(engineering)) + env('COFORM_DELIVERY_SERVICE_TOKEN', deliveryToken) + env('COFORM_DELIVERY_BINDINGS', JSON.stringify(delivery)));
const metadata = (entry: typeof fixtures[number]) => ({ ...entry, runtimeId, runtimeRevision: runtime.revision, repositoryRevision: 1, candidateJournalRoot });
await writePrivate('fixture.json', JSON.stringify({
  description: 'Synthetic accepted-business-condition fixture; real broker, Git, offline build, protected checks and isolated staging. Explicit human condition and customer decisions; no model or native account.',
  ...metadata(fixtures[0]!), browser: metadata(fixtures[1]!),
}, null, 2) + '\n');
console.log('Separate business acceptance fixture prepared under data/business-acceptance. Prior installations and credentials were preserved.');
console.log('Combined supervisors retain original journals, roots, locks and preview targets. This script did not start services.');
