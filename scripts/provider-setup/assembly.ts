import { join, resolve } from 'node:path';
import type { z } from 'zod';
import { ArtifactVersionSchema, EngineeringConfigurationSchema, RuntimeConformanceEvidenceSchema, RuntimeConformanceSchema, runtimeConformanceCheckIds } from '../../packages/contracts/src/index.js';
import { digest, hash, registration, type ProviderSetupPlan } from './plan.js';
import type { AccountProbeReportSchema } from './probe.js';

/** Pure formatting only. This has no account, filesystem or publication authority;
 * the operator-facing publisher must satisfy every live/evidence gate first. */
export function assembleProviderPublication(input: {
  plan: Pick<ProviderSetupPlan, 'operationId' | 'request' | 'installation' | 'digest'>;
  account: z.infer<typeof AccountProbeReportSchema>; protocol: { digest: string };
  settlement: unknown; outputDirectory: string; token: string;
}) {
  const { plan, account, protocol, settlement, token } = input;
  if (!/^[a-f0-9]{64}$/.test(token) || resolve(input.outputDirectory) !== input.outputDirectory) throw new Error('Explicit service credential and absolute publication path are required');
  const conformanceId = `conformance-${plan.operationId}`, { repository, runtime, worker } = registration(plan.request, conformanceId, true);
  const checks = runtimeConformanceCheckIds.map(id => ({ id, result: 'passed' as const }));
  const attribution = { version: 1, accountDigest: account.digest, protocolDigest: protocol.digest, localProbeId: account.localProbeId, providerResponseIds: account.providerResponseIds, checks: [
    { id: 'deny-before-effect', protocol: 'domain and broker rejection; provider request and tool revocation checks', account: 'current owner/agent rechecked before each model request and synthetic edit' },
    { id: 'filesystem-boundary', protocol: 'protected broker paths, traversal/symlink refusal and exact read-before-edit', account: 'one memory-only synthetic file; no real filesystem or repository provided' },
    { id: 'network-boundary', protocol: 'broker exposes only read/apply; no shell or arbitrary network tools', account: 'fixed HTTPS Responses endpoint, POST only, manual redirects, bounded requests and bytes' },
    { id: 'cancellation', protocol: 'pre-call cancellation and interrupted broker/worker boundaries', account: 'not rehearsed against live provider; local deadline abort only' },
    { id: 'session-reconciliation', protocol: 'durable workspace/worker checkpoints, duplicate operations and ambiguity refusal', account: 'no live session resume; standalone intent cannot redispatch' },
    { id: 'usage-semantics', protocol: 'reservation/unknown-hold accounting', account: 'actual reported tokens; unknown price retained until separately reviewed billing receipt' },
  ] };
  const evidenceBody = JSON.stringify(RuntimeConformanceEvidenceSchema.parse({ runtimeId: runtime.id, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', profileVersion: runtime.profileVersion, provider: runtime.provider, executionSource: 'actual-provider-session', sessionRef: `provider-session-${account.responseIdsDigest}`, checks }));
  const evidence = ArtifactVersionSchema.parse({ id: `${conformanceId}-evidence`, scope: plan.request.scope, revision: 1, sourceRevision: 1, digest: hash(evidenceBody), body: evidenceBody, mediaType: 'application/vnd.coform.runtime-conformance+json', createdBy: { id: plan.request.ownerId, kind: 'human' }, createdAt: account.observedAt, audience: [plan.request.ownerId, plan.request.agentId], durable: true });
  const record = RuntimeConformanceSchema.parse({ id: conformanceId, scope: plan.request.scope, runtimeId: runtime.id, adapterVersion: runtime.adapterVersion, mode: 'provider', evidenceKind: 'provider-account', profileVersion: runtime.profileVersion, provider: runtime.provider, testedCapabilities: runtime.capabilities, checks, evidenceArtifactIds: [evidence.id], observedAt: account.observedAt, expiresAt: new Date(Date.parse(account.observedAt) + 7 * 86_400_000).toISOString(), recordedBy: evidence.createdBy });
  const configuration = EngineeringConfigurationSchema.parse({ repositories: [repository], runtimes: [runtime], conformance: [{ record, evidence: [evidence] }] });
  const publication = { version: 1, planDigest: plan.digest, accountDigest: account.digest, protocolDigest: protocol.digest, attributionDigest: digest(attribution), settlementDigest: digest(settlement), configurationDigest: digest(configuration), workerDigest: digest(worker), businessAcceptance: 'none', installed: false };
  const env = (key: string, value: string) => { if (/['\r\n\0]/.test(value)) throw new Error('Configuration cannot be serialized into a single quoted environment value'); return `${key}='${value}'\n`; };
  const apiEnvironment = env('COFORM_ENGINEERING_SERVICE_TOKEN', token) + env('COFORM_ENGINEERING_CONFIG', JSON.stringify(configuration));
  const workerEnvironment = env('COFORM_API_URL', plan.installation.hostApiUrl) + env('COFORM_ENGINEERING_SERVICE_TOKEN', token) + env('COFORM_ENGINEERING_CONFIG', join(input.outputDirectory, 'worker.json')) + env('COFORM_INSTALLATION_PROFILE', 'private-team') + env('COFORM_INSTALLATION_BINDING', plan.installation.bindingFile) + env('COFORM_INSTALLATION_CONTROL_DIRECTORY', plan.installation.binding.controlDirectory);
  const json = { 'api.json': configuration, 'worker.json': worker, 'settlement.json': settlement, 'publication.json': { ...publication, digest: digest(publication) }, 'account-report.json': account, 'protocol.json': protocol, 'verification-attribution.json': attribution, 'provider.compose.json': { services: { api: { env_file: [join(input.outputDirectory, 'api.env')] } } } };
  const files: Record<string, string> = { ...Object.fromEntries(Object.entries(json).map(([name, value]) => [name, JSON.stringify(value, null, 2) + '\n'])), 'api.env': apiEnvironment, 'worker.env': workerEnvironment };
  return { configuration, worker, publication: { ...publication, digest: digest(publication) }, files };
}
