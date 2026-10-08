import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { z } from 'zod';
import { ArtifactVersionSchema, EngineeringConfigurationSchema, RuntimeConformanceEvidenceSchema, RuntimeConformanceSchema, runtimeConformanceCheckIds } from '../../packages/contracts/src/index.js';
import { privateDirectory, readPrivate, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { digest, hash } from './plan.js';
import { finalProbeText } from './probe.js';
import { SubscriptionAccountReportSchema, subscriptionIntent } from './subscription-probe.js';
import { readSubscriptionPlan, recheckSubscriptionPlan, subscriptionRegistration, type SubscriptionEngineeringPlan } from './subscription-plan.js';
import { readSubscriptionProtocol } from './subscription-protocol.js';

/** Formatting only. Synthetic tests use this without invoking publication or
 * claiming account evidence. The publisher below enforces all live gates. */
export function assembleSubscriptionPublication(input: { plan: Pick<SubscriptionEngineeringPlan, 'operationId' | 'request' | 'installation' | 'prepared' | 'digest'>; account: z.infer<typeof SubscriptionAccountReportSchema>; protocol: { digest: string }; outputDirectory: string; token: string }) {
  const { plan, account, protocol } = input;
  if (!/^[a-f0-9]{64}$/.test(input.token) || resolve(input.outputDirectory) !== input.outputDirectory) throw new Error('Explicit private publication identity required');
  const conformanceId = `conformance-${plan.operationId}`, { repository, runtime, worker } = subscriptionRegistration(plan.request, conformanceId, true);
  const checks = runtimeConformanceCheckIds.map(id => ({ id, result: 'passed' as const }));
  const attribution = { version: 1, authentication: 'chatgpt-plan', accountDigest: account.digest, protocolDigest: protocol.digest,
    localProbeId: account.localProbeId, providerResponseIds: account.providerResponseIds, monetaryUsage: 'unmeasured', planAllowance: 'unreported', checks: [
      { id: 'deny-before-effect', protocol: 'Exact broker path, read digest, current account and consent refusal', account: 'Current owner, agent, connection and prepared declaration checked before each request and memory edit' },
      { id: 'filesystem-boundary', protocol: 'Actual protected broker, checkpoint and disposable Git supervisor tests', account: 'One memory-only synthetic file; no real source or filesystem was exposed' },
      { id: 'network-boundary', protocol: 'Fixed public Responses/catalog origins, redirect refusal, no other tools or paid fallback', account: 'Account-specific catalog and namespaced read/apply requests only; no OS egress-isolation claim' },
      { id: 'cancellation', protocol: 'Injected interrupted streams and cancelled real broker supervisor; no replay', account: 'Live cancellation not rehearsed; local deadline abort only, remote usage may remain unknown' },
      { id: 'session-reconciliation', protocol: 'Durable attempts/checkpoints and new-worker replay refusal', account: 'Standalone durable probe intent cannot redispatch; no live response resume was attempted' },
      { id: 'usage-semantics', protocol: 'Missing usage retained as unknown; subscription is not an API monetary reservation', account: 'Observed token totals; no zero-cost, billing settlement or remaining-plan-allowance claim' },
    ] };
  const evidenceBody = JSON.stringify(RuntimeConformanceEvidenceSchema.parse({ runtimeId: runtime.id, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', profileVersion: runtime.profileVersion, provider: runtime.provider, executionSource: 'actual-provider-session', sessionRef: `subscription-responses-${account.responseIdsDigest}`, checks }));
  const evidence = ArtifactVersionSchema.parse({ id: `${conformanceId}-evidence`, scope: plan.request.scope, revision: 1, sourceRevision: 1, digest: hash(evidenceBody), body: evidenceBody,
    mediaType: 'application/vnd.coform.runtime-conformance+json', createdBy: { id: plan.request.ownerId, kind: 'human' }, createdAt: account.observedAt, audience: [plan.request.ownerId, plan.request.agentId], durable: true });
  const record = RuntimeConformanceSchema.parse({ id: conformanceId, scope: plan.request.scope, runtimeId: runtime.id, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', profileVersion: runtime.profileVersion,
    provider: runtime.provider, testedCapabilities: runtime.capabilities, checks, evidenceArtifactIds: [evidence.id], observedAt: account.observedAt, expiresAt: new Date(Date.parse(account.observedAt) + 7 * 86_400_000).toISOString(), recordedBy: evidence.createdBy });
  const configuration = EngineeringConfigurationSchema.parse({ repositories: [repository], runtimes: [runtime], conformance: [{ record, evidence: [evidence] }] });
  const body = { version: 1, planDigest: plan.digest, accountDigest: account.digest, protocolDigest: protocol.digest, attributionDigest: digest(attribution), configurationDigest: digest(configuration), workerDigest: digest(worker), preparedDeclarationDigest: plan.prepared.configurationDigest, costMinor: null, planAllowance: 'unreported', businessAcceptance: 'none', installed: false };
  const publication = { ...body, digest: digest(body) };
  const env = (key: string, value: string) => { if (/['\r\n\0]/.test(value)) throw new Error('Environment value cannot be encoded safely'); return `${key}='${value}'\n`; };
  const apiEnvironment = env('COFORM_ENGINEERING_SERVICE_TOKEN', input.token) + env('COFORM_ENGINEERING_CONFIG', JSON.stringify(configuration));
  const workerEnvironment = env('COFORM_API_URL', plan.installation.hostApiUrl) + env('COFORM_ENGINEERING_SERVICE_TOKEN', input.token) + env('COFORM_ENGINEERING_CONFIG', join(input.outputDirectory, 'worker.json')) + env('COFORM_INSTALLATION_PROFILE', 'private-team') + env('COFORM_INSTALLATION_BINDING', plan.installation.bindingFile) + env('COFORM_INSTALLATION_CONTROL_DIRECTORY', plan.installation.binding.controlDirectory);
  const json = { 'api.json': configuration, 'worker.json': worker, 'publication.json': publication, 'account-report.json': account, 'protocol.json': protocol, 'verification-attribution.json': attribution,
    'subscription-binding.json': { preparedDirectory: plan.request.preparedSubscriptionDirectory, ...plan.prepared, connection: plan.request.provider.connection },
    'subscription-engineering.compose.json': { services: { api: { env_file: [join(input.outputDirectory, 'api.env')] } } } };
  const files: Record<string, string> = { ...Object.fromEntries(Object.entries(json).map(([name, value]) => [name, JSON.stringify(value, null, 2) + '\n'])), 'api.env': apiEnvironment, 'worker.env': workerEnvironment };
  return { configuration, worker, publication, files };
}
export async function publishSubscriptionEngineering(input: { directory: string; outputDirectory: string; cookie: string; acceptedPlanDigest: string; acceptedAccountDigest: string }) {
  const plan = await readSubscriptionPlan(input.directory), protocol = await readSubscriptionProtocol(input.directory);
  const account = SubscriptionAccountReportSchema.parse(JSON.parse(await readPrivate(join(input.directory, 'account-report.json'), 100_000)));
  if (plan.digest !== input.acceptedPlanDigest || account.digest !== input.acceptedAccountDigest || account.kind !== 'actual-subscription-account' || account.planDigest !== plan.digest || account.protocolDigest !== protocol.digest || account.sourceFingerprint !== plan.sourceFingerprint || account.localProbeId !== `subscription-probe-${plan.operationId}` || digest(account.connection) !== digest(plan.request.provider.connection) || account.requests > plan.request.provider.maxSteps || account.sourceDigest !== hash(finalProbeText) || plan.installation.observation !== 'actual-containers' || plan.authObservation !== 'actual-local') throw new Error('Exact actual subscription account capability evidence and reviewed plan are required');
  const intent = JSON.parse(await readPrivate(join(input.directory, 'ACCOUNT-INTENT.json'), 100_000)) as unknown;
  if (digest(intent) !== digest(subscriptionIntent(plan, protocol.digest, 'actual-subscription-account'))) throw new Error('Retained subscription probe intent changed');
  let inputTokens = 0, outputTokens = 0;
  for (const [index, responseId] of account.providerResponseIds.entries()) {
    const sequence = index + 1;
    const request = JSON.parse(await readPrivate(join(input.directory, `REQUEST-${sequence}.json`), 10_000)) as unknown;
    const started = JSON.parse(await readPrivate(join(input.directory, `OBSERVATION-${sequence}-started.json`), 10_000)) as unknown;
    const completed = JSON.parse(await readPrivate(join(input.directory, `OBSERVATION-${sequence}-completed.json`), 10_000)) as { inputTokens?: number; outputTokens?: number };
    if (digest(request) !== digest({ version: 1, planDigest: plan.digest, sequence, localProbeId: account.localProbeId }) || digest(started) !== digest({ version: 1, planDigest: plan.digest, requestIndex: sequence, responseId, status: 'started', costMinor: null }) || !Number.isSafeInteger(completed.inputTokens) || !Number.isSafeInteger(completed.outputTokens) || completed.inputTokens! < 0 || completed.outputTokens! < 0 || digest(completed) !== digest({ version: 1, planDigest: plan.digest, requestIndex: sequence, responseId, status: 'completed', inputTokens: completed.inputTokens, outputTokens: completed.outputTokens, costMinor: null })) throw new Error('Retained subscription response provenance changed');
    inputTokens += completed.inputTokens!; outputTokens += completed.outputTokens!;
  }
  if (inputTokens !== account.inputTokens || outputTokens !== account.outputTokens) throw new Error('Subscription token observations differ from retained responses');
  await recheckSubscriptionPlan(plan, input.cookie);
  const assembled = assembleSubscriptionPublication({ plan, account, protocol, outputDirectory: input.outputDirectory, token: randomBytes(32).toString('hex') });
  await privateDirectory(dirname(input.outputDirectory), false); await mkdir(input.outputDirectory, { mode: 0o700 }); await privateDirectory(input.outputDirectory, false);
  for (const [name, body] of Object.entries(assembled.files)) await writePrivate(join(input.outputDirectory, name), body);
  return assembled.publication;
}
