import { createHash, randomUUID } from 'node:crypto';
import type { Hono, Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import * as Y from 'yjs';
import {
  ContextBundleSchema, CreateDocumentProposalSchema, DecideDocumentProposalSchema,
  LiveDocumentProposalSchema, DocumentProposalDecisionSchema, DocumentProposalApplicationSchema,
  DocumentProposalSourceBindingSchema, DocumentProposalDetailSchema, MAX_APPLIED_DOCUMENT_PROPOSALS,
  DocumentSuggestionTargetSchema, DocumentSuggestionExecutionSchema, documentSuggestionTargetPayload, businessBindingPayload,
  proposalPayload, sourceBindingPayload, decisionPayload, applicationPayload,
  type Actor, type ActorRef, type ArtifactVersion, type BusinessBinding, type Channel, type ContextBundle,
  type DocumentProposalSourceBinding, type LiveDocumentProposal, type DocumentProposalDecision,
  type DocumentProposalApplication, type DocumentProposalDetail, type Membership, type MessageRevision,
  type Scope, type SharedDocument, type WorkItem,
} from '@coform/contracts';
import { assertScope, DomainError } from '@coform/domain';
import { applyAnchor, captureAnchor, DocumentAnchorError } from '@coform/document-sync/anchors';
import { canonicalFromUpdate, decodeCanonical } from '@coform/document-sync/canonical';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import { contextDigestMatches } from './context.js';
import type { CanonicalDocumentServices, CanonicalDocumentState } from './document-state.js';
import type { registerDependencyPlanRoutes } from './dependency-plans.js';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
interface Services {
  database: Database;
  prerequisites: ReturnType<typeof registerDependencyPlanRoutes>;
  actorForSession(token: string | undefined, sql?: SqlConnection): Promise<Actor>;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<T>;
  channel(sql: SqlConnection, id: string, actor: ActorRef, write?: boolean): Promise<Channel>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>): Promise<T>;
  readArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  assertBusinessBinding(sql: SqlConnection, scope: Scope, binding: BusinessBinding, actor: ActorRef, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<void>;
  documents: CanonicalDocumentServices;
}
export class DocumentProposalApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: 400 | 403 | 404 | 409 | 503 = 409) { super(message); }
}
const fail = (code: string, message: string, status: DocumentProposalApiError['status'] = 409): never => { throw new DocumentProposalApiError(code, message, status); };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const ref = ({ id, kind }: ActorRef): ActorRef => ({ id, kind });
function denied(error: unknown): boolean {
  return error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH'].includes(error.code) ||
    Boolean(error && typeof error === 'object' && 'status' in error && [403, 404].includes(Number(error.status)));
}
function immutable<T>(schema: z.ZodType<T>, value: unknown, payload: (record: T) => string): T {
  try {
    const record = schema.parse(value);
    if ((record as { digest: string }).digest !== hash(payload(record))) return fail('PROPOSAL_INTEGRITY_FAILURE', 'The retained proposal record failed its immutable digest check.', 503);
    return record;
  } catch (error) {
    if (error instanceof DocumentProposalApiError) throw error;
    return fail('PROPOSAL_INTEGRITY_FAILURE', 'The retained proposal record is unavailable or invalid.', 503);
  }
}
const frontier = (state: CanonicalDocumentState) => ({ revision: state.revision, stateDigest: state.stateDigest, updateDigest: state.updateDigest, contentDigest: state.contentDigest });

export function registerDocumentProposalRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services) {
  const { database, entity, command, parse, documents } = services;

  async function assertCurrentSession(context: ApiContext, sql: SqlConnection, actor: ActorRef): Promise<void> {
    const current = await services.actorForSession(getCookie(context, 'coform_session'), sql);
    if (current.id !== actor.id || current.kind !== actor.kind) return fail('SESSION_ACTOR_CHANGED', 'The authenticated proposal participant changed.', 403);
  }

  async function bundle(sql: SqlConnection, scope: Scope, expected: { id: string; digest?: string }): Promise<ContextBundle> {
    const result = ContextBundleSchema.parse(await getEntity(sql, 'context-bundle', expected.id));
    assertScope(scope, result.scope);
    if (!contextDigestMatches(result) || expected.digest && expected.digest !== result.digest) return fail('PROPOSAL_SOURCE_INTEGRITY_FAILURE', 'The original document context binding changed.', 503);
    return result;
  }
  async function assertOrigin(sql: SqlConnection, scope: Scope, origin: NonNullable<DocumentProposalSourceBinding['work']>['origin'], actor: ActorRef) {
    if (!origin) return;
    const room = await services.channel(sql, origin.channelId, actor);
    assertScope(scope, room.scope);
    const message = await getEntity<MessageRevision>(sql, 'message-revision', `${origin.messageId}:${origin.messageRevision}`);
    if (!message || message.channelId !== origin.channelId || message.threadId !== origin.threadId) return fail('PROPOSAL_SOURCE_INTEGRITY_FAILURE', 'The original conversation revision is unavailable.', 503);
    assertScope(scope, message.scope);
  }
  async function assertSourceBinding(sql: SqlConnection, scope: Scope, source: DocumentProposalSourceBinding, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set(), documentId?: string): Promise<void> {
    const binding = DocumentProposalSourceBindingSchema.parse(source);
    if (binding.documentAudience && !binding.documentAudience.includes(actor.id)) return fail('AUDIENCE_MISMATCH', 'This proposal retains an original private document audience.', 403);
    if (binding.appliedProposalIds?.length) {
      if (!documentId) return fail('PROPOSAL_INTEGRITY_FAILURE', 'Inherited proposal sources lack their original document.', 503);
      await assertAppliedSources(sql, documentId, scope, binding.appliedProposalIds, actor, ancestry, verified);
    }
    if (binding.execution) {
      const expected = binding.execution;
      const target = DocumentSuggestionTargetSchema.parse(await getEntity(sql, 'document-suggestion-target', expected.targetId));
      const execution = DocumentSuggestionExecutionSchema.parse(await getEntity(sql, 'document-suggestion-execution', expected.runId));
      assertScope(scope, target.scope); assertScope(scope, execution.scope);
      if (target.documentId !== documentId || hash(documentSuggestionTargetPayload(target)) !== target.digest || target.digest !== expected.targetDigest || execution.id !== expected.runId || execution.attemptId !== expected.attemptId || execution.fencingGeneration !== expected.fencingGeneration || execution.documentTask.targetId !== target.id || execution.documentTask.targetDigest !== target.digest || execution.workItemId !== target.workItemId || execution.workRevision !== target.workRevision || execution.actor.id !== target.assignee.id || execution.actor.kind !== target.assignee.kind || execution.contextBundle.id !== expected.contextBundle.id || execution.contextBundle.digest !== expected.contextBundle.digest || businessBindingPayload(execution.businessBinding) !== businessBindingPayload(expected.businessBinding) || businessBindingPayload(target.businessBinding) !== businessBindingPayload(expected.businessBinding) || sourceBindingPayload({ ...binding, execution: undefined }) !== sourceBindingPayload(target.sourceBinding)) return fail('PROPOSAL_SOURCE_INTEGRITY_FAILURE', 'The suggestion proposal differs from its immutable target or execution provenance.', 503);
      const context = await bundle(sql, scope, expected.contextBundle);
      if (context.runId !== execution.id || context.workItemId !== execution.workItemId || context.workRevision !== execution.workRevision || context.actor.id !== execution.actor.id || context.actor.kind !== execution.actor.kind) return fail('PROPOSAL_SOURCE_INTEGRITY_FAILURE', 'The suggestion context belongs to a different admitted execution.', 503);
      await services.assertBusinessBinding(sql, scope, expected.businessBinding, actor, ancestry, verified);
      if (!services.prerequisites.same(expected.prerequisiteBinding, target.prerequisiteBinding) || !services.prerequisites.same(expected.prerequisiteBinding, execution.prerequisiteBinding) || !services.prerequisites.same(expected.prerequisiteBinding, context.prerequisiteBinding)) return fail('PROPOSAL_SOURCE_INTEGRITY_FAILURE', 'The original suggestion prerequisite receipt differs from its immutable execution.', 503);
      if (expected.prerequisiteBinding) await services.prerequisites.retained(sql, scope, expected.prerequisiteBinding, actor, ancestry, verified);
    }
    for (const reference of [binding.contextBundle, binding.execution?.contextBundle].filter((value): value is { id: string; digest: string } => Boolean(value))) {
      const context = await bundle(sql, scope, reference);
      if (context.prerequisiteBinding) await services.prerequisites.retained(sql, scope, context.prerequisiteBinding, actor, ancestry, verified);
      for (const input of context.sources) {
        const actual = await entity<ArtifactVersion | MessageRevision>(sql, input.kind, input.id, actor, false, false, ancestry, verified);
        assertScope(scope, actual.scope);
        if (input.kind === 'artifact') {
          const artifact = await services.readArtifact(actual as ArtifactVersion);
          if (artifact.digest !== input.digest) return fail('PROPOSAL_SOURCE_INTEGRITY_FAILURE', 'An original document context artifact changed.', 503);
        } else {
          const message = await getEntity<MessageRevision>(sql, 'message-revision', `${input.id}:${input.revision}`);
          if (!message || hash(message.body) !== input.digest || message.channelId !== input.channelId || message.threadId !== input.threadId) return fail('PROPOSAL_SOURCE_INTEGRITY_FAILURE', 'An original document conversation body changed.', 503);
          assertScope(scope, message.scope);
        }
      }
      for (const input of context.omissions) {
        const actual = await entity(sql, input.kind, input.id, actor, false, false, ancestry, verified);
        assertScope(scope, actual.scope);
      }
    }
    if (binding.work) {
      const work = await getEntity<WorkItem>(sql, 'work', binding.work.id);
      if (!work) return fail('PROPOSAL_SOURCE_INTEGRITY_FAILURE', 'The original linked work is unavailable.', 503);
      assertScope(scope, work.scope);
      await assertOrigin(sql, scope, binding.work.origin, actor);
      for (const input of binding.work.inputArtifacts) {
        const artifact = await services.readArtifact(await entity<ArtifactVersion>(sql, 'artifact', input.id, actor, false, false, ancestry, verified));
        assertScope(scope, artifact.scope);
        if (artifact.digest !== input.digest) return fail('PROPOSAL_SOURCE_INTEGRITY_FAILURE', 'An original linked work input changed.', 503);
      }
      if (binding.work.businessBinding) await services.assertBusinessBinding(sql, scope, binding.work.businessBinding, actor, ancestry, verified);
      if (binding.work.prerequisiteBinding) await services.prerequisites.retained(sql, scope, binding.work.prerequisiteBinding, actor, ancestry, verified);
    }
  }
  async function captureSourceBinding(sql: SqlConnection, document: SharedDocument, actor: ActorRef): Promise<DocumentProposalSourceBinding> {
    const result: DocumentProposalSourceBinding = {};
    if (document.audience) result.documentAudience = [...document.audience];
    if (document.appliedProposalIds?.length) result.appliedProposalIds = [...document.appliedProposalIds];
    if (document.contextBundleId) { const context = await bundle(sql, document.scope, { id: document.contextBundleId }); result.contextBundle = { id: context.id, digest: context.digest }; }
    if (document.workItemId) {
      if (document.prerequisiteBinding) {
        const receipt = await services.prerequisites.rawBinding(sql, document.scope, document.prerequisiteBinding);
        const work = receipt.selection.work;
        if (work.id !== document.workItemId) return fail('PROPOSAL_SOURCE_INTEGRITY_FAILURE', 'The document prerequisite receipt belongs to another work.', 503);
        await services.prerequisites.container(sql, document.scope, work.id, actor);
        result.work = { id: work.id, revision: receipt.capturedWorkRevision, inputArtifacts: work.inputArtifacts, ...(work.origin ? { origin: work.origin } : {}), businessBinding: work.businessBinding, prerequisiteBinding: document.prerequisiteBinding };
      } else {
        const work = await entity<WorkItem>(sql, 'work', document.workItemId, actor);
        const inputArtifacts = [];
        for (const id of work.inputArtifactIds ?? []) { const artifact = await services.readArtifact(await entity<ArtifactVersion>(sql, 'artifact', id, actor)); inputArtifacts.push({ id, digest: artifact.digest }); }
        result.work = { id: work.id, revision: work.revision, inputArtifacts, ...(work.origin ? { origin: work.origin } : {}), ...(work.businessBinding ? { businessBinding: work.businessBinding } : {}), ...(work.prerequisiteBinding ? { prerequisiteBinding: work.prerequisiteBinding } : {}) };
      }
    }
    await assertSourceBinding(sql, document.scope, result, actor, new Set(), new Set(), document.id);
    return DocumentProposalSourceBindingSchema.parse(result);
  }
  async function rawProposal(sql: SqlConnection, id: string): Promise<LiveDocumentProposal> {
    const raw = await getEntity(sql, 'document-proposal', id);
    if (!raw) return fail('NOT_FOUND', 'This document proposal is unavailable.', 404);
    return immutable(LiveDocumentProposalSchema, raw, proposalPayload);
  }
  async function assertAppliedSources(sql: SqlConnection, documentId: string, scope: Scope, ids: string[], actor: ActorRef, ancestry: ReadonlySet<string>, verified: Set<string>): Promise<void> {
    for (const id of ids) {
      const address = `proposal-source:${id}`;
      if (ancestry.has(address) || [...ancestry].filter((entry) => entry.startsWith('proposal-source:')).length >= 128 || verified.size > 20_000) return fail('ACCESS_DENIED', 'The applied proposal source graph cannot be authorized within the supported bounds.', 403);
      const key = `${address}:${actor.kind}:${actor.id}`;
      if (verified.has(key)) continue;
      const proposal = await rawProposal(sql, id);
      assertScope(scope, proposal.scope);
      if (proposal.documentId !== documentId) return fail('PROPOSAL_INTEGRITY_FAILURE', 'An applied proposal belongs to a different document.', 503);
      await assertSourceBinding(sql, scope, proposal.sourceBinding, actor, new Set([...ancestry, address]), verified, proposal.documentId);
      verified.add(key);
    }
  }
  async function authorizeProposal(sql: SqlConnection, proposal: LiveDocumentProposal, actor: ActorRef, write = false, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<void> {
    const valid = immutable(LiveDocumentProposalSchema, proposal, proposalPayload);
    const document = await entity<SharedDocument>(sql, 'document', valid.documentId, actor, write, false, ancestry, verified);
    assertScope(valid.scope, document.scope);
    await assertSourceBinding(sql, valid.scope, valid.sourceBinding, actor, ancestry, verified, valid.documentId);
  }
  async function authorizeRecord(sql: SqlConnection, kind: string, raw: unknown, actor: ActorRef, ancestry: ReadonlySet<string>, verified: Set<string>) {
    const record = kind === 'document-proposal-decision'
      ? immutable(DocumentProposalDecisionSchema, raw, decisionPayload)
      : immutable(DocumentProposalApplicationSchema, raw, applicationPayload);
    const proposal = await entity<LiveDocumentProposal>(sql, 'document-proposal', record.proposalId, actor, false, false, ancestry, verified);
    assertScope(record.scope, proposal.scope);
    if (record.documentId !== proposal.documentId || record.proposalDigest !== proposal.digest) return fail('PROPOSAL_INTEGRITY_FAILURE', 'The proposal decision or application binding changed.', 503);
  }
  async function detail(sql: SqlConnection, proposal: LiveDocumentProposal, actor: ActorRef): Promise<DocumentProposalDetail> {
    const rows = await sql.query<{ body: unknown }>("SELECT body FROM entities WHERE kind='document-proposal-decision' AND engagement_id=$1 AND body->>'proposalId'=$2", [proposal.scope.engagementId, proposal.id]);
    if (rows.length > 1) return fail('PROPOSAL_INTEGRITY_FAILURE', 'A proposal has more than one immutable decision.', 503);
    const decision = rows[0] ? immutable(DocumentProposalDecisionSchema, rows[0].body, decisionPayload) : undefined;
    let application: DocumentProposalApplication | undefined;
    if (decision?.applicationId) {
      application = immutable(DocumentProposalApplicationSchema, await getEntity(sql, 'document-proposal-application', decision.applicationId), applicationPayload);
      const document = await entity<SharedDocument>(sql, 'document', proposal.documentId, actor);
      const before = await documents.loadRevision(sql, document, application.before.revision);
      const after = await documents.loadRevision(sql, document, application.after.revision);
      if (JSON.stringify(frontier(before)) !== JSON.stringify(application.before) || JSON.stringify(frontier(after)) !== JSON.stringify(application.after) || application.sourceBindingDigest !== hash(sourceBindingPayload(proposal.sourceBinding))) return fail('PROPOSAL_INTEGRITY_FAILURE', 'The proposal application differs from its retained canonical revisions.', 503);
    }
    try { return DocumentProposalDetailSchema.parse({ proposal, ...(decision ? { decision } : {}), ...(application ? { application } : {}) }); }
    catch { return fail('PROPOSAL_INTEGRITY_FAILURE', 'The proposal and its immutable decision records disagree.', 503); }
  }
  async function assertPublicationAudience(sql: SqlConnection, document: SharedDocument, proposal: LiveDocumentProposal): Promise<ActorRef[]> {
    const readers: ActorRef[] = [];
    const memberships = (await listEntities<Membership>(sql, 'membership', document.scope.engagementId)).filter((member) => !member.revokedAt && member.role !== 'guest');
    const actors = (await listEntities<Actor>(sql, 'actor')).filter((actor) => memberships.some((member) => member.actorId === actor.id));
    for (const actor of actors) {
      try { await entity(sql, 'document', document.id, actor); } catch (error) { if (denied(error)) continue; throw error; }
      try { await assertSourceBinding(sql, proposal.scope, proposal.sourceBinding, actor, new Set(), new Set(), proposal.documentId); }
      catch (error) { if (denied(error)) return fail('PUBLICATION_AUDIENCE_DENIED', 'The current document audience includes someone who cannot read this proposal’s original sources.', 403); throw error; }
      readers.push(ref(actor));
    }
    return readers;
  }
  async function authorizedDocumentAudience(sql: SqlConnection, document: SharedDocument, candidates: string[]): Promise<string[]> {
    const result: string[] = [];
    for (const id of candidates) {
      const actor = await getEntity<Actor>(sql, 'actor', id);
      if (!actor) continue;
      try { await entity(sql, 'document', document.id, actor); result.push(id); }
      catch (error) { if (!denied(error)) throw error; }
    }
    return result;
  }
  async function authorizeReceipt(sql: SqlConnection, retained: Record<string, unknown>, actor: ActorRef): Promise<void> {
    for (const field of ['proposal', 'decision', 'application'] as const) {
      const raw = retained[field]; if (!raw) continue;
      const record = field === 'proposal' ? immutable(LiveDocumentProposalSchema, raw, proposalPayload) : field === 'decision' ? immutable(DocumentProposalDecisionSchema, raw, decisionPayload) : immutable(DocumentProposalApplicationSchema, raw, applicationPayload);
      const kind = field === 'proposal' ? 'document-proposal' : `document-proposal-${field}`;
      const actual = await entity<typeof record>(sql, kind, record.id, actor);
      if (actual.digest !== record.digest) return fail('PROPOSAL_INTEGRITY_FAILURE', 'The cached proposal receipt differs from the immutable record.', 503);
    }
  }
  async function recordProposal(sql: SqlConnection, input: Omit<LiveDocumentProposal, 'id' | 'createdAt' | 'digest'>): Promise<LiveDocumentProposal> {
    if (input.replacement === input.anchor.expectedText) return fail('UNCHANGED_PROPOSAL', 'A proposal must change the selected text.', 400);
    const body = { ...input, id: randomUUID(), createdAt: now() };
    const proposal = LiveDocumentProposalSchema.parse({ ...body, digest: hash(proposalPayload(body)) });
    await putEntity(sql, 'document-proposal', proposal, true);
    await appendEvent(sql, { type: 'document.proposal-created', scope: proposal.scope, aggregateId: proposal.documentId, payload: { documentId: proposal.documentId, proposalId: proposal.id } });
    return proposal;
  }

  app.post('/api/documents/:id/proposals', async (context) => {
    const input = await parse(context, CreateDocumentProposalSchema);
    const actor = context.get('actor');
    if (!['human', 'agent'].includes(actor.kind)) return fail('PROPOSER_REQUIRED', 'A human or agent participant must author a proposal.', 403);
    const original = await entity<SharedDocument>(database, 'document', context.req.param('id'), actor, true);
    return context.json(await command(context, original.scope, input, async (sql) => {
      const document = await entity<SharedDocument>(sql, 'document', original.id, actor, true, true);
      if (document.revision !== input.baseRevision) return fail('STALE_DOCUMENT_BASE', 'Select text from the current saved document before creating a proposal.');
      const base = await documents.loadCurrent(sql, document);
      if (base.stateDigest !== input.baseStateDigest) return fail('STALE_DOCUMENT_BASE', 'The selected durable frontier does not match that document revision.');
      if (input.replacement === input.anchor.expectedText) return fail('UNCHANGED_PROPOSAL', 'A proposal must change the selected text.', 400);
      const ydoc = decodeCanonical(base.updateBase64);
      let anchor;
      try { anchor = captureAnchor(ydoc, input.anchor); } finally { ydoc.destroy(); }
      const proposal = await recordProposal(sql, { scope: document.scope, profile: 'yjs-span-v1', documentId: document.id, baseRevision: base.revision, baseStateDigest: base.stateDigest, baseUpdateDigest: base.updateDigest, anchor, replacement: input.replacement, reason: input.reason, author: ref(actor), sourceBinding: await captureSourceBinding(sql, document, actor) });
      return { proposal };
    }, async (sql) => { await assertCurrentSession(context, sql, actor); await entity(sql, 'document', original.id, actor, true); }), 201);
  });
  app.get('/api/documents/:id/proposals', async (context) => database.transaction(async (sql) => {
    await sql.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const actor = context.get('actor'); const document = await entity<SharedDocument>(sql, 'document', context.req.param('id'), actor);
    const proposals: DocumentProposalDetail[] = [];
    for (const candidate of (await listEntities<LiveDocumentProposal>(sql, 'document-proposal', document.scope.engagementId)).filter((record) => record.documentId === document.id)) {
      try { const proposal = await entity<LiveDocumentProposal>(sql, 'document-proposal', candidate.id, actor); proposals.push(await detail(sql, proposal, actor)); }
      catch (error) { if (!denied(error)) throw error; }
    }
    return context.json({ proposals });
  }));
  app.get('/api/document-proposals/:id', async (context) => {
    const actor = context.get('actor'); const proposal = await entity<LiveDocumentProposal>(database, 'document-proposal', context.req.param('id'), actor);
    return context.json(await detail(database, proposal, actor));
  });
  app.post('/api/document-proposals/:id/decisions', async (context) => {
    const input = await parse(context, DecideDocumentProposalSchema); const actor = context.get('actor');
    if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'An authorized human must apply or reject a document proposal.', 403);
    const original = await entity<LiveDocumentProposal>(database, 'document-proposal', context.req.param('id'), actor, true);
    return context.json(await command(context, original.scope, input, async (sql) => {
      const proposal = await entity<LiveDocumentProposal>(sql, 'document-proposal', original.id, actor, true);
      if (proposal.digest !== input.expectedProposalDigest) return fail('STALE_PROPOSAL', 'Review the exact immutable proposal before deciding.');
      const existing = await detail(sql, proposal, actor);
      if (existing.decision) return fail('PROPOSAL_ALREADY_DECIDED', 'This immutable proposal already has a decision. Create a new proposal for another change.');
      const document = await entity<SharedDocument>(sql, 'document', proposal.documentId, actor, true, true);
      const before = await documents.loadCurrent(sql, document);
      const decisionId = randomUUID(); const timestamp = now();
      let outcome: DocumentProposalDecision['outcome'] = input.outcome === 'reject' ? 'rejected' : 'stale';
      let application: DocumentProposalApplication | undefined;
      if (input.outcome === 'apply') {
        const readers = await assertPublicationAudience(sql, document, proposal);
        if ((document.appliedProposalIds?.length ?? 0) >= MAX_APPLIED_DOCUMENT_PROPOSALS) return fail('PROPOSAL_HISTORY_LIMIT', 'This document has reached the supported applied-proposal history limit.');
        const currentYdoc = decodeCanonical(before.updateBase64);
        let applied: Y.Doc | undefined;
        try {
          try { applied = applyAnchor(currentYdoc, proposal.anchor, proposal.replacement); }
          catch (error) { if (!(error instanceof DocumentAnchorError) || !['STALE_ANCHOR', 'UNSUPPORTED_ANCHOR', 'ANCHOR_LIMIT'].includes(error.code)) throw error; }
          if (applied) {
            const state = canonicalFromUpdate(Buffer.from(Y.encodeStateAsUpdate(applied)).toString('base64'));
            const after = await documents.commitCanonical(sql, { current: { ...document, appliedProposalIds: [...(document.appliedProposalIds ?? []), proposal.id] }, state, contentAuthor: proposal.author, submittedBy: ref(actor), initialization: false, proposalId: proposal.id, decisionId });
            // Check the prospective graph after inserting the new provenance,
            // within this same transaction and with fresh authorization walks.
            // A rejected graph rolls back the snapshot, metadata and outbox too.
            for (const reader of readers) {
              try { await entity(sql, 'document', document.id, reader); }
              catch (error) { if (denied(error)) return fail('PUBLICATION_SOURCE_INVALID', 'Applying this proposal would make the draft or its original sources unreadable. Use an independent source document.', 409); throw error; }
            }
            const body = { id: randomUUID(), scope: proposal.scope, documentId: proposal.documentId, proposalId: proposal.id, proposalDigest: proposal.digest, decisionId, author: proposal.author, appliedBy: { id: actor.id, kind: 'human' as const }, before: frontier(before), after: frontier(after), sourceBindingDigest: hash(sourceBindingPayload(proposal.sourceBinding)), durable: true as const, createdAt: timestamp };
            application = DocumentProposalApplicationSchema.parse({ ...body, digest: hash(applicationPayload(body)) });
            await putEntity(sql, 'document-proposal-application', application, true);
            outcome = 'applied';
          }
        } finally { currentYdoc.destroy(); applied?.destroy(); }
      }
      const body = { id: decisionId, scope: proposal.scope, documentId: proposal.documentId, proposalId: proposal.id, proposalDigest: proposal.digest, intent: input.outcome, actor: { id: actor.id, kind: 'human' as const }, reason: input.reason, outcome, observedRevision: before.revision, observedStateDigest: before.stateDigest, ...(application ? { applicationId: application.id } : {}), createdAt: timestamp };
      const decision = DocumentProposalDecisionSchema.parse({ ...body, digest: hash(decisionPayload(body)) });
      await putEntity(sql, 'document-proposal-decision', decision, true);
      await appendEvent(sql, { type: 'document.proposal-decided', scope: proposal.scope, aggregateId: proposal.documentId, payload: { documentId: proposal.documentId, proposalId: proposal.id, proposalDecisionId: decision.id, outcome, ...(application ? { applicationId: application.id } : {}) } });
      return DocumentProposalDetailSchema.parse({ proposal, decision, ...(application ? { application } : {}) });
    }, async (sql) => { await assertCurrentSession(context, sql, actor); await entity(sql, 'document-proposal', original.id, actor, true); }));
  });
  return { recordProposal, authorizeProposal, authorizeRecord, authorizeReceipt, authorizedDocumentAudience, assertAppliedSources, assertSourceBinding, captureSourceBinding };
}
