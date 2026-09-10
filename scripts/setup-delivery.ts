import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createDeliveryFixture } from './delivery-fixture.js';
import { DeliveryConfigurationSchema, protectedStaticProfileDigest, requiredStaticChecks } from '../packages/delivery/src/index.js';
import { DeliveryWorkerConfigSchema } from '../apps/delivery-worker/src/config.js';

const installationRoot = resolve('data/delivery');
await mkdir(resolve('data'), { recursive: true, mode: 0o700 });
try {
  await mkdir(installationRoot, { mode: 0o700 });
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  await readFile(join(installationRoot, 'worker.json'));
  console.log('Existing delivery configuration preserved. See data/delivery/fixture.json and docs/local-delivery.md.');
  process.exit(0);
}

const scope = {
  organizationId: 'org-coform', workspaceId: 'workspace-studio', clientId: 'client-northstar',
  clientSpaceId: 'space-northstar', engagementId: 'eng-northstar',
};
const fixture = await createDeliveryFixture(join(installationRoot, 'repository'), scope);
const repositoryId = 'repository-local-campaign';
const environmentId = 'environment-local-staging';
const profileDigest = protectedStaticProfileDigest(fixture.profile);
const checks = [...requiredStaticChecks];
const metadata = DeliveryConfigurationSchema.parse({
  repositories: [{ id: repositoryId, name: 'Local campaign fixture', scope, revision: 1, baseCommit: fixture.baseCommit, candidateCommit: fixture.candidateCommit }],
  environments: [{ id: environmentId, name: 'Private local staging', scope, revision: 1, requirementVersions: checks, planRevision: 1, policyVersion: 'local-staging@1', verificationProfileDigest: profileDigest, verifierActorId: fixture.profile.verifierActorId, requiredText: fixture.profile.requiredText, navigationPath: fixture.profile.navigationPath }],
  previewOrigin: 'http://127.0.0.2:3004',
});
const worker = DeliveryWorkerConfigSchema.parse({
  version: 1, workerId: 'delivery-local', dataRoot: join(installationRoot, 'worker'),
  buildImage: 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e',
  buildTimeoutMs: 30_000,
  repositories: [{ id: repositoryId, scope, rootPath: fixture.repositoryPath, ref: 'refs/heads/main' }],
  environments: [{ id: environmentId, scope, rootPath: join(installationRoot, 'staging'), revision: 1, requirementVersions: checks, planRevision: 1, policyVersion: 'local-staging@1', verificationProfileDigest: profileDigest, profile: fixture.profile }],
  preview: { host: '127.0.0.2', port: 3004 },
});
const secret = randomBytes(32).toString('hex');
const writePrivate = async (path: string, body: string) => writeFile(path, body, { mode: 0o600, flag: 'wx' });
await writePrivate(join(installationRoot, 'worker.json'), JSON.stringify(worker, null, 2) + '\n');
await writePrivate(join(installationRoot, 'fixture.json'), JSON.stringify({
  description: 'Synthetic client source for real local Git, container build, verification, and staging acceptance. No model or external deployment is involved.',
  ...fixture, repositoryId, environmentId,
}, null, 2) + '\n');
await writePrivate(join(installationRoot, 'api.env'), `COFORM_DELIVERY_SERVICE_TOKEN=${secret}\nCOFORM_DELIVERY_BINDINGS='${JSON.stringify(metadata)}'\n`);
await writePrivate(join(installationRoot, 'worker.env'), `COFORM_API_URL=http://127.0.0.1:3001\nCOFORM_DELIVERY_SERVICE_TOKEN=${secret}\nCOFORM_DELIVERY_CONFIG='${join(installationRoot, 'worker.json')}'\n`);
console.log('Local delivery fixture and separate service authority created under data/delivery.');
console.log('Start the configured API with pnpm private:delivery, then the host supervisor with pnpm delivery:worker.');
console.log('The pinned Node image must already be cached. No model, build, approval, or release has run during setup.');
