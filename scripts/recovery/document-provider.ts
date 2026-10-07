import { DocumentProviderConfigurationSchema } from '../../packages/contracts/src/index.js';

/** Recovery preserves the selected mode exactly. A declaration is nonsecret;
 * its credential remains exclusively in the runner's current environment. */
export function validateDocumentProviderEnvironments(api: Record<string, string | undefined>, runner: Record<string, string | undefined>) {
  const key = 'COFORM_DOCUMENT_PROVIDER_CONFIG';
  if (api[key] || runner[key]) {
    if (!api[key] || !runner[key] || api['COFORM_DOCUMENT_OPENAI_API_KEY'] || ['OPENAI_API_KEY', 'OPENAI_MODEL'].some(key => api[key] || runner[key])) throw new Error('Scoped document provider authority must agree without API credentials or legacy settings');
    let first, second;
    try { first = DocumentProviderConfigurationSchema.parse(JSON.parse(api[key]!)); second = DocumentProviderConfigurationSchema.parse(JSON.parse(runner[key]!)); }
    catch { throw new Error('Invalid scoped document provider declaration'); }
    if (JSON.stringify(first) !== JSON.stringify(second) || first.enabled && !runner['COFORM_DOCUMENT_OPENAI_API_KEY']?.trim()) throw new Error('API and runner scoped document provider configuration must agree explicitly');
    return first;
  }
  if (api['COFORM_DOCUMENT_OPENAI_API_KEY'] || runner['COFORM_DOCUMENT_OPENAI_API_KEY']) throw new Error('A document provider credential lacks its scoped declaration');
  if (['OPENAI_API_KEY', 'OPENAI_MODEL'].some(key => api[key] !== runner[key])) throw new Error('API and runner provider configuration must agree explicitly');
  if (Boolean(runner['OPENAI_API_KEY']) !== Boolean(runner['OPENAI_MODEL'])) throw new Error('Provider key and model must be configured together');
  return undefined;
}
