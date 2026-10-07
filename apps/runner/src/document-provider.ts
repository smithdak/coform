import { createHash } from 'node:crypto';
import { DocumentProviderBindingSchema, DocumentProviderConfigurationSchema, ScopeSchema, type ActorRef, type DocumentProviderBinding, type DocumentProviderConfiguration, type Scope } from '@coform/contracts';

/** Independent runner check of the server's admitted provider identity. */
export function assertRunnerDocumentProvider(configuration: DocumentProviderConfiguration | undefined, binding: DocumentProviderBinding | undefined, scope?: Scope, actor?: ActorRef) {
  if (!configuration && !binding) return;
  if (!configuration || !binding || !scope || actor?.kind !== 'agent') throw new Error('The admitted provider does not match this runner configuration');
  const selected = DocumentProviderConfigurationSchema.parse(configuration), admitted = DocumentProviderBindingSchema.parse(binding);
  const scopeKey = (value: Scope) => JSON.stringify(ScopeSchema.parse(value));
  const digest = createHash('sha256').update(JSON.stringify(selected)).digest('hex');
  if (!selected.enabled || admitted.configurationId !== selected.id || admitted.configurationRevision !== selected.revision || admitted.configurationDigest !== digest || admitted.provider !== selected.provider || admitted.model !== selected.model || admitted.reservationMinor !== selected.reservationMinor || admitted.currency !== selected.currency || admitted.agentId !== actor.id || scopeKey(admitted.scope) !== scopeKey(scope) || !selected.bindings.some(row => scopeKey(row.scope) === scopeKey(scope) && row.agentIds.includes(actor.id))) throw new Error('The admitted scope, agent, model or reservation differs from this runner declaration');
}
export function documentRunnerEnvironment(environment: Record<string, string | undefined>) {
  const configuration = environment['COFORM_DOCUMENT_PROVIDER_CONFIG'] ? DocumentProviderConfigurationSchema.parse(JSON.parse(environment['COFORM_DOCUMENT_PROVIDER_CONFIG'])) : undefined;
  if (configuration) {
    if (environment['OPENAI_API_KEY'] || environment['OPENAI_MODEL']) throw new Error('Scoped and legacy document provider settings cannot be combined');
    const key = environment['COFORM_DOCUMENT_OPENAI_API_KEY'];
    if (configuration.enabled && !key?.trim()) throw new Error('Enabled scoped document provider requires its runner-only credential');
    return { configuration, key: configuration.enabled ? key : undefined, model: configuration.model };
  }
  if (environment['COFORM_DOCUMENT_OPENAI_API_KEY']) throw new Error('A document provider key cannot select its own execution scope');
  return { configuration: undefined, key: environment['OPENAI_API_KEY'], model: environment['OPENAI_MODEL'] };
}
