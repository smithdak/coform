import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DocumentProviderConfigurationSchema } from '../../packages/contracts/src/index.js';
import { privateDirectory, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import type { ProductTransport } from '../provider-setup/plan.js';
import type { InventoryDependencies } from '../recovery/inventory-profile.js';
import { documentSetupSourceFingerprint, readDocumentProviderPlan, recheckDocumentProviderPlan, separateDocumentSetupPaths } from './plan.js';
import { digest, type DocumentProviderSetupPlan } from './schema.js';

export function assembleDocumentProviderConfiguration(plan: Pick<DocumentProviderSetupPlan, 'operationId' | 'request'>) {
  return DocumentProviderConfigurationSchema.parse({ version: 1, id: `document-provider-${plan.operationId}`, revision: 1, enabled: true, ...plan.request.provider, bindings: plan.request.bindings });
}
export async function publishDocumentProviderSetup(input: { directory: string; outputDirectory: string; acceptedPlanDigest: string; cookie: string; transport?: ProductTransport; inventoryDependencies?: InventoryDependencies }) {
  const plan = await readDocumentProviderPlan(input.directory);
  if (input.acceptedPlanDigest !== plan.digest) throw new Error('The exact reviewed plan digest is required');
  const installed = await recheckDocumentProviderPlan(plan, input.cookie, input.transport, input.inventoryDependencies);
  separateDocumentSetupPaths([input.outputDirectory, input.directory, plan.request.credentialFile], installed.protectedPaths);
  const configuration = assembleDocumentProviderConfiguration(plan);
  const environment = { COFORM_DOCUMENT_PROVIDER_CONFIG: JSON.stringify(configuration) };
  if (Object.values(environment).some(value => /['\r\n\0]/.test(value))) throw new Error('Configuration must have a literal single-quoted environment representation');
  const text = Object.entries(environment).map(([key, value]) => `${key}='${value}'\n`).join('');
  const overlay = { services: { api: { env_file: [join(input.outputDirectory, 'api.env')] }, runner: { env_file: [join(input.outputDirectory, 'runner.env'), plan.request.credentialFile] } } };
  const body = { version: 1, planDigest: plan.digest, configurationDigest: digest(configuration), credentialFileDigest: plan.credentialDigest, overlayDigest: digest(overlay), observation: plan.installation.observation, installed: false, providerCalls: 0, liveAccountConformance: 'not-established', executionOrBudgetDecision: 'none', keyRecipients: ['runner'], additionalOperatorDecisions: ['install-reviewed-files', 'set-engagement-allowance', 'explicit-work-start-or-participation-policy-and-human-request'] };
  const publication = { ...body, digest: digest(body) };
  if (plan.sourceFingerprint !== await documentSetupSourceFingerprint()) throw new Error('Source changed before publication');
  await privateDirectory(dirname(input.outputDirectory), false); await mkdir(input.outputDirectory, { mode: 0o700 });
  for (const [name, value] of Object.entries({ 'plan.json': plan, 'configuration.json': configuration, 'publication.json': publication, 'document-provider.compose.json': overlay })) await writePrivate(join(input.outputDirectory, name), JSON.stringify(value, null, 2) + '\n');
  await writePrivate(join(input.outputDirectory, 'api.env'), text);
  await writePrivate(join(input.outputDirectory, 'runner.env'), text);
  return publication;
}
