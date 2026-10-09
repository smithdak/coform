import { createHash, randomUUID } from 'node:crypto';
import type { Hono, Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  CreateDocumentSuggestionRequestSchema, DocumentSuggestionTargetSchema, DocumentSuggestionExecutionSchema,
  DocumentSuggestionRequestReceiptSchema, DocumentSuggestionDetailSchema, DocumentSuggestionRunProjectionSchema,
  DocumentSuggestionRuntimeInputSchema, WorkItemSchema, businessBindingPayload,
  documentSuggestionTargetPayload, type Actor, type ActorRef, type Scope, type SharedDocument, type WorkItem,
  type BusinessBinding, type ContextBundle, type DocumentRun, type DocumentSuggestionTarget,
  type DocumentSuggestionExecution, type DocumentSuggestionCheckpoint, type DocumentProposalSourceBinding,
  type LiveDocumentProposal, type AcceptedRequirementRecords,
} from '@coform/contracts';
import { assertScope, assertRevision, assertDependenciesReady, transitionWorkItem, DomainError, assertDocumentSuggestionAdmission, assertDocumentSuggestionContext, assertDocumentSuggestionAuthority, createDocumentProposalExecutionBinding } from '@coform/domain';
import { captureAnchor, resolveAnchor } from '@coform/document-sync/anchors';
import { decodeCanonical } from '@coform/document-sync/canonical';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import type { CanonicalDocumentServices } from './document-state.js';
import type { registerDocumentProposalRoutes } from './document-proposals.js';
import type { ExecutionBudgets } from './budgets.js';
import { contextDigestMatches } from './context.js';
import type { Prerequisites } from './dependency-plans.js';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
export type DocumentGrant = { id: string; scope: Scope; actor: ActorRef; operations: string[]; targetIds: string[]; generation: number; expiresAt: string; revokedAt?: string };
type Services = {
  database: Database; documents: CanonicalDocumentServices; proposals: ReturnType<typeof registerDocumentProposalRoutes>; budgets: ExecutionBudgets;
  prerequisites: Prerequisites;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<T>;
  actorForSession(token: string | undefined, sql?: SqlConnection): Promise<Actor>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>): Promise<T>;
  currentRecords(sql: SqlConnection, work: WorkItem): Promise<AcceptedRequirementRecords[]>;
  recordsFor(sql: SqlConnection, scope: Scope, binding: BusinessBinding, actor: ActorRef): Promise<AcceptedRequirementRecords[]>;
  currentBusinessBinding(sql: SqlConnection, work: WorkItem): Promise<BusinessBinding>;
  assertBusinessBinding(sql: SqlConnection, scope: Scope, binding: BusinessBinding, actor: ActorRef, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<void>;
  contextForRun(sql: SqlConnection, run: Pick<DocumentRun, 'id' | 'actor'>, work: WorkItem, reservedCharacters?: number): Promise<ContextBundle>;
};
export class DocumentSuggestionApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: 400 | 403 | 404 | 409 | 503 = 409) { super(message); }
}
const fail = (code: string, message: string, status: DocumentSuggestionApiError['status'] = 409): never => { throw new DocumentSuggestionApiError(code, message, status); };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const sameActor = (a: ActorRef, b: ActorRef) => a.id === b.id && a.kind === b.kind;
const denied = (error: unknown) => error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH'].includes(error.code) || Boolean(error && typeof error === 'object' && 'status' in error && [403, 404].includes(Number(error.status)));

export function registerDocumentSuggestionRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services) {
  const { database, entity, command, documents, proposals } = services;
  async function rawTarget(sql: SqlConnection, id: string): Promise<DocumentSuggestionTarget> {
    const raw = await getEntity(sql, 'document-suggestion-target', id);
    if (!raw) return fail('NOT_FOUND', 'The captured document suggestion request is unavailable.', 404);
    const parsed = DocumentSuggestionTargetSchema.safeParse(raw);
    if (!parsed.success || hash(documentSuggestionTargetPayload(parsed.data)) !== parsed.data.digest) return fail('SUGGESTION_INTEGRITY_FAILURE', 'The immutable document suggestion target failed its digest check.', 503);
    return parsed.data;
  }
  async function targetSources(sql: SqlConnection, target: DocumentSuggestionTarget, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<void> {
    const address = `suggestion-target-source:${target.id}`;
    if (ancestry.has(address)) return fail('ACCESS_DENIED', 'The suggestion source dependency graph cannot be authorized.', 403);
    const key = `${address}:${actor.kind}:${actor.id}`; if (verified.has(key)) return;
    const trail = new Set([...ancestry, address]);
    await proposals.assertSourceBinding(sql, target.scope, target.sourceBinding, actor, trail, verified, target.documentId);
    await services.assertBusinessBinding(sql, target.scope, target.businessBinding, actor, trail, verified);
    if (target.prerequisiteBinding) await services.prerequisites.retained(sql, target.scope, target.prerequisiteBinding, actor, trail, verified);
    verified.add(key);
  }
  async function authorizeTarget(sql: SqlConnection, raw: DocumentSuggestionTarget, actor: ActorRef, write = false, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<void> {
    const target = await rawTarget(sql, raw.id); assertScope(raw.scope, target.scope);
    const document = await entity<SharedDocument>(sql, 'document', target.documentId, actor, write, false, ancestry, verified); assertScope(target.scope, document.scope);
    const work = target.prerequisiteBinding ? await services.prerequisites.container(sql, target.scope, target.workItemId, actor) : await entity<WorkItem>(sql, 'work', target.workItemId, actor, write, false, ancestry, verified); assertScope(target.scope, work.scope);
    await targetSources(sql, target, actor, ancestry, verified);
  }
  async function taskSources(sql: SqlConnection, work: Pick<WorkItem, 'id' | 'scope' | 'documentTask'>, actor: ActorRef, ancestry: ReadonlySet<string>, verified: Set<string>): Promise<void> {
    if (work.documentTask?.kind !== 'suggest-document') return;
    const target = await rawTarget(sql, work.documentTask.targetId); assertScope(work.scope, target.scope);
    if (target.digest !== work.documentTask.targetDigest || target.workItemId !== work.id) return fail('SUGGESTION_INTEGRITY_FAILURE', 'The work task differs from its original suggestion target.', 503);
    await targetSources(sql, target, actor, ancestry, verified);
  }
  async function targetForRun(sql: SqlConnection, run: DocumentRun, live: boolean): Promise<DocumentSuggestionTarget> {
    if (run.documentTask?.kind !== 'suggest-document') return fail('SUGGESTION_OPERATION_REQUIRED', 'This execution does not grant document suggestion authority.', 403);
    const target = await rawTarget(sql, run.documentTask.targetId);
    assertScope(run.scope, target.scope);
    if (target.digest !== run.documentTask.targetDigest || target.workItemId !== run.workItemId || target.workRevision !== run.workRevision || !sameActor(target.assignee, run.actor)) return fail('SUGGESTION_INTEGRITY_FAILURE', 'The execution does not bind the exact captured suggestion target.', 503);
    await authorizeTarget(sql, target, run.actor);
    if (live) await authorizeTarget(sql, target, target.requestedBy, true);
    return target;
  }
  async function admission(sql: SqlConnection, work: WorkItem): Promise<DocumentSuggestionTarget | undefined> {
    if (work.documentTask?.kind !== 'suggest-document') return undefined;
    const target = await rawTarget(sql, work.documentTask.targetId);
    assertScope(work.scope, target.scope);
    if (work.status !== 'ready' || work.revision !== target.workRevision || work.documentTask.targetDigest !== target.digest || work.id !== target.workItemId || !sameActor(work.assignee, target.assignee)) return fail('STALE_SUGGESTION_TARGET', 'Create a fresh suggestion request after this work changed.');
    if (businessBindingPayload(await services.currentBusinessBinding(sql, work)) !== businessBindingPayload(target.businessBinding)) return fail('STALE_SUGGESTION_TARGET', 'The accepted conditions changed after this suggestion request.');
    await services.prerequisites.current(sql, work, target.prerequisiteBinding, target.assignee);
    await assertDocumentSuggestionAdmission({ target, work, acceptedRequirements: await services.currentRecords(sql, work), dependencies: await listEntities<WorkItem>(sql, 'work', work.scope.engagementId) });
    await authorizeTarget(sql, target, target.requestedBy, true); await authorizeTarget(sql, target, target.assignee, true);
    return target;
  }
  function reservedCharacters(target: DocumentSuggestionTarget): number { return target.instruction.length + target.anchor.expectedText.length; }
  async function persistExecution(sql: SqlConnection, run: DocumentRun, target: DocumentSuggestionTarget, bundle: ContextBundle): Promise<void> {
    if (!run.attemptId || run.documentTask?.kind !== 'suggest-document') return fail('SUGGESTION_INTEGRITY_FAILURE', 'The suggestion attempt was not durably reserved.', 503);
    const execution = DocumentSuggestionExecutionSchema.parse({ id: run.id, scope: run.scope, workItemId: run.workItemId, workRevision: run.workRevision, actor: run.actor, attemptId: run.attemptId, fencingGeneration: run.fencingGeneration, documentTask: run.documentTask, contextBundle: { id: bundle.id, digest: bundle.digest }, businessBinding: target.businessBinding, ...(run.prerequisiteBinding ? { prerequisiteBinding: run.prerequisiteBinding } : {}) });
    await validateContext(sql, target, execution, bundle);
    await putEntity(sql, 'document-suggestion-execution', execution, true);
  }
  async function validateContext(sql: SqlConnection, target: DocumentSuggestionTarget, execution: DocumentSuggestionExecution, bundle: ContextBundle): Promise<void> {
    assertScope(target.scope, execution.scope); assertScope(target.scope, bundle.scope);
    if (!services.prerequisites.same(target.prerequisiteBinding, execution.prerequisiteBinding) || !services.prerequisites.same(target.prerequisiteBinding, bundle.prerequisiteBinding)) return fail('SUGGESTION_INTEGRITY_FAILURE', 'The original suggestion prerequisite receipt changed.', 503);
    if (!contextDigestMatches(bundle) || execution.contextBundle.id !== bundle.id || execution.contextBundle.digest !== bundle.digest || bundle.runId !== execution.id || bundle.workItemId !== target.workItemId || bundle.workRevision !== target.workRevision || !sameActor(bundle.actor, target.assignee) || !sameActor(execution.actor, target.assignee) || execution.workItemId !== target.workItemId || execution.workRevision !== target.workRevision || execution.documentTask.targetId !== target.id || execution.documentTask.targetDigest !== target.digest || businessBindingPayload(execution.businessBinding) !== businessBindingPayload(target.businessBinding)) return fail('SUGGESTION_INTEGRITY_FAILURE', 'The immutable suggestion execution and its exact inputs disagree.', 503);
    const input = DocumentSuggestionRuntimeInputSchema.safeParse({ objective: bundle.objective, contextBundle: bundle, selectedText: target.anchor.expectedText, instruction: target.instruction });
    if (!input.success) return fail('CONTEXT_LIMIT', 'The complete selection, instruction, objective, and required source bodies exceed this suggestion profile.');
    await assertDocumentSuggestionContext({ target, execution, contextBundle: bundle, acceptedRequirements: await services.recordsFor(sql, target.scope, target.businessBinding, target.assignee) });
  }
  async function execution(sql: SqlConnection, run: DocumentRun, target: DocumentSuggestionTarget, bundle: ContextBundle): Promise<DocumentSuggestionExecution> {
    const record = DocumentSuggestionExecutionSchema.parse(await getEntity(sql, 'document-suggestion-execution', run.id));
    await validateContext(sql, target, record, bundle);
    if (record.attemptId !== run.attemptId) return fail('SUGGESTION_INTEGRITY_FAILURE', 'The suggestion attempt differs from its immutable admission record.', 503);
    return record;
  }
  function assertGrant(run: DocumentRun, grant: DocumentGrant | undefined): void {
    if (!grant || grant.id !== run.grantId || !sameActor(grant.actor, run.actor)) return fail('GRANT_DENIED', 'The execution grant belongs to another actor or operation.', 403);
    assertScope(run.scope, grant.scope);
    const suggest = run.documentTask?.kind === 'suggest-document';
    const operation = suggest ? 'document.propose' : run.documentTask?.kind === 'review-deliverable' ? 'review-deliverable' : 'prepare-document';
    if (grant.operations.length !== 1 || grant.operations[0] !== operation || !grant.targetIds.includes(run.workItemId)) return fail('GRANT_DENIED', 'The execution grant does not authorize this document operation.', 403);
    if (!suggest && (grant.targetIds.length !== 1 || grant.targetIds[0] !== run.workItemId)) return fail('GRANT_DENIED', 'The preparation grant has different target bindings.', 403);
  }
  async function live(sql: SqlConnection, run: DocumentRun, work: WorkItem, grant: DocumentGrant | undefined, bundle: ContextBundle, resolveSelection = false, workerId = run.workerId): Promise<DocumentSuggestionTarget> {
    assertGrant(run, grant);
    const target = await targetForRun(sql, run, true);
    await services.prerequisites.current(sql, work, run.prerequisiteBinding, run.actor);
    if (work.status !== 'running' || work.revision !== target.workRevision + 1 || work.documentTask?.kind !== 'suggest-document' || work.documentTask.targetId !== target.id || work.documentTask.targetDigest !== target.digest || !sameActor(work.assignee, target.assignee) || !grant || grant.generation !== run.fencingGeneration || grant.revokedAt || Date.parse(grant.expiresAt) <= Date.now() || grant.targetIds.length !== 3 || new Set(grant.targetIds).size !== 3 || ![target.workItemId, target.documentId, target.id].every((id) => grant.targetIds.includes(id))) return fail('STALE_FENCE', 'The captured suggestion no longer has current execution authority.');
    if (businessBindingPayload(await services.currentBusinessBinding(sql, work)) !== businessBindingPayload(target.businessBinding)) return fail('STALE_SUGGESTION_TARGET', 'The accepted condition set changed after admission.');
    const record = await execution(sql, run, target, bundle);
    if (!workerId) return fail('GRANT_DENIED', 'Suggestion dispatch and publication require the owning worker identity.', 403);
    await assertDocumentSuggestionAuthority({ target, execution: record, contextBundle: bundle, acceptedRequirements: await services.currentRecords(sql, work), work, run, grant, budget: (await services.budgets.projection(sql, run.scope)).budget, reservation: await services.budgets.get(sql, run), workerId, now: now(), phase: resolveSelection ? 'dispatch' : 'publish' });
    if (resolveSelection) {
      const document = await entity<SharedDocument>(sql, 'document', target.documentId, run.actor);
      const state = await documents.loadCurrent(sql, document); const ydoc = decodeCanonical(state.updateBase64);
      try { resolveAnchor(ydoc, target.anchor); } finally { ydoc.destroy(); }
    }
    return target;
  }
  async function publish(sql: SqlConnection, run: DocumentRun, target: DocumentSuggestionTarget, bundle: ContextBundle, result: DocumentSuggestionCheckpoint): Promise<LiveDocumentProposal> {
    if (result.targetDigest !== target.digest || result.contextBundleDigest !== bundle.digest) return fail('SUGGESTION_RESULT_MISMATCH', 'The suggestion output refers to different immutable execution inputs.');
    const record = await execution(sql, run, target, bundle);
    const sourceBinding: DocumentProposalSourceBinding = { ...target.sourceBinding, execution: await createDocumentProposalExecutionBinding({ target, execution: record, contextBundle: bundle, acceptedRequirements: await services.recordsFor(sql, target.scope, target.businessBinding, target.assignee) }) };
    return proposals.recordProposal(sql, { scope: target.scope, profile: 'yjs-span-v1', documentId: target.documentId, baseRevision: target.baseRevision, baseStateDigest: target.baseStateDigest, baseUpdateDigest: target.baseUpdateDigest, anchor: target.anchor, replacement: result.replacement, reason: result.reason, author: run.actor, sourceBinding });
  }
  async function detail(sql: SqlConnection, target: DocumentSuggestionTarget, actor: ActorRef) {
    const workItem = await entity<WorkItem>(sql, 'work', target.workItemId, actor);
    const matches = (await listEntities<DocumentRun>(sql, 'run', target.scope.engagementId)).filter((run) => run.documentTask?.kind === 'suggest-document' && run.documentTask.targetId === target.id && run.documentTask.targetDigest === target.digest && run.workRevision === target.workRevision);
    if (matches.length > 1) return fail('SUGGESTION_INTEGRITY_FAILURE', 'A captured request has more than one admitted execution.', 503);
    const original = matches[0] ? await entity<DocumentRun>(sql, 'run', matches[0].id, actor) : undefined;
    const run = original ? DocumentSuggestionRunProjectionSchema.parse(Object.fromEntries(Object.keys(DocumentSuggestionRunProjectionSchema.shape).filter((key) => key in original).map((key) => [key, original[key as keyof DocumentRun]]))) : undefined;
    return DocumentSuggestionDetailSchema.parse({ target, workItem, ...(run ? { run } : {}) });
  }
  async function session(context: ApiContext, sql: SqlConnection, actor: Actor) {
    const current = await services.actorForSession(getCookie(context, 'coform_session'), sql);
    if (!sameActor(actor, current) || current.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A current authenticated human must request this suggestion.', 403);
  }
  app.post('/api/documents/:id/suggestion-requests', async (context) => {
    const input = await services.parse(context, CreateDocumentSuggestionRequestSchema); const actor = context.get('actor');
    if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must select the saved span and request an assigned agent suggestion.', 403);
    const original = await entity<SharedDocument>(database, 'document', context.req.param('id'), actor, true);
    return context.json(await command(context, original.scope, input, async (sql) => {
      const document = await entity<SharedDocument>(sql, 'document', original.id, actor, true, true);
      let work = await entity<WorkItem>(sql, 'work', input.workItemId, actor, true, true); assertScope(document.scope, work.scope); assertRevision(work.revision, input.expectedWorkRevision);
      if (work.executionKind === 'engineering' || work.assignee.kind !== 'agent' || !['proposed', 'ready', 'blocked', 'rework'].includes(work.status)) return fail('NOT_EXECUTABLE', 'Select agent-assigned document work in proposed, ready, blocked, or rework state. A draft under review needs explicit rework.');
      const running = (await listEntities<DocumentRun>(sql, 'run', work.scope.engagementId)).some((run) => run.workItemId === work.id && run.status === 'running');
      const delivery = (await listEntities<{ workItemId: string; status: string }>(sql, 'delivery-job', work.scope.engagementId)).some((job) => job.workItemId === work.id && ['queued', 'running', 'dispatched', 'uncertain'].includes(job.status));
      if (running || delivery) return fail('RUN_ACTIVE', 'Stop or reconcile the existing execution before requesting another suggestion.');
      const prerequisiteBinding = await services.prerequisites.capture(sql, work, actor, input.expectedPrerequisiteBindingDigest);
      work = { ...work, ...(prerequisiteBinding ? { prerequisiteBinding } : {}) };
      await services.prerequisites.current(sql, work, prerequisiteBinding, actor);
      const dependencies = await listEntities<WorkItem>(sql, 'work', work.scope.engagementId); assertDependenciesReady(work, dependencies);
      const businessBinding = await services.currentBusinessBinding(sql, work);
      await entity(sql, 'document', document.id, work.assignee, true);
      const base = await documents.loadCurrent(sql, document);
      if (base.revision !== input.baseRevision || base.stateDigest !== input.baseStateDigest) return fail('STALE_DOCUMENT_BASE', 'Select text from the current saved draft before requesting a suggestion.');
      const ydoc = decodeCanonical(base.updateBase64); let anchor;
      try { anchor = captureAnchor(ydoc, input.anchor); } finally { ydoc.destroy(); }
      const body = { id: randomUUID(), scope: work.scope, documentId: document.id, workItemId: work.id, workRevision: work.revision + 1, requestedBy: { id: actor.id, kind: 'human' as const }, assignee: { id: work.assignee.id, kind: 'agent' as const }, instruction: input.instruction, baseRevision: base.revision, baseStateDigest: base.stateDigest, baseUpdateDigest: base.updateDigest, baseContentDigest: base.contentDigest, anchor, sourceBinding: await proposals.captureSourceBinding(sql, document, actor), businessBinding, ...(prerequisiteBinding ? { prerequisiteBinding } : {}), createdAt: now() };
      const target = DocumentSuggestionTargetSchema.parse({ ...body, digest: hash(documentSuggestionTargetPayload(body)) });
      // Preserve a real source-access denial before testing the additional
      // prospective document edge; that second failure is a cycle limitation.
      await targetSources(sql, target, work.assignee);
      // Validate mandatory input capacity before exposing a durable request. This
      // temporary context is not an execution, persisted record, or model call.
      const preview = await services.contextForRun(sql, { id: target.id, actor: work.assignee }, work, reservedCharacters(target));
      // Applying the eventual proposal adds all of these sources beneath this
      // draft. Traverse that prospective graph now: even an older accepted
      // snapshot of this draft retains a current-document authorization edge.
      const prospective = new Set([`document:${document.id}`]);
      try {
        await targetSources(sql, target, work.assignee, prospective);
        for (const source of [...preview.sources, ...preview.omissions]) await entity(sql, source.kind, source.id, work.assignee, false, false, prospective);
      } catch (error) {
        if (denied(error)) return fail('UNSUPPORTED_SUGGESTION_SOURCE', 'This suggestion would depend on its own target draft. Select accepted conditions and inputs from an independent source document.');
        throw error;
      }
      const ready = work.status === 'ready' ? { ...work, revision: work.revision + 1, updatedAt: now() } : transitionWorkItem(work, 'ready', work.revision, now(), undefined, dependencies);
      const workItem = WorkItemSchema.parse({ ...ready, documentTask: { kind: 'suggest-document', targetId: target.id, targetDigest: target.digest } });
      await putEntity(sql, 'document-suggestion-target', target, true); await putEntity(sql, 'work', workItem);
      await appendEvent(sql, { type: 'document.suggestion-requested', scope: work.scope, aggregateId: document.id, payload: { documentId: document.id, suggestionTargetId: target.id } });
      await appendEvent(sql, { type: 'work.ready', scope: work.scope, aggregateId: work.id, payload: { workItem } });
      return DocumentSuggestionRequestReceiptSchema.parse({ target, workItem });
    }, async (sql) => { await session(context, sql, actor); await entity(sql, 'document', original.id, actor, true); await entity(sql, 'work', input.workItemId, actor, true); }), 201);
  });
  app.get('/api/documents/:id/suggestion-requests', async (context) => database.transaction(async (sql) => {
    await sql.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'); const actor = context.get('actor');
    const document = await entity<SharedDocument>(sql, 'document', context.req.param('id'), actor); const requests = [];
    for (const target of (await listEntities<DocumentSuggestionTarget>(sql, 'document-suggestion-target', document.scope.engagementId)).filter((entry) => entry.documentId === document.id)) {
      try { requests.push(await detail(sql, await entity(sql, 'document-suggestion-target', target.id, actor), actor)); }
      catch (error) { if (!denied(error)) throw error; }
    }
    return context.json({ requests });
  }));
  app.get('/api/document-suggestion-requests/:id', async (context) => database.transaction(async (sql) => {
    await sql.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'); const actor = context.get('actor');
    return context.json(await detail(sql, await entity(sql, 'document-suggestion-target', context.req.param('id'), actor), actor));
  }));
  return { rawTarget, targetSources, taskSources, authorizeTarget, targetForRun, admission, reservedCharacters, persistExecution, execution, assertGrant, live, publish };
}
