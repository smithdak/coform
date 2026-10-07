import { lazy, Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, Check, ChevronDown, Circle, FileText, Flag, LockKeyhole, Plus, X } from 'lucide-react';
import type { WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import type { BoardStatusFilter } from './work-board';
import { Avatar, dateTime, ErrorNotice, Loading, StatusBadge } from './components';
import './overview.css';

const ExecutionAllowance = lazy(() => import('./Budget').then((module) => ({ default: module.ExecutionAllowance })));
const EngagementReport = lazy(() => import('./EngagementReport').then(module => ({ default: module.EngagementReport })));

export function ContextPanel({ data, peopleOnly, onClose, onSelectWork }: { data: EngagementData; peopleOnly: boolean; onClose: () => void; onSelectWork: (work: WorkItem) => void }) {
  const attention = data.workItems.filter((item) => ['blocked', 'waiting-for-decision', 'verifying'].includes(item.status));
  return <><div className="panel-header"><span className="eyebrow">{peopleOnly ? 'PEOPLE & AGENTS' : 'IN THIS ENGAGEMENT'}</span>{peopleOnly ? <button className="icon-button" aria-label="Close people panel" onClick={onClose}><X size={17} /></button> : <span className="panel-flower">✳</span>}</div><div className="context-content">{!peopleOnly ? <div className="context-intro"><div className="context-symbol"><span>↗</span></div><h2>One team.<br />Shared momentum.</h2><p>Bring the conversation, the work, and the decisions together.</p></div> : null}<section className="context-section"><div className="context-section-title"><h3>Your team</h3><span>{data.members.length}</span></div><div className="member-list">{data.members.map((member) => <div className="member-row" key={member.id}><Avatar actor={member} small /><div><strong>{member.name}{member.kind === 'agent' ? <span className="agent-label">Agent</span> : null}</strong><span>{member.role}</span></div></div>)}</div><p className="context-fineprint"><LockKeyhole size={11} />Membership sets access. Agent identity is separate from execution authority.</p></section>{!peopleOnly ? <><section className="context-section"><div className="context-section-title"><h3>Worth a look</h3><Flag size={13} /></div>{attention.length ? attention.slice(0, 3).map((work) => <button key={work.id} className="attention-item" onClick={() => onSelectWork(work)}><StatusBadge status={work.status} /><strong>{work.title}</strong><ArrowUpRight size={14} /></button>) : <div className="quiet-state"><span><Check size={15} /></span><div><strong>A little breathing room.</strong><p>No work is blocked or waiting for review.</p></div></div>}</section><section className="context-section context-document"><FileText size={18} /><div><strong>{data.documents.length} shared {data.documents.length === 1 ? 'document' : 'documents'}</strong><p>Ideas with a version history.<br />Decisions with a clear source.</p></div></section></> : <section className="context-section"><h3>Participation is explicit</h3><p className="context-prose">People and agents can be mentioned in a room and assigned work. Members see only the spaces and channels they are authorized to access.</p><p className="context-prose">Agent execution availability depends on a connected runtime, provider, and grant. Membership alone does not start an execution.</p></section>}</div></>;
}

interface Readiness { database?: { status: string; kind?: string }; workflow?: { status: string }; runner?: { status: string }; providers?: { status: string }; realtime?: { status: string } }

const taskPriority: Record<WorkItem['status'], number> = { blocked: 0, failed: 1, 'waiting-for-decision': 2, verifying: 3, rework: 4, ready: 5, running: 6, proposed: 7, completed: 8, cancelled: 9 };

export function overviewOpenTasks(workItems: WorkItem[]) {
  return workItems.filter((work) => work.status !== 'completed' && work.status !== 'cancelled')
    .sort((a, b) => taskPriority[a.status] - taskPriority[b.status] || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.id.localeCompare(b.id));
}

export function Overview({ data, onSelectWork, onCreateWork, onViewWork }: { data: EngagementData; onSelectWork: (work: WorkItem) => void; onCreateWork: () => void; onViewWork: (status?: BoardStatusFilter) => void }) {
  const [reportOpen, setReportOpen] = useState(false);
  const readiness = useQuery({ queryKey: ['readiness'], queryFn: () => api<Readiness>('/api/readiness'), refetchInterval: 30_000 });
  const humanCount = data.members.filter((member) => member.kind === 'human').length;
  const agentCount = data.members.filter((member) => member.kind === 'agent').length;
  const openTasks = overviewOpenTasks(data.workItems);
  const events = [...data.events].reverse().slice(0, 6);
  const queues: { status: BoardStatusFilter; label: string; count: number }[] = [
    { status: 'running', label: 'In progress', count: data.workItems.filter((work) => work.status === 'running').length },
    { status: 'review', label: 'In review', count: data.workItems.filter((work) => ['verifying', 'waiting-for-decision'].includes(work.status)).length },
    { status: 'blocked', label: 'Blocked', count: data.workItems.filter((work) => work.status === 'blocked').length },
    { status: 'completed', label: 'Completed', count: data.workItems.filter((work) => work.status === 'completed').length },
  ];
  const readinessItems = readiness.data ? [
    { name: 'Workspace database', description: 'Durable conversations and business records', value: readiness.data.database?.status ?? 'unknown' },
    { name: 'Workflow service', description: 'Coordination that survives disconnections', value: readiness.data.workflow?.status ?? 'unknown' },
    { name: 'Execution runner', description: 'Isolated, authorized agent execution', value: readiness.data.runner?.status ?? 'unknown' },
    { name: 'Workflow model providers', description: 'Operator configuration for workflow model execution', value: readiness.data.providers?.status ?? 'unknown' },
  ] : [];

  return <div className="overview-page">
    <div className="overview-body">
      <div className="overview-team-summary"><p>{humanCount} {humanCount === 1 ? 'person' : 'people'} · {agentCount} {agentCount === 1 ? 'agent' : 'agents'}</p><span>{new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date())}</span></div>
      <nav className="overview-queues" aria-label="Task status queues">
        {queues.map((queue) => <button type="button" key={queue.status} onClick={() => onViewWork(queue.status)}><span>{queue.label}</span><strong>{queue.count}</strong><ArrowRight size={14} aria-hidden="true" /><span className="sr-only">tasks, view queue</span></button>)}
      </nav>
      <div className="overview-team-work">
        <section className="overview-tasks" aria-labelledby="overview-open-tasks">
          <div className="overview-section-heading"><h2 id="overview-open-tasks">Open tasks <span>{openTasks.length}</span></h2><button type="button" className="overview-link" onClick={() => onViewWork()}>View all tasks<ArrowRight size={14} aria-hidden="true" /></button></div>
          {openTasks.length ? <>
            <ul className="overview-task-list">
              {openTasks.slice(0, 6).map((work) => {
                const owner = data.members.find((member) => member.id === work.assignee.id);
                return <li key={work.id}><button type="button" className="overview-task" onClick={() => onSelectWork(work)}>
                  <span className="overview-task-copy"><strong>{work.title}</strong><span className="overview-task-owner">{owner ? <><Avatar actor={owner} small /><span>{owner.name}{owner.kind === 'agent' ? ' · Agent' : ''}</span></> : <span>Owner unavailable</span>}</span></span>
                  <StatusBadge status={work.status} />
                </button></li>;
              })}
            </ul>
            <p className="overview-list-note">{openTasks.length > 6 ? `Showing 6 of ${openTasks.length} open tasks. ` : ''}Blocked and review tasks appear first.</p>
          </> : <div className="overview-empty"><h3>{data.workItems.length ? 'No open tasks' : 'Start with a task'}</h3><p>{data.workItems.length ? 'Completed and cancelled tasks are in the full task list.' : 'Give the team a clear objective and an owner.'}</p><button type="button" className="button secondary" onClick={onCreateWork}><Plus size={14} aria-hidden="true" />New task</button></div>}
        </section>
        <section className="overview-activity" aria-labelledby="overview-recent-activity">
          <div className="overview-section-heading"><h2 id="overview-recent-activity">Recent activity</h2></div>
          {events.length ? <ol className="overview-event-list">{events.map((event) => <li key={event.id}><strong>{eventLabel(event.type)}</strong><time dateTime={event.createdAt}>{dateTime(event.createdAt)}</time></li>)}</ol> : <p className="overview-list-note">Workspace activity will appear as your team contributes.</p>}
        </section>
      </div>
      <details className="overview-report" onToggle={event => setReportOpen(event.currentTarget.open)}><summary><span><strong>Outcomes & effort</strong><span>Accepted outcomes, provider coverage, rework and recorded effort</span></span><ChevronDown size={16} aria-hidden="true" /></summary>{reportOpen ? <Suspense fallback={<Loading text="Opening engagement report…" />}><EngagementReport key={data.engagement.id} data={data} onSelectWork={onSelectWork} /></Suspense> : null}</details>
      <details className="overview-operations">
        <summary><span><strong>Execution & installation</strong><span>Allowance, provider charges and connection status</span></span><ChevronDown size={16} aria-hidden="true" /></summary>
        <div className="overview-operations-content">
          <Suspense fallback={<p className="budget-loading" role="status">Loading execution allowance…</p>}><ExecutionAllowance engagementId={data.engagement.id} /></Suspense>
          <section className="overview-installation" aria-labelledby="overview-installation-title">
            <div className="overview-section-heading"><h2 id="overview-installation-title">Installation readiness</h2></div>
            <p className="overview-list-note">Configuration does not confirm a successful execution.</p>
            {readiness.isPending ? <Loading text="Checking installation…" /> : readiness.error ? <ErrorNotice message={errorMessage(readiness.error)} retry={() => { void readiness.refetch(); }} /> : <dl className="overview-readiness-list">{readinessItems.map((item) => <div key={item.name}>
              <dt><span className={item.value === 'ready' ? 'overview-readiness-icon is-ready' : 'overview-readiness-icon'}>{item.value === 'ready' ? <Check size={16} aria-hidden="true" /> : <Circle size={14} aria-hidden="true" />}</span><span><strong>{item.name}</strong><span>{item.description}</span></span></dt>
              <dd className={item.value === 'ready' ? 'is-ready' : undefined}>{item.value === 'unconfigured' ? 'Not configured' : item.value === 'configured' ? 'Configured · unverified' : item.value === 'unknown' ? 'Unknown' : item.value}</dd>
            </div>)}</dl>}
            <p className="overview-list-note">Subscription connections are managed in My work.</p>
          </section>
          <p className="overview-outcome-note">Business impact has not been measured. Execution allowances and reported provider charges alone do not establish customer value.</p>
        </div>
      </details>
    </div>
  </div>;
}

function eventLabel(type: string) {
  return type.replace(/[._-]/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
}
