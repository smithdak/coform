import { createHash } from 'node:crypto';
import { EngineeringAttemptSchema, EngineeringBrokerActionSchema, EngineeringBrokerRequestSchema, type EngineeringAttempt, type EngineeringBrokerAction } from '@coform/contracts';
import type { EngineeringWorkspaceStore } from './workspace.js';

export const providerEngineeringCapabilities = {
  structuredOutput: true, interrupt: true, resume: 'artifact-checkpoint', toolAuthorization: 'pre-execution',
  usage: 'reported', isolationProfiles: ['brokered-files@1'],
} as const;
const digest = (body: string): string => createHash('sha256').update(body).digest('hex');

/** Model work receives only broker actions. Checkpoint creation belongs to the trusted supervisor. */
export async function runProviderEngineering<T>(input: {
  attempt: EngineeringAttempt; tools: Pick<EngineeringWorkspaceStore, 'execute'>; signal: AbortSignal;
  generate(execute: (action: Exclude<EngineeringBrokerAction, { operation: 'workspace.checkpoint' }>) => Promise<unknown>): Promise<T>;
}) {
  const attempt = EngineeringAttemptSchema.parse(input.attempt);
  input.signal.throwIfAborted();
  if (attempt.mode !== 'provider') throw new Error('The provider runner requires an explicitly admitted provider attempt');
  const { id: _id, status: _status, sessionRef: _session, checkpointId: _checkpointId, checkpointDigest: _checkpointDigest, ...binding } = attempt;
  let sequence = 0; let sourceDigest: string | undefined; let initialSourceDigest: string | undefined; let edited = false;
  const read = new Map<string, string | null>();
  async function call(rawAction: EngineeringBrokerAction) {
    input.signal.throwIfAborted();
    const action = EngineeringBrokerActionSchema.parse(rawAction);
    if (action.operation !== 'workspace.checkpoint' && sequence >= 31) throw new Error('The provider tool allowance is exhausted; the final broker operation is reserved for its checkpoint');
    const request = EngineeringBrokerRequestSchema.parse({ ...binding, id: `provider-${digest(`${attempt.attemptId}:${++sequence}`)}`, operation: action.operation,
      expectedCheckpointDigest: attempt.checkpointDigest ?? null, bodyDigest: digest(JSON.stringify(action)) });
    const result = await input.tools.execute(request, action, input.signal);
    input.signal.throwIfAborted();
    if (result.operation !== action.operation) throw new Error('The broker returned a different tool receipt');
    return { request, action, result };
  }
  const output = await input.generate(async (rawAction) => {
    const action = EngineeringBrokerActionSchema.parse(rawAction);
    if (action.operation === 'workspace.checkpoint') throw new Error('Only the supervisor may finalize an engineering checkpoint');
    if (action.operation === 'workspace.applyChanges' && action.edits.some((edit) => !read.has(edit.path) || read.get(edit.path) !== edit.expectedDigest)) throw new Error('Provider edits require the exact digest from a preceding file read');
    const { result } = await call(action);
    if (result.operation === 'repository.readFiles') {
      for (const file of result.files) read.set(file.path, file.digest);
      initialSourceDigest ??= result.sourceDigest;
      sourceDigest = result.sourceDigest;
    } else if (result.operation === 'workspace.applyChanges') {
      edited = true; sourceDigest = result.sourceDigest;
      for (const edit of action.operation === 'workspace.applyChanges' ? action.edits : []) read.delete(edit.path);
    }
    return result;
  });
  if (!edited || !sourceDigest || sourceDigest === initialSourceDigest) throw new Error('The provider produced no source change to checkpoint');
  const checkpoint = await call({ operation: 'workspace.checkpoint', sourceDigest });
  if (checkpoint.result.operation !== 'workspace.checkpoint' || checkpoint.action.operation !== 'workspace.checkpoint') throw new Error('The broker returned a different checkpoint receipt');
  return { mode: 'provider' as const, ...checkpoint.result, request: checkpoint.request, action: checkpoint.action, output };
}
