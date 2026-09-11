import type { WorkItem, WorkStatus } from '@coform/contracts';

export const workBoardGroups: ReadonlyArray<{ name: string; className: string; statuses: readonly WorkStatus[]; empty: string }> = [
  { name: 'Up next', className: 'next', statuses: ['proposed', 'ready'], empty: 'No proposed or ready tasks.' },
  { name: 'In progress', className: 'progress', statuses: ['running'], empty: 'No tasks are running.' },
  { name: 'In review', className: 'review', statuses: ['verifying', 'waiting-for-decision'], empty: 'No tasks are awaiting review.' },
  { name: 'Needs attention', className: 'attention', statuses: ['rework', 'blocked', 'failed'], empty: 'No tasks need attention.' },
  { name: 'Completed', className: 'done', statuses: ['completed'], empty: 'No completed tasks yet.' },
  { name: 'Cancelled', className: 'cancelled', statuses: ['cancelled'], empty: 'No cancelled tasks.' },
];

export type BoardStatusFilter = WorkStatus | 'all' | 'review';

export function filterBoardWork(items: readonly WorkItem[], { query, assignee, status }: { query: string; assignee: string; status: BoardStatusFilter }): WorkItem[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => (assignee === 'all' || item.assignee.id === assignee)
    && (status === 'all' || (status === 'review' ? ['verifying', 'waiting-for-decision'].includes(item.status) : item.status === status))
    && terms.every((term) => `${item.title} ${item.objective}`.toLocaleLowerCase().includes(term)))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}
