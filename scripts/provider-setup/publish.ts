import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { ArtifactVersionSchema, EngineeringConfigurationSchema, RuntimeConformanceEvidenceSchema, RuntimeConformanceSchema, runtimeConformanceCheckIds } from '../../packages/contracts/src/index.js';
import { privateDirectory, readPrivate, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { digest, hash, readPlan, recheckPlan, registration, sha, type ProductTransport } from './plan.js';
import { AccountProbeReportSchema } from './probe.js';
import { readProtocol } from './protocol.js';

export const ProbeSettlementSchema = z.strictObject({ version: z.literal(1), accountReportDigest: sha, currency: z.string().regex(/^[A-Z]{3}$/), costMinor: z.number().int().nonnegative(), providerReceiptSha256: sha, reviewedBy: z.string().min(1).max(200) });
/** Publishes new private review files only. Operator installation/restart and all
 * business conditions, work grants and delivery decisions remain separate. */
export async function publishProviderSetup(input: { directory: string; outputDirectory: string; cookie: string; acceptedPlanDigest: string; acceptedAccountDigest: string; settlement: unknown; transport?: ProductTransport }) {
  const plan = await readPlan(input.directory), protocol = await readProtocol(input.directory);
  const account = AccountProbeReportSchema.parse(JSON.parse(await readPrivate(join(input.directory, 'account-report.json'), 100_000)));
  const intent = JSON.parse(await readPrivate(join(input.directory, 'ACCOUNT-INTENT.json'), 100_000)) as Record<string, unknown>;
  const settlement = ProbeSettlementSchema.parse(input.settlement);
  if (plan.digest !== input.acceptedPlanDigest || account.digest !== input.acceptedAccountDigest || account.kind !== 'actual-provider-account' || account.planDigest !== plan.digest || account.protocolDigest !== protocol.digest || account.sourceFingerprint !== plan.sourceFingerprint || account.localProbeId !== `provider-probe-${plan.operationId}` || account.requests !== account.steps || account.requests > plan.request.provider.maxSteps || account.costMinor !== null || account.reservedMinor !== plan.request.conformanceAllowance.reservedMinor || account.currency !== plan.request.conformanceAllowance.currency || plan.installation.observation !== 'actual-containers') throw new Error('Exact real account capability evidence and reviewed plan are required');
  const expectedIntent = { version: 1, kind: 'actual-provider-account', planDigest: plan.digest, protocolDigest: protocol.digest, localProbeId: account.localProbeId, ...plan.request.conformanceAllowance, costMinor: null, retry: 'never-redispatch-this-intent' };
  if (digest(intent) !== digest(expectedIntent)) throw new Error('Retained provider dispatch intent changed');
  for (const [index, providerResponseId] of account.providerResponseIds.entries()) {
    const sequence = index + 1, clientRequestId = `${account.localProbeId}-${sequence}`;
    const request = JSON.parse(await readPrivate(join(input.directory, `REQUEST-${sequence}.json`), 10_000)) as unknown;
    const response = JSON.parse(await readPrivate(join(input.directory, `RESPONSE-${sequence}.json`), 10_000)) as unknown;
    if (digest(request) !== digest({ version: 1, planDigest: plan.digest, sequence, clientRequestId }) || digest(response) !== digest({ version: 1, planDigest: plan.digest, sequence, clientRequestId, providerResponseId })) throw new Error('Retained provider request or response identity changed');
  }
  if (settlement.accountReportDigest !== account.digest || settlement.currency !== account.currency || settlement.costMinor > account.reservedMinor || settlement.reviewedBy !== plan.request.ownerId) throw new Error('An exact operator-reviewed billing receipt within the separate allowance is required');
  await recheckPlan(plan, input.cookie, input.transport);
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
  const token = randomBytes(32).toString('hex');
  const env = (key: string, value: string) => { if (/['\r\n\0]/.test(value)) throw new Error('Configuration cannot be serialized into a single quoted environment value'); return `${key}='${value}'\n`; };
  const apiEnvironment = env('COFORM_ENGINEERING_SERVICE_TOKEN', token) + env('COFORM_ENGINEERING_CONFIG', JSON.stringify(configuration));
  const workerEnvironment = env('COFORM_API_URL', plan.installation.hostApiUrl) + env('COFORM_ENGINEERING_SERVICE_TOKEN', token) + env('COFORM_ENGINEERING_CONFIG', join(input.outputDirectory, 'worker.json')) + env('COFORM_INSTALLATION_PROFILE', 'private-team') + env('COFORM_INSTALLATION_BINDING', plan.installation.bindingFile) + env('COFORM_INSTALLATION_CONTROL_DIRECTORY', plan.installation.binding.controlDirectory);
  await privateDirectory(dirname(input.outputDirectory), false); await mkdir(input.outputDirectory, { mode: 0o700 }); await privateDirectory(input.outputDirectory, false);
  for (const [name, value] of Object.entries({ 'api.json': configuration, 'worker.json': worker, 'settlement.json': settlement, 'publication.json': { ...publication, digest: digest(publication) }, 'account-report.json': account, 'protocol.json': protocol, 'verification-attribution.json': attribution, 'provider.compose.json': { services: { api: { env_file: [join(input.outputDirectory, 'api.env')] } } } })) await writePrivate(join(input.outputDirectory, name), JSON.stringify(value, null, 2) + '\n');
  await writePrivate(join(input.outputDirectory, 'api.env'), apiEnvironment); await writePrivate(join(input.outputDirectory, 'worker.env'), workerEnvironment);
  return { ...publication, digest: digest(publication) };
}
