import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { ActorSchema, EngineeringConfigurationSchema, RuntimeConformanceEvidenceSchema } from '../../packages/contracts/src/index.js';
import { subscriptionEngineeringRecoveryTransport, type SubscriptionEngineeringTransportObservation } from './subscription-engineering-recovery-transport.js';
import { syntheticRecoveryEngineeringConfiguration, sourceEngineeringInventorySelection } from './subscription-engineering-recovery-source.js';
import { ComposeInventorySelectionSchema } from '../recovery/inventory-profile.js';

const profile = { version: 1 as const, apiOrigin: 'http://127.0.0.1:3001', model: 'synthetic-model', initialDigest: 'a'.repeat(64), content: '// Synthetic reviewed source\n' };
const inference = (input: unknown[] = []) => ({ method: 'POST', redirect: 'manual' as const, signal: AbortSignal.timeout(1000), headers: { authorization: 'Bearer synthetic-not-a-real-token' }, body: JSON.stringify({ model: profile.model, store: false, stream: true, tools: [{ type: 'namespace', name: 'coform', tools: [{ name: 'readFiles' }, { name: 'applyChanges' }] }], input }) });

test('generated source engineering metadata projects full product actors to strict immutable references', async () => {
  const owner = ActorSchema.parse({ id: randomUUID(), kind: 'human', name: 'Synthetic current owner', role: 'Administrator', availability: 'active' });
  const scope = { organizationId: randomUUID(), workspaceId: randomUUID(), clientId: randomUUID(), clientSpaceId: randomUUID(), engagementId: randomUUID() };
  const connection = { id: randomUUID(), ownerId: owner.id, revision: 3, digest: 'c'.repeat(64) }, agentId = randomUUID();
  const value = await syntheticRecoveryEngineeringConfiguration({ owner, agentId, scope, connection, model: profile.model, repositoryId: randomUUID(), runtimeId: randomUUID(), baseCommit: 'a'.repeat(40), pathPolicy: { version: 'protected-application@1', allowedPaths: ['src/client.js'], protectedPaths: ['build.mjs', 'verification'] } });
  const record = value.metadata.conformance[0]!;
  assert.deepEqual(record.record.recordedBy, { id: owner.id, kind: owner.kind });
  assert.deepEqual(record.evidence[0]!.createdBy, { id: owner.id, kind: owner.kind });
  assert.deepEqual(record.evidence[0]!.audience, [owner.id, agentId]);
  assert.deepEqual(value.metadata.repositories[0]!.scope, scope);
  assert.deepEqual(RuntimeConformanceEvidenceSchema.parse(JSON.parse(record.evidence[0]!.body)).provider, value.provider);
  assert.deepEqual(value.provider.connection, connection);
  const invalid = { ...value.metadata, conformance: [{ ...record, record: { ...record.record, recordedBy: owner }, evidence: [{ ...record.evidence[0]!, createdBy: owner }] }] };
  const rejected = EngineeringConfigurationSchema.safeParse(invalid); assert.equal(rejected.success, false);
  if (!rejected.success) assert.deepEqual(rejected.error.issues.map(issue => issue.path), [['conformance', 0, 'record', 'recordedBy'], ['conformance', 0, 'evidence', 0, 'createdBy']]);
});

test('combined source inventory retains all active and prepared proof files within the existing bound', () => {
  const root = '/tmp/synthetic-recovery-inventory', existing = Array.from({ length: 13 }, (_, index) => `${root}/source-${index}.json`);
  const selection = ComposeInventorySelectionSchema.parse({ version: 1, installationId: 'synthetic-recovery', project: 'synthetic_recovery', directory: `${root}/inventory`, sourceCheckoutDirectory: `${root}/source`, sourceRevision: 'a'.repeat(40), sourceReleaseAttestation: 'operator-reviewed-image-correspondence',
    containers: { api: 'api-1', runner: 'runner-1', realtime: 'realtime-1', workflow: 'workflow-1', postgres: 'postgres-1', temporal: 'temporal-1' }, hostSupervisors: [], operatorConfigurationFiles: existing, databasePasswordEnvironment: 'COFORM_BACKUP_PASSWORD', limits: { maxBytes: 100_000_000, maxEntries: 10_000, timeoutMs: 60_000 } });
  const input = { selection, checkout: `${root}/engineering-application`, prepared: `${root}/engineering-prepared`, overlayFile: `${root}/engineering.compose.json`, apiFile: `${root}/api.env` };
  const result = sourceEngineeringInventorySelection(input);
  assert.equal(result.operatorConfigurationFiles!.length, 20);
  assert.deepEqual(result.operatorConfigurationFiles!.slice(0, 13), existing);
  for (const name of ['PREPARED.json', 'configuration.json', 'runner.env', 'engineering.env', 'compose.subscription.json']) assert.ok(result.operatorConfigurationFiles!.includes(`${input.prepared}/${name}`));
  assert.ok(result.operatorConfigurationFiles!.includes(input.apiFile)); assert.ok(result.operatorConfigurationFiles!.includes(input.overlayFile));
  assert.deepEqual(result.containers, selection.containers);
  assert.throws(() => sourceEngineeringInventorySelection({ ...input, selection: { ...selection, operatorConfigurationFiles: [...existing, `${root}/additional-authority.env`] } }));
});

test('the engineering recovery transport confines provider calls to three synthetic completed responses', async () => {
  let forwarded = 0; const observations: SubscriptionEngineeringTransportObservation[] = [];
  const transport = subscriptionEngineeringRecoveryTransport(profile, async (_input, init) => { forwarded++; assert.equal(init?.redirect, 'error'); return Response.json({ healthy: true }); }, value => observations.push(value));
  assert.equal((await transport(profile.apiOrigin + '/api/health')).status, 200); assert.equal(forwarded, 1);
  const catalog = await transport('https://api.openai.com/v1/models', { ...inference(), method: 'GET', body: null });
  assert.equal((await catalog.json()).models[0].slug, profile.model);
  const first = await (await transport('https://api.openai.com/v1/responses', inference())).text(); assert.match(first, /readFiles/);
  const second = await (await transport('https://api.openai.com/v1/responses', inference([{ type: 'function_call_output', call_id: 'recovered-read', output: JSON.stringify({ digest: profile.initialDigest }) }]))).text(); assert.match(second, /applyChanges/);
  const third = await (await transport('https://api.openai.com/v1/responses', inference())).text(); assert.match(third, /human delivery review remains pending/);
  assert.deepEqual(observations.map(value => value.sequence), [1, 2, 3]); assert.equal(forwarded, 1);
  await assert.rejects(transport('https://api.openai.com/v1/responses', inference()), /response limit/);
});

test('foreign network, redirects, wrong model, absent broker read and abort fail before completed evidence', async () => {
  let forwarded = 0, completed = 0;
  const make = () => subscriptionEngineeringRecoveryTransport(profile, async () => { forwarded++; throw new Error('Unexpected real network'); }, () => completed++);
  for (const url of ['https://other.invalid/v1/responses', 'http://127.0.0.1:9999/api/jobs', 'https://api.openai.com/v1/responses?redirect=1']) await assert.rejects(make()(url, inference()));
  await assert.rejects(make()('https://api.openai.com/v1/responses', { ...inference(), redirect: 'follow' }));
  await assert.rejects(make()('https://api.openai.com/v1/responses', { ...inference(), body: inference().body.replace('synthetic-model', 'other-model') }));
  await assert.rejects(make()('https://api.openai.com/v1/responses', { ...inference(), signal: AbortSignal.abort() }));
  assert.equal(forwarded, 0); assert.equal(completed, 0);
  const transport = make(); await transport('https://api.openai.com/v1/responses', inference());
  await assert.rejects(transport('https://api.openai.com/v1/responses', inference()), /actual broker read/); assert.equal(completed, 1);
});
