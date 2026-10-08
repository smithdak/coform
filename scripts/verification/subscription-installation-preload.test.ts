import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';

test('installation fixture transport admits only fixed synthetic provider requests and the exact internal API', async () => {
  const program = `
import assert from 'node:assert/strict';
let internal = 0;
globalThis.fetch = async () => { internal++; return Response.json({ internal: true }); };
await import('./scripts/verification/subscription-installation-preload.ts');
const signal = AbortSignal.timeout(5000), headers = {authorization:'Bearer synthetic-only'};
assert.deepEqual(await (await fetch('http://api:3001/api/health')).json(), {internal:true});
const options = {method:'GET', redirect:'manual', signal, headers};
assert.equal((await (await fetch('https://api.openai.com/v1/models', options)).json()).models[0].slug, 'synthetic-installation-model');
for (const url of ['https://example.com/', 'https://auth.openai.com/oauth/token', 'http://api:3001/not-api', 'http://api:3001.evil.test/api/health', 'https://api.openai.com/v1/models?alternate=1']) await assert.rejects(fetch(url, options));
await assert.rejects(fetch('https://api.openai.com/v1/models', {...options, redirect:'follow'}));
const body = {model:'synthetic-installation-model', store:false, stream:true, input:[{role:'user',content:'Ordinary synthetic request'}]};
const response = await fetch('https://api.openai.com/v1/responses', {...options, method:'POST', body:JSON.stringify(body)});
assert.match(await response.text(), /response.completed/);
await assert.rejects(fetch('https://api.openai.com/v1/responses', {...options, method:'POST', body:JSON.stringify({...body,tools:[]})}));
assert.equal(internal, 1);
`;
  const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program], { cwd: process.cwd(), env: { PATH: process.env['PATH'] }, timeout: 10_000, maxBuffer: 20_000 });
  assert.equal(result.stderr, '');
  assert.ok(result.stdout.trim(), 'Child emitted no fixture observation: ' + JSON.stringify(result));
  const entries = result.stdout.trim().split('\n').map(value => JSON.parse(value) as { event: string; sequence: number; held: boolean });
  assert.deepEqual(entries, [{ event: 'subscription.fixture.response', sequence: 1, held: false }]);
});
