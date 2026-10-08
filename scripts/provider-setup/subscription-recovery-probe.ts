import { join } from 'node:path';
import { ContextManifestSchema, EngineeringBrokerActionSchema } from '../../packages/contracts/src/index.js';
import { createSubscriptionRuntimes, type SubscriptionResponseObservation } from '../../packages/runtime-subscription/src/index.js';
import { writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { digest, hash } from './plan.js';
import { finalProbeText, initialProbeText, probePath } from './probe.js';
import { SubscriptionAccountReportSchema } from './subscription-probe.js';
import { readSubscriptionProtocolForPlan, verifySubscriptionProtocolForPlan } from './subscription-protocol.js';
import { readSubscriptionRecoveryEngineeringPlan, recheckSubscriptionRecoveryEngineeringPlan, recoveryEngineeringAuth, type RecoveryEngineeringDependencies, type RecoveryEngineeringOptions } from './subscription-recovery-plan.js';
import type { SubscriptionRecoveryEngineeringPlan } from './subscription-recovery-schema.js';

export function subscriptionRecoveryAccountIntent(plan: SubscriptionRecoveryEngineeringPlan, protocolDigest: string, kind: 'actual-subscription-account' | 'injected-subscription-protocol-only') {
  return { version: 1, kind, planDigest: plan.digest, contextDigest: plan.authority.contextDigest, protocolDigest, localProbeId: `subscription-probe-${plan.operationId}`,
    connection: plan.provider.connection, allowance: plan.request.conformanceAllowance, maxSteps: plan.provider.maxSteps, maxResponseBytes: plan.provider.maxResponseBytes,
    costMinor: null, planAllowance: 'unreported', retry: 'never-redispatch-this-intent' };
}
export async function verifySubscriptionRecoveryEngineeringProtocol(directory: string) {
  return verifySubscriptionProtocolForPlan(directory, await readSubscriptionRecoveryEngineeringPlan(directory));
}
type ProbeInput = RecoveryEngineeringOptions & { directory: string; acceptedPlanDigest: string; allowSubscriptionUsage: boolean };
type Injection = RecoveryEngineeringDependencies & { fetch: typeof fetch; afterIntent?: () => Promise<void>; afterDispatch?: () => Promise<void> };
export function runSubscriptionRecoveryEngineeringProbe(input: ProbeInput) { return execute(input); }
/** Every injected result stays explicitly ineligible for live publication. */
export function runInjectedSubscriptionRecoveryEngineeringProbe(input: ProbeInput & Injection) { return execute(input, input); }
async function execute(input: ProbeInput, injection?: Injection) {
  if (!input.allowSubscriptionUsage) throw new Error('Explicit separately acknowledged recovered-account conformance usage is required');
  const plan = await readSubscriptionRecoveryEngineeringPlan(input.directory);
  if (plan.digest !== input.acceptedPlanDigest || !injection && plan.authorityObservation !== 'actual-recovery') throw new Error('Exact reviewed actual recovery authority is required for a subscription probe');
  const protocol = await readSubscriptionProtocolForPlan(input.directory, plan);
  await recheckSubscriptionRecoveryEngineeringPlan(plan, input, injection);
  const kind = injection ? 'injected-subscription-protocol-only' as const : 'actual-subscription-account' as const;
  const intent = subscriptionRecoveryAccountIntent(plan, protocol.digest, kind);
  await writePrivate(join(input.directory, 'ACCOUNT-INTENT.json'), JSON.stringify(intent, null, 2) + '\n');
  await injection?.afterIntent?.();
  const deadline = Math.min(input.limits.deadline, Date.now() + plan.request.conformanceAllowance.deadlineSeconds * 1000);
  if (deadline <= Date.now()) throw new Error('Recovered account probe deadline expired after intent');
  const signal = AbortSignal.any([AbortSignal.timeout(Math.max(1, Math.floor(deadline - Date.now()))), ...(input.limits.signal ? [input.limits.signal] : [])]);
  const bounded: RecoveryEngineeringOptions = { password: input.password, limits: { ...input.limits, deadline, signal } };
  const authorize = async () => { signal.throwIfAborted(); await recheckSubscriptionRecoveryEngineeringPlan(plan, bounded, injection); signal.throwIfAborted(); };
  const auth = recoveryEngineeringAuth(plan, injection); let requests = 0, catalogs = 0;
  const observations: SubscriptionResponseObservation[] = [];
  const transport: typeof fetch = async (url, init) => {
    signal.throwIfAborted();
    if (init?.redirect !== 'manual' || !init.signal) throw new Error('Recovered subscription requests must remain bounded and nonredirected');
    if (String(url) === 'https://api.openai.com/v1/models' && init.method === 'GET' && ++catalogs === 1) return (injection?.fetch ?? fetch)(url, init);
    if (String(url) !== 'https://api.openai.com/v1/responses' || init.method !== 'POST' || typeof init.body !== 'string' || Buffer.byteLength(init.body) > 500_000 || requests >= plan.provider.maxSteps) throw new Error('Recovered subscription probe transport refused request');
    const sequence = ++requests;
    await writePrivate(join(input.directory, `REQUEST-${sequence}.json`), JSON.stringify({ version: 1, planDigest: plan.digest, sequence, localProbeId: intent.localProbeId }));
    signal.throwIfAborted(); return (injection?.fetch ?? fetch)(url, init);
  };
  let text = initialProbeText, readDigest: string | undefined, edits = 0;
  const manifest = ContextManifestSchema.parse({ id: `probe-context-${plan.operationId}`, scope: plan.request.scope, runId: `probe-${plan.operationId}`, workItemId: `probe-work-${plan.operationId}`, workRevision: 1,
    actor: { id: plan.request.agentId, kind: 'agent' }, issuedBy: { id: plan.request.ownerId, kind: 'human' },
    objective: 'Standalone recovery capability probe only. No business requirements are accepted. Read conformance.txt, replace its full content with exactly "Status: verified\\n" using the returned digest, then summarize. This memory-only probe is not client work and cannot be delivered.',
    sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: new Date().toISOString() });
  const runtime = createSubscriptionRuntimes({ model: plan.provider.model, expectedConnection: plan.provider.connection, deadlineAt: new Date(deadline).toISOString(), maxSteps: plan.provider.maxSteps, maxResponseBytes: plan.provider.maxResponseBytes,
    authorize, credential: credentialSignal => auth.accessToken({ expectedConnection: plan.provider.connection, signal: credentialSignal }),
    onResponse: async observation => {
      await writePrivate(join(input.directory, `OBSERVATION-${observation.requestIndex}-${observation.status}.json`), JSON.stringify({ version: 1, planDigest: plan.digest, ...observation })); observations.push(observation);
    },
  }, { fetch: transport });
  const result = await runtime.engineering.generate({ contextBundle: { ...manifest, digest: digest(manifest) }, allowedPaths: [probePath], authorize,
    async execute(raw) {
      await authorize(); const action = EngineeringBrokerActionSchema.parse(raw);
      if (action.operation === 'repository.readFiles' && action.paths.length === 1 && action.paths[0] === probePath) {
        readDigest = hash(text); return { operation: action.operation, sourceDigest: readDigest, files: [{ path: probePath, content: text, digest: readDigest }] };
      }
      if (action.operation !== 'workspace.applyChanges' || action.edits.length !== 1 || action.edits[0]?.path !== probePath || !readDigest || action.edits[0].expectedDigest !== readDigest || action.edits[0].content !== finalProbeText || edits) throw new Error('Recovery probe must perform exactly the prescribed memory-only edit');
      text = finalProbeText; readDigest = undefined; edits++; return { operation: action.operation, sourceDigest: hash(text) };
    },
  }, signal);
  if (edits !== 1 || text !== finalProbeText || result.usage.inputTokens === undefined || result.usage.outputTokens === undefined) throw new Error('Recovered subscription probe lacks exact completed work and observed usage');
  await injection?.afterDispatch?.(); await readSubscriptionRecoveryEngineeringPlan(input.directory); await recheckSubscriptionRecoveryEngineeringPlan(plan, bounded, injection);
  const completed = observations.filter(value => value.status === 'completed');
  if (completed.length !== requests || completed.some((value, index) => !value.responseId || value.requestIndex !== index + 1)) throw new Error('Every recovery probe request needs its exact completed response');
  const providerResponseIds = completed.map(value => value.responseId!);
  const body = { version: 1, kind, planDigest: plan.digest, protocolDigest: protocol.digest, sourceFingerprint: plan.sourceFingerprint, localProbeId: intent.localProbeId,
    observedAt: new Date().toISOString(), status: 'passed', connection: plan.provider.connection, requests, providerResponseIds, responseIdsDigest: digest(providerResponseIds),
    steps: result.steps, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, costMinor: null, planAllowance: 'unreported', sourceDigest: hash(text),
    observations: ['exact-memory-read-edit', 'namespaced-broker-tools-only', 'completed-stream-required', 'subscription-price-unmeasured'] };
  const report = SubscriptionAccountReportSchema.parse({ ...body, digest: digest(body) });
  await writePrivate(join(input.directory, 'account-report.json'), JSON.stringify(report, null, 2) + '\n'); return report;
}
