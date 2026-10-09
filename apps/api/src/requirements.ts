import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  ArtifactVersionSchema, BusinessBindingSchema, DocumentAcceptanceSchema, RequirementAcceptanceSchema,
  RequirementBodySchema, RequirementRefSchema, RequirementVersionSchema, WorkItemSchema,
  businessBindingPayload, requirementBodyDigest, requirementMediaType, requirementPayload,
  type AcceptedRequirementRecords, type Actor, type ActorRef, type ArtifactVersion, type BusinessBinding,
  type RequirementAcceptance, type RequirementRef, type RequirementVersion, type Scope, type WorkItem,
} from '@coform/contracts';
import { assertAcceptedRequirement, assertAcceptedRequirements, assertRevision, assertScope, createBusinessBinding, verifyRequirementRecords } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
type Services = {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<T>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  persistArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  readArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion>;
  fenceWork(sql: SqlConnection, work: WorkItem, reason: string): Promise<number>;
};
export class RequirementApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: 403 | 404 | 409 | 503 = 409) { super(message); }
}
const fail = (code: string, message: string, status: 403 | 404 | 409 | 503 = 409): never => { throw new RequirementApiError(code, message, status); };
const actorRef = ({ id, kind }: ActorRef): ActorRef => ({ id, kind });
const now = () => new Date().toISOString();

export function registerRequirementRoutes(app: Hono<{ Variables: { actor: Actor } }>, services: Services) {
  const { database, entity, command, parse, persistArtifact, readArtifact, fenceWork } = services;

  async function acceptedSource(sql: SqlConnection, artifactId: string, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()) {
    const sourceArtifact = await readArtifact(await entity<ArtifactVersion>(sql, 'artifact', artifactId, actor, false, false, ancestry, verified));
    if (!sourceArtifact.documentId || sourceArtifact.mediaType === requirementMediaType) return fail('ACCEPTED_DOCUMENT_REQUIRED', 'A condition must name an exact accepted document artifact.');
    const raw = (await listEntities<{ artifactVersionId: string }>(sql, 'document-acceptance', sourceArtifact.scope.engagementId)).find((record) => record['artifactVersionId'] === artifactId);
    if (!raw) return fail('SOURCE_NOT_ACCEPTED', 'Accept the source document version before proposing a condition.');
    const sourceAcceptance = DocumentAcceptanceSchema.parse(raw);
    assertScope(sourceArtifact.scope, sourceAcceptance.scope);
    if (sourceAcceptance.documentId !== sourceArtifact.documentId || sourceAcceptance.artifactDigest !== sourceArtifact.digest || sourceAcceptance.documentRevision !== sourceArtifact.sourceRevision) return fail('REQUIREMENT_INTEGRITY_FAILURE', 'The source document acceptance differs from its immutable artifact.', 503);
    return { sourceArtifact, sourceAcceptance };
  }
  async function versionRecords(sql: SqlConnection, versionId: string, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()) {
    const version = RequirementVersionSchema.parse(await entity(sql, 'requirement-version', versionId, actor, false, false, ancestry, verified));
    const stored = await getEntity<ArtifactVersion>(sql, 'artifact', version.artifactVersionId);
    if (!stored) return fail('REQUIREMENT_INTEGRITY_FAILURE', 'The immutable condition body is unavailable.', 503);
    const artifact = await readArtifact(ArtifactVersionSchema.parse(stored));
    const source = await acceptedSource(sql, version.source.artifactVersionId, actor, ancestry, verified);
    for (const record of [artifact, source.sourceArtifact]) assertScope(version.scope, record.scope);
    if (!artifact.audience.includes(actor.id) || artifact.mediaType !== requirementMediaType || artifact.workItemId || artifact.documentId || artifact.body !== requirementPayload(version) || artifact.digest !== version.digest || source.sourceArtifact.digest !== version.source.artifactDigest) return fail('REQUIREMENT_INTEGRITY_FAILURE', 'The condition, its body, or its accepted source binding changed.', 503);
    return { version, artifact, ...source };
  }
  async function loadRecord(sql: SqlConnection, scope: Scope, selected: RequirementRef, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<AcceptedRequirementRecords> {
    const base = await versionRecords(sql, selected.versionId, actor, ancestry, verified);
    const acceptance = RequirementAcceptanceSchema.parse(await entity(sql, 'requirement-acceptance', selected.acceptanceId, actor, false, false, ancestry, verified));
    const records = await verifyRequirementRecords({ ...base, acceptance });
    const actual = assertAcceptedRequirement(records, scope);
    if (JSON.stringify(actual) !== JSON.stringify(RequirementRefSchema.parse(selected))) return fail('STALE_REQUIREMENT', 'Select the exact accepted condition version, body, and decision.');
    return records;
  }
  async function recordsFor(sql: SqlConnection, scope: Scope, binding: BusinessBinding, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<AcceptedRequirementRecords[]> {
    const parsed = BusinessBindingSchema.parse(binding);
    const records: AcceptedRequirementRecords[] = [];
    for (const selected of parsed.requirements) records.push(await loadRecord(sql, scope, selected, actor, ancestry, verified));
    return records;
  }
  async function assertBusinessBinding(sql: SqlConnection, scope: Scope, binding: BusinessBinding, actor: ActorRef, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<void> {
    const records = await recordsFor(sql, scope, binding, actor, ancestry, verified);
    if (businessBindingPayload(createBusinessBinding({ scope, planRevision: binding.planRevision, policyVersion: binding.policyVersion }, records)) !== businessBindingPayload(binding)) return fail('STALE_REQUIREMENT', 'The original business binding does not match its immutable accepted records.');
  }
  async function currentRecords(sql: SqlConnection, work: WorkItem): Promise<AcceptedRequirementRecords[]> {
    if (!work.businessBinding) return fail('BUSINESS_BINDING_REQUIRED', 'Create and accept a business condition, then explicitly select it for this work before new execution or acceptance.');
    const records = await recordsFor(sql, work.scope, work.businessBinding, work.accountableOwner);
    if (work.assignee.id !== work.accountableOwner.id || work.assignee.kind !== work.accountableOwner.kind) for (const record of records) {
      // Hash and immutable proof validation above is shared within this load;
      // the assignee still receives a fresh source/audience authorization walk.
      await entity(sql, 'requirement-version', record.version.id, work.assignee);
      await entity(sql, 'requirement-acceptance', record.acceptance.id, work.assignee);
    }
    assertAcceptedRequirements(work, records);
    return records;
  }
  async function currentBusinessBinding(sql: SqlConnection, work: WorkItem): Promise<BusinessBinding> {
    return assertAcceptedRequirements(work, await currentRecords(sql, work));
  }

  app.get('/api/requirements/:id', async (context) => {
    const records = await versionRecords(database, context.req.param('id'), context.get('actor'));
    const acceptances: RequirementAcceptance[] = [];
    for (const value of await listEntities<RequirementAcceptance>(database, 'requirement-acceptance', records.version.scope.engagementId)) if (value.requirementVersionId === records.version.id) {
      acceptances.push(await entity(database, 'requirement-acceptance', value.id, context.get('actor')));
    }
    return context.json({ version: records.version, artifact: records.artifact, acceptances });
  });
  app.post('/api/engagements/:id/requirements', async (context) => {
    const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ sourceArtifactId: z.string().min(1).max(128), title: RequirementBodySchema.shape.title, condition: RequirementBodySchema.shape.condition,
      requirementId: z.string().min(1).max(128).optional(), expectedRevision: z.number().int().positive().optional(),
    }).refine((value) => Boolean(value.requirementId) === Boolean(value.expectedRevision), 'A replacement version requires its requirement identity and prior revision'));
    return context.json(await command(context, engagement.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'The initial condition profile requires an attributed human proposal.', 403);
      const { sourceArtifact } = await acceptedSource(sql, input.sourceArtifactId, actor); assertScope(engagement.scope, sourceArtifact.scope);
      let revision = 1;
      if (input.requirementId) {
        const previous = (await listEntities<RequirementVersion>(sql, 'requirement-version', engagement.scope.engagementId)).filter((record) => record.requirementId === input.requirementId).sort((a, b) => b.revision - a.revision)[0];
        if (!previous) return fail('NOT_FOUND', 'The requirement to revise was not found.', 404);
        await entity(sql, 'requirement-version', previous.id, actor, true); assertRevision(previous.revision, input.expectedRevision!); revision = previous.revision + 1;
      }
      const body = RequirementBodySchema.parse({ schemaVersion: 1, id: randomUUID(), requirementId: input.requirementId ?? randomUUID(), revision, scope: engagement.scope,
        title: input.title, condition: input.condition, source: { artifactVersionId: sourceArtifact.id, artifactDigest: sourceArtifact.digest },
        verification: { kind: 'human-review', profileVersion: 'human-review@1' }, createdBy: actorRef(actor), createdAt: now() });
      const payload = requirementPayload(body); const digest = await requirementBodyDigest(payload);
      const artifact = await persistArtifact(ArtifactVersionSchema.parse({ id: randomUUID(), scope: engagement.scope, revision, sourceRevision: revision,
        digest, body: payload, mediaType: requirementMediaType, createdBy: actorRef(actor), contributors: [actorRef(actor)], attributionComplete: true,
        createdAt: body.createdAt, audience: sourceArtifact.audience, durable: true }));
      const version = RequirementVersionSchema.parse({ ...body, artifactVersionId: artifact.id, digest });
      await putEntity(sql, 'artifact', artifact, true); await putEntity(sql, 'requirement-version', version, true);
      await appendEvent(sql, { type: 'requirement.proposed', scope: engagement.scope, aggregateId: version.id, payload: { version } });
      return { version, artifact };
    }, async (sql) => { await acceptedSource(sql, input.sourceArtifactId, context.get('actor')); }), 201);
  });
  app.post('/api/requirements/:id/decisions', async (context) => {
    const original = await entity<RequirementVersion>(database, 'requirement-version', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedDigest: RequirementVersionSchema.shape.digest, outcome: z.enum(['accepted', 'rejected']), reason: RequirementAcceptanceSchema.shape.reason }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must accept or reject this condition definition.', 403);
      const base = await versionRecords(sql, original.id, actor);
      if (base.version.digest !== input.expectedDigest) return fail('STALE_REQUIREMENT', 'Review the exact immutable condition body before deciding.');
      if ((await listEntities<RequirementAcceptance>(sql, 'requirement-acceptance', original.scope.engagementId)).some((item) => item.requirementVersionId === original.id)) return fail('REQUIREMENT_ALREADY_DECIDED', 'This version already has an immutable decision. Propose a new version to change the condition.');
      const acceptance = RequirementAcceptanceSchema.parse({ id: randomUUID(), scope: original.scope, requirementVersionId: original.id, requirementDigest: base.version.digest, actor: actorRef(actor), outcome: input.outcome, reason: input.reason, createdAt: now() });
      const requirementRef = input.outcome === 'accepted' ? assertAcceptedRequirement(await verifyRequirementRecords({ ...base, acceptance }), original.scope) : undefined;
      await putEntity(sql, 'requirement-acceptance', acceptance, true);
      await appendEvent(sql, { type: 'requirement.decided', scope: original.scope, aggregateId: original.id, payload: { acceptance } });
      return { acceptance, ...(requirementRef ? { requirementRef } : {}) };
    }, async (sql) => { await entity(sql, 'requirement-version', original.id, context.get('actor'), true); }), 201);
  });
  app.post('/api/work-items/:id/requirements', async (context) => {
    const original = await entity<WorkItem>(database, 'work', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: z.number().int().positive(), requirements: BusinessBindingSchema.shape.requirements }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') return fail('HUMAN_DECISION_REQUIRED', 'A human must explicitly select the accepted business conditions.', 403);
      const current = await entity<WorkItem>(sql, 'work', original.id, actor, true, true); assertRevision(current.revision, input.expectedRevision);
      if (current.documentTask?.kind === 'review-deliverable') return fail('FRESH_REVIEW_REQUIRED', 'Review conditions are pinned by the original assignment. Withdraw it and assign a fresh review on the target task.');
      if (['completed', 'cancelled', 'failed'].includes(current.status)) return fail('WORK_CLOSED', 'Reopen the work before selecting a different condition set.');
      const delivery = await listEntities<{ workItemId: string; kind: string; status: string }>(sql, 'delivery-job', original.scope.engagementId);
      const engineering = await listEntities<{ workItemId: string; candidateOperationId?: string; candidateOutcome?: string }>(sql, 'engineering-job', original.scope.engagementId);
      if (delivery.some((job) => job.workItemId === current.id && ((job.kind !== 'build' && ['queued', 'running', 'dispatched', 'uncertain'].includes(job.status)) || job.status === 'dispatched')) || engineering.some((job) => job.workItemId === current.id && job.candidateOperationId && !job.candidateOutcome)) return fail('RECONCILIATION_REQUIRED', 'Resolve the original external operation before replacing its accepted condition set.');
      const records: AcceptedRequirementRecords[] = [];
      for (const selected of input.requirements) records.push(await loadRecord(sql, current.scope, selected, actor));
      const businessBinding = createBusinessBinding(current, records);
      await assertBusinessBinding(sql, current.scope, businessBinding, current.accountableOwner); await assertBusinessBinding(sql, current.scope, businessBinding, current.assignee);
      await fenceWork(sql, current, 'Accepted business conditions changed through an explicit human selection.');
      const workItem = WorkItemSchema.parse({ ...current, revision: current.revision + 1, acceptanceRequirementVersions: businessBinding.requirements.map((record) => record.versionId), businessBinding,
        customerAcceptance: 'pending', status: current.status === 'running' ? 'blocked' : current.status === 'ready' ? 'proposed' : current.status, updatedAt: now() });
      await putEntity(sql, 'work', workItem); await entity(sql, 'work', workItem.id, actor, true);
      await appendEvent(sql, { type: 'work.requirements-selected', scope: current.scope, aggregateId: current.id, payload: { workItem } });
      return { workItem };
    }, async (sql) => { for (const selected of input.requirements) await loadRecord(sql, original.scope, selected, context.get('actor')); }));
  });
  return { acceptedSource, versionRecords, loadRecord, recordsFor, currentRecords, currentBusinessBinding, assertBusinessBinding };
}
