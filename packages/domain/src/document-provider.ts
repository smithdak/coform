import { DocumentProviderBindingSchema, DocumentProviderConfigurationSchema, type ActorRef, type DocumentProviderBinding, type DocumentProviderConfiguration, type Scope } from '@coform/contracts';
import { invariant } from './errors.js';
import { sameScope } from './authorization.js';
import { engineeringDigest } from './engineering.js';

export async function documentProviderDigest(configuration: DocumentProviderConfiguration) {
  return engineeringDigest(JSON.stringify(DocumentProviderConfigurationSchema.parse(configuration)));
}
export async function bindDocumentProvider(configuration: DocumentProviderConfiguration, scope: Scope, actor: ActorRef): Promise<DocumentProviderBinding> {
  const current = DocumentProviderConfigurationSchema.parse(configuration);
  invariant(current.enabled && actor.kind === 'agent' && current.bindings.some(binding => sameScope(binding.scope, scope) && binding.agentIds.includes(actor.id)), 'GRANT_DENIED', 'The current document provider declaration does not authorize this scoped agent.');
  return DocumentProviderBindingSchema.parse({ configurationId: current.id, configurationRevision: current.revision, configurationDigest: await documentProviderDigest(current), provider: current.provider, model: current.model, reservationMinor: current.reservationMinor, currency: current.currency, scope, agentId: actor.id });
}
export async function assertDocumentProviderBinding(configuration: DocumentProviderConfiguration | undefined, binding: DocumentProviderBinding | undefined, scope: Scope, actor: ActorRef) {
  if (!configuration && !binding) return; // Explicit legacy mode remains separate.
  invariant(configuration && binding, 'GRANT_DENIED', 'The attempt cannot acquire a different document provider declaration.');
  const expected = await bindDocumentProvider(configuration, scope, actor);
  invariant(JSON.stringify(DocumentProviderBindingSchema.parse(binding)) === JSON.stringify(expected), 'GRANT_DENIED', 'The document provider declaration changed after this attempt was admitted.');
}
