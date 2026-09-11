import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { query, type EffortLevel, type ModelInfo, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { HarnessModelSchema, type HarnessConnection, type HarnessLogin } from '@coform/contracts';
import { captureNative, nativeEnvironment, object, spawnNative, stopNative, string } from './process.js';
import type { NativeEvent, NativeProvider } from './types.js';
import { HarnessError } from './types.js';
import { approvalPolicies, cachedModels, defaultApprovalPolicy, forgetModels, nativeApprovalPolicy } from './controls.js';

export function claudeModels(models: ModelInfo[]) {
  return models.map(model => HarnessModelSchema.parse({ id: model.value, name: model.displayName, description: model.description,
    ...(model.value === 'default' ? { isDefault: true } : {}),
    ...(model.supportsEffort && model.supportedEffortLevels ? { reasoningEfforts: model.supportedEffortLevels.map(id => ({ id, name: id })) } : {}),
  }));
}
async function readModels(binary: string, profilePath: string) {
  const controller = new AbortController(), children: ChildProcessWithoutNullStreams[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  // An open input stream permits initialization metadata. It never yields a
  // user message, so discovery cannot start a model turn or save a transcript.
  const prompt = (async function* (): AsyncGenerator<SDKUserMessage> { await hold; })();
  const run = query({ prompt, options: { pathToClaudeCodeExecutable: binary, cwd: profilePath, env: nativeEnvironment(profilePath, 'claude'),
    abortController: controller, persistSession: false, permissionMode: 'plan', tools: [], settingSources: [], settings: { disableAllHooks: true }, mcpServers: {}, strictMcpConfig: true,
    canUseTool: async () => ({ behavior: 'deny', message: 'Model discovery cannot execute tools.' }),
    spawnClaudeCodeProcess: options => { const child = spawnNative(options.command, options.args, { env: options.env, deadlineAt: new Date(Date.now() + 10_000).toISOString(), ...(options.cwd ? { cwd: options.cwd } : {}) }); child.stderr.resume(); children.push(child); return child; },
  } });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const models = await Promise.race([run.supportedModels(), new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('Claude model discovery timed out.')), 8000); })]);
    return claudeModels(models);
  } finally { clearTimeout(timeout); release(); controller.abort(); run.close(); await Promise.all(children.map(stopNative)); }
}

export function createClaudeTrace(turnId: string) {
  const messageByParent = new Map<string, string>();
  const completedBlock = new Map<string, number>();
  const blockIds = new Map<string, string>();
  return (raw: unknown): NativeEvent[] => {
    const value = object(raw), type = string(value['type']) ?? 'provider';
    const parentId = string(value['parent_tool_use_id']);
    const parentKey = parentId ?? 'root';
    const base = { turnId, ...(parentId ? { parentId } : {}), data: raw };
    if (type === 'stream_event') {
      const event = object(value['event']);
      if (event['type'] === 'message_start') { const id = string(object(event['message'])['id']); if (id) messageByParent.set(parentKey, id); }
      const messageId = messageByParent.get(parentKey) ?? string(value['uuid']) ?? turnId;
      const index = typeof event['index'] === 'number' ? event['index'] : 0;
      const key = `${messageId}/${index}`;
      if (event['type'] === 'content_block_start') {
        const block = object(event['content_block']);
        blockIds.set(key, string(block['id']) ?? key);
        const kind = block['type'] === 'tool_use' ? (block['name'] === 'Agent' || block['name'] === 'Task' ? 'subagent' : 'tool') : block['type'] === 'thinking' ? 'reasoning' : 'assistant';
        return [{ ...base, kind, ...(kind === 'assistant' ? { responseId: messageId } : {}), itemId: blockIds.get(key)!, title: string(block['name']) ?? (kind === 'reasoning' ? 'Reasoning' : 'Claude'), text: string(block['text']) ?? string(block['thinking']) ?? '', operation: 'event', status: 'running' }];
      }
      if (event['type'] === 'content_block_delta') {
        const delta = object(event['delta']), kind = delta['type'] === 'thinking_delta' ? 'reasoning' : delta['type'] === 'input_json_delta' ? 'tool' : delta['type'] === 'text_delta' ? 'assistant' : 'provider';
        const text = string(delta['text']) ?? string(delta['thinking']) ?? string(delta['partial_json']);
        return [{ ...base, kind, ...(kind === 'assistant' ? { responseId: messageId } : {}), itemId: blockIds.get(key) ?? key, title: kind === 'assistant' ? 'Claude' : kind === 'reasoning' ? 'Reasoning' : 'Tool input', ...(text === undefined ? {} : { text }), operation: 'append', status: 'running' }];
      }
      return [{ ...base, kind: 'provider', title: string(event['type']) ?? 'Stream event', operation: 'event' }];
    }
    if (type === 'assistant' || type === 'user') {
      const message = object(value['message']), id = string(message['id']) ?? string(value['uuid']) ?? randomUUID();
      const blocks = Array.isArray(message['content']) ? message['content'] : [];
      let index = completedBlock.get(id) ?? 0;
      const events = blocks.map(blockValue => {
        const block = object(blockValue), blockType = block['type'];
        // Every completed block occupies an index, including named tool blocks.
        // The SDK may deliver each block in a separate frame sharing message.id.
        const blockIndex = index++;
        const itemId = string(block['id']) ?? string(block['tool_use_id']) ?? `${id}/${blockIndex}`;
        const kind = blockType === 'tool_use' ? (block['name'] === 'Task' || block['name'] === 'Agent' ? 'subagent' : 'tool') : blockType === 'tool_result' ? 'tool' : blockType === 'thinking' ? 'reasoning' : type === 'assistant' ? 'assistant' : 'user';
        const text = string(block['text']) ?? string(block['thinking']) ?? string(block['content']) ?? (blockType === 'tool_result' ? JSON.stringify(block['content'] ?? '') : undefined);
        return { ...base, kind, ...(kind === 'assistant' ? { responseId: id } : {}), itemId, title: string(block['name']) ?? (kind === 'assistant' ? 'Claude' : kind === 'tool' ? 'Tool result' : kind === 'reasoning' ? 'Reasoning' : 'Message'), ...(text === undefined ? {} : { text }), operation: 'replace', status: block['is_error'] === true ? 'failed' : blockType === 'tool_use' ? 'running' : 'completed' } satisfies NativeEvent;
      });
      completedBlock.set(id, index);
      return events.length ? events : [{ ...base, kind: 'provider', title: type, operation: 'event' }];
    }
    const subtype = string(value['subtype']);
    const kind = type === 'result' ? 'usage' : subtype?.includes('task') || type.includes('task') ? 'subagent' : type.includes('permission') ? 'approval' : 'provider';
    return [{ ...base, kind, title: subtype ?? type, ...(string(value['message']) ? { text: string(value['message'])! } : {}), operation: 'event', ...(type === 'result' ? { status: value['is_error'] === true ? 'failed' as const : 'completed' as const } : {}) }];
  };
}

export const claudeProvider: NativeProvider = {
  async status({ binary, profilePath }): Promise<HarnessConnection> {
    const base = { id: 'claude', provider: 'claude' as const, name: 'Claude', models: [], approvalPolicies: approvalPolicies.claude, defaultApprovalPolicy: defaultApprovalPolicy.claude };
    try {
      const result = await captureNative(binary, ['auth', 'status'], nativeEnvironment(profilePath, 'claude'));
      const auth = object(JSON.parse(result.stdout));
      if (result.code === 0 && auth['loggedIn'] === true && auth['authMethod'] === 'claude.ai' && (!auth['apiProvider'] || auth['apiProvider'] === 'firstParty')) {
        const account = string(auth['email']) ? { accountName: string(auth['email'])! } : {};
        try { return { ...base, ...account, status: 'ready', models: await cachedModels('claude', binary, profilePath, () => readModels(binary, profilePath)), modelCatalogStatus: 'available' }; }
        catch { return { ...base, ...account, status: 'ready', modelCatalogStatus: 'unavailable', modelCatalogMessage: 'The connection is ready, but Claude models could not be read. Refresh the connection to choose a model.' }; }
      }
      return { ...base, status: 'sign-in-required', message: 'Connect your Claude subscription. This connection does not use API-key billing.' };
    } catch { return { ...base, status: 'unavailable', message: 'Claude Code is not available to the local harness. Install it on the machine running the harness.' }; }
  },
  async login({ binary, profilePath, onUpdate }) {
    const child = spawnNative(binary, ['auth', 'login', '--claudeai'], { env: nativeEnvironment(profilePath, 'claude') });
    let state: HarnessLogin = { id: randomUUID(), provider: 'claude', status: 'waiting', message: 'Opening Claude sign-in…', acceptsCode: true };
    let output = '', cancelling = false, settle!: () => void, reject!: (error: Error) => void;
    const ready = new Promise<void>((resolve, fail) => { settle = resolve; reject = fail; });
    const consume = (chunk: Buffer) => {
      if (state.status !== 'waiting') return;
      output = (output + chunk.toString()).slice(-100_000);
      const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
      const candidate = clean.match(/https:\/\/[^\s<>"']+/g)?.find(url => { try { return ['claude.ai', 'console.anthropic.com', 'platform.claude.com', 'auth.anthropic.com'].includes(new URL(url).hostname); } catch { return false; } });
      if (candidate && !state.url) { state = { ...state, url: candidate, message: 'Open Claude sign-in. If Claude gives you an authorization code, paste it here.' }; onUpdate(state); settle(); }
    };
    child.stdout.on('data', consume); child.stderr.on('data', consume);
    child.once('error', error => { reject(error); if (state.status !== 'waiting') return; state = { id: state.id, provider: 'claude', status: 'failed', message: 'Claude sign-in could not start.' }; onUpdate(state); });
    child.once('close', code => { if (state.status !== 'waiting' || (cancelling && code !== 0)) return; forgetModels('claude', binary, profilePath); state = { id: state.id, provider: 'claude', status: code === 0 ? 'complete' : 'failed', message: code === 0 ? 'Claude is connected.' : 'Claude sign-in did not complete. Start a new connection to try again.' }; onUpdate(state); settle(); });
    const timeout = setTimeout(() => reject(new Error('Claude did not provide a sign-in link.')), 25_000);
    try { await ready; }
    catch (error) { await stopNative(child); throw error; }
    finally { clearTimeout(timeout); }
    return {
      initial: state,
      code: async code => { if (state.status !== 'waiting' || !child.stdin.writable) throw new Error('This sign-in request is no longer waiting.'); child.stdin.write(code.trim() + '\n'); },
      cancel: async () => {
        cancelling = true;
        try {
          await stopNative(child);
          if (state.status === 'waiting') { state = { id: state.id, provider: 'claude', status: 'cancelled', message: 'Claude sign-in cancelled. Start provider sign-in again when you are ready.' }; onUpdate(state); }
        } finally { cancelling = false; }
      },
    };
  },
  async run(input) {
    const current = await claudeProvider.status({ binary: input.binary, profilePath: input.profilePath });
    if (current.status !== 'ready') throw new HarnessError(409, 'SUBSCRIPTION_REQUIRED', 'Connect your Claude subscription before sending a prompt.');
    const permissionMode = nativeApprovalPolicy('claude', input.session.approvalPolicy) as 'default' | 'acceptEdits' | 'plan';
    const effort = input.session.reasoningEffort;
    if (effort && effort !== 'default' && !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) throw new HarnessError(409, 'CONTROL_UNAVAILABLE', 'Claude does not support this reasoning level.');
    const controller = new AbortController();
    const children: ChildProcessWithoutNullStreams[] = [];
    const abort = () => controller.abort(); input.signal.addEventListener('abort', abort, { once: true });
    if (input.signal.aborted) controller.abort();
    const trace = createClaudeTrace(input.turnId);
    let releasePrompt!: () => void;
    const promptReady = new Promise<void>(resolve => { releasePrompt = resolve; });
    const resetModel = input.session.model === 'default';
    const prompt = resetModel ? (async function* (): AsyncGenerator<SDKUserMessage> { await promptReady; if (!controller.signal.aborted) yield { type: 'user', session_id: input.session.providerSessionId ?? '', parent_tool_use_id: null, message: { role: 'user', content: input.text } }; })() : input.text;
    const run = query({ prompt, options: {
      cwd: input.cwd, pathToClaudeCodeExecutable: input.binary,
      env: { ...nativeEnvironment(input.profilePath, 'claude'), ...(effort === 'default' ? { CLAUDE_CODE_EFFORT_LEVEL: 'unset' } : {}) }, abortController: controller,
      permissionMode, ...(effort && effort !== 'default' ? { effort: effort as EffortLevel } : {}), settingSources: [], settings: { disableAllHooks: true },
      mcpServers: {}, strictMcpConfig: true, includePartialMessages: true, forwardSubagentText: true,
      ...(input.session.providerSessionId ? { resume: input.session.providerSessionId } : {}),
      ...(input.session.model && input.session.model !== 'default' ? { model: input.session.model } : {}),
      spawnClaudeCodeProcess: options => {
        const child = spawnNative(options.command, options.args, { env: options.env, deadlineAt: input.deadlineAt, ...(options.cwd ? { cwd: options.cwd } : {}) });
        child.stderr.resume(); children.push(child); return child;
      },
      canUseTool: async (tool, payload, context) => {
        if (input.signal.aborted || context.signal.aborted) return { behavior: 'deny', message: 'The session has stopped.', interrupt: true };
        const questions = tool === 'AskUserQuestion' && Array.isArray(payload['questions']) ? payload['questions'].map(raw => { const q = object(raw); return { id: string(q['question']) ?? 'Question', question: string(q['question']) ?? 'Provide input', options: (Array.isArray(q['options']) ? q['options'] : []).map(option => string(object(option)['label']) ?? '').filter(Boolean) }; }) : undefined;
        const response = await input.approve({ kind: questions ? 'input' : tool === 'Bash' ? 'command' : ['Edit', 'Write', 'MultiEdit'].includes(tool) ? 'file-change' : 'tool', title: context.title ?? `Allow ${tool}?`, description: context.description ?? context.decisionReason ?? 'Review this exact tool request before allowing it.', data: { tool, input: payload, toolUseID: context.toolUseID, ...(context.agentID ? { agentID: context.agentID } : {}) }, ...(questions ? { questions } : {}) });
        if (response.decision === 'deny' || input.signal.aborted || context.signal.aborted) return { behavior: 'deny', message: 'The user declined this request.' };
        return { behavior: 'allow', updatedInput: questions ? { ...payload, answers: Object.fromEntries(Object.entries(response.answers ?? {}).map(([key, answer]) => [key, answer.join(', ')])) } : payload };
      },
    } });
    let resultSeen = false;
    try {
      if (resetModel) { await run.setModel(undefined); releasePrompt(); }
      for await (const message of run) {
        const raw = object(message);
        if (typeof raw['session_id'] === 'string' && raw['session_id'] !== input.session.providerSessionId && !raw['parent_tool_use_id']) { input.session.providerSessionId = raw['session_id']; await input.onSession(raw['session_id']); }
        for (const event of trace(message)) await input.emit(event);
        if (message.type === 'result') { resultSeen = true; if (message.is_error) throw new Error('Claude could not complete the turn. Inspect the result record for its reported error.'); }
      }
      if (!resultSeen && !input.signal.aborted) throw new Error('Claude closed without a durable turn result.');
    } finally {
      input.signal.removeEventListener('abort', abort); controller.abort(); releasePrompt(); run.close();
      await Promise.all(children.map(stopNative));
    }
  },
};
