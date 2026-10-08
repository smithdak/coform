import { join } from 'node:path';
import { z } from 'zod';
import { ContextManifestSchema, EngineeringBrokerActionSchema, SubscriptionConnectionRefSchema } from '../../packages/contracts/src/index.js';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { createSubscriptionRuntimes, type SubscriptionResponseObservation } from '../../packages/runtime-subscription/src/index.js';
import { writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { currentAuthority, digest, hash, sha } from './plan.js';
import { finalProbeText, initialProbeText, probePath } from './probe.js';
import { assertSubscriptionConnection, readSubscriptionPlan, recheckSubscriptionPlan, subscriptionAuth, subscriptionPreparation, type SubscriptionEngineeringPlan, type SubscriptionSetupDependencies } from './subscription-plan.js';
import { readSubscriptionProtocol } from './subscription-protocol.js';

const bodySchema = z.strictObject({ version: z.literal(1), kind: z.enum(['actual-subscription-account', 'injected-subscription-protocol-only']), planDigest: sha, protocolDigest: sha, sourceFingerprint: sha,
  localProbeId: z.string().regex(/^subscription-probe-[a-f0-9-]+$/), observedAt: z.iso.datetime(), status: z.literal('passed'), connection: SubscriptionConnectionRefSchema,
  requests: z.number().int().positive().max(12), providerResponseIds: z.array(z.string().regex(/^resp_[A-Za-z0-9_-]{1,200}$/)).min(1).max(12), responseIdsDigest: sha,
  steps: z.number().int().positive().max(12), inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(), costMinor: z.null(), planAllowance: z.literal('unreported'),
  sourceDigest: sha, observations: z.tuple([z.literal('exact-memory-read-edit'), z.literal('namespaced-broker-tools-only'), z.literal('completed-stream-required'), z.literal('subscription-price-unmeasured')]) });
export const SubscriptionAccountReportSchema = bodySchema.extend({ digest: sha }).refine(value => {
  const { digest: expected, ...body } = value;
  return digest(body) === expected && value.requests === value.steps && value.providerResponseIds.length === value.requests && new Set(value.providerResponseIds).size === value.requests && digest(value.providerResponseIds) === value.responseIdsDigest;
}, 'Subscription account report identity mismatch');
export type SubscriptionProbeInput = { directory: string; cookie: string; acceptedPlanDigest: string; allowSubscriptionUsage: boolean };
type Injection = SubscriptionSetupDependencies & { fetch: typeof fetch; afterIntent?: () => Promise<void>; afterDispatch?: () => Promise<void> };
export function runSubscriptionAccountProbe(input: SubscriptionProbeInput) { return execute(input); }
/** Test entry point: every resulting report is permanently marked non-live. */
export function runInjectedSubscriptionProbe(input: SubscriptionProbeInput & Injection) { return execute(input, input); }
export function subscriptionIntent(plan: SubscriptionEngineeringPlan, protocolDigest: string, kind: z.infer<typeof bodySchema>['kind']) {
  return { version: 1, kind, planDigest: plan.digest, protocolDigest, localProbeId: `subscription-probe-${plan.operationId}`, connection: plan.request.provider.connection,
    allowance: plan.request.conformanceAllowance, maxSteps: plan.request.provider.maxSteps, maxResponseBytes: plan.request.provider.maxResponseBytes,
    costMinor: null, planAllowance: 'unreported', retry: 'never-redispatch-this-intent' };
}
async function execute(input: SubscriptionProbeInput, injection?: Injection) {
  // Before filesystem, credentials, catalog access or any quota-consuming request.
  if (!input.allowSubscriptionUsage) throw new Error('Explicit separately acknowledged ChatGPT plan conformance usage is required');
  const plan = await readSubscriptionPlan(input.directory);
  if (plan.digest !== input.acceptedPlanDigest) throw new Error('The exact reviewed subscription plan digest is required');
  if (!injection && (plan.installation.observation !== 'actual-containers' || plan.authObservation !== 'actual-local')) throw new Error('Injected authority cannot authorize a real subscription probe');
  const protocol = await readSubscriptionProtocol(input.directory);
  await recheckSubscriptionPlan(plan, input.cookie, injection);
  const kind = injection ? 'injected-subscription-protocol-only' as const : 'actual-subscription-account' as const;
  const intent = subscriptionIntent(plan, protocol.digest, kind);
  await writePrivate(join(input.directory, 'ACCOUNT-INTENT.json'), JSON.stringify(intent, null, 2) + '\n');
  await injection?.afterIntent?.();
  const signal = AbortSignal.timeout(plan.request.conformanceAllowance.deadlineSeconds * 1000);
  const deadlineAt = new Date(Date.now() + plan.request.conformanceAllowance.deadlineSeconds * 1000).toISOString();
  const auth = subscriptionAuth(plan, injection); let requests = 0, catalogs = 0;
  const observations: SubscriptionResponseObservation[] = [];
  const transport: typeof fetch = async (url, init) => {
    signal.throwIfAborted();
    if (init?.redirect !== 'manual' || !init.signal) throw new Error('Subscription transport requires bounded nonredirected requests');
    if (String(url) === 'https://api.openai.com/v1/models' && init.method === 'GET' && ++catalogs === 1) return (injection?.fetch ?? fetch)(url, init);
    if (String(url) !== 'https://api.openai.com/v1/responses' || init.method !== 'POST' || typeof init.body !== 'string' || Buffer.byteLength(init.body) > 500_000 || requests >= plan.request.provider.maxSteps) throw new Error('Subscription transport boundary refused request');
    const sequence = ++requests;
    await writePrivate(join(input.directory, `REQUEST-${sequence}.json`), JSON.stringify({ version: 1, planDigest: plan.digest, sequence, localProbeId: intent.localProbeId }));
    signal.throwIfAborted(); return (injection?.fetch ?? fetch)(url, init);
  };
  const authorize = async () => {
    signal.throwIfAborted();
    await createInstallationGuard(plan.installation.binding).assertActive();
    if (digest(await currentAuthority(plan.request, input.cookie, injection?.transport)) !== digest(plan.authority)) throw new Error('Current human or agent authority changed');
    if (digest(await subscriptionPreparation(plan.request)) !== digest(plan.prepared)) throw new Error('Prepared subscription authority changed');
    await assertSubscriptionConnection(plan, injection); signal.throwIfAborted();
  };
  let text = initialProbeText, readDigest: string | undefined, edits = 0;
  const manifest = ContextManifestSchema.parse({ id: `probe-context-${plan.operationId}`, scope: plan.request.scope, runId: `probe-${plan.operationId}`, workItemId: `probe-work-${plan.operationId}`, workRevision: 1,
    actor: { id: plan.request.agentId, kind: 'agent' }, issuedBy: { id: plan.request.ownerId, kind: 'human' },
    objective: 'Standalone operator capability probe only. No business requirements are accepted. Read conformance.txt, replace its full content with exactly "Status: verified\\n" using the returned digest, then summarize. This memory-only probe is not client work and cannot be delivered.',
    sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: new Date().toISOString() });
  const runtime = createSubscriptionRuntimes({ model: plan.request.provider.model, expectedConnection: plan.request.provider.connection, deadlineAt, maxSteps: plan.request.provider.maxSteps, maxResponseBytes: plan.request.provider.maxResponseBytes,
    authorize, credential: credentialSignal => auth.accessToken({ expectedConnection: plan.request.provider.connection, signal: credentialSignal }),
    onResponse: async observation => {
      await writePrivate(join(input.directory, `OBSERVATION-${observation.requestIndex}-${observation.status}.json`), JSON.stringify({ version: 1, planDigest: plan.digest, ...observation }));
      observations.push(observation);
    },
  }, { fetch: transport });
  const result = await runtime.engineering.generate({ contextBundle: { ...manifest, digest: digest(manifest) }, allowedPaths: [probePath], authorize,
    async execute(raw) {
      await authorize(); const action = EngineeringBrokerActionSchema.parse(raw);
      if (action.operation === 'repository.readFiles' && action.paths.length === 1 && action.paths[0] === probePath) {
        readDigest = hash(text); return { operation: action.operation, sourceDigest: hash(text), files: [{ path: probePath, content: text, digest: readDigest }] };
      }
      if (action.operation !== 'workspace.applyChanges' || action.edits.length !== 1 || action.edits[0]?.path !== probePath || !readDigest || action.edits[0].expectedDigest !== readDigest || action.edits[0].content !== finalProbeText || edits) throw new Error('Subscription probe edit did not match the exact memory-only read');
      text = finalProbeText; readDigest = undefined; edits++; return { operation: action.operation, sourceDigest: hash(text) };
    },
  }, signal);
  if (edits !== 1 || text !== finalProbeText || result.usage.inputTokens === undefined || result.usage.outputTokens === undefined) throw new Error('The subscription probe did not complete exact work with observed token usage');
  await injection?.afterDispatch?.();
  await readSubscriptionPlan(input.directory); await recheckSubscriptionPlan(plan, input.cookie, injection);
  const completed = observations.filter(value => value.status === 'completed');
  if (completed.length !== requests || completed.some((value, index) => !value.responseId || value.requestIndex !== index + 1)) throw new Error('Every subscription request requires its exact completed response');
  const providerResponseIds = completed.map(value => value.responseId!);
  const body = bodySchema.parse({ version: 1, kind, planDigest: plan.digest, protocolDigest: protocol.digest, sourceFingerprint: plan.sourceFingerprint, localProbeId: intent.localProbeId,
    observedAt: new Date().toISOString(), status: 'passed', connection: plan.request.provider.connection, requests, providerResponseIds, responseIdsDigest: digest(providerResponseIds),
    steps: result.steps, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, costMinor: null, planAllowance: 'unreported', sourceDigest: hash(text),
    observations: ['exact-memory-read-edit', 'namespaced-broker-tools-only', 'completed-stream-required', 'subscription-price-unmeasured'] });
  const report = SubscriptionAccountReportSchema.parse({ ...body, digest: digest(body) });
  await writePrivate(join(input.directory, 'account-report.json'), JSON.stringify(report, null, 2) + '\n'); return report;
}
