import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { protectedStaticProfileDigest } from '../../packages/delivery/src/index.js';
import { RecoveryConfigurationSchema } from './archive.js';
import type { RecoveryAdapter } from './archive.js';

export async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'coform-recovery-')); await chmod(base, 0o700);
  const state = join(base, 'state'); await mkdir(state, { mode: 0o700 });
  for (const directory of ['artifacts', 'runner', 'temporal', 'harness', 'engineering', 'candidate-journal', 'delivery', 'staging', 'repository', 'configuration']) await mkdir(join(state, directory));
  await mkdir(join(state, 'repository', '.git')); await mkdir(join(state, 'repository', '.git', 'objects'));
  const scope = { organizationId: 'org-test', workspaceId: 'workspace-test', clientId: 'client-test', clientSpaceId: 'space-test', engagementId: 'eng-test' };
  const profile = { version: 'static-campaign-verifier@1', verifierActorId: 'verifier-test', requiredText: ['Hello'], navigationPath: '/index.html' } as const;
  const repository = { id: 'repository-test', scope, rootPath: join(state, 'repository'), ref: 'refs/heads/main', revision: 1, effectLockPath: join(state, 'engineering', 'effect.lock') };
  const configFiles = { environment: [join(state, 'configuration', 'installed.env')], harness: [join(state, 'configuration', 'harness.json')], engineering: [join(state, 'configuration', 'engineering.json')], delivery: [join(state, 'configuration', 'delivery.json')] };
  const body = `DATABASE_URL=postgres://coform:PRIVATE_PASSWORD@127.0.0.1:5432/coform\nCOFORM_ARTIFACT_DIR=${join(state, 'artifacts')}\nCOFORM_RUNNER_DATA_DIR=${join(state, 'runner')}\nTEMPORAL_ADDRESS=127.0.0.1:7233\nTEMPORAL_NAMESPACE=default\n`;
  await writeFile(configFiles.environment[0]!, body);
  await writeFile(configFiles.harness[0]!, JSON.stringify({ directory: join(state, 'harness'), projects: [{ ...repository, name: 'Test' }], authority: { url: 'http://127.0.0.1:3001', token: 'private-harness-token'.repeat(3) } }));
  await writeFile(configFiles.engineering[0]!, JSON.stringify({ version: 1, installationId: 'recovery-test', dataRoot: join(state, 'engineering'), candidateJournalRoot: join(state, 'candidate-journal'), committer: { committerName: 'Test', committerEmail: 'test@example.test' }, repositories: [{ ...repository, baseCommit: 'a'.repeat(40) }], fixtures: [{ runtimeId: 'runtime-test', runtimeRevision: 1, adapterVersion: '1', repositoryId: repository.id, replacements: [{ path: 'index.html', content: 'Hello' }] }] }));
  await writeFile(configFiles.delivery[0]!, JSON.stringify({ version: 1, workerId: 'worker-test', dataRoot: join(state, 'delivery'), engineeringJournalRoot: join(state, 'candidate-journal'), buildImage: `sha256:${'b'.repeat(64)}`, repositories: [repository], environments: [{ id: 'environment-test', scope, rootPath: join(state, 'staging'), revision: 1, requirementVersions: ['test'], planRevision: 1, policyVersion: 'test@1', verificationProfileDigest: protectedStaticProfileDigest({ ...profile, requiredText: [...profile.requiredText] }), profile }] }));
  const files = {
    'artifacts/blob': 'private artifact', 'runner/run.json': '{"attempt":3,"status":"uncertain"}',
    'temporal/temporal.db': 'SQLite fixture (not a real Temporal database)', 'temporal/temporal.db-wal': 'workflow history pending WAL',
    'harness/pending.json': '{"providerSessionId":"private-session","status":"unknown"}', 'harness/account.json': 'PRIVATE_PROVIDER_CREDENTIAL',
    'engineering/effect.lock': '', 'candidate-journal/intent.json': '{"operationId":"uncertain-operation","rootIdentity":"original:inode"}',
    'delivery/promotion.json': '{"status":"uncertain","attempt":1}', 'staging/current.json': '{"operationId":"previous-release"}',
    'repository/.git/HEAD': 'ref: refs/heads/main\n', 'repository/.git/objects/object': 'git object bytes', 'repository/index.html': 'Hello',
  };
  for (const [file, content] of Object.entries(files)) await writeFile(join(state, file), content);
  const configuration = RecoveryConfigurationSchema.parse({ version: 1, installationId: 'recovery-test', database: { host: '127.0.0.1', port: 5432, name: 'coform', user: 'coform', passwordEnvironment: 'COFORM_BACKUP_PASSWORD' }, roots: [{ id: 'state', path: state, components: ['artifacts', 'runner', 'temporal', 'harness', 'engineering', 'delivery', 'repositories', 'configuration'] }], mounts: [], temporal: { directory: join(state, 'temporal'), address: '127.0.0.1:7233', namespace: 'default', databaseFile: 'temporal.db' }, absent: [], configuration: configFiles, stoppedContainers: [], limits: { maxBytes: 10_000_000, maxEntries: 1000, timeoutMs: 30_000 } });
  const adapter: RecoveryAdapter = { async checkQuiescence() {}, async dumpDatabase(_config, target) { await writeFile(target, 'PGDMP fixture database dump'); }, async verifyDatabaseDump() {} };
  return { base, state, configuration, adapter, destination: join(base, 'archive'), sourceRevision: 'a'.repeat(40), quiesced: true, files, cleanup: () => rm(base, { recursive: true, force: true }) };
}

