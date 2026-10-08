import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

for (const phase of ['source', 'restored'] as const) test(`recovery fixture ${phase} transport enforces its exact origin, finite calls and interrupted outcome`, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-subscription-transport-'));
  try {
    const profile = join(directory, 'profile.json');
    const preload = join(directory, 'preload.ts');
    await copyFile('scripts/verification/subscription-installation-recovery-preload.ts', preload);
    await writeFile(profile, JSON.stringify({ version: 1, phase, apiOrigin: 'http://127.0.0.1:40001', maximumResponses: phase === 'source' ? 4 : 1 }), { mode: 0o600 });
    const program = `
import assert from 'node:assert/strict';
let internal = 0;
globalThis.fetch = async (url,init) => { assert.equal(init.redirect,'error'); if(String(url).endsWith('/redirect')) throw new TypeError('Redirect refused'); internal++; return Response.json({internal:true}); };
await import(process.env.COFORM_SYNTHETIC_PRELOAD_PATH);
assert.deepEqual(await (await fetch('http://127.0.0.1:40001/api/health')).json(), {internal:true});
await assert.rejects(fetch('http://127.0.0.1:40001/api/redirect',{redirect:'follow'}),/Redirect refused/);
const options = {method:'GET',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{authorization:'Bearer synthetic-only'}};
for (const url of ['http://127.0.0.1:40002/api/health','http://api:3001/api/health','https://example.com/','https://auth.openai.com/oauth/token','https://api.openai.com/v1/models?changed=1']) await assert.rejects(fetch(url,options));
assert.equal((await (await fetch('https://api.openai.com/v1/models',options)).json()).models[0].slug,'synthetic-installation-model');
const body = {model:'synthetic-installation-model',store:false,stream:true,input:[{role:'user',content:'Synthetic restored work'}]};
const response = (value,signal=options.signal) => fetch('https://api.openai.com/v1/responses',{...options,signal,method:'POST',body:JSON.stringify(value)});
for(let i=0;i<${phase === 'source' ? 3 : 1};i++) assert.match(await (await response(body)).text(),/response.completed/);
${phase === 'source' ? `const stopped = new AbortController();
const pending = response({...body,input:[{role:'user',content:'Recovery interrupted response'}]},stopped.signal);
setTimeout(()=>stopped.abort(),10);
await assert.rejects(pending,/Synthetic interrupted response aborted/);` : ''}
await assert.rejects(response(body),/Fixture response limit exceeded/);
assert.equal(internal,1);
`;
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program], { cwd: process.cwd(), env: { PATH: process.env['PATH'], COFORM_SYNTHETIC_SUBSCRIPTION_PROFILE: profile, COFORM_SYNTHETIC_PRELOAD_PATH: preload }, timeout: 10_000, maxBuffer: 20_000 });
    assert.equal(result.stderr, '');
    const observed = result.stdout.trim().split('\n').map(line => JSON.parse(line) as { event: string; phase: string; sequence: number; interrupted: boolean });
    assert.equal(observed.length, phase === 'source' ? 4 : 1);
    assert.deepEqual(observed.map(value => value.sequence), phase === 'source' ? [1, 2, 3, 4] : [1]);
    assert.ok(observed.every(value => value.event === 'subscription.fixture.response' && value.phase === phase));
    assert.equal(observed.at(-1)!.interrupted, phase === 'source');
  } finally { await rm(directory, { recursive: true }); }
});

test('recovery transport refuses a real local API redirect without following its target', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-subscription-redirect-'));
  try {
    const profile = join(directory, 'profile.json');
    const preload = join(directory, 'preload.ts');
    await copyFile('scripts/verification/subscription-installation-recovery-preload.ts', preload);
    const program = `
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {writeFile} from 'node:fs/promises';
let forbidden = 0;
const server = createServer((request,response) => { if(request.url==='/api/redirect') {response.writeHead(302,{location:'/forbidden'});response.end();} else {forbidden++;response.end('Must never be reached');} });
await new Promise(done=>server.listen(0,'127.0.0.1',done));
try {
  const origin='http://127.0.0.1:'+server.address().port;
  await writeFile(process.env.COFORM_SYNTHETIC_SUBSCRIPTION_PROFILE,JSON.stringify({version:1,phase:'restored',apiOrigin:origin,maximumResponses:1}),{mode:0o600});
  await import(process.env.COFORM_SYNTHETIC_PRELOAD_PATH);
  await assert.rejects(fetch(origin+'/api/redirect',{redirect:'follow',signal:AbortSignal.timeout(2000)}),TypeError);
  assert.equal(forbidden,0);
} finally {server.closeAllConnections();await new Promise(done=>server.close(done));}
`;
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program], { cwd: process.cwd(), env: { PATH: process.env['PATH'], COFORM_SYNTHETIC_SUBSCRIPTION_PROFILE: profile, COFORM_SYNTHETIC_PRELOAD_PATH: preload }, timeout: 10_000, maxBuffer: 20_000 });
    assert.equal(result.stderr, ''); assert.equal(result.stdout, '');
  } finally { await rm(directory, { recursive: true }); }
});
