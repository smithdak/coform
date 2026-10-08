/** Prospectively declared synthetic transport profile. Never change bounds after a failed measurement. */
export const subscriptionSchedulingProfile = {
  version: 1, id: 'subscription-scheduling@1',
  engagements: 4, connectionOwners: 2, distinctConnectionIds: 2, accountConcurrency: 1,
  approvedMandates: 8, childrenPerMandate: 4, childTasks: 32,
  initialChildren: 26, laterChildren: 3, deliberatelyUnstartedChildren: 3,
  expectedInvocations: 29, expectedCompletedChildren: 28, interruptedInvocations: 1,
  dispatcherReplicas: 2, runnerProcesses: 2, runnerCapacity: 1,
  temporalWorkers: 1, temporalActivitySlotsPerWorker: 2,
  providerDelayMs: [80, 160, 240], interruptedDelayMs: 90_000,
  runtimeSeconds: 60, interruptedRuntimeSeconds: 45,
  consentAttemptsPerEngagement: 20, engagementRuntimeSeconds: 2400, engagementGenerations: 20, engagementConcurrency: 2,
  parentRuntimeSeconds: 240, parentGenerations: 4, parentConcurrency: 1,
  monetary: 'unmeasured-subscription-plan', observedMinor: null,
  planQuota: 'external-not-measured',
  overlapCoordination: 'First actual Responses invocation in each primary healthy engagement waits for the other before its ordinary delay; shared-account contenders are never reprioritized.',
  phases: [
    'Queue 26 children across account A primary/shared engagements and account B primary engagement, and require every child to complete.',
    'Start one separate account B child, kill its runner after actual Responses entry, restart and retry the exact run without replay, then explicitly block that work.',
    'Queue one account A and one account B probe. A must complete before the original interrupted B deadline; B must wait for that exact deadline before invoking.',
    'Require 28 complete results, one interrupted invocation with unmeasured usage, and three reviewed but deliberately unstarted interruption siblings.',
  ],
} as const;

export const subscriptionSchedulingLimits = {
  setupAndExecutionMs: 300_000, totalMeasuredMs: 180_000,
  initialConsiderationMaxMs: 15_000, initialCompletionMaxMs: 120_000,
  probeCompletionMaxMs: 60_000, runnerReadinessMaxMs: 15_000,
  overlapRendezvousMaxMs: 40_000, invocationsPerRun: 1,
  unexpectedResponses: 0,
} as const;
