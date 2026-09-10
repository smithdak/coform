import { createHash } from 'node:crypto';
import { EngineeringAttemptSchema, EngineeringBrokerActionSchema, EngineeringBrokerRequestSchema, type EngineeringAttempt, type EngineeringBrokerAction } from '@coform/contracts';
import type { EngineeringWorkspaceStore } from './workspace.js';

export const deterministicEngineeringCapabilities = {
  structuredOutput: true, interrupt: true, resume: 'artifact-checkpoint', toolAuthorization: 'pre-execution',
  usage: 'unavailable', isolationProfiles: ['brokered-files@1'],
} as const;
const digest = (body: string): string => createHash('sha256').update(body).digest('hex');

/** A controlled operator-specified edit proves the file protocol. It is neither a model evaluation nor native runtime conformance. */
export async function runDeterministicEngineeringFixture(input: {
  attempt: EngineeringAttempt;
  tools: Pick<EngineeringWorkspaceStore, 'execute'>;
  replacements: { path: string; content: string }[];
  signal?: AbortSignal;
}) {
  const attempt = EngineeringAttemptSchema.parse(input.attempt);
  if (attempt.mode !== 'fixture') throw new Error('The deterministic fixture cannot execute or certify a native runtime');
  const { id: _id, status: _status, sessionRef: _session, checkpointId: _checkpointId, checkpointDigest: _checkpointDigest, ...binding } = attempt;
  async function call(stage: string, rawAction: EngineeringBrokerAction) {
    input.signal?.throwIfAborted();
    const action = EngineeringBrokerActionSchema.parse(rawAction);
    const request = EngineeringBrokerRequestSchema.parse({ ...binding, id: `fixture-${digest(`${attempt.attemptId}:${stage}`)}`,
      operation: action.operation, expectedCheckpointDigest: attempt.checkpointDigest ?? null, bodyDigest: digest(JSON.stringify(action)) });
    return { request, action, result: await input.tools.execute(request, action, input.signal) };
  }
  const read = await call('read', { operation: 'repository.readFiles', paths: input.replacements.map((edit) => edit.path) });
  if (read.result.operation !== 'repository.readFiles') throw new Error('The broker returned a different tool receipt');
  const currentFiles = read.result.files;
  const edited = await call('edit', { operation: 'workspace.applyChanges', edits: input.replacements.map((edit) => ({
    path: edit.path, expectedDigest: currentFiles.find((file) => file.path === edit.path)?.digest ?? null, content: edit.content,
  })) });
  if (edited.result.operation !== 'workspace.applyChanges') throw new Error('The broker returned a different edit receipt');
  const checkpoint = await call('checkpoint', { operation: 'workspace.checkpoint', sourceDigest: edited.result.sourceDigest });
  if (checkpoint.result.operation !== 'workspace.checkpoint' || checkpoint.action.operation !== 'workspace.checkpoint') throw new Error('The broker returned a different checkpoint receipt');
  return { mode: 'fixture' as const, ...checkpoint.result, request: checkpoint.request, action: checkpoint.action };
}
