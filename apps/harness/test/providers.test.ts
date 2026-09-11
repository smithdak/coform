import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { codexEvent, codexProvider } from '../src/codex.js';
import { claudeProvider, createClaudeTrace } from '../src/claude.js';
import { JsonRpcProcess, nativeEnvironment } from '../src/process.js';
import type { NativeApproval, NativeEvent, NativeTurn } from '../src/types.js';

// No installed Claude executable, account or SDK transport is used by this file.
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.mocked(query).mockReset(); });
const turnId = 'coform-turn';
const stream = (event: unknown, parent: string | null = null) => ({ type: 'stream_event', uuid: 'stream-frame', parent_tool_use_id: parent, event });
const assistant = (id: string, content: unknown[], parent: string | null = null) => ({ type: 'assistant', uuid: 'completed-frame', parent_tool_use_id: parent, message: { id, role: 'assistant', content, stop_reason: null } });
function turn(overrides: Partial<NativeTurn> = {}): NativeTurn {
  return { binary: '/never-execute-native-provider', profilePath: '/never-read-account', cwd: '/never-use-project', turnId, text: 'Synthetic protocol input', deadlineAt: new Date(Date.now() + 60_000).toISOString(), signal: new AbortController().signal,
    session: { id: 'session', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' }, ownerId: 'human', title: 'Protocol fixture', provider: 'claude', connectionId: 'claude', projectId: 'project', status: 'running', revision: 1, createdAt: '2026-09-10T00:00:00.000Z', updatedAt: '2026-09-10T00:00:00.000Z', lastSequence: 0 },
    emit: async () => {}, onSession: async () => {}, approve: async () => ({ decision: 'deny' }), ...overrides };
}

describe('lossless provider trace normalization', () => {
  test('Codex maps deltas and final replacement by native thread/item, preserving every raw field', () => {
    const delta = { threadId: 'thread-a', turnId: 'native-turn', itemId: 'text', delta: 'Hello ', experimental: { nested: [1, 'future'] } };
    expect(codexEvent('item/agentMessage/delta', delta, turnId)).toMatchObject({ itemId: 'thread-a/text', kind: 'assistant', operation: 'append', text: 'Hello ', data: { method: 'item/agentMessage/delta', params: delta } });
    const completed = { threadId: 'thread-a', item: { id: 'text', type: 'agentMessage', text: '' } };
    expect(codexEvent('item/completed', completed, turnId)).toMatchObject({ itemId: 'thread-a/text', kind: 'assistant', operation: 'replace', text: '', status: 'completed' });
    const tool = { threadId: 'thread-b', item: { id: 'text', type: 'commandExecution', command: 'fixture-command', aggregatedOutput: 'full output', exitCode: 7, status: 'failed', unknown: { retain: true } } };
    expect(codexEvent('item/completed', tool, turnId)).toMatchObject({ itemId: 'thread-b/text', kind: 'tool', operation: 'replace', text: 'full output', status: 'failed', data: { method: 'item/completed', params: tool } });
    const unknown = { threadId: 'thread-a', strange: { untouched: true } };
    expect(codexEvent('future/event', unknown, turnId)).toMatchObject({ kind: 'provider', data: { method: 'future/event', params: unknown } });
  });

  test('Claude completed blocks keep their streaming indices when a named tool precedes text', () => {
    const trace = createClaudeTrace(turnId);
    trace(stream({ type: 'message_start', message: { id: 'message-a' } }));
    trace(stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} } }));
    trace(assistant('message-a', [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'fixture.txt' } }]));
    trace(stream({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }));
    const partial = trace(stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Read ' } }))[0]!;
    const final = trace(assistant('message-a', [{ type: 'text', text: 'Read complete.' }]))[0]!;
    expect(partial).toMatchObject({ itemId: 'message-a/1', operation: 'append', text: 'Read ' });
    expect(final).toMatchObject({ itemId: partial.itemId, operation: 'replace', text: 'Read complete.' });
  });

  test('Claude several assistant frames sharing a message ID remain separate text/thinking blocks', () => {
    const trace = createClaudeTrace(turnId);
    const first = trace(assistant('shared', [{ type: 'thinking', thinking: 'Recorded reasoning', signature: 'fixture-signature' }]));
    const second = trace(assistant('shared', [{ type: 'text', text: 'One' }]));
    const third = trace(assistant('shared', [{ type: 'text', text: 'Two' }]));
    expect([...first, ...second, ...third].map(event => [event.itemId, event.kind, event.text])).toEqual([
      ['shared/0', 'reasoning', 'Recorded reasoning'], ['shared/1', 'assistant', 'One'], ['shared/2', 'assistant', 'Two'],
    ]);
    expect(first[0]?.data).toEqual(assistant('shared', [{ type: 'thinking', thinking: 'Recorded reasoning', signature: 'fixture-signature' }]));
  });

  test('Claude raw tool inputs/results, subagent parents and unknown frames stay inspectable', () => {
    const trace = createClaudeTrace(turnId);
    const start = assistant('root', [{ type: 'tool_use', id: 'agent-task', name: 'Agent', input: { prompt: 'Synthetic child request', subagent_type: 'fixture' } }]);
    expect(trace(start)[0]).toMatchObject({ kind: 'subagent', itemId: 'agent-task', data: start });
    const child = assistant('child', [{ type: 'tool_use', id: 'child-read', name: 'Read', input: { file_path: 'only-fixture.txt' } }], 'agent-task');
    expect(trace(child)[0]).toMatchObject({ kind: 'tool', parentId: 'agent-task', itemId: 'child-read', data: child });
    const result = { type: 'user', uuid: 'result-frame', parent_tool_use_id: 'agent-task', message: { content: [{ type: 'tool_result', tool_use_id: 'child-read', content: [{ type: 'text', text: 'Exact result' }], is_error: true }] } };
    expect(trace(result)[0]).toMatchObject({ kind: 'tool', parentId: 'agent-task', itemId: 'child-read', status: 'failed', data: result, text: '[{"type":"text","text":"Exact result"}]' });
    const unknown = { type: 'new_native_kind', nested: { full: ['original', 12] }, parent_tool_use_id: 'agent-task' };
    expect(trace(unknown)[0]).toMatchObject({ kind: 'provider', parentId: 'agent-task', data: unknown });
  });
});

test('injected Claude SDK enables full child text, preserves actual events, and refuses a denied exact tool request', async () => {
  vi.spyOn(claudeProvider, 'status').mockResolvedValue({ id: 'claude', name: 'Fixture status', provider: 'claude', status: 'ready', models: [] });
  const raw = [assistant('child', [{ type: 'text', text: 'Synthetic child output' }], 'agent-task'), { type: 'result', is_error: false, session_id: 'actual-session', usage: { input_tokens: 17 }, total_cost_usd: 0 }];
  const close = vi.fn(); const emitted: NativeEvent[] = []; const sessions: string[] = []; const approvals: NativeApproval[] = [];
  let answer: unknown; let options: Parameters<typeof query>[0]['options'];
  vi.mocked(query).mockImplementation(input => {
    options = input.options;
    const values = (async function* () {
      answer = await input.options!.canUseTool!('Bash', { command: 'fixture-command', description: 'Exact synthetic payload' }, { signal: new AbortController().signal, toolUseID: 'native-tool-1', agentID: 'child-agent', requestId: 'fixture-request', title: 'Review fixture tool' });
      for (const value of raw) yield value;
    })();
    return Object.assign(values, { close }) as unknown as ReturnType<typeof query>;
  });
  await claudeProvider.run(turn({ emit: async event => { emitted.push(event); }, onSession: async id => { sessions.push(id); }, approve: async request => { approvals.push(request); return { decision: 'deny' }; } }));
  expect(options).toMatchObject({ includePartialMessages: true, forwardSubagentText: true, permissionMode: 'default', settingSources: [], settings: { disableAllHooks: true }, mcpServers: {}, strictMcpConfig: true });
  expect(approvals[0]?.data).toEqual({ tool: 'Bash', input: { command: 'fixture-command', description: 'Exact synthetic payload' }, toolUseID: 'native-tool-1', agentID: 'child-agent' });
  expect(answer).toMatchObject({ behavior: 'deny' });
  expect(emitted.map(event => event.data)).toEqual(raw); expect(sessions).toEqual(['actual-session']); expect(close).toHaveBeenCalledOnce();
});

const fakeCodex = `#!${process.execPath}
import { createInterface } from 'node:readline';
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
const note = (method, params) => send({method,params});
const requests = [
 ['item/commandExecution/requestApproval', {threadId:'root-thread',itemId:'command',command:'fixture-command',reason:'Synthetic command',additional:'retain me'}],
 ['item/fileChange/requestApproval', {threadId:'root-thread',itemId:'change',reason:'Synthetic file change'}],
 ['item/permissions/requestApproval', {threadId:'root-thread',permissions:{network:{enabled:true}}}],
 ['item/tool/requestUserInput', {threadId:'root-thread',questions:[{id:'q',question:'Synthetic question?',options:[{label:'One',description:'First'}]}]}],
 ['mcpServer/elicitation/request', {threadId:'root-thread',message:'Synthetic elicitation'}],
 ['unknown/request', {threadId:'root-thread',never:'auto approve'}],
];
let index=0;
function next(){if(index < requests.length){const [method,params]=requests[index];send({id:'approval-'+index,method,params});}else note('turn/completed',{threadId:'root-thread',turn:{id:'native-turn',status:'completed'}});}
createInterface({input:process.stdin}).on('line', line=>{
 const value=JSON.parse(line);
 if(value.method==='initialize') send({id:value.id,result:{}});
 else if(value.method==='account/read') send({id:value.id,result:{account:{type:'chatgpt'}}});
 else if(value.method==='thread/start' || value.method==='thread/resume') {
   if(!['read-only','workspace-write','danger-full-access'].includes(value.params.sandbox)) return send({id:value.id,error:{code:-32600,message:'Invalid sandbox mode: '+value.params.sandbox}});
   if(value.params.sandbox!=='workspace-write' || value.params.approvalPolicy!=='untrusted') return send({id:value.id,error:{code:-32600,message:'The fixture requires workspace-write with untrusted approval.'}});
   send({id:value.id,result:{thread:{id:'root-thread'}}});
 }
 else if(value.method==='turn/start') {
   send({id:value.id,result:{turn:{id:'native-turn'}}});
   note('turn/started',{threadId:'root-thread',turn:{id:'native-turn'}});
   note('item/completed',{threadId:'root-thread',item:{id:'spawn',type:'collabAgentSpawn',newThreadId:'known-child',status:'completed'}});
   note('item/agentMessage/delta',{threadId:'known-child',itemId:'child-text',delta:'Partial child '});
   note('item/completed',{threadId:'unknown-child',item:{id:'other-text',type:'agentMessage',text:'Unmapped child'}});
   next();
 } else if(value.method==='thread/read') send({id:value.id,result:{thread:{id:'known-child',turns:[{id:'child-turn',items:[{id:'child-text',type:'agentMessage',text:'Complete child'}]}]}}});
 else if(typeof value.id==='string' && value.id.startsWith('approval-')){note('fixture/approval-reply',{request:requests[index],reply:value});index++;next();}
});
`;

test.each(['start', 'resume'] as const)('an isolated JSON-RPC process validates thread/%s sandbox and preserves native traces and approval denial', async command => {
  const root = await mkdtemp(join(tmpdir(), 'coform-provider-protocol-'));
  try {
    const binary = join(root, 'fake-codex.mjs'); const profilePath = join(root, 'profile'); await mkdir(profilePath, { mode: 0o700 });
    await writeFile(binary, fakeCodex, { mode: 0o700 }); await chmod(binary, 0o700);
    const emitted: NativeEvent[] = []; const approvals: NativeApproval[] = [];
    const input = turn({ binary, profilePath, cwd: root, emit: async event => { emitted.push(event); },
      approve: async request => { approvals.push(request); return { decision: 'deny', answers: { q: ['Must not send a declined answer'] } }; },
    });
    if (command === 'resume') input.session.providerSessionId = 'root-thread';
    await codexProvider.run(input);
    const partial = emitted.find(event => event.text === 'Partial child '); expect(partial).toMatchObject({ itemId: 'known-child/child-text', parentId: 'root-thread/spawn', operation: 'append' });
    expect(emitted.find(event => event.text === 'Complete child')).toMatchObject({ itemId: partial!.itemId, parentId: 'root-thread/spawn', operation: 'replace' });
    expect(emitted.find(event => event.text === 'Unmapped child')?.parentId).toBeUndefined();
    expect(emitted.find(event => event.text === 'Unmapped child')?.responseScope).toBe('subagent');
    expect(approvals).toHaveLength(5); expect(approvals[0]?.data).toMatchObject({ method: 'item/commandExecution/requestApproval', params: { command: 'fixture-command', additional: 'retain me' } });
    const responses = emitted.filter(event => event.title === 'fixture/approval-reply').map(event => (event.data as { params: { reply: { result?: unknown; error?: unknown } } }).params.reply);
    expect(responses[0]?.result).toEqual({ decision: 'decline' }); expect(responses[1]?.result).toEqual({ decision: 'decline' });
    expect(responses[2]?.result).toEqual({ permissions: {}, scope: 'turn' });
    expect(responses[3]?.result).toEqual({ answers: {} });
    expect(responses[4]?.result).toEqual({ action: 'decline', content: null });
    expect(responses[5]?.error).toMatchObject({ code: -32603 });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test.each(['start', 'resume'] as const)('Codex thread/%s and turn/start receive the reviewed model, reasoning and sandbox approval controls', async command => {
  const root = await mkdtemp(join(tmpdir(), 'coform-provider-controls-'));
  try {
    const binary = join(root, 'fake-codex.mjs'), profilePath = join(root, 'profile'); await mkdir(profilePath);
    const code = fakeCodex.replace("value.params.approvalPolicy!=='untrusted'", "value.params.approvalPolicy!=='on-request' || value.params.model!=='fixture-wire-model' || value.params.config?.model_reasoning_effort!=='high'")
      .replace("   send({id:value.id,result:{turn:{id:'native-turn'}}});", "   if(value.params.model!=='fixture-wire-model' || value.params.effort!=='high' || value.params.approvalPolicy!=='on-request') return send({id:value.id,error:{code:-32600,message:'Turn controls were not propagated'}}); send({id:value.id,result:{turn:{id:'native-turn'}}});");
    await writeFile(binary, code, { mode: 0o700 });
    const input = turn({ binary, profilePath, cwd: root });
    Object.assign(input.session, { provider: 'codex', model: 'fixture-wire-model', reasoningEffort: 'high', approvalPolicy: 'on-request', ...(command === 'resume' ? { providerSessionId: 'root-thread' } : {}) });
    await codexProvider.run(input);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Claude receives selected model, effort and permissions, and resets resumed defaults before yielding the prompt', async () => {
  vi.spyOn(claudeProvider, 'status').mockResolvedValue({ id: 'claude', name: 'Fixture', provider: 'claude', status: 'ready', models: [] });
  const observed: Array<Parameters<typeof query>[0]> = [], order: string[] = [];
  vi.mocked(query).mockImplementation(input => {
    observed.push(input);
    const values = (async function* () {
      if (typeof input.prompt !== 'string') for await (const message of input.prompt) { order.push('prompt'); expect(message.message.content).toBe('Synthetic protocol input'); }
      yield { type: 'result', is_error: false, session_id: 'existing-session' };
    })();
    return Object.assign(values, { close: vi.fn(), setModel: vi.fn(async model => { expect(model).toBeUndefined(); order.push('reset'); }) }) as unknown as ReturnType<typeof query>;
  });
  const input = turn(); Object.assign(input.session, { providerSessionId: 'existing-session', model: 'fixture-claude-alias', reasoningEffort: 'high', approvalPolicy: 'acceptEdits' });
  await claudeProvider.run(input);
  expect(observed[0]?.options).toMatchObject({ resume: 'existing-session', model: 'fixture-claude-alias', effort: 'high', permissionMode: 'acceptEdits' });
  Object.assign(input.session, { model: 'default', reasoningEffort: 'default', approvalPolicy: 'default' });
  await claudeProvider.run(input);
  expect(observed[1]?.options).toMatchObject({ resume: 'existing-session', permissionMode: 'default', env: { CLAUDE_CODE_EFFORT_LEVEL: 'unset' } });
  expect(observed[1]?.options).not.toHaveProperty('model'); expect(observed[1]?.options).not.toHaveProperty('effort'); expect(order).toEqual(['reset', 'prompt']);
});

test('Codex model discovery starts only metadata requests and caches them independently of status reads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-provider-catalog-'));
  try {
    const binary = join(root, 'fake-codex.mjs'), profilePath = join(root, 'profile'), log = join(root, 'methods.jsonl'); await mkdir(profilePath);
    await writeFile(binary, `#!${process.execPath}\nimport{appendFileSync}from'node:fs';import{createInterface}from'node:readline';
if(process.argv.includes('login')){process.stdout.write('Logged in using ChatGPT');process.exit(0);}
createInterface({input:process.stdin}).on('line',line=>{const v=JSON.parse(line);appendFileSync(${JSON.stringify(log)},v.method+'\\n');if(v.method==='initialized')return;const result=v.method==='initialize'?{}:v.method==='model/list'?{data:[{model:'fixture-native-model',displayName:'Native fixture',isDefault:true,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]}],nextCursor:null}:null;process.stdout.write(JSON.stringify(result?{id:v.id,result}:{id:v.id,error:{code:-1,message:'Forbidden non-metadata request'}})+'\\n');});`, { mode: 0o700 });
    const first = await codexProvider.status({ binary, profilePath }), second = await codexProvider.status({ binary, profilePath });
    expect(first).toMatchObject({ status: 'ready', modelCatalogStatus: 'available', models: [{ id: 'fixture-native-model', reasoningEfforts: [{ id: 'low' }] }] }); expect(second).toEqual(first);
    expect((await readFile(log, 'utf8')).trim().split('\n')).toEqual(['initialize', 'initialized', 'model/list']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Claude model discovery never yields a user prompt, disables transcript persistence and closes its metadata transport', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-claude-catalog-'));
  try {
    const binary = join(root, 'fake-claude.mjs'), profilePath = join(root, 'profile'); await mkdir(profilePath);
    await writeFile(binary, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty'}));`, { mode: 0o700 });
    let input: Parameters<typeof query>[0] | undefined; const close = vi.fn();
    vi.mocked(query).mockImplementation(value => { input = value; return { supportedModels: async () => [{ value: 'sdk-fixture-model', displayName: 'SDK fixture', description: 'Actual fixture metadata', supportsEffort: true, supportedEffortLevels: ['medium'] }], close } as unknown as ReturnType<typeof query>; });
    expect(await claudeProvider.status({ binary, profilePath })).toMatchObject({ status: 'ready', modelCatalogStatus: 'available', models: [{ id: 'sdk-fixture-model', reasoningEfforts: [{ id: 'medium' }] }] });
    await claudeProvider.status({ binary, profilePath }); expect(query).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
    expect(input?.options).toMatchObject({ persistSession: false, tools: [], permissionMode: 'plan', settingSources: [], settings: { disableAllHooks: true }, mcpServers: {}, strictMcpConfig: true });
    expect(typeof input?.prompt).not.toBe('string'); const messages: unknown[] = []; for await (const message of input!.prompt as AsyncIterable<unknown>) messages.push(message); expect(messages).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('native environments omit application secrets and all API-key billing fallbacks', () => {
  vi.stubEnv('OPENAI_API_KEY', 'synthetic-not-a-key'); vi.stubEnv('ANTHROPIC_API_KEY', 'synthetic-not-a-key'); vi.stubEnv('COFORM_SERVICE_TOKEN', 'synthetic-not-a-token');
  try {
    for (const provider of ['claude', 'codex'] as const) {
      const env = nativeEnvironment('/tmp/explicit-test-profile', provider);
      expect(env['OPENAI_API_KEY']).toBeUndefined(); expect(env['ANTHROPIC_API_KEY']).toBeUndefined(); expect(env['COFORM_SERVICE_TOKEN']).toBeUndefined();
      expect(env[provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']).toBe('/tmp/explicit-test-profile');
    }
  } finally { vi.unstubAllEnvs(); }
});

test('interrupt targets the root turn even after a child reports its own native turn identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-provider-interrupt-'));
  try {
    const binary = join(root, 'fake-codex.mjs'); const profilePath = join(root, 'profile'); await mkdir(profilePath, { mode: 0o700 });
    // This fixture waits after a child-start notification. It never handles a real command.
    const code = fakeCodex.replace("   next();", "   note('turn/started',{threadId:'known-child',turn:{id:'child-turn'}});");
    await writeFile(binary, code, { mode: 0o700 });
    const calls = vi.spyOn(JsonRpcProcess.prototype, 'request'); const controller = new AbortController();
    await expect(codexProvider.run(turn({ binary, profilePath, cwd: root, signal: controller.signal, emit: async event => {
      const data = event.data as { method: string; params: { threadId?: string } };
      if (data.method === 'turn/started' && data.params.threadId === 'known-child') controller.abort();
    } }))).rejects.toThrow('stopped');
    expect(calls.mock.calls.find(([method]) => method === 'turn/interrupt')?.[1]).toEqual({ threadId: 'root-thread', turnId: 'native-turn' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('an old root-turn completion cannot end the newly dispatched turn or discard its later events', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coform-provider-completion-'));
  try {
    const binary = join(root, 'fake-codex.mjs'); const profilePath = join(root, 'profile'); await mkdir(profilePath, { mode: 0o700 });
    const code = fakeCodex.replace("   next();", "   note('turn/completed',{threadId:'root-thread',turn:{id:'old-turn',status:'completed'}}); setTimeout(()=>{ note('fixture/current-progress',{threadId:'root-thread',turnId:'native-turn'}); next(); },30);");
    await writeFile(binary, code, { mode: 0o700 }); const emitted: NativeEvent[] = []; const approve = vi.fn(async () => ({ decision: 'deny' as const }));
    await codexProvider.run(turn({ binary, profilePath, cwd: root, approve, emit: async event => { emitted.push(event); } }));
    expect(emitted.some(event => event.title === 'fixture/current-progress')).toBe(true);
    expect(approve).toHaveBeenCalledTimes(5);
    const completions = emitted.filter(event => (event.data as { method: string }).method === 'turn/completed');
    expect(completions.map(event => (event.data as { params: { turn: { id: string } } }).params.turn.id)).toEqual(['old-turn', 'native-turn']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
