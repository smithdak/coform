import { randomUUID } from 'node:crypto';
import { HarnessModelSchema, type HarnessConnection, type HarnessLogin, type HarnessModel } from '@coform/contracts';
import { captureNative, JsonRpcProcess, nativeEnvironment, object, string } from './process.js';
import type { NativeEvent, NativeProvider } from './types.js';
import { HarnessError } from './types.js';
import { approvalPolicies, cachedModels, defaultApprovalPolicy, forgetModels, nativeApprovalPolicy } from './controls.js';

export function codexModels(value: unknown): HarnessModel[] {
  const response = object(value);
  if (!Array.isArray(response['data'])) throw new Error('Codex did not return a model catalog.');
  return response['data'].flatMap(raw => {
    const model = object(raw);
    if (model['hidden'] === true) return [];
    const id = string(model['model']), name = string(model['displayName']);
    if (!id || !name || !Array.isArray(model['supportedReasoningEfforts'])) throw new Error('Codex returned an incomplete model catalog.');
    return [HarnessModelSchema.parse({ id, name, description: string(model['description']), isDefault: model['isDefault'] === true,
      defaultReasoningEffort: string(model['defaultReasoningEffort']), reasoningEfforts: model['supportedReasoningEfforts'].map(raw => {
        const effort = object(raw), id = string(effort['reasoningEffort']);
        if (!id) throw new Error('Codex returned an invalid reasoning option.');
        return { id, name: id, description: string(effort['description']) };
      }),
    })];
  });
}
async function readModels(binary: string, profilePath: string) {
  const client = new JsonRpcProcess(binary, ['app-server', '--stdio'], nativeEnvironment(profilePath, 'codex'));
  try {
    await client.initialize();
    const models: HarnessModel[] = [], cursors = new Set<string>(); let cursor: string | undefined;
    do {
      const result = object(await client.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }, 5000));
      models.push(...codexModels(result)); cursor = string(result['nextCursor']);
      if (cursor && (cursors.has(cursor) || cursors.size >= 4)) throw new Error('Codex model pagination could not be completed.');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    if (new Set(models.map(model => model.id)).size !== models.length) throw new Error('Codex returned conflicting model identities.');
    return models;
  } finally { await client.close(); }
}

export function codexEvent(method: string, params: Record<string, unknown>, turnId: string, rootThreadId?: string): NativeEvent {
  const item = object(params['item']), type = string(item['type']) ?? '';
  const nativeThread = string(params['threadId']);
  const thread = nativeThread ?? 'root';
  const rawId = string(item['id']) ?? string(params['itemId']);
  const itemId = rawId ? `${thread}/${rawId}` : undefined;
  const responsePhase: NativeEvent['responsePhase'] = item['phase'] === 'commentary' || item['phase'] === 'final_answer' ? item['phase'] : undefined;
  const responseScope: NativeEvent['responseScope'] = rootThreadId && nativeThread ? nativeThread === rootThreadId ? 'session' : 'subagent' : undefined;
  const base = { turnId, ...(itemId ? { itemId } : {}), ...(responseScope ? { responseScope } : {}), ...(type === 'agentMessage' && responsePhase ? { responsePhase } : {}), data: { method, params } };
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
    const base = { id: 'codex', name: 'ChatGPT / Codex', provider: 'codex' as const, models: [], approvalPolicies: approvalPolicies.codex, defaultApprovalPolicy: defaultApprovalPolicy.codex };
    try {
      const result = await captureNative(binary, ['login', 'status'], nativeEnvironment(profilePath, 'codex'));
      if (result.code === 127) throw new Error('The native Codex client is unavailable.');
      const output = `${result.stdout}\n${result.stderr}`;
      if (result.code === 0 && /logged in using chatgpt/i.test(output)) {
        try { return { ...base, status: 'ready', models: await cachedModels('codex', binary, profilePath, () => readModels(binary, profilePath)), modelCatalogStatus: 'available' }; }
        catch { return { ...base, status: 'ready', modelCatalogStatus: 'unavailable', modelCatalogMessage: 'The connection is ready, but Codex models could not be read. Refresh the connection before choosing or resetting a model.' }; }
      }
      return { ...base, status: 'sign-in-required', message: /api.?key/i.test(output) ? 'Connect a ChatGPT subscription for this account. API-key billing is not used by this connection.' : 'Connect your ChatGPT account to use Codex here.' };
    } catch { return { ...base, status: 'unavailable', message: 'Codex CLI is not available to the local harness. Install it on the machine running the harness.' }; }
  },
  async login({ binary, profilePath, onUpdate }) {
    const client = new JsonRpcProcess(binary, ['app-server', '--stdio'], nativeEnvironment(profilePath, 'codex'));
    let state: HarnessLogin = { id: randomUUID(), provider: 'codex', status: 'waiting' };
    let nativeLoginId: string | undefined;
    client.onNotification = async (method, params) => {
      if (method !== 'account/login/completed' || state.status !== 'waiting') return;
      forgetModels('codex', binary, profilePath);
      state = { id: state.id, provider: 'codex', status: params['success'] === true ? 'complete' : 'failed', message: params['success'] === true ? 'ChatGPT is connected.' : 'ChatGPT sign-in did not complete. Start a new connection to try again.' };
      onUpdate(state); void client.close();
    };
    client.onClosed = () => { if (state.status === 'waiting') { state = { id: state.id, provider: 'codex', status: 'failed', message: 'The local sign-in process closed. Start a new connection.' }; onUpdate(state); } };
    try {
      await client.initialize();
      const result = object(await client.request('account/login/start', { type: 'chatgptDeviceCode' }, 30_000));
      nativeLoginId = string(result['loginId']);
      const url = string(result['verificationUrl']), userCode = string(result['userCode']);
      if (!url || !userCode || new URL(url).hostname !== 'auth.openai.com') throw new Error('Codex did not provide its supported device sign-in flow.');
      if (state.status === 'waiting') { state = { ...state, url, userCode, message: 'Open ChatGPT sign-in and enter this code. Return here after connecting.' }; onUpdate(state); }
      return { initial: state, cancel: async () => {
        if (state.status === 'waiting' && nativeLoginId) await client.request('account/login/cancel', { loginId: nativeLoginId }).catch(() => {});
        await client.close();
        if (state.status === 'waiting') { state = { id: state.id, provider: 'codex', status: 'cancelled', message: 'ChatGPT sign-in cancelled. Start provider sign-in again when you are ready.' }; onUpdate(state); }
      } };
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
      const event = codexEvent(method, params, input.turnId, threadId);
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
      const approvalPolicy = nativeApprovalPolicy('codex', input.session.approvalPolicy);
      // Explicit controls are captured with the Coform turn. Keep the sandbox
      // fixed; an approval choice never grants unrestricted host access.
      const controls = { ...(input.session.model && input.session.model !== 'default' ? { model: input.session.model } : {}), ...(input.session.reasoningEffort && input.session.reasoningEffort !== 'default' ? { effort: input.session.reasoningEffort } : {}) };
      const config = { cwd: input.cwd, approvalPolicy, sandbox: 'workspace-write', ...(controls.model ? { model: controls.model } : {}), ...(controls.effort ? { config: { model_reasoning_effort: controls.effort } } : {}) };
      const result = object(await client.request(threadId ? 'thread/resume' : 'thread/start', { ...config, ...(threadId ? { threadId } : {}) }));
      threadId = string(object(result['thread'])['id']);
      if (!threadId) throw new Error('Codex did not return a durable thread identity.');
      await input.onSession(threadId);
      if (input.signal.aborted) throw new Error('The session was stopped before its prompt was sent.');
      startingTurn = true;
      const turn = object(await client.request('turn/start', { threadId, input: [{ type: 'text', text: input.text, text_elements: [] }], approvalPolicy, ...controls }));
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
            await input.emit({ ...codexEvent('item/completed', { threadId: childId, turnId: object(childTurn)['id'], item }, input.turnId, threadId), parentId });
          }
        } catch { await input.emit({ turnId: input.turnId, parentId, kind: 'status', title: 'Subagent detail unavailable', text: 'Codex reported this branch, but its stored child history could not be read.', operation: 'event' }); }
      }
    } finally { input.signal.removeEventListener('abort', abort); await client.close(); }
  },
};
