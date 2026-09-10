import { deliveryWorkflowId } from './identity.js';

export interface ReadyWork {
  id: string;
  revision: number;
  status: string;
  executionKind?: 'document' | 'engineering' | undefined;
  assignee: { kind: string };
}
export interface WorkflowAdmission {
  workflowId: string;
  request: { workItemId: string; expectedRevision: number };
  reusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY';
}

/** Reconsider ready intents; only the locked API transaction can admit actual execution. */
export function createReadyWorkScheduler(config: {
  readWork: (id: string) => Promise<ReadyWork | undefined>;
  startWorkflow: (admission: WorkflowAdmission) => Promise<void>;
  onError?: (error: unknown, workItemId: string) => void;
  now?: () => number;
  reconsiderAfterMs?: number;
  maxPerTick?: number;
}) {
  const clock = config.now ?? Date.now;
  const reconsiderAfterMs = config.reconsiderAfterMs ?? 10_000;
  const maxPerTick = config.maxPerTick ?? 25;
  if (!Number.isSafeInteger(reconsiderAfterMs) || reconsiderAfterMs < 1 || !Number.isSafeInteger(maxPerTick) || maxPerTick < 1) throw new Error('Scheduler polling must have positive bounded limits');
  const candidates = new Map<string, number>();
  let pending: Promise<void> | undefined;
  async function reconsider(): Promise<void> {
    let attempted = 0;
    for (const [id, eligibleAt] of [...candidates]) {
      if (attempted >= maxPerTick) break;
      if (eligibleAt > clock()) continue;
      attempted += 1;
      // Rotation keeps one repeatedly denied scope from monopolizing a bounded poll.
      candidates.delete(id);
      candidates.set(id, clock() + reconsiderAfterMs);
      try {
        const work = await config.readWork(id);
        if (!work || work.id !== id || work.status !== 'ready' || work.assignee.kind !== 'agent' || work.executionKind === 'engineering') {
          candidates.delete(id);
          continue;
        }
        if (!Number.isSafeInteger(work.revision) || work.revision < 1) throw new Error('Ready work requires a current positive revision');
        await config.startWorkflow({
          workflowId: deliveryWorkflowId(work.id, work.revision),
          request: { workItemId: work.id, expectedRevision: work.revision },
          reusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY',
        });
      } catch (error) { config.onError?.(error, id); }
    }
  }
  return {
    get size() { return candidates.size; },
    remember(id: string) { candidates.set(id, 0); },
    nudge() { for (const id of candidates.keys()) candidates.set(id, 0); },
    tick(): Promise<void> {
      pending ??= reconsider().finally(() => { pending = undefined; });
      return pending;
    },
  };
}
