import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import { withLocalDispatcher } from './local-dispatcher-config.js';

test('local upgrade preserves existing credentials and retains its generated identity on every subsequent setup', () => {
  const original = "# Existing local settings\nCOFORM_SERVICE_TOKEN='retained service credential'\nPOSTGRES_PASSWORD=retained-password\nTEMPORAL_ADDRESS=127.0.0.1:7233\nTEMPORAL_NAMESPACE=default\n";
  const first = withLocalDispatcher(original);
  assert.equal(first.added, true);
  assert.ok(first.configuration.startsWith(original));
  const parsed = parseEnv(first.configuration);
  assert.equal(parsed['COFORM_SERVICE_TOKEN'], 'retained service credential');
  const binding = JSON.parse(parsed['COFORM_DISPATCHER_BINDINGS']!)[0];
  assert.equal(binding.consumerId, parsed['COFORM_DISPATCHER_CONSUMER_ID']);
  assert.equal(binding.namespace, 'default');
  assert.deepEqual(withLocalDispatcher(first.configuration), { configuration: first.configuration, added: false });
});

test('partial, malformed, mismatched and remote identities cannot be silently replaced by local setup', () => {
  const valid = withLocalDispatcher('').configuration;
  for (const invalid of [
    'COFORM_DISPATCHER_CONSUMER_ID=retained',
    'COFORM_DISPATCHER_BINDINGS=[]',
    'COFORM_DISPATCHER_BINDINGS=invalid\nCOFORM_DISPATCHER_CONSUMER_ID=retained',
    valid.replace('COFORM_DISPATCHER_CONSUMER_ID=document-ready-local', 'COFORM_DISPATCHER_CONSUMER_ID=other'),
    valid.replace('TEMPORAL_NAMESPACE=default', 'TEMPORAL_NAMESPACE=other'),
    'TEMPORAL_ADDRESS=external.example:7233',
  ]) assert.throws(() => withLocalDispatcher(invalid));
});

test('fresh independent local configurations get distinct installation and logical target identities', () => {
  const binding = () => JSON.parse(parseEnv(withLocalDispatcher('').configuration)['COFORM_DISPATCHER_BINDINGS']!)[0];
  const a = binding(), b = binding();
  assert.notEqual(a.installationId, b.installationId);
  assert.notEqual(a.logicalTemporalTargetId, b.logicalTemporalTargetId);
});
