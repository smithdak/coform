import { createHash, randomBytes } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { ArtifactVersionSchema, EngineeringConfigurationSchema, RuntimeConformanceSchema, RuntimeRegistrationSchema } from '../packages/contracts/src/index.js';
import { DeliveryConfigurationSchema, protectedStaticProfileDigest, requiredStaticChecks, syncDirectory } from '../packages/delivery/src/index.js';
import { EngineeringWorkerConfigSchema } from '../apps/engineering-worker/src/config.js';
import { DeliveryWorkerConfigSchema } from '../apps/delivery-worker/src/config.js';
import { EngineeringBoundaryProofSchema, engineeringSourceFingerprint } from './engineering-proof.js';
import { createEngineeringFixture } from './engineering-fixture.js';

const installationRoot = resolve('data/engineering');
try {
  await readFile(join(installationRoot, 'fixture.json'));
  console.log('Existing engineering fixture configuration preserved. Its pinned base and completed operations are not reset.');
  process.exit(0);
} catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
const proof = EngineeringBoundaryProofSchema.parse(JSON.parse(await readFile('artifacts/engineering-boundary-verification.json', 'utf8')));
if (proof.sourceFingerprint !== await engineeringSourceFingerprint() || Date.now() - Date.parse(proof.checkedAt) > 86_400_000) throw new Error('Run scripts/verify-engineering-boundary.ts against the current source before registering this fixture profile');
const priorDelivery = DeliveryWorkerConfigSchema.parse(JSON.parse(await readFile('data/delivery/worker.json', 'utf8')));
const priorEnvironment = parseEnv(await readFile('data/delivery/api.env', 'utf8'));
const deliveryToken = priorEnvironment['COFORM_DELIVERY_SERVICE_TOKEN'];
if (!deliveryToken) throw new Error('Set up the separate local delivery fixture first');
const priorMetadata = DeliveryConfigurationSchema.parse(JSON.parse(priorEnvironment['COFORM_DELIVERY_BINDINGS'] ?? 'null'));
await mkdir(installationRoot, { mode: 0o700 });
const scope = { organizationId: 'org-coform', workspaceId: 'workspace-studio', clientId: 'client-northstar', clientSpaceId: 'space-northstar', engagementId: 'eng-northstar' };
const fixtures = [
  { ...await createEngineeringFixture(join(installationRoot, 'repository'), scope), repositoryId: 'repository-engineering-fixture', environmentId: 'environment-engineering-staging', name: 'Engineering campaign fixture', stagingDirectory: 'staging' },
  { ...await createEngineeringFixture(join(installationRoot, 'browser-repository'), scope), repositoryId: 'repository-engineering-browser', environmentId: 'environment-engineering-browser-staging', name: 'Engineering browser fixture', stagingDirectory: 'browser-staging' },
];
const fixture = fixtures[0]!;
const runtimeId = 'runtime-engineering-fixture'; const conformanceId = `conformance-${proof.sourceFingerprint.slice(0, 32)}`;
const capabilities = { structuredOutput: true, interrupt: true, resume: 'artifact-checkpoint', toolAuthorization: 'pre-execution', usage: 'unavailable', isolationProfiles: ['brokered-files@1'] };
const runtime = RuntimeRegistrationSchema.parse({ id: runtimeId, scope, revision: 1, adapterId: proof.adapterId, adapterVersion: proof.adapterVersion, mode: 'fixture', enabled: true, capabilities, conformanceId, profileVersion: proof.profileVersion });
const evidenceBody = JSON.stringify({ runtimeId, adapterVersion: runtime.adapterVersion, mode: 'fixture', evidenceKind: 'fixture-protocol', profileVersion: proof.profileVersion,
  executionSource: 'deterministic-fixture', checks: proof.checks });
const evidence = ArtifactVersionSchema.parse({ id: `${conformanceId}-evidence`, scope, revision: 1, sourceRevision: 1,
  digest: createHash('sha256').update(evidenceBody).digest('hex'), body: evidenceBody, mediaType: 'application/vnd.coform.runtime-conformance+json',
  createdBy: { id: 'service-engineering-verification', kind: 'service' }, createdAt: proof.checkedAt, audience: ['human-alex', 'human-jordan', 'agent-analyst'], durable: true });
const conformance = RuntimeConformanceSchema.parse({ id: conformanceId, scope, runtimeId, adapterVersion: runtime.adapterVersion, mode: 'fixture', evidenceKind: 'fixture-protocol',
  profileVersion: proof.profileVersion, testedCapabilities: runtime.capabilities, checks: proof.checks, evidenceArtifactIds: [evidence.id], observedAt: proof.checkedAt,
  expiresAt: new Date(Date.parse(proof.checkedAt) + 7 * 86_400_000).toISOString(), recordedBy: evidence.createdBy });
const engineering = EngineeringConfigurationSchema.parse({ repositories: fixtures.map((entry) => ({ id: entry.repositoryId, name: entry.name, scope, revision: 1, baseCommit: entry.baseCommit, pathPolicy: entry.pathPolicy })),
  runtimes: [runtime], conformance: [{ record: conformance, evidence: [evidence] }] });
const profileDigest = protectedStaticProfileDigest(fixture.profile); const checks = [...requiredStaticChecks];
const policy = { revision: 1, requirementVersions: checks, planRevision: 1, policyVersion: 'engineering-staging@1', verificationProfileDigest: profileDigest };
const delivery = DeliveryConfigurationSchema.parse({ ...priorMetadata,
  repositories: [...priorMetadata.repositories, ...fixtures.map((entry) => ({ id: entry.repositoryId, name: entry.name, scope, revision: 1, baseCommit: entry.baseCommit }))],
  environments: [...priorMetadata.environments, ...fixtures.map((entry) => ({ id: entry.environmentId, name: `${entry.name} staging`, scope, ...policy, verifierActorId: entry.profile.verifierActorId, requiredText: entry.profile.requiredText, navigationPath: entry.profile.navigationPath }))] });
const candidateJournalRoot = join(installationRoot, 'candidate-journal');
const worker = EngineeringWorkerConfigSchema.parse({ version: 1, installationId: 'engineering-local', dataRoot: join(installationRoot, 'worker'), candidateJournalRoot,
  committer: { committerName: 'Coform engineering fixture supervisor', committerEmail: 'engineering-fixture@localhost' },
  repositories: fixtures.map((entry) => ({ id: entry.repositoryId, scope, rootPath: entry.repositoryPath, ref: 'refs/heads/main', revision: 1, baseCommit: entry.baseCommit, effectLockPath: entry.effectLockPath })),
  fixtures: fixtures.map((entry) => ({ runtimeId, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion, repositoryId: entry.repositoryId, replacements: entry.replacements })) });
const deliveryWorker = DeliveryWorkerConfigSchema.parse({ ...priorDelivery, engineeringJournalRoot: candidateJournalRoot,
  repositories: [...priorDelivery.repositories, ...fixtures.map((entry) => ({ id: entry.repositoryId, scope, rootPath: entry.repositoryPath, ref: 'refs/heads/main', revision: 1, effectLockPath: entry.effectLockPath }))],
  environments: [...priorDelivery.environments, ...fixtures.map((entry) => ({ id: entry.environmentId, scope, rootPath: join(installationRoot, entry.stagingDirectory), ...policy, profile: entry.profile }))] });
const engineeringToken = randomBytes(32).toString('hex');
const writePrivate = async (name: string, body: string) => {
  const handle = await open(join(installationRoot, name), 'wx', 0o600);
  try { await handle.writeFile(body); await handle.sync(); } finally { await handle.close(); }
  await syncDirectory(installationRoot);
};
const env = (key: string, value: string) => {
  if (/['\r\n]/.test(value)) throw new Error(`The local fixture cannot serialize ${key} into a single quoted environment value`);
  return `${key}='${value}'\n`;
};
await writePrivate('worker.json', JSON.stringify(worker, null, 2) + '\n');
await writePrivate('delivery-worker.json', JSON.stringify(deliveryWorker, null, 2) + '\n');
await writePrivate('api.env', env('COFORM_ENGINEERING_SERVICE_TOKEN', engineeringToken) + env('COFORM_ENGINEERING_CONFIG', JSON.stringify(engineering)) + env('COFORM_DELIVERY_SERVICE_TOKEN', deliveryToken) + env('COFORM_DELIVERY_BINDINGS', JSON.stringify(delivery)));
await writePrivate('worker.env', env('COFORM_API_URL', 'http://127.0.0.1:3001') + env('COFORM_ENGINEERING_SERVICE_TOKEN', engineeringToken) + env('COFORM_ENGINEERING_CONFIG', join(installationRoot, 'worker.json')));
await writePrivate('delivery-worker.env', env('COFORM_API_URL', 'http://127.0.0.1:3001') + env('COFORM_DELIVERY_SERVICE_TOKEN', deliveryToken) + env('COFORM_DELIVERY_CONFIG', join(installationRoot, 'delivery-worker.json')));
await writePrivate('conformance-proof.json', JSON.stringify(proof, null, 2) + '\n');
const metadata = (entry: typeof fixture) => ({ ...entry, runtimeId, runtimeRevision: runtime.revision, repositoryRevision: 1, candidateJournalRoot });
await writePrivate('fixture.json', JSON.stringify({ description: 'Synthetic engineering fixture; actual broker, Git, offline build, protected verification and staging. No native account or model invocation.',
  ...metadata(fixture), browser: metadata(fixtures[1]!) }, null, 2) + '\n');
console.log('Separate engineering fixture and combined delivery bindings created under data/engineering. Existing staging pointers are preserved.');
console.log('The profile records observed fixture protocol tests. Native account execution remains unavailable.');
