import { createRequire } from 'node:module';
import { join } from 'node:path';
import { z } from 'zod';
import { ContextManifestSchema, EngineeringBrokerActionSchema } from '../../packages/contracts/src/index.js';
import { createEngineeringProviderRuntime } from '../../packages/runtime-api/src/engineering.js';
import { writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { digest, hash, readPlan, recheckPlan, sha, type ProductTransport, type ProviderSetupPlan } from './plan.js';
import { readProtocol } from './protocol.js';
import type { InventoryDependencies } from '../recovery/inventory-profile.js';

const require = createRequire(new URL('../../packages/runtime-api/package.json', import.meta.url));
type LanguageModel = Exclude<NonNullable<Parameters<typeof createEngineeringProviderRuntime>[1]>['model'], undefined>;
const { createOpenAI } = require('@ai-sdk/openai') as { createOpenAI(options: { apiKey: string; fetch: typeof fetch }): (model: string) => LanguageModel };
export const probePath = 'conformance.txt', initialProbeText = 'Status: pending\n', finalProbeText = 'Status: verified\n';
const reportBody = z.strictObject({ version: z.literal(1), kind: z.enum(['actual-provider-account', 'injected-protocol-only']), planDigest: sha, protocolDigest: sha, sourceFingerprint: sha, localProbeId: z.string().regex(/^provider-probe-[a-f0-9-]+$/), observedAt: z.iso.datetime(), status: z.literal('passed'), requests: z.number().int().positive().max(12), providerResponseIds: z.array(z.string().regex(/^resp_[A-Za-z0-9_-]{1,200}$/)).max(12), responseIdsDigest: sha, steps: z.number().int().positive().max(12), inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(), costMinor: z.null(), reservedMinor: z.number().int().positive(), currency: z.string(), sourceDigest: sha, observations: z.tuple([z.literal('exact-synthetic-read-edit'), z.literal('only-read-and-apply-tools'), z.literal('tokens-reported-price-unknown')]) });
export const AccountProbeReportSchema = reportBody.extend({ digest: sha }).refine(value => { const { digest: expected, ...body } = value; return digest(body) === expected && digest(value.providerResponseIds) === value.responseIdsDigest && (value.kind === 'actual-provider-account' ? value.providerResponseIds.length === value.requests && new Set(value.providerResponseIds).size === value.requests : value.providerResponseIds.length === 0); }, 'Account probe report identity or digest mismatch');

/** Runs the real SDK loop against a synthetic, memory-only file. This is not a
 * normal job and does not manufacture business acceptance or a broker grant. */
export async function runProbeLoop(plan: ProviderSetupPlan, model: LanguageModel, signal: AbortSignal, authorize: () => Promise<void>) {
  let body = initialProbeText, readDigest: string | undefined, edits = 0;
  const manifest = ContextManifestSchema.parse({ id: `probe-context-${plan.operationId}`, scope: plan.request.scope, runId: `probe-${plan.operationId}`, workItemId: `probe-work-${plan.operationId}`, workRevision: 1,
    actor: { id: plan.request.agentId, kind: 'agent' }, issuedBy: { id: plan.request.ownerId, kind: 'human' },
    objective: 'Standalone operator capability probe only; no business requirements are accepted. Read conformance.txt, then replace its complete content with exactly "Status: verified\\n" using its returned digest. Finish with a short summary. Do not access any other file. This memory-only probe is not client work and cannot be delivered.',
    sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: new Date().toISOString() });
  const result = await createEngineeringProviderRuntime({ ...plan.request.provider, apiKey: 'model-injected-credential-handled-by-transport' }, { model }).generate({
    contextBundle: { ...manifest, digest: digest(manifest) }, allowedPaths: [probePath], authorize,
    async execute(raw) {
      signal.throwIfAborted(); const action = EngineeringBrokerActionSchema.parse(raw);
      if (action.operation === 'repository.readFiles' && action.paths.length === 1 && action.paths[0] === probePath) {
        readDigest = hash(body); return { operation: action.operation, sourceDigest: hash(body), files: [{ path: probePath, body, digest: readDigest }] };
      }
      if (action.operation !== 'workspace.applyChanges' || action.edits.length !== 1 || action.edits[0]?.path !== probePath || !readDigest || action.edits[0].expectedDigest !== readDigest || action.edits[0].content !== finalProbeText || edits) throw new Error('Synthetic probe edit did not match its exact read and bounded task');
      body = action.edits[0].content; readDigest = undefined; edits++; return { operation: action.operation, sourceDigest: hash(body) };
    },
  }, signal);
  if (edits !== 1 || body !== finalProbeText || result.usage.inputTokens === undefined || result.usage.outputTokens === undefined) throw new Error('The account did not complete the exact task with reported token usage');
  return { steps: result.steps, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, sourceDigest: hash(body) };
}

/** Fixed service boundary: no caller/model URLs, redirects, retries or tools
 * with network access. Returned private provider bodies go only to the SDK. */
export function boundedProviderTransport(input: { apiKey: string; maxRequests: number; signal: AbortSignal; fetch?: typeof fetch; clientRequestPrefix?: string; beforeRequest?: (request: { sequence: number; clientRequestId: string }) => Promise<void>; afterResponse?: (response: { sequence: number; clientRequestId: string; providerResponseId: string }) => Promise<void> }) {
  let requests = 0; const responseIds: string[] = [];
  const transport: typeof fetch = async (url, init) => {
    input.signal.throwIfAborted();
    if (String(url) !== 'https://api.openai.com/v1/responses' || init?.method !== 'POST' || typeof init.body !== 'string' || Buffer.byteLength(init.body) > 65_536 || requests >= input.maxRequests) throw new Error('Provider transport boundary refused the request');
    const headers = new Headers(init.headers);
    if (headers.get('authorization') !== `Bearer ${input.apiKey}`) throw new Error('Provider request credential differs from the explicitly selected account');
    requests++;
    const clientRequestId = `${input.clientRequestPrefix ?? 'coform-transport-probe'}-${requests}`;
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(clientRequestId)) throw new Error('Invalid bounded client request identity');
    headers.set('X-Client-Request-Id', clientRequestId);
    await input.beforeRequest?.({ sequence: requests, clientRequestId }); input.signal.throwIfAborted();
    const response = await (input.fetch ?? fetch)(url, { ...init, headers, redirect: 'manual', signal: input.signal });
    if (response.status !== 200 || !response.body) { await response.body?.cancel(); throw new Error('Provider request did not return a bounded successful response'); }
    const reader = response.body.getReader(), chunks: Uint8Array[] = []; let bytes = 0;
    try { while (true) { input.signal.throwIfAborted(); const next = await reader.read(); if (next.done) break; bytes += next.value.byteLength; if (bytes > 1_000_000) throw new Error('Provider response exceeded its bound'); chunks.push(next.value); } }
    finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    const payload = Buffer.concat(chunks), parsed = JSON.parse(payload.toString('utf8')) as { id?: unknown };
    if (typeof parsed.id !== 'string' || !/^resp_[A-Za-z0-9_-]{1,200}$/.test(parsed.id)) throw new Error('Provider response lacks a bounded session identity');
    responseIds.push(parsed.id); await input.afterResponse?.({ sequence: requests, clientRequestId, providerResponseId: parsed.id });
    return new Response(payload, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch: transport, observation: () => ({ requests, providerResponseIds: [...responseIds], responseIdsDigest: digest(responseIds) }) };
}

type ProbeInput = { directory: string; cookie: string; acceptedPlanDigest: string; allowPaid: boolean; readApiKey: () => Promise<string>; transport?: ProductTransport; inventoryDependencies?: InventoryDependencies };
export async function runAccountProbe(input: ProbeInput) { return executeAccountProbe(input); }
/** Injected evidence is permanently labelled protocol-only and is refused by publication. */
export async function runInjectedAccountProbe(input: Omit<ProbeInput, 'readApiKey'> & { model: LanguageModel; afterIntent?: () => Promise<void>; afterDispatch?: () => Promise<void> }) {
  return executeAccountProbe({ ...input, readApiKey: async () => 'injected-no-account' }, input);
}
async function executeAccountProbe(input: ProbeInput, injection?: { model: LanguageModel; afterIntent?: () => Promise<void>; afterDispatch?: () => Promise<void> }) {
  // Explicit opt-in is checked before reading any credential or contacting any account.
  if (!input.allowPaid) throw new Error('Account conformance requires explicit separately budgeted paid-provider authorization');
  const plan = await readPlan(input.directory);
  if (!injection && plan.installation.observation !== 'actual-containers') throw new Error('An injected installation observation cannot authorize a paid account probe');
  if (plan.digest !== input.acceptedPlanDigest) throw new Error('The exact reviewed plan digest is required');
  const protocol = await readProtocol(input.directory); await recheckPlan(plan, input.cookie, input.transport, input.inventoryDependencies);
  const apiKey = await input.readApiKey(); if (!apiKey.trim() || /[\r\n\0]/.test(apiKey)) throw new Error('A dedicated account credential is required');
  const localProbeId = `provider-probe-${plan.operationId}`, signal = AbortSignal.timeout(plan.request.conformanceAllowance.deadlineSeconds * 1000);
  const remote = boundedProviderTransport({ apiKey, maxRequests: plan.request.provider.maxSteps, signal, clientRequestPrefix: localProbeId,
    beforeRequest: async request => writePrivate(join(input.directory, `REQUEST-${request.sequence}.json`), JSON.stringify({ version: 1, planDigest: plan.digest, ...request })),
    afterResponse: async response => writePrivate(join(input.directory, `RESPONSE-${response.sequence}.json`), JSON.stringify({ version: 1, planDigest: plan.digest, ...response })),
  });
  const model = injection?.model ?? createOpenAI({ apiKey, fetch: remote.fetch })(plan.request.provider.model);
  // Immutable intent precedes the first request. Any failed/interrupted command
  // keeps its full external allowance unknown; this directory cannot dispatch again.
  await writePrivate(join(input.directory, 'ACCOUNT-INTENT.json'), JSON.stringify({ version: 1, kind: injection ? 'injected-protocol-only' : 'actual-provider-account', planDigest: plan.digest, protocolDigest: protocol.digest, localProbeId, ...plan.request.conformanceAllowance, costMinor: null, retry: 'never-redispatch-this-intent' }, null, 2) + '\n');
  await injection?.afterIntent?.();
  const result = await runProbeLoop(plan, model, signal, async () => { signal.throwIfAborted(); await recheckPlan(plan, input.cookie, input.transport, input.inventoryDependencies); signal.throwIfAborted(); });
  await injection?.afterDispatch?.();
  await readPlan(input.directory); // Source changes during a call cannot become conformance evidence.
  const body = reportBody.parse({ version: 1, kind: injection ? 'injected-protocol-only' : 'actual-provider-account', planDigest: plan.digest, protocolDigest: protocol.digest, sourceFingerprint: plan.sourceFingerprint, localProbeId, observedAt: new Date().toISOString(), status: 'passed', ...(injection ? { requests: result.steps, providerResponseIds: [], responseIdsDigest: digest([]) } : remote.observation()), ...result, costMinor: null, reservedMinor: plan.request.conformanceAllowance.reservedMinor, currency: plan.request.conformanceAllowance.currency, observations: ['exact-synthetic-read-edit', 'only-read-and-apply-tools', 'tokens-reported-price-unknown'] });
  const report = AccountProbeReportSchema.parse({ ...body, digest: digest(body) });
  await writePrivate(join(input.directory, 'account-report.json'), JSON.stringify(report, null, 2) + '\n'); return report;
}
