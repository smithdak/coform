import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { open, opendir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { OidcConfigurationSchema } from '../../apps/api/src/auth.js';
import { ExecutionLimitsSchema } from '../../apps/api/src/budgets.js';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import { HarnessConfigurationSchema } from '../../apps/harness/src/config.js';
import { DispatcherBindingSchema, DispatcherBindingsSchema, EngineeringConfigurationSchema, GitHubSourceConfigurationSchema, type DispatcherBinding } from '../../packages/contracts/src/index.js';
import { DeliveryConfigurationSchema } from '../../packages/delivery/src/index.js';
import { InstallationBindingSchema } from '../../packages/installation/src/index.js';
import { canonical, RecoveryConfigurationSchema, type RecoveryConfiguration } from './archive.js';
import { replacementDispatcher } from './activation-dispatcher.js';
import { validateDocumentProviderEnvironments } from './document-provider.js';
import { SubscriptionWorkerConfigurationSchema } from '../../packages/subscription-worker/src/index.js';
import { assertSubscriptionActivationCurrent, assertSubscriptionEngineeringNarrowing, assertSubscriptionRunnerNarrowing, SubscriptionActivationEvidenceSchema } from './subscription-activation.js';
import { applySubscriptionRecoveryEngineeringCertificate } from '../provider-setup/subscription-recovery-schema.js';
import { readSubscriptionRecoveryPlan } from './subscription-recovery.js';
import { activationDigest } from './activation-state.js';

const absolute = z.string().max(4096).refine(path => isAbsolute(path) && resolve(path) === path && path !== '/' && !/[\x00-\x1f]/.test(path), 'Use a canonical absolute path');
const endpoint = z.string().refine(value => {
  try { const url = new URL(value); return url.protocol === 'http:' && url.hostname === '127.0.0.1' && Number(url.port) >= 1024 && Number(url.port) <= 65535 && url.origin === value; } catch { return false; }
}, 'Use an explicit http://127.0.0.1:<port> origin');
const serviceName = z.enum(['api', 'runner', 'workflow', 'realtime', 'harness', 'engineering', 'delivery']);
type ServiceName = z.infer<typeof serviceName>;
const environmentFiles = z.array(absolute).min(1).max(100).refine(files => new Set(files).size === files.length, 'Select each environment file once');
export const RecoveryConfigurationInputSchema = z.strictObject({
  sourceConfiguration: RecoveryConfigurationSchema, staged: absolute, binding: InstallationBindingSchema, bindingFile: absolute, webDistDirectory: absolute,
  replacementDatabaseUrl: z.string().min(1).max(8192), temporalAddress: z.string().regex(/^127\.0\.0\.1:[1-9][0-9]{0,4}$/), dispatcher: DispatcherBindingSchema,
  endpoints: z.strictObject({ api: endpoint, runner: endpoint, realtime: endpoint, harness: endpoint.optional() }),
  environmentFiles: z.strictObject({ api: environmentFiles, runner: environmentFiles, workflow: environmentFiles, realtime: environmentFiles, harness: environmentFiles.optional(), engineering: environmentFiles.optional(), delivery: environmentFiles.optional() }),
  subscription: SubscriptionActivationEvidenceSchema.optional(),
});
export type RecoveryConfigurationInput = z.infer<typeof RecoveryConfigurationInputSchema>;
const payloadSchema = z.strictObject({
  files: z.array(z.strictObject({ relativePath: z.string().regex(/^[a-z]+\.(?:environment|configuration)\.json$/), content: z.string().max(10_000_000) })).max(10),
  services: z.array(z.strictObject({ name: serviceName, packageName: z.string().regex(/^@coform\/[a-z-]+$/), environment: z.record(z.string(), z.string()) })).min(4).max(7),
  dispatcher: DispatcherBindingSchema,
});
export const CompiledRecoveryConfigurationSchema = payloadSchema.extend({ digest: z.string().regex(/^[a-f0-9]{64}$/) }).refine(value => value.digest === recoveryConfigurationDigest(value), 'Compiled configuration digest differs');
export type CompiledRecoveryConfiguration = z.infer<typeof CompiledRecoveryConfigurationSchema>;
export function recoveryConfigurationDigest(value: z.infer<typeof payloadSchema> & { digest?: string }): string { const { digest: _digest, ...payload } = value; return createHash('sha256').update(JSON.stringify(payloadSchema.parse(payload))).digest('hex'); }
const within = (parent: string, child: string) => child === parent || child.startsWith(parent + sep);
function sourceHostPath(source: RecoveryConfiguration, path: string): string {
  absolute.parse(path);
  const mount = source.mounts.find(entry => within(entry.runtimePath, path));
  const mapped = mount ? join(mount.hostPath, relative(mount.runtimePath, path)) : path;
  requireCondition(!source.roots.some(root => within(root.path, path)) || mapped === path, 'A path ambiguously names a captured host root and a different runtime mount');
  return mapped;
}
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
function requireCondition(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
function parse<T>(schema: z.ZodType<T>, value: unknown, label: string): T { const parsed = schema.safeParse(value); if (!parsed.success) throw new Error(`Invalid ${label}; private configuration values are withheld`); return parsed.data; }
function json(value: string | undefined, label: string): unknown { try { requireCondition(value, `Missing ${label}`); return JSON.parse(value); } catch { throw new Error(`Invalid ${label}; private configuration values are withheld`); } }
function environment(content: string): Record<string, string | undefined> {
  const keys = [...content.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map(match => match[1]);
  requireCondition(new Set(keys).size === keys.length && !content.includes('\0'), 'Ambiguous duplicate environment assignments are unsupported');
  return parseEnv(content);
}
export interface ConfigurationReadLimits { deadline: number; signal?: AbortSignal }
function checkLimits(limits?: ConfigurationReadLimits): void { if (limits?.signal?.aborted) throw new Error('Recovery configuration compilation was cancelled'); if (limits && Date.now() >= limits.deadline) throw new Error('Recovery configuration compilation exceeded its deadline'); }
async function readPrivate(path: string, limits?: ConfigurationReadLimits): Promise<string> {
  checkLimits(limits);
  await canonical(path, false);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat();
    requireCondition(before.isFile() && before.nlink === 1 && before.uid === process.getuid?.() && !(before.mode & 0o077) && before.size <= 5_000_000, 'Recovery configuration files must be private operator-owned bounded regular files');
    const content = await file.readFile({ encoding: 'utf8', ...(limits?.signal ? { signal: limits.signal } : {}) }); const after = await file.stat(); checkLimits(limits);
    requireCondition(before.size === after.size && before.ctimeMs === after.ctimeMs && before.mtimeMs === after.mtimeMs && Buffer.byteLength(content) === before.size, 'Configuration changed during recovery compilation');
    return content;
  } finally { await file.close(); }
}
async function requireEmptyNativeSessions(directory: string, limits: ConfigurationReadLimits): Promise<void> {
  for (const name of ['sessions', 'creations', 'worktrees', 'profiles']) {
    checkLimits(limits);
    const path = join(directory, name);
    try { await canonical(path, true); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    const entries = await opendir(path);
    try { requireCondition(await entries.read() === null, 'Native harness session, creation, worktree and account-profile recovery requires a dedicated physical identity migration; retained bytes cannot be activated by this profile'); } finally { await entries.close(); }
  }
}
function selectedDispatcher(current: Record<string, string>, source: RecoveryConfiguration): DispatcherBinding {
  const bindings = parse(DispatcherBindingsSchema, json(current['COFORM_DISPATCHER_BINDINGS'], 'current dispatcher bindings'), 'current dispatcher bindings');
  const binding = bindings.find(value => value.consumerId === current['COFORM_DISPATCHER_CONSUMER_ID']);
  requireCondition(binding && bindings.length === 1 && binding.namespace === source.temporal.namespace && current['TEMPORAL_NAMESPACE'] === binding.namespace && current['TEMPORAL_ADDRESS'] === source.temporal.address, 'Recover exactly one explicitly selected source dispatcher and Temporal target');
  return binding;
}

/** Read only the explicit current workflow selection; no tokens, target creation or configuration publication. */
export async function readRecoveryServiceEnvironment(sourceConfiguration: RecoveryConfiguration, files: string[], limits?: ConfigurationReadLimits): Promise<Record<string, string>> {
  checkLimits(limits);
  const source = parse(RecoveryConfigurationSchema, sourceConfiguration, 'source recovery configuration');
  const effective: ConfigurationReadLimits = { deadline: Math.min(limits?.deadline ?? Infinity, Date.now() + source.limits.timeoutMs), ...(limits?.signal ? { signal: limits.signal } : {}) };
  parse(environmentFiles, files, 'workflow environment selection');
  const current: Record<string, string> = {}; let bytes = 0;
  for (const path of files) {
    requireCondition(source.configuration.environment.includes(path), 'Selected service environment file was not declared in the source capture');
    const host = sourceHostPath(source, path);
    requireCondition(source.roots.some(root => root.components.includes('configuration') && within(root.path, host)), 'Selected workflow environment is outside captured configuration');
    const content = await readPrivate(host, effective); bytes += Buffer.byteLength(content);
    requireCondition(bytes <= Math.min(20_000_000, source.limits.maxBytes), 'Recovery configuration exceeds its aggregate byte limit');
    for (const [key, value] of Object.entries(environment(content))) {
      requireCondition(current[key] === undefined || current[key] === value, `Conflicting selected environment values for workflow:${key}`);
      if (value !== undefined) current[key] = value;
    }
  }
  return current;
}
export async function readRecoveryDispatcher(sourceConfiguration: RecoveryConfiguration, files: string[], limits?: ConfigurationReadLimits): Promise<DispatcherBinding> { return selectedDispatcher(await readRecoveryServiceEnvironment(sourceConfiguration, files, limits), sourceConfiguration); }

/** Read current stopped-source authority, compile once into an immutable private plan, and publish nothing. */
export async function compileRecoveryConfiguration(input: RecoveryConfigurationInput, operationLimits?: ConfigurationReadLimits): Promise<CompiledRecoveryConfiguration> {
  const options = parse(RecoveryConfigurationInputSchema, input, 'recovery configuration request');
  requireCondition(Boolean(options.sourceConfiguration.subscription) === Boolean(options.subscription), 'Subscription restoration requires the separately reviewed fresh-sign-in configuration protocol');
  const limits: ConfigurationReadLimits = { deadline: Math.min(operationLimits?.deadline ?? Infinity, Date.now() + options.sourceConfiguration.limits.timeoutMs), ...(operationLimits?.signal ? { signal: operationLimits.signal } : {}) }; checkLimits(limits);
  await canonical(options.webDistDirectory, true); await canonical(join(options.webDistDirectory, 'index.html'), false);
  const source = options.sourceConfiguration; const oldBinding = source.lifecycle?.binding;
  requireCondition(oldBinding && options.binding.installationId === oldBinding.installationId && options.binding.controlDirectory === oldBinding.controlDirectory && options.binding.controlIdentity === oldBinding.controlIdentity && options.binding.generationId !== oldBinding.generationId, 'Recovery requires a successor in the original external installation authority');
  requireCondition(dirname(options.bindingFile) === options.binding.controlDirectory && options.bindingFile !== source.lifecycle!.bindingFile && !within(options.staged, options.bindingFile), 'Use a new binding file in the original external control directory');
  requireCondition(!source.roots.some(root => within(root.path, options.staged) || within(options.staged, root.path) || within(root.path, options.bindingFile)), 'Staged configuration must be separate from source data and fencing authority');
  requireCondition(Number(options.temporalAddress.split(':')[1]) <= 65535, 'Replacement Temporal port is invalid');
  const endpoints = Object.values(options.endpoints).filter((value): value is string => value !== undefined);
  requireCondition(new Set(endpoints).size === endpoints.length, 'Replacement service endpoints must be distinct');
  requireCondition(endpoints.every(value => new URL(value).port !== options.temporalAddress.split(':')[1]), 'Temporal and application services cannot share a listen port');
  let database: URL; try { database = new URL(options.replacementDatabaseUrl); } catch { throw new Error('Replacement database URL is invalid'); }
  requireCondition(['postgres:', 'postgresql:'].includes(database.protocol) && database.hostname === '127.0.0.1' && /^coform_restore_[a-z0-9_]+$/.test(database.pathname.slice(1)) && decodeURIComponent(database.username) === source.database.user && database.password && !database.search && !database.hash, 'Use an explicit distinct local coform_restore_* database with the source database user');
  function hostPath(path: string): string {
    return sourceHostPath(source, path);
  }
  function remap(path: string, component?: string): string {
    const host = hostPath(path); const root = source.roots.find(entry => within(entry.path, host) && (!component || entry.components.some(kind => kind === component)));
    requireCondition(root, 'A configured durable path is outside the declared component capture');
    return join(options.staged, 'roots', root.id, relative(root.path, host));
  }
  const reads = new Map<string, Promise<string>>(); let bytesRead = 0;
  function readConfiguration(path: string): Promise<string> {
    const cached = reads.get(path); if (cached) return cached;
    const pending = readPrivate(path, limits).then(content => { bytesRead += Buffer.byteLength(content); requireCondition(bytesRead <= Math.min(20_000_000, source.limits.maxBytes), 'Recovery configuration exceeds its aggregate byte limit'); return content; });
    reads.set(path, pending); return pending;
  }
  const selected = new Map<ServiceName, Record<string, string>>(); const archived = new Map<ServiceName, Record<string, string>>();
  const knownPaths = new Set(["COFORM_DOCUMENT_PROVIDER_CONFIG", 'COFORM_ARTIFACT_DIR', 'COFORM_RUNNER_DATA_DIR', 'COFORM_HARNESS_CONFIG', 'COFORM_ENGINEERING_CONFIG', 'COFORM_DELIVERY_CONFIG', 'COFORM_OIDC_CONFIG', 'COFORM_INSTALLATION_CONTROL_DIRECTORY', 'COFORM_SUBSCRIPTION_CONFIG', 'COFORM_SUBSCRIPTION_DATA_DIR']);
  for (const name of serviceName.options) {
    const files = options.environmentFiles[name]; if (!files) continue;
    const current: Record<string, string> = {}; const prior: Record<string, string> = {};
    for (const path of files) {
      requireCondition(source.configuration.environment.includes(path), 'Selected service environment file was not declared in the source capture');
      const currentFile = environment(await readConfiguration(hostPath(path))); const oldFile = environment(await readConfiguration(remap(path, 'configuration')));
      for (const [key, value] of Object.entries(currentFile)) {
        requireCondition(current[key] === undefined || current[key] === value, `Conflicting selected environment values for ${name}:${key}`);
        requireCondition(!(/^COFORM_.*_(DIR|ROOT|PATH|CONFIG|DIRECTORY)$/.test(key) && !knownPaths.has(key)) && !['PGLITE_DATA_DIR', 'NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH'].includes(key), 'Unsupported environment path or process override in recovery configuration');
        requireCondition(key !== 'COFORM_SESSION_TOKENS' || equal(json(value, 'seed session tokens'), {}), 'Private-team recovery cannot restore seed session tokens');
        requireCondition(key !== 'COFORM_INSTALLATION_MAINTENANCE' || value !== 'true', 'Recovery services cannot inherit maintenance authority');
        if (value !== undefined) current[key] = value;
      }
      for (const [key, value] of Object.entries(oldFile)) {
        requireCondition(prior[key] === undefined || prior[key] === value, `Conflicting archived environment values for ${name}:${key}`); if (value !== undefined) prior[key] = value;
      }
    }
    if (current['COFORM_INSTALLATION_BINDING']) requireCondition(current['COFORM_INSTALLATION_BINDING'] === source.lifecycle!.bindingFile, 'Source service names a different installation binding');
    if (current['COFORM_INSTALLATION_CONTROL_DIRECTORY']) requireCondition(current['COFORM_INSTALLATION_CONTROL_DIRECTORY'] === oldBinding.controlDirectory, 'Source service names a different installation control directory');
    if (current['COFORM_INSTALLATION_PROFILE']) requireCondition(current['COFORM_INSTALLATION_PROFILE'] === 'private-team', 'Only the private-team recovery profile is supported');
    selected.set(name, current); archived.set(name, prior);
  }
  const api = selected.get('api')!; const runner = selected.get('runner')!; const workflow = selected.get('workflow')!;
  const subscriptionEnvironment: Record<string, string> = {};
  const engineeringSubscriptionEnvironment: Record<string, string> = {};
  if (options.subscription) {
    const evidence = options.subscription, reviewed = await readSubscriptionRecoveryPlan(evidence.recovery);
    requireCondition(reviewed.plan.request.staged === options.staged && activationDigest(reviewed.plan.sourceConfiguration) === activationDigest(source), 'Fresh subscription preparation belongs to another source or quarantine');
    requireCondition([...selected].every(([name, values]) => name === 'runner' || name === 'engineering' && evidence.engineering || !values['COFORM_SUBSCRIPTION_CONFIG'] && !values['COFORM_SUBSCRIPTION_DATA_DIR']), 'Subscription engineering recovery requires its separately reviewed fresh conformance certificate');
    requireCondition(runner['COFORM_SUBSCRIPTION_DATA_DIR'] === source.subscription!.credentialDirectory, 'Captured runner subscription store differs');
    const previous = parse(SubscriptionWorkerConfigurationSchema, json(runner['COFORM_SUBSCRIPTION_CONFIG'], 'captured runner subscription selection'), 'captured runner subscription selection');
    assertSubscriptionRunnerNarrowing(previous, evidence.runner.configuration);
    await assertSubscriptionActivationCurrent(evidence, { ...limits, maxEntities: source.limits.maxEntries, maxBytes: source.limits.maxBytes });
    subscriptionEnvironment['COFORM_SUBSCRIPTION_CONFIG'] = JSON.stringify(evidence.runner.configuration);
    subscriptionEnvironment['COFORM_SUBSCRIPTION_DATA_DIR'] = evidence.restoration.destination.directory;
    if (evidence.engineering) {
      const environment = selected.get('engineering');
      requireCondition(environment?.['COFORM_SUBSCRIPTION_DATA_DIR'] === source.subscription!.credentialDirectory, 'Captured engineering subscription store differs');
      const prior = parse(SubscriptionWorkerConfigurationSchema, json(environment!['COFORM_SUBSCRIPTION_CONFIG'], 'captured engineering subscription selection'), 'captured engineering subscription selection');
      assertSubscriptionEngineeringNarrowing(prior, evidence.engineering.prepared.configuration, evidence.engineering.certificate);
      engineeringSubscriptionEnvironment['COFORM_SUBSCRIPTION_CONFIG'] = JSON.stringify(evidence.engineering.prepared.configuration);
      engineeringSubscriptionEnvironment['COFORM_SUBSCRIPTION_DATA_DIR'] = evidence.restoration.destination.directory;
    }
  } else requireCondition([...selected.values()].every(values => !values['COFORM_SUBSCRIPTION_CONFIG'] && !values['COFORM_SUBSCRIPTION_DATA_DIR']), 'Subscription environment lacks explicit recovery authority');
  requireCondition(api['COFORM_INSTALLATION_PROFILE'] === 'private-team', 'Private-team API configuration is required');
  let sourceDatabase: URL; try { sourceDatabase = new URL(api['DATABASE_URL'] ?? ''); } catch { throw new Error('Source database URL is missing or invalid'); }
  requireCondition(['postgres:', 'postgresql:'].includes(sourceDatabase.protocol) && ['127.0.0.1', 'localhost', 'postgres'].includes(sourceDatabase.hostname) && sourceDatabase.pathname.slice(1) === source.database.name && decodeURIComponent(sourceDatabase.username) === source.database.user && !sourceDatabase.search && !sourceDatabase.hash && (sourceDatabase.hostname === 'postgres' || Number(sourceDatabase.port || 5432) === source.database.port), 'Current API database differs from the declared source database');
  const oidc = parse(OidcConfigurationSchema, json(api['COFORM_OIDC_CONFIG'], 'current OIDC configuration'), 'current OIDC configuration');
  const origin = new URL(api['WEB_ORIGIN'] ?? 'invalid:'); const redirect = new URL(oidc.redirectUri);
  requireCondition(origin.origin === api['WEB_ORIGIN'] && redirect.origin === origin.origin && redirect.pathname === '/api/auth/oidc/callback' && !redirect.search && !redirect.hash && !redirect.username && !redirect.password && new URL(oidc.issuer).protocol === 'https:', 'Current OIDC and web origin must retain their exact supported callback binding');
  requireCondition(origin.protocol === 'https:' ? api['COFORM_SECURE_COOKIES'] === 'true' : origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname), 'Private-team origin requires HTTPS and secure cookies outside loopback');
  validateDocumentProviderEnvironments(api, runner);
  requireCondition([...selected].every(([name, values]) => ['api', 'runner'].includes(name) || !values['COFORM_DOCUMENT_PROVIDER_CONFIG'] && !values['COFORM_DOCUMENT_OPENAI_API_KEY']), 'Scoped document provider authority belongs only to API and runner');
  const previous = selectedDispatcher(workflow, source); const dispatchers = [previous];
  requireCondition(equal(options.dispatcher, replacementDispatcher(previous, options.binding.generationId)), 'Replacement dispatcher differs from the exact successor generation');
  requireCondition(equal(parse(DispatcherBindingsSchema, json(api['COFORM_DISPATCHER_BINDINGS'], 'API dispatcher bindings'), 'API dispatcher bindings'), dispatchers), 'API and workflow dispatcher bindings differ');
  const files: CompiledRecoveryConfiguration['files'] = [];
  const services: CompiledRecoveryConfiguration['services'] = [];
  const tokens = Object.fromEntries(['service', 'harness', 'engineering', 'delivery'].map(kind => [kind, randomBytes(32).toString('base64url')]));
  const base = { NODE_ENV: 'production', COFORM_INSTALLATION_PROFILE: 'private-team', COFORM_INSTALLATION_BINDING: options.bindingFile, COFORM_INSTALLATION_CONTROL_DIRECTORY: options.binding.controlDirectory };
  const copy = (environment: Record<string, string>, keys: string[]) => Object.fromEntries(keys.filter(key => environment[key] !== undefined).map(key => [key, environment[key]!]));
  const add = (name: ServiceName, environment: Record<string, string>) => {
    const packageName = `@coform/${name === 'workflow' || name === 'engineering' || name === 'delivery' ? `${name}-worker` : name}`;
    const result = { ...base, ...environment }; services.push({ name, packageName, environment: result }); files.push({ relativePath: `${name}.environment.json`, content: JSON.stringify(result, null, 2) + '\n' });
  };
  const configurationFile = (name: ServiceName, value: unknown) => {
    const relativePath = `${name}.configuration.json`; files.push({ relativePath, content: JSON.stringify(value, null, 2) + '\n' }); return join(options.staged, 'activation-configuration', relativePath);
  };
  const apiEnvironment: Record<string, string> = { ...copy(api, ['COFORM_DOCUMENT_PROVIDER_CONFIG', 'WEB_ORIGIN', 'COFORM_OIDC_CONFIG', 'COFORM_SECURE_COOKIES', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'COFORM_EXECUTION_LIMITS']), WEB_DIST_DIR: options.webDistDirectory, DATABASE_URL: options.replacementDatabaseUrl, COFORM_ARTIFACT_DIR: remap(api['COFORM_ARTIFACT_DIR'] ?? '', 'artifacts'), COFORM_SERVICE_TOKEN: tokens['service']!, API_HOST: '127.0.0.1', API_PORT: new URL(options.endpoints.api).port, COFORM_RUNNER_URL: options.endpoints.runner, TEMPORAL_ADDRESS: options.temporalAddress, TEMPORAL_NAMESPACE: options.dispatcher.namespace, COFORM_DISPATCHER_BINDINGS: JSON.stringify([options.dispatcher]) };
  if (api['COFORM_EXECUTION_LIMITS']) parse(ExecutionLimitsSchema, json(api['COFORM_EXECUTION_LIMITS'], 'execution limits'), 'execution limits');
  if (api['COFORM_GITHUB_SOURCES']) {
    const sources = parse(GitHubSourceConfigurationSchema, json(api['COFORM_GITHUB_SOURCES'], 'current GitHub sources'), 'current GitHub sources');
    apiEnvironment['COFORM_GITHUB_SOURCES'] = api['COFORM_GITHUB_SOURCES'];
    for (const binding of sources.bindings) { const credential = api[binding.credentialEnv]; requireCondition(!binding.enabled || credential?.trim(), 'Enabled current GitHub source lacks its explicitly selected credential'); if (credential) apiEnvironment[binding.credentialEnv] = credential; }
  }
  for (const name of ['harness', 'engineering', 'delivery'] as const) {
    const paths = source.configuration[name]; const environment = selected.get(name);
    requireCondition(paths.length <= 1 && Boolean(paths.length) === Boolean(environment), 'Each installed optional worker requires exactly one configuration and explicit service environment selection');
    if (!paths.length) { requireCondition(!api[`COFORM_${name.toUpperCase()}_CONFIG`] && !(name === 'delivery' && api['COFORM_DELIVERY_BINDINGS']) && !(name === 'harness' && (api['COFORM_HARNESS_URL'] || options.endpoints.harness)), 'An API-configured worker cannot be omitted from recovery'); continue; }
    const path = paths[0]!; requireCondition(environment![`COFORM_${name.toUpperCase()}_CONFIG`] === path, 'Worker environment must select its exact declared configuration file');
    const current = json(await readConfiguration(hostPath(path)), `${name} worker configuration`); const prior = json(await readConfiguration(remap(path, 'configuration')), `archived ${name} worker configuration`);
    if (name === 'harness') {
      const configured = parse(HarnessConfigurationSchema, current, 'harness configuration'); const archivedConfig = parse(HarnessConfigurationSchema, prior, 'archived harness configuration');
      const identity = ({ authority: _authority, host: _host, port: _port, ...rest }: z.infer<typeof HarnessConfigurationSchema>) => rest;
      requireCondition(equal(identity(configured), identity(archivedConfig)) && options.endpoints.harness, 'Harness physical configuration changed or its replacement endpoint is missing');
      await requireEmptyNativeSessions(hostPath(configured.directory), limits); await requireEmptyNativeSessions(remap(configured.directory, 'harness'), limits);
      const value = { ...configured, directory: remap(configured.directory, 'harness'), projects: configured.projects.map(project => ({ ...project, rootPath: remap(project.rootPath, 'repositories') })), authority: { url: options.endpoints.api, token: tokens['harness']! }, host: '127.0.0.1', port: Number(new URL(options.endpoints.harness).port) };
      apiEnvironment['COFORM_HARNESS_URL'] = options.endpoints.harness; apiEnvironment['COFORM_HARNESS_TOKEN'] = tokens['harness']!;
      add(name, { COFORM_HARNESS_CONFIG: configurationFile(name, value) });
    } else if (name === 'engineering') {
      let configured = parse(EngineeringWorkerConfigSchema, current, 'engineering configuration');
      requireCondition(equal(configured, parse(EngineeringWorkerConfigSchema, prior, 'archived engineering configuration')) && configured.installationId === source.installationId, 'Engineering worker identity, physical paths or revision changed since capture');
      let metadata = parse(EngineeringConfigurationSchema, json(api['COFORM_ENGINEERING_CONFIG'], 'API engineering metadata'), 'API engineering metadata');
      requireCondition(equal(metadata, parse(EngineeringConfigurationSchema, json(archived.get('api')!['COFORM_ENGINEERING_CONFIG'], 'archived engineering metadata'), 'archived engineering metadata')), 'Engineering API binding changed since capture');
      for (const repository of metadata.repositories) requireCondition(configured.repositories.some(bound => bound.id === repository.id && bound.revision === repository.revision && bound.baseCommit === repository.baseCommit && equal(bound.scope, repository.scope)), 'Engineering metadata and physical repository bindings differ');
      if (options.subscription?.engineering) {
        const transformed = applySubscriptionRecoveryEngineeringCertificate({ certificate: options.subscription.engineering.certificate, configuration: metadata, worker: configured });
        configured = transformed.worker; metadata = transformed.configuration;
        requireCondition(configured.providers?.every(entry => !('authentication' in entry.provider) || entry.runtimeId === options.subscription!.engineering!.certificate.runtime.id), 'Every recovered subscription engineering provider requires its exact fresh certificate');
      } else requireCondition(!configured.providers?.some(entry => 'authentication' in entry.provider), 'Subscription engineering provider lacks its fresh recovery certificate');
      const paid = configured.providers?.some(entry => !('authentication' in entry.provider));
      requireCondition(!paid || environment!['COFORM_ENGINEERING_OPENAI_API_KEY']?.trim(), 'Engineering provider requires its explicitly selected current credential');
      const value = { ...configured, dataRoot: remap(configured.dataRoot, 'engineering'), candidateJournalRoot: remap(configured.candidateJournalRoot, 'engineering'), repositories: configured.repositories.map(repository => ({ ...repository, rootPath: remap(repository.rootPath, 'repositories'), effectLockPath: remap(repository.effectLockPath, 'engineering') })) };
      apiEnvironment['COFORM_ENGINEERING_CONFIG'] = options.subscription?.engineering ? JSON.stringify(metadata) : api['COFORM_ENGINEERING_CONFIG']!; apiEnvironment['COFORM_ENGINEERING_SERVICE_TOKEN'] = tokens['engineering']!;
      add(name, { COFORM_API_URL: options.endpoints.api, COFORM_ENGINEERING_SERVICE_TOKEN: tokens['engineering']!, COFORM_ENGINEERING_CONFIG: configurationFile(name, value), ...(paid ? copy(environment!, ['COFORM_ENGINEERING_OPENAI_API_KEY']) : {}), ...engineeringSubscriptionEnvironment });
    } else {
      const configured = parse(DeliveryWorkerConfigSchema, current, 'delivery configuration'); requireCondition(equal(configured, parse(DeliveryWorkerConfigSchema, prior, 'archived delivery configuration')), 'Delivery worker identity, physical paths or revision changed since capture');
      const metadata = parse(DeliveryConfigurationSchema, json(api['COFORM_DELIVERY_BINDINGS'], 'API delivery metadata'), 'API delivery metadata');
      requireCondition(equal(metadata, parse(DeliveryConfigurationSchema, json(archived.get('api')!['COFORM_DELIVERY_BINDINGS'], 'archived delivery metadata'), 'archived delivery metadata')), 'Delivery API binding changed since capture');
      for (const repository of metadata.repositories) requireCondition(configured.repositories.some(bound => bound.id === repository.id && bound.revision === repository.revision && equal(bound.scope, repository.scope)), 'Delivery metadata and physical repository bindings differ');
      for (const target of metadata.environments) requireCondition(configured.environments.some(bound => bound.id === target.id && bound.revision === target.revision && equal(bound.scope, target.scope) && bound.verificationProfileDigest === target.verificationProfileDigest && bound.policyVersion === target.policyVersion && bound.planRevision === target.planRevision && equal(bound.requirementVersions, target.requirementVersions)), 'Delivery metadata and physical environment bindings differ');
      const previewOrigin = `http://${configured.preview.host}:${configured.preview.port}`; requireCondition(!metadata.previewOrigin || metadata.previewOrigin === previewOrigin, 'Delivery preview origin and worker binding differ');
      const value = { ...configured, dataRoot: remap(configured.dataRoot, 'delivery'), ...(configured.engineeringJournalRoot ? { engineeringJournalRoot: remap(configured.engineeringJournalRoot, 'engineering') } : {}), repositories: configured.repositories.map(repository => ({ ...repository, rootPath: remap(repository.rootPath, 'repositories'), ...(repository.effectLockPath ? { effectLockPath: remap(repository.effectLockPath) } : {}) })), environments: configured.environments.map(target => ({ ...target, rootPath: remap(target.rootPath, 'delivery') })) };
      apiEnvironment['COFORM_DELIVERY_BINDINGS'] = JSON.stringify({ ...metadata, previewOrigin }); apiEnvironment['COFORM_DELIVERY_SERVICE_TOKEN'] = tokens['delivery']!;
      add(name, { COFORM_API_URL: options.endpoints.api, COFORM_DELIVERY_SERVICE_TOKEN: tokens['delivery']!, COFORM_DELIVERY_CONFIG: configurationFile(name, value) });
    }
  }
  add('api', apiEnvironment);
  add('runner', { ...copy(runner, ['COFORM_DOCUMENT_PROVIDER_CONFIG', 'COFORM_DOCUMENT_OPENAI_API_KEY', 'OPENAI_API_KEY', 'OPENAI_MODEL']), ...subscriptionEnvironment, COFORM_API_URL: options.endpoints.api, COFORM_SERVICE_TOKEN: tokens['service']!, COFORM_RUNNER_DATA_DIR: remap(runner['COFORM_RUNNER_DATA_DIR'] ?? '', 'runner'), COFORM_RUNNER_HOST: '127.0.0.1', COFORM_RUNNER_PORT: new URL(options.endpoints.runner).port });
  add('workflow', { COFORM_API_URL: options.endpoints.api, COFORM_RUNNER_URL: options.endpoints.runner, COFORM_SERVICE_TOKEN: tokens['service']!, TEMPORAL_ADDRESS: options.temporalAddress, TEMPORAL_NAMESPACE: options.dispatcher.namespace, COFORM_DISPATCHER_BINDINGS: JSON.stringify([options.dispatcher]), COFORM_DISPATCHER_CONSUMER_ID: options.dispatcher.consumerId });
  add('realtime', { COFORM_API_URL: options.endpoints.api, COFORM_SERVICE_TOKEN: tokens['service']!, WEB_ORIGIN: api['WEB_ORIGIN']!, REALTIME_HOST: '127.0.0.1', REALTIME_PORT: new URL(options.endpoints.realtime).port });
  const payload = payloadSchema.parse({ files, services, dispatcher: options.dispatcher });
  checkLimits(limits);
  return { ...payload, digest: recoveryConfigurationDigest(payload) };
}
