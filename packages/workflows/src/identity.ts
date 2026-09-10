export function deliveryWorkflowId(workItemId: string, revision: number): string {
  return `prepare:${workItemId}:${revision}`;
}
