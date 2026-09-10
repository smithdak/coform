import { describe, expect, it, vi } from 'vitest';
import { createReadyWorkScheduler, type ReadyWork, type WorkflowAdmission } from './scheduler.js';

const work: ReadyWork = { id: 'work-1', revision: 2, status: 'ready', assignee: { kind: 'agent' } };

describe('reconsidering durable ready-work intents', () => {
  it('retries failed admission with the same ID after capacity frees without requiring a new event', async () => {
    let clock = 0;
    let state: 'failed' | 'running' = 'failed';
    const prepareCalls: WorkflowAdmission[] = [];
    const startWorkflow = vi.fn(async (input: WorkflowAdmission) => {
      prepareCalls.push(input);
      if (prepareCalls.length === 2) state = 'running';
      // First accepted workflow ends in a protocol-fixture budget admission failure.
    });
    const scheduler = createReadyWorkScheduler({ readWork: async () => work, startWorkflow, now: () => clock });
    scheduler.remember(work.id);
    await scheduler.tick();
    expect(state).toBe('failed');
    await scheduler.tick();
    expect(startWorkflow).toHaveBeenCalledTimes(1);
    clock = 10_000;
    await scheduler.tick();
    expect(state).toBe('running');
    expect(prepareCalls[0]).toEqual(prepareCalls[1]);
    expect(prepareCalls[1]).toEqual({ workflowId: 'prepare:work-1:2', request: { workItemId: 'work-1', expectedRevision: 2 }, reusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY' });
  });

  it('does not create another invocation while the stable workflow already runs', async () => {
    let clock = 0;
    const activeIds = new Set<string>();
    const invoke = vi.fn();
    const scheduler = createReadyWorkScheduler({
      readWork: async () => work, now: () => clock,
      startWorkflow: async ({ workflowId }) => {
        // Models the adapter's handled WorkflowExecutionAlreadyStartedError.
        if (activeIds.has(workflowId)) return;
        activeIds.add(workflowId); invoke();
      },
    });
    scheduler.remember(work.id);
    await scheduler.tick();
    clock = 10_000; await scheduler.tick();
    scheduler.remember(work.id); await scheduler.tick();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect([...activeIds]).toEqual(['prepare:work-1:2']);
  });

  it.each([
    { ...work, status: 'running' }, { ...work, status: 'completed' },
    { ...work, assignee: { kind: 'human' } }, undefined,
    { ...work, executionKind: 'engineering' as const },
  ])('removes ineligible current work instead of trusting an earlier ready event: %j', async (current) => {
    const startWorkflow = vi.fn();
    const scheduler = createReadyWorkScheduler({ readWork: async () => current, startWorkflow });
    scheduler.remember(work.id);
    await scheduler.tick();
    expect(scheduler.size).toBe(0);
    expect(startWorkflow).not.toHaveBeenCalled();
  });

  it('rereads current revision, deduplicates overlapping ticks, and allows budget events to accelerate reconsideration', async () => {
    let revision = 2;
    const readWork = vi.fn(async () => ({ ...work, revision }));
    const startWorkflow = vi.fn();
    const scheduler = createReadyWorkScheduler({ readWork, startWorkflow, now: () => 0 });
    scheduler.remember(work.id);
    await Promise.all([scheduler.tick(), scheduler.tick()]);
    expect(readWork).toHaveBeenCalledTimes(1);
    revision = 3; scheduler.nudge(); await scheduler.tick();
    expect(startWorkflow.mock.calls[1]?.[0].workflowId).toBe('prepare:work-1:3');
  });

  it('bounds each poll and rotates denied candidates so another engagement gets considered', async () => {
    const onError = vi.fn();
    const startWorkflow = vi.fn();
    const scheduler = createReadyWorkScheduler({
      now: () => 0, maxPerTick: 1, onError, startWorkflow,
      readWork: async (id) => { if (id === 'denied-work') throw new Error('Capacity unavailable'); return { ...work, id }; },
    });
    scheduler.remember('denied-work'); scheduler.remember('other-engagement-work');
    await scheduler.tick();
    expect(startWorkflow).not.toHaveBeenCalled();
    await scheduler.tick();
    expect(startWorkflow).toHaveBeenCalledTimes(1);
    expect(startWorkflow.mock.calls[0]?.[0].request.workItemId).toBe('other-engagement-work');
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
