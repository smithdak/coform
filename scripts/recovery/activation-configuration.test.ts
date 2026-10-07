import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, cp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { HarnessConfigurationSchema } from '../../apps/harness/src/config.js';
import { DocumentProviderConfigurationSchema, type DispatcherBinding, GitHubSourceConfigurationSchema } from '../../packages/contracts/src/index.js';
import { RecoveryConfigurationSchema } from './archive.js';
import { CompiledRecoveryConfigurationSchema, compileRecoveryConfiguration, readRecoveryDispatcher, recoveryConfigurationDigest, type RecoveryConfigurationInput } from './activation-configuration.js';
import { replacementDispatcher } from './activation-dispatcher.js';
import { fixture } from './fixtures.js';

const env = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key}='${value}'`).join('\n') + '\n';
async function configurationFixture() {
  const value = await fixture();
  const installed = value.configuration.configuration;
  const engineering = EngineeringWorkerConfigSchema.parse(JSON.parse(await readFile(installed.engineering[0]!, 'utf8')));
  const delivery = DeliveryWorkerConfigSchema.parse(JSON.parse(await readFile(installed.delivery[0]!, 'utf8')));
  const old = { version: 1 as const, installationId: randomUUID(), generationId: randomUUID(), controlDirectory: join(value.base, 'control'), controlIdentity: '100:200', pollMs: 250, shutdownTimeoutMs: 5000 };
  const binding = { ...old, generationId: randomUUID() };
  const previous: DispatcherBinding = { schemaVersion: 1, consumerId: 'source-dispatcher', installationId: 'operator-installation', logicalTemporalTargetId: 'original-temporal', namespace: 'default', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
  const lifecycle = { bindingFile: join(old.controlDirectory, 'binding.json'), binding: old };
  const oidc = { issuer: 'https://identity.example.test', clientId: 'private-client', clientSecret: 'old-identity-secret', bootstrapEmail: 'owner@example.test', redirectUri: 'https://team.example.test/api/auth/oidc/callback' };
  const github = GitHubSourceConfigurationSchema.parse({ bindings: [{ id: 'source', name: 'Internal guide', scope: engineering.repositories[0]!.scope, revision: 1, owner: 'team', repository: 'application', repositoryId: 10, paths: ['docs/guide.md'], audience: ['human-owner', 'human-former-member'], credentialEnv: 'COFORM_GITHUB_TOKEN_SOURCE', enabled: true }] });
  const apiValues: Record<string, string> = {
    DATABASE_URL: 'postgres://coform:old-password@127.0.0.1:5432/coform', WEB_ORIGIN: 'https://team.example.test', COFORM_SECURE_COOKIES: 'true', COFORM_OIDC_CONFIG: JSON.stringify(oidc),
    COFORM_INSTALLATION_PROFILE: 'private-team', COFORM_INSTALLATION_BINDING: lifecycle.bindingFile, COFORM_INSTALLATION_CONTROL_DIRECTORY: old.controlDirectory,
    COFORM_ARTIFACT_DIR: join(value.state, 'artifacts'), COFORM_RUNNER_DATA_DIR: join(value.state, 'runner'), TEMPORAL_ADDRESS: '127.0.0.1:7233', TEMPORAL_NAMESPACE: 'default',
    COFORM_DISPATCHER_BINDINGS: JSON.stringify([previous]), COFORM_DISPATCHER_CONSUMER_ID: previous.consumerId, COFORM_SERVICE_TOKEN: 'old-shared-authority', COFORM_HARNESS_URL: 'http://127.0.0.1:3104', COFORM_HARNESS_TOKEN: 'old-harness-authority',
    COFORM_ENGINEERING_SERVICE_TOKEN: 'old-engineering-authority', COFORM_DELIVERY_SERVICE_TOKEN: 'old-delivery-authority', OPENAI_API_KEY: 'old-document-provider', OPENAI_MODEL: 'operator-pinned-model',
    COFORM_ENGINEERING_CONFIG: JSON.stringify({ repositories: engineering.repositories.map(repository => ({ id: repository.id, name: 'Application', scope: repository.scope, revision: repository.revision, baseCommit: repository.baseCommit, pathPolicy: { version: 'initial@1', allowedPaths: ['index.html'], protectedPaths: [] } })), runtimes: [], conformance: [] }),
    COFORM_DELIVERY_BINDINGS: JSON.stringify({ repositories: delivery.repositories.map(repository => ({ id: repository.id, name: 'Application', scope: repository.scope, revision: repository.revision })), environments: delivery.environments.map(target => ({ id: target.id, name: 'Preview', scope: target.scope, revision: target.revision, requirementVersions: target.requirementVersions, planRevision: target.planRevision, policyVersion: target.policyVersion, verificationProfileDigest: target.verificationProfileDigest, ...target.profile, version: undefined })) }),
    COFORM_GITHUB_SOURCES: JSON.stringify(github), COFORM_GITHUB_TOKEN_SOURCE: 'old-github-secret',
  };
  const files = { api: installed.environment[0]!, harness: join(value.state, 'configuration', 'harness.env'), engineering: join(value.state, 'configuration', 'engineering.env'), delivery: join(value.state, 'configuration', 'delivery.env') };
  const workerEnvironments = { harness: { COFORM_HARNESS_CONFIG: installed.harness[0]! }, engineering: { COFORM_ENGINEERING_CONFIG: installed.engineering[0]!, COFORM_ENGINEERING_OPENAI_API_KEY: 'current-engineering-provider' }, delivery: { COFORM_DELIVERY_CONFIG: installed.delivery[0]! } };
  await writeFile(files.api, env(apiValues));
  for (const name of ['harness', 'engineering', 'delivery'] as const) await writeFile(files[name], env(workerEnvironments[name]));
  const sourceConfiguration = RecoveryConfigurationSchema.parse({ ...value.configuration, lifecycle, configuration: { ...installed, environment: Object.values(files) } });
  for (const path of Object.values(sourceConfiguration.configuration).flat()) await chmod(path, 0o600);
  const staged = join(value.base, 'staged'); await mkdir(join(staged, 'roots'), { recursive: true }); await cp(value.state, join(staged, 'roots', 'state'), { recursive: true });
  const webDistDirectory = join(value.base, 'built-web'); await mkdir(webDistDirectory); await writeFile(join(webDistDirectory, 'index.html'), '<!doctype html><title>Current build</title>');
  const input: RecoveryConfigurationInput = { sourceConfiguration, staged, binding, bindingFile: join(old.controlDirectory, `${binding.generationId}.binding.json`), webDistDirectory, replacementDatabaseUrl: 'postgres://coform:replacement-password@127.0.0.1:32768/coform_restore_fixture', temporalAddress: '127.0.0.1:27233', dispatcher: replacementDispatcher(previous, binding.generationId), endpoints: { api: 'http://127.0.0.1:23101', runner: 'http://127.0.0.1:23103', realtime: 'http://127.0.0.1:23102', harness: 'http://127.0.0.1:23104' }, environmentFiles: { api: [files.api], runner: [files.api], workflow: [files.api], realtime: [files.api], harness: [files.harness], engineering: [files.engineering], delivery: [files.delivery] } };
  return { ...value, input, files, apiValues, engineering, delivery, oidc, github, workerEnvironments, async updateApi(changes: Record<string, string | undefined>) { Object.assign(apiValues, changes); await writeFile(files.api, env(Object.fromEntries(Object.entries(apiValues).filter((entry): entry is [string, string] => entry[1] !== undefined)))); } };
}

test('compiles current security and credentials with remapped storage, distinct authorities and no publication', async () => {
  const value = await configurationFixture();
  try {
    const currentSources = { bindings: [{ ...value.github.bindings[0]!, revision: 2, audience: ['human-owner'], paths: ['docs/current.md'] }] };
    await value.updateApi({ COFORM_OIDC_CONFIG: JSON.stringify({ ...value.oidc, clientSecret: 'rotated-current-identity' }), COFORM_GITHUB_SOURCES: JSON.stringify(currentSources), COFORM_GITHUB_TOKEN_SOURCE: 'rotated-current-source', OPENAI_API_KEY: 'rotated-current-document' });
    const before = await readFile(value.files.api, 'utf8'); const compiled = await compileRecoveryConfiguration(value.input);
    assert.equal((await readRecoveryDispatcher(value.input.sourceConfiguration, value.input.environmentFiles.workflow)).consumerId, 'source-dispatcher');
    assert.ok(CompiledRecoveryConfigurationSchema.safeParse(compiled).success);
    assert.equal(CompiledRecoveryConfigurationSchema.safeParse({ ...compiled, digest: '0'.repeat(64) }).success, false);
    assert.equal(compiled.digest, recoveryConfigurationDigest({ files: compiled.files, services: compiled.services, dispatcher: compiled.dispatcher }));
    assert.equal(await readFile(value.files.api, 'utf8'), before); assert.deepEqual(await readdir(value.input.staged), ['roots']);
    const services = Object.fromEntries(compiled.services.map(service => [service.name, service.environment])); const api = services['api']!;
    assert.equal(api['DATABASE_URL'], value.input.replacementDatabaseUrl); assert.equal(api['COFORM_ARTIFACT_DIR'], join(value.input.staged, 'roots/state/artifacts'));
    assert.deepEqual(JSON.parse(api['COFORM_GITHUB_SOURCES']!), currentSources); assert.equal(JSON.parse(api['COFORM_OIDC_CONFIG']!).clientSecret, 'rotated-current-identity');
    assert.equal(api['COFORM_GITHUB_TOKEN_SOURCE'], 'rotated-current-source'); assert.equal(services['runner']!['OPENAI_API_KEY'], 'rotated-current-document');
    assert.equal(api['COFORM_SERVICE_TOKEN'], services['runner']!['COFORM_SERVICE_TOKEN']); assert.equal(api['COFORM_SERVICE_TOKEN'], services['workflow']!['COFORM_SERVICE_TOKEN']);
    const credentials = ['COFORM_SERVICE_TOKEN', 'COFORM_HARNESS_TOKEN', 'COFORM_ENGINEERING_SERVICE_TOKEN', 'COFORM_DELIVERY_SERVICE_TOKEN'].map(key => api[key]); assert.equal(new Set(credentials).size, 4); assert.ok(credentials.every(token => token?.length === 43));
    assert.equal(api['COFORM_ENGINEERING_SERVICE_TOKEN'], services['engineering']!['COFORM_ENGINEERING_SERVICE_TOKEN']); assert.equal(api['COFORM_DELIVERY_SERVICE_TOKEN'], services['delivery']!['COFORM_DELIVERY_SERVICE_TOKEN']);
    for (const [name, environment] of Object.entries(services)) {
      assert.equal(environment['COFORM_INSTALLATION_BINDING'], value.input.bindingFile); assert.equal(environment['COFORM_SESSION_TOKENS'], undefined);
      if (name !== 'api') { assert.equal(environment['DATABASE_URL'], undefined); assert.equal(environment['COFORM_OIDC_CONFIG'], undefined); assert.equal(environment['COFORM_GITHUB_TOKEN_SOURCE'], undefined); }
      if (!['api', 'runner'].includes(name)) assert.equal(environment['OPENAI_API_KEY'], undefined);
      assert.deepEqual(JSON.parse(compiled.files.find(file => file.relativePath === `${name}.environment.json`)!.content), environment);
    }
    const harness = HarnessConfigurationSchema.parse(JSON.parse(compiled.files.find(file => file.relativePath === 'harness.configuration.json')!.content));
    assert.equal(harness.authority.token, api['COFORM_HARNESS_TOKEN']); assert.equal(harness.authority.url, value.input.endpoints.api); assert.equal(harness.port, 23104);
    const engineering = EngineeringWorkerConfigSchema.parse(JSON.parse(compiled.files.find(file => file.relativePath === 'engineering.configuration.json')!.content));
    assert.equal(engineering.installationId, value.engineering.installationId); assert.equal(engineering.repositories[0]!.revision, 1); assert.equal(engineering.repositories[0]!.rootPath, join(value.input.staged, 'roots/state/repository'));
    assert.equal(services['workflow']!['COFORM_DISPATCHER_CONSUMER_ID'], value.input.dispatcher.consumerId); assert.equal(services['workflow']!['TEMPORAL_NAMESPACE'], value.input.dispatcher.namespace);
    assert.ok(!JSON.stringify(compiled).includes('old-')); assert.ok(!JSON.stringify(compiled).includes('human-former-member'));
  } finally { await value.cleanup(); }
});

test('recovery compiles scoped declaration unchanged and keeps its provider credential exclusively on the runner', async () => {
  const value = await configurationFixture();
  try {
    const declaration = DocumentProviderConfigurationSchema.parse({ version: 1, id: 'document-provider-reviewed', revision: 1, enabled: true, provider: 'openai', model: 'operator-model', currency: 'USD', reservationMinor: 50, bindings: [{ scope: value.engineering.repositories[0]!.scope, agentIds: ['agent-specialist'] }] });
    const base = { ...value.apiValues }; delete base['OPENAI_API_KEY']; delete base['OPENAI_MODEL'];
    const files = Object.fromEntries(['api', 'runner', 'workflow', 'realtime'].map(name => [name, join(value.state, 'configuration', `scoped-${name}.env`)]));
    for (const [name, path] of Object.entries(files)) {
      const environment = { ...base, ...(['api', 'runner'].includes(name) ? { COFORM_DOCUMENT_PROVIDER_CONFIG: JSON.stringify(declaration) } : {}), ...(name === 'runner' ? { COFORM_DOCUMENT_OPENAI_API_KEY: 'private-runner-only-synthetic-key' } : {}) };
      await writeFile(path, env(environment), { mode: 0o600 });
      await writeFile(join(value.input.staged, 'roots/state/configuration', `scoped-${name}.env`), env(environment), { mode: 0o600 });
      value.input.sourceConfiguration.configuration.environment.push(path);
      value.input.environmentFiles[name as 'api' | 'runner' | 'workflow' | 'realtime'] = [path];
    }
    const compiled = await compileRecoveryConfiguration(value.input);
    for (const service of compiled.services) {
      const environment = service.environment;
      assert.equal(environment['OPENAI_API_KEY'], undefined); assert.equal(environment['OPENAI_MODEL'], undefined);
      assert.equal(environment['COFORM_DOCUMENT_OPENAI_API_KEY'], service.name === 'runner' ? 'private-runner-only-synthetic-key' : undefined);
      assert.equal(environment['COFORM_DOCUMENT_PROVIDER_CONFIG'], ['api', 'runner'].includes(service.name) ? JSON.stringify(declaration) : undefined);
    }
    await writeFile(files['api']!, env({ ...base, COFORM_DOCUMENT_PROVIDER_CONFIG: JSON.stringify({ ...declaration, revision: 2 }) }));
    await assert.rejects(compileRecoveryConfiguration(value.input), /must agree/);
  } finally { await value.cleanup(); }
});

test('reads current and archived authority from an explicit standalone environment root', async () => {
  const value = await configurationFixture();
  try {
    const checkout = join(value.base, 'checkout'); await mkdir(checkout);
    const file = join(checkout, '.env');
    const old = await readFile(value.files.api, 'utf8');
    await writeFile(file, old.replace('old-identity-secret', 'current-identity-secret'), { mode: 0o600 });
    await writeFile(join(value.input.staged, 'roots/checkout-env'), old, { mode: 0o600 });
    value.input.sourceConfiguration.roots.push({ id: 'checkout-env', path: file, components: ['configuration'] });
    value.input.sourceConfiguration.configuration.environment = value.input.sourceConfiguration.configuration.environment.map(path => path === value.files.api ? file : path);
    for (const name of ['api', 'runner', 'workflow', 'realtime'] as const) value.input.environmentFiles[name] = [file];
    const compiled = await compileRecoveryConfiguration(value.input);
    const api = compiled.services.find(service => service.name === 'api')!.environment;
    assert.equal(JSON.parse(api['COFORM_OIDC_CONFIG']!).clientSecret, 'current-identity-secret');
    assert.equal((await readRecoveryDispatcher(value.input.sourceConfiguration, [file])).consumerId, 'source-dispatcher');
    assert.equal(await readFile(join(value.input.staged, 'roots/checkout-env'), 'utf8'), old);
  } finally { await value.cleanup(); }
});

test('remaps declared container mounts without changing repository or worker identity', async () => {
  const value = await configurationFixture();
  try {
    const runtime = '/var/lib/coform-recovery-fixture';
    const oldRoot = value.state; const translate = (content: string) => content.replaceAll(oldRoot, runtime);
    for (const path of [value.files.api, ...value.input.sourceConfiguration.configuration.harness, ...value.input.sourceConfiguration.configuration.engineering, ...value.input.sourceConfiguration.configuration.delivery]) {
      const changed = translate(await readFile(path, 'utf8')); await writeFile(path, changed); await writeFile(join(value.input.staged, 'roots/state', path.slice(oldRoot.length + 1)), changed);
    }
    // Environment selections name host files; only values in worker configs use container paths.
    const api = await readFile(value.files.api, 'utf8'); assert.ok(api.includes(runtime));
    value.input.sourceConfiguration.mounts = [{ runtimePath: runtime, hostPath: oldRoot }];
    const compiled = await compileRecoveryConfiguration(value.input);
    const worker = JSON.parse(compiled.files.find(file => file.relativePath === 'engineering.configuration.json')!.content);
    assert.equal(worker.repositories[0].rootPath, join(value.input.staged, 'roots/state/repository')); assert.equal(worker.installationId, value.engineering.installationId);
  } finally { await value.cleanup(); }
});

test('rejects ambiguous host-root and runtime-mount interpretation before either service compiler or dispatcher reads', async () => {
  const value = await configurationFixture();
  try {
    value.input.sourceConfiguration.mounts = [{ runtimePath: value.state, hostPath: join(value.state, 'different-source') }];
    await assert.rejects(compileRecoveryConfiguration(value.input), /ambiguously names a captured host root/);
    await assert.rejects(readRecoveryDispatcher(value.input.sourceConfiguration, value.input.environmentFiles.workflow), /ambiguously names a captured host root/);
    assert.deepEqual(await readdir(value.input.staged), ['roots']);
  } finally { await value.cleanup(); }
});

test('rejects seed tokens, missing identity, conflicting service selections and unrecognized durable paths', async () => {
  const value = await configurationFixture();
  try {
    for (const [key, replacement, pattern] of [['COFORM_SESSION_TOKENS', '{"secret":"human-owner"}', /seed session/], ['COFORM_OIDC_CONFIG', undefined, /OIDC/], ['COFORM_UNKNOWN_ROOT', '/tmp/unknown', /Unsupported/], ['COFORM_INSTALLATION_MAINTENANCE', 'true', /maintenance/], ['NODE_OPTIONS', '--import=/tmp/override.mjs', /Unsupported/]] as const) {
      const previous = value.apiValues[key]; await value.updateApi({ [key]: replacement }); await assert.rejects(compileRecoveryConfiguration(value.input), pattern); await value.updateApi({ [key]: previous });
    }
    await assert.rejects(compileRecoveryConfiguration({ ...value.input, environmentFiles: { ...value.input.environmentFiles, api: [value.files.api, value.files.engineering] } }), /Conflicting/);
    await assert.rejects(compileRecoveryConfiguration({ ...value.input, endpoints: { ...value.input.endpoints, api: 'https://remote.example.test' } }), /Invalid recovery/);
    await assert.rejects(compileRecoveryConfiguration({ ...value.input, dispatcher: { ...value.input.dispatcher, consumerId: 'old-consumer' } }), /successor/);
    await assert.rejects(compileRecoveryConfiguration({ ...value.input, replacementDatabaseUrl: 'postgres://coform:secret@127.0.0.1/coform' }), /coform_restore/);
    await writeFile(value.files.api, (await readFile(value.files.api, 'utf8')) + "OPENAI_API_KEY='silently-overridden'\n");
    await assert.rejects(compileRecoveryConfiguration(value.input), /duplicate/);
  } finally { await value.cleanup(); }
});

test('supports a fresh private team without optional workers and keeps absent authorities absent', async () => {
  const value = await configurationFixture();
  try {
    for (const key of ['COFORM_HARNESS_URL', 'COFORM_HARNESS_TOKEN', 'COFORM_ENGINEERING_CONFIG', 'COFORM_ENGINEERING_SERVICE_TOKEN', 'COFORM_DELIVERY_BINDINGS', 'COFORM_DELIVERY_SERVICE_TOKEN', 'OPENAI_API_KEY', 'OPENAI_MODEL']) await value.updateApi({ [key]: undefined });
    const source = value.input.sourceConfiguration;
    source.configuration.harness = []; source.configuration.engineering = []; source.configuration.delivery = [];
    source.roots[0]!.components = source.roots[0]!.components.filter(component => !['harness', 'engineering', 'delivery'].includes(component));
    source.absent = ['harness', 'engineering', 'delivery'].map(component => ({ component: component as 'harness' | 'engineering' | 'delivery', reason: 'not-installed' }));
    delete value.input.environmentFiles.harness; delete value.input.environmentFiles.engineering; delete value.input.environmentFiles.delivery; delete value.input.endpoints.harness;
    const compiled = await compileRecoveryConfiguration(value.input);
    assert.deepEqual(compiled.services.map(service => service.name), ['api', 'runner', 'workflow', 'realtime']);
    assert.equal(compiled.files.length, 4); const api = compiled.services[0]!.environment;
    assert.equal(api['COFORM_ENGINEERING_SERVICE_TOKEN'], undefined); assert.equal(api['COFORM_HARNESS_TOKEN'], undefined); assert.equal(api['OPENAI_API_KEY'], undefined);
  } finally { await value.cleanup(); }
});

test('rejects post-capture physical drift, metadata rebindings, omitted workers and private-file violations', async () => {
  const value = await configurationFixture();
  try {
    const workerFile = value.input.sourceConfiguration.configuration.engineering[0]!; const original = await readFile(workerFile, 'utf8');
    await writeFile(workerFile, JSON.stringify({ ...value.engineering, repositories: value.engineering.repositories.map(repository => ({ ...repository, revision: 2 })) }));
    await assert.rejects(compileRecoveryConfiguration(value.input), /changed since capture/); await writeFile(workerFile, original);
    const metadata = JSON.parse(value.apiValues['COFORM_ENGINEERING_CONFIG']!); metadata.repositories[0].scope.engagementId = 'another-engagement';
    await value.updateApi({ COFORM_ENGINEERING_CONFIG: JSON.stringify(metadata) }); await assert.rejects(compileRecoveryConfiguration(value.input), /API binding changed/);
    // Restore exact current API bytes from its archived counterpart for the remaining independent checks.
    await writeFile(value.files.api, await readFile(join(value.input.staged, 'roots/state/configuration/installed.env')));
    const missing = { ...value.input.environmentFiles }; delete missing.engineering;
    await assert.rejects(compileRecoveryConfiguration({ ...value.input, environmentFiles: missing }), /explicit service environment/);
    await chmod(value.files.api, 0o644); await assert.rejects(compileRecoveryConfiguration(value.input), /private operator-owned/); await chmod(value.files.api, 0o600);
    const linked = join(value.state, 'configuration', 'linked.env'); await symlink(value.files.api, linked); value.input.sourceConfiguration.configuration.environment.push(linked);
    await assert.rejects(compileRecoveryConfiguration({ ...value.input, environmentFiles: { ...value.input.environmentFiles, api: [linked] } }), /link/);
  } finally { await value.cleanup(); }
});

test('refuses native session and partial creation paths in either current or staged harness without changing bytes', async () => {
  const value = await configurationFixture();
  try {
    for (const root of [join(value.state, 'harness'), join(value.input.staged, 'roots/state/harness')]) {
      for (const kind of ['sessions', 'creations', 'worktrees', 'profiles']) {
        const directory = join(root, kind); await mkdir(join(directory, 'partial-actor-record'), { recursive: true });
        const path = join(directory, 'partial-actor-record', 'record.json'); const content = JSON.stringify({ workspacePath: join(value.state, 'original-source-worktree') }); await writeFile(path, content);
        await assert.rejects(compileRecoveryConfiguration(value.input), /dedicated physical identity migration/);
        assert.equal(await readFile(path, 'utf8'), content); await rm(directory, { recursive: true });
      }
    }
  } finally { await value.cleanup(); }
});

test('engineering provider credentials must come from its explicit current service selection', async () => {
  const value = await configurationFixture(); const oldCredential = process.env['COFORM_ENGINEERING_OPENAI_API_KEY'];
  try {
    const configured = { ...value.engineering, providers: [{ runtimeId: 'provider-runtime', runtimeRevision: 1, adapterVersion: '1', repositoryId: value.engineering.repositories[0]!.id, provider: { provider: 'openai', model: 'operator-model', maxSteps: 2, maxOutputTokens: 256, reservationMinor: 50 } }] };
    const worker = value.input.sourceConfiguration.configuration.engineering[0]!; const content = JSON.stringify(configured);
    await writeFile(worker, content); await writeFile(join(value.input.staged, 'roots/state/configuration/engineering.json'), content);
    const compiled = await compileRecoveryConfiguration(value.input);
    assert.equal(compiled.services.find(service => service.name === 'engineering')!.environment['COFORM_ENGINEERING_OPENAI_API_KEY'], 'current-engineering-provider');
    process.env['COFORM_ENGINEERING_OPENAI_API_KEY'] = 'synthetic-ambient-key-must-not-be-used';
    await writeFile(value.files.engineering, env({ COFORM_ENGINEERING_CONFIG: worker }));
    await assert.rejects(compileRecoveryConfiguration(value.input), /explicitly selected current credential/);
  } finally { if (oldCredential === undefined) delete process.env['COFORM_ENGINEERING_OPENAI_API_KEY']; else process.env['COFORM_ENGINEERING_OPENAI_API_KEY'] = oldCredential; await value.cleanup(); }
});

test('cancelled or expired compilation stops before publication and before producing a credential plan', async () => {
  const value = await configurationFixture();
  try {
    await assert.rejects(compileRecoveryConfiguration(value.input, { deadline: Date.now() - 1 }), /deadline/);
    const abort = new AbortController(); abort.abort();
    await assert.rejects(compileRecoveryConfiguration(value.input, { deadline: Date.now() + 1000, signal: abort.signal }), /cancelled/);
    await assert.rejects(readRecoveryDispatcher(value.input.sourceConfiguration, value.input.environmentFiles.workflow, { deadline: Date.now() - 1 }), /deadline/);
    assert.deepEqual(await readdir(value.input.staged), ['roots']);
  } finally { await value.cleanup(); }
});
