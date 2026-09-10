import { randomUUID } from 'node:crypto';
import type { HarnessConnection, HarnessLogin } from '@coform/contracts';
import { captureNative, JsonRpcProcess, nativeEnvironment, object, string } from './process.js';
import type { NativeEvent, NativeProvider } from './types.js';
import { HarnessError } from './types.js';

export function codexEvent(method: string, params: Record<string, unknown>, turnId: string): NativeEvent {
  const item = object(params['item']), type = string(item['type']) ?? '';
  const thread = string(params['threadId']) ?? 'root';
  const rawId = string(item['id']) ?? string(params['itemId']);
  const itemId = rawId ? `${thread}/${rawId}` : undefined;
  const base = { turnId, ...(itemId ? { itemId } : {}), data: { method, params } };
  const delta = string(params['delta']);
  if (method.endsWith('/delta') && delta !== undefined) {
    const kind = method.includes('reasoning') ? 'reasoning' : method.includes('agentMessage') ? 'assistant' : method.includes('plan') ? 'plan' : method.includes('commandExecution') ? 'tool' : 'provider';
    return { ...base, kind, title: kind === 'assistant' ? 'Codex' : kind === 'reasoning' ? 'Reasoning' : 'Live output', text: delta, operation: 'append', status: 'running' };
  }
  const kind = type === 'agentMessage' ? 'assistant' : type === 'reasoning' ? 'reasoning' : type === 'fileChange' ? 'file-change' : type === 'plan' ? 'plan' : type.toLowerCase().includes('collab') ? 'subagent' : ['commandExecution', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'imageView'].includes(type) ? 'tool' : method.includes('tokenUsage') ? 'usage' : 'provider';
  const title = kind === 'assistant' ? 'Codex' : string(item['command']) ?? string(item['tool']) ?? string(item['query']) ?? (type || method);
  const summary = Array.isArray(item['summary']) ? item['summary'].map(part => typeof part === 'string' ? part : string(object(part)['text']) ?? '').join('\n') : undefined;
  const text = string(item['text']) ?? string(item['aggregatedOutput']) ?? summary;
  const state = string(item['status']);
  return { ...base, kind, title, ...(text === undefined ? {} : { text }), operation: method === 'item/completed' ? 'replace' : 'event', status: state === 'failed' || state === 'declined' ? 'failed' : method === 'item/completed' ? 'completed' : 'running' };
}

export const codexProvider: NativeProvider = {
  async status({ binary, profilePath }): Promise<HarnessConnection> {
    const base = { id: 'codex', name: 'ChatGPT / Codex', provider: 'codex' as const, models: [{ id: 'default', name: 'Codex default' }] };
    try {
      const result = await captureNative(binary, ['login', 'status'], nativeEnvironment(profilePath, 'codex'));
      if (result.code === 127) throw new Error('The native Codex client is unavailable.');
      const output = `${result.stdout}\n${result.stderr}`;
      if (result.code === 0 && /logged in using chatgpt/i.test(output)) return { ...base, status: 'ready' };
      return { ...base, status: 'sign-in-required', message: /api.?key/i.test(output) ? 'Connect a ChatGPT subscription for this account. API-key billing is not used by this connection.' : 'Connect your ChatGPT account to use Codex here.' };
    } catch { return { ...base, status: 'unavailable', message: 'Codex CLI is not available to the local harness. Install it on the machine running the harness.' }; }
  },
  async login({ binary, profilePath, onUpdate }) {
    const client = new JsonRpcProcess(binary, ['app-server', '--stdio'], nativeEnvironment(profilePath, 'codex'));
    let state: HarnessLogin = { id: randomUUID(), provider: 'codex', status: 'waiting' };
    let nativeLoginId: string | undefined;
    client.onNotification = async (method, params) => {
      if (method !== 'account/login/completed') return;
      state = { ...state, status: params['success'] === true ? 'complete' : 'failed', message: params['success'] === true ? 'ChatGPT is connected.' : 'ChatGPT sign-in did not complete. Start a new connection to try again.' };
      onUpdate(state); void client.close();
    };
    client.onClosed = () => { if (state.status === 'waiting') { state = { ...state, status: 'failed', message: 'The local sign-in process closed. Start a new connection.' }; onUpdate(state); } };
    try {
      await client.initialize();
      const result = object(await client.request('account/login/start', { type: 'chatgptDeviceCode' }, 30_000));
      nativeLoginId = string(result['loginId']);
      const url = string(result['verificationUrl']), userCode = string(result['userCode']);
      if (!url || !userCode || new URL(url).hostname !== 'auth.openai.com') throw new Error('Codex did not provide its supported device sign-in flow.');
      state = { ...state, url, userCode, message: 'Open ChatGPT sign-in and enter this code. Return here after connecting.' }; onUpdate(state);
      return { initial: state, cancel: async () => { if (nativeLoginId) await client.request('account/login/cancel', { loginId: nativeLoginId }).catch(() => {}); await client.close(); state = { ...state, status: 'cancelled' }; onUpdate(state); } };
    } catch (error) { await client.close(); throw error; }
  },
  async run(input) {
    const client = new JsonRpcProcess(input.binary, ['app-server', '--stdio'], nativeEnvironment(input.profilePath, 'codex'), input.cwd, input.deadlineAt);
    let threadId = input.session.providerSessionId, nativeTurnId: string | undefined;
    let startingTurn = false;
    const earlyCompletions = new Map<string, Record<string, unknown>>();
    let resolveTurn!: () => void, rejectTurn!: (error: Error) => void;
    const finished = new Promise<void>((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
    void finished.catch(() => {});
    const complete = (turn: Record<string, unknown>) => {
      if (turn['status'] === 'failed') rejectTurn(new Error(string(object(turn['error'])['message']) ?? 'Codex could not complete this turn.'));
      else if (turn['status'] === 'interrupted') rejectTurn(new Error('Codex interrupted this turn.'));
      else if (turn['status'] === 'completed') resolveTurn();
      else rejectTurn(new Error('Codex reported an unknown terminal turn status.'));
    };
    const childParents = new Map<string, string>();
    client.onClosed = rejectTurn;
    client.onNotification = async (method, params) => {
      if (method.startsWith('account/') || method.startsWith('model/')) return;
      const event = codexEvent(method, params, input.turnId);
      const currentThread = string(params['threadId']);
      if (currentThread && childParents.has(currentThread)) event.parentId = childParents.get(currentThread)!;
      const item = object(params['item']);
      if (event.kind === 'subagent' && event.itemId) {
        const children = [item['newThreadId'], item['receiverThreadId'], ...(Array.isArray(item['receiverThreadIds']) ? item['receiverThreadIds'] : [])].filter((id): id is string => typeof id === 'string');
        for (const child of children) childParents.set(child, event.itemId);
      }
      await input.emit(event);
      if (method === 'turn/completed' && currentThread === threadId && startingTurn) {
        const turn = object(params['turn']);
        const completedId = string(turn['id']);
        if (nativeTurnId && completedId === nativeTurnId) complete(turn);
        else if (!nativeTurnId && completedId) {
          // Notifications can arrive before the turn/start response. Only that
          // response identifies our turn; child or historical turns cannot end it.
          if (earlyCompletions.size >= 32) throw new Error('Codex sent too many unbound turn completions.');
          earlyCompletions.set(completedId, turn);
        }
      }
    };
    client.onRequest = async (method, params) => {
      const kind = method.includes('requestUserInput') ? 'input' : method.includes('fileChange') ? 'file-change' : method.includes('permissions') ? 'permissions' : method.includes('commandExecution') ? 'command' : 'tool';
      if (!['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/tool/requestUserInput', 'item/permissions/requestApproval', 'mcpServer/elicitation/request'].includes(method)) throw new Error(`Coform cannot answer the native request ${method}. It was not automatically approved.`);
      const questions = Array.isArray(params['questions']) ? params['questions'].map(question => { const q = object(question); return { id: string(q['id']) ?? randomUUID(), question: string(q['question']) ?? 'Provide input', ...(Array.isArray(q['options']) ? { options: q['options'].map(option => string(object(option)['label']) ?? '').filter(Boolean) } : {}) }; }) : undefined;
      const answer = await input.approve({ kind, title: string(params['command']) ?? (kind === 'file-change' ? 'Review file changes' : kind === 'input' ? 'Codex needs your input' : 'Codex needs approval'), description: string(params['reason']) ?? string(params['message']) ?? 'Review this exact request before continuing.', data: { method, params }, ...(questions ? { questions } : {}) });
      if (kind === 'input') return { answers: answer.decision === 'approve' ? Object.fromEntries(Object.entries(answer.answers ?? {}).map(([key, answers]) => [key, { answers }])) : {} };
      if (method === 'mcpServer/elicitation/request') return { action: answer.decision === 'approve' ? 'accept' : 'decline', content: answer.decision === 'approve' ? answer.answers ?? {} : null };
      if (kind === 'permissions') return { permissions: answer.decision === 'approve' ? object(params['permissions']) : {}, scope: 'turn' };
      return { decision: answer.decision === 'approve' ? 'accept' : 'decline' };
    };
    const abort = () => { if (threadId && nativeTurnId) void client.request('turn/interrupt', { threadId, turnId: nativeTurnId }).catch(() => {}); rejectTurn(new Error('The session was stopped.')); };
    input.signal.addEventListener('abort', abort, { once: true });
    try {
      if (input.signal.aborted) throw new Error('The session was stopped before dispatch.');
      await client.initialize();
      const account = object(object(await client.request('account/read', { refreshToken: false }))['account']);
      if (account['type'] !== 'chatgpt') throw new HarnessError(409, 'SUBSCRIPTION_REQUIRED', 'Connect a ChatGPT subscription before starting a Codex turn.');
      const config = { cwd: input.cwd, approvalPolicy: 'untrusted', sandbox: 'workspaceWrite', ...(input.session.model && input.session.model !== 'default' ? { model: input.session.model } : {}) };
      const result = object(await client.request(threadId ? 'thread/resume' : 'thread/start', { ...config, ...(threadId ? { threadId } : {}) }));
      threadId = string(object(result['thread'])['id']);
      if (!threadId) throw new Error('Codex did not return a durable thread identity.');
      await input.onSession(threadId);
      if (input.signal.aborted) throw new Error('The session was stopped before its prompt was sent.');
      startingTurn = true;
      const turn = object(await client.request('turn/start', { threadId, input: [{ type: 'text', text: input.text, text_elements: [] }] }));
      nativeTurnId = string(object(turn['turn'])['id']);
      if (!nativeTurnId) throw new Error('Codex did not return the native turn identity.');
      const completed = earlyCompletions.get(nativeTurnId); earlyCompletions.clear();
      if (completed) complete(completed);
      await finished;
      // Child histories are read without resuming or issuing a new model turn.
      for (const [childId, parentId] of childParents) {
        try {
          const history = object(object(await client.request('thread/read', { threadId: childId, includeTurns: true }))['thread']);
          for (const childTurn of Array.isArray(history['turns']) ? history['turns'] : []) for (const item of Array.isArray(object(childTurn)['items']) ? object(childTurn)['items'] as unknown[] : []) {
            await input.emit({ ...codexEvent('item/completed', { threadId: childId, turnId: object(childTurn)['id'], item }, input.turnId), parentId });
          }
        } catch { await input.emit({ turnId: input.turnId, parentId, kind: 'status', title: 'Subagent detail unavailable', text: 'Codex reported this branch, but its stored child history could not be read.', operation: 'event' }); }
      }
    } finally { input.signal.removeEventListener('abort', abort); await client.close(); }
  },
};
