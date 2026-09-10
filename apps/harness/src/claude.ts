import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { HarnessConnection, HarnessLogin } from '@coform/contracts';
import { captureNative, nativeEnvironment, object, spawnNative, stopNative, string } from './process.js';
import type { NativeEvent, NativeProvider } from './types.js';
import { HarnessError } from './types.js';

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
        return [{ ...base, kind, itemId: blockIds.get(key)!, title: string(block['name']) ?? (kind === 'reasoning' ? 'Reasoning' : 'Claude'), text: string(block['text']) ?? string(block['thinking']) ?? '', operation: 'event', status: 'running' }];
      }
      if (event['type'] === 'content_block_delta') {
        const delta = object(event['delta']), kind = delta['type'] === 'thinking_delta' ? 'reasoning' : delta['type'] === 'input_json_delta' ? 'tool' : delta['type'] === 'text_delta' ? 'assistant' : 'provider';
        const text = string(delta['text']) ?? string(delta['thinking']) ?? string(delta['partial_json']);
        return [{ ...base, kind, itemId: blockIds.get(key) ?? key, title: kind === 'assistant' ? 'Claude' : kind === 'reasoning' ? 'Reasoning' : 'Tool input', ...(text === undefined ? {} : { text }), operation: 'append', status: 'running' }];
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
        return { ...base, kind, itemId, title: string(block['name']) ?? (kind === 'assistant' ? 'Claude' : kind === 'tool' ? 'Tool result' : kind === 'reasoning' ? 'Reasoning' : 'Message'), ...(text === undefined ? {} : { text }), operation: 'replace', status: block['is_error'] === true ? 'failed' : blockType === 'tool_use' ? 'running' : 'completed' } satisfies NativeEvent;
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
    const base = { id: 'claude', provider: 'claude' as const, name: 'Claude', models: [{ id: 'default', name: 'Claude default' }, { id: 'sonnet', name: 'Sonnet' }, { id: 'opus', name: 'Opus' }] };
    try {
      const result = await captureNative(binary, ['auth', 'status'], nativeEnvironment(profilePath, 'claude'));
      const auth = object(JSON.parse(result.stdout));
      if (result.code === 0 && auth['loggedIn'] === true && auth['authMethod'] === 'claude.ai' && (!auth['apiProvider'] || auth['apiProvider'] === 'firstParty')) return { ...base, status: 'ready', ...(string(auth['email']) ? { accountName: string(auth['email'])! } : {}) };
      return { ...base, status: 'sign-in-required', message: 'Connect your Claude subscription. This connection does not use API-key billing.' };
    } catch { return { ...base, status: 'unavailable', message: 'Claude Code is not available to the local harness. Install it on the machine running the harness.' }; }
  },
  async login({ binary, profilePath, onUpdate }) {
    const child = spawnNative(binary, ['auth', 'login', '--claudeai'], { env: nativeEnvironment(profilePath, 'claude') });
    let state: HarnessLogin = { id: randomUUID(), provider: 'claude', status: 'waiting', message: 'Opening Claude sign-in…', acceptsCode: true };
    let output = '', settle!: () => void, reject!: (error: Error) => void;
    const ready = new Promise<void>((resolve, fail) => { settle = resolve; reject = fail; });
    const consume = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-100_000);
      const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
      const candidate = clean.match(/https:\/\/[^\s<>"']+/g)?.find(url => { try { return ['claude.ai', 'console.anthropic.com', 'platform.claude.com', 'auth.anthropic.com'].includes(new URL(url).hostname); } catch { return false; } });
      if (candidate && !state.url) { state = { ...state, url: candidate, message: 'Open Claude sign-in. If Claude gives you an authorization code, paste it here.' }; onUpdate(state); settle(); }
    };
    child.stdout.on('data', consume); child.stderr.on('data', consume);
    child.once('error', error => { reject(error); state = { ...state, status: 'failed', message: 'Claude sign-in could not start.' }; onUpdate(state); });
    child.once('close', code => { if (state.status === 'cancelled') return; state = { ...state, status: code === 0 ? 'complete' : 'failed', message: code === 0 ? 'Claude is connected.' : 'Claude sign-in did not complete. Start a new connection to try again.' }; onUpdate(state); settle(); });
    const timeout = setTimeout(() => reject(new Error('Claude did not provide a sign-in link.')), 25_000);
    try { await ready; }
    catch (error) { await stopNative(child); throw error; }
    finally { clearTimeout(timeout); }
    return {
      initial: state,
      code: async code => { if (state.status !== 'waiting' || !child.stdin.writable) throw new Error('This sign-in request is no longer waiting.'); child.stdin.write(code.trim() + '\n'); },
      cancel: async () => { state = { ...state, status: 'cancelled' }; onUpdate(state); await stopNative(child); },
    };
  },
  async run(input) {
    const current = await claudeProvider.status({ binary: input.binary, profilePath: input.profilePath });
    if (current.status !== 'ready') throw new HarnessError(409, 'SUBSCRIPTION_REQUIRED', 'Connect your Claude subscription before sending a prompt.');
    const controller = new AbortController();
    const children: ChildProcessWithoutNullStreams[] = [];
    const abort = () => controller.abort(); input.signal.addEventListener('abort', abort, { once: true });
    if (input.signal.aborted) controller.abort();
    const trace = createClaudeTrace(input.turnId);
    const run = query({ prompt: input.text, options: {
      cwd: input.cwd, pathToClaudeCodeExecutable: input.binary,
      env: nativeEnvironment(input.profilePath, 'claude'), abortController: controller,
      permissionMode: 'default', settingSources: [], settings: { disableAllHooks: true },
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
      for await (const message of run) {
        const raw = object(message);
        if (typeof raw['session_id'] === 'string' && raw['session_id'] !== input.session.providerSessionId && !raw['parent_tool_use_id']) { input.session.providerSessionId = raw['session_id']; await input.onSession(raw['session_id']); }
        for (const event of trace(message)) await input.emit(event);
        if (message.type === 'result') { resultSeen = true; if (message.is_error) throw new Error('Claude could not complete the turn. Inspect the result record for its reported error.'); }
      }
      if (!resultSeen && !input.signal.aborted) throw new Error('Claude closed without a durable turn result.');
    } finally {
      input.signal.removeEventListener('abort', abort); controller.abort(); run.close();
      await Promise.all(children.map(stopNative));
    }
  },
};
