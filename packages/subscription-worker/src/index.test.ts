import { expect, test } from 'vitest';
import { SubscriptionExecutionBindingSchema } from '@coform/contracts';
import { assertSubscriptionWorkerBinding, SubscriptionWorkerConfigurationSchema } from './index.js';

const binding = SubscriptionExecutionBindingSchema.parse({
  version: 1, provider: 'openai', authentication: 'chatgpt-plan',
  connection: { id: 'connection', ownerId: 'owner', revision: 1, digest: 'a'.repeat(64) },
  consentId: 'consent', consentRevision: 1, consentDigest: 'b'.repeat(64),
  scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' },
  agentId: 'agent', purpose: 'engineering', model: 'synthetic',
  limits: { runtimeSeconds: 120, attempts: 2, concurrency: 1 }, expiresAt: '2027-01-01T00:00:00.000Z',
});
const declaration = SubscriptionWorkerConfigurationSchema.parse({ version: 1, connections: [{ connection: binding.connection, bindings: [{ scope: binding.scope, agentIds: ['agent'], purposes: ['engineering'], models: ['synthetic'] }] }] });

test('only the independently configured subscription can execute the admitted scope and purpose', () => {
  expect(() => assertSubscriptionWorkerBinding(declaration, binding)).not.toThrow();
});
test.each(['owner', 'connection', 'generation', 'digest', 'scope', 'agent', 'purpose', 'model'] as const)('a changed %s cannot expand the worker subscription declaration', change => {
  const altered = structuredClone(binding);
  if (change === 'owner') altered.connection.ownerId = 'another-owner';
  if (change === 'connection') altered.connection.id = 'another-connection';
  if (change === 'generation') altered.connection.revision++;
  if (change === 'digest') altered.connection.digest = 'c'.repeat(64);
  if (change === 'scope') altered.scope.workspaceId = 'another-workspace';
  if (change === 'agent') altered.agentId = 'another-agent';
  if (change === 'purpose') altered.purpose = 'participation';
  if (change === 'model') altered.model = 'another-model';
  expect(() => assertSubscriptionWorkerBinding(declaration, altered)).toThrow('not configured');
});
