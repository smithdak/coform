import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { InstallationFencedError, type InstallationGuard } from '@coform/installation';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { serveStatic } from '@hono/node-server/serve-static';
import { z } from 'zod';
import {
  HarnessWorkUpdateSchema, ArtifactVersionSchema, ContextBundleSchema, DecisionSchema, EvidenceSchema, MessageRevisionSchema, EngineeringSpecSchema,
  SharedDocumentSchema, WorkItemSchema, WorkStatusSchema, RequirementVersionSchema, RequirementAcceptanceSchema, BusinessBindingSchema, ScopeSchema,
  DocumentSuggestionCheckpointSchema, DocumentSuggestionTargetSchema, DeliverableReviewCheckpointSchema, canonicalReviewPayload,
  PrerequisiteAcceptanceBindingRefSchema, DigestSchema, EffortEntrySchema, EffortRevisionSchema,
  requirementMediaType, requirementPayload, businessBindingPayload, validateDesignArtifact, sameDelegationBinding,
  type HarnessWorkUpdate, type Actor, type ActorRef, type ArtifactVersion, type Channel, type Decision, type Evidence,
  type EngineeringConfiguration, type EngineeringJob, type ContextBundle, type ContextSource, type Membership, type MessageRevision, type Scope, type SharedDocument, type WorkItem,
  type RequirementVersion, type RequirementAcceptance, type BusinessBinding,
  type LiveDocumentProposal, type DocumentRun, type DocumentSuggestionTarget,
  type PrerequisiteAcceptanceBindingRef, type DispatcherBinding, type GitHubSourceConfiguration,
  type DocumentProviderConfiguration, type SubscriptionConnectionRef, subscriptionRuntimeName,
} from '@coform/contracts';
import { assertRevision, assertMembership, assertChannelAccess, assertScope, assertPublishAudience, assertRequirementContext, assertBusinessEvidence, transitionWorkItem, handoffWorkItem, completeDocumentSuggestionWork, DomainError } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type FileBlobStore, type Row, type SqlConnection } from '@coform/persistence';
import { seed } from './seed.js';
import { contextDigestMatches, draftHtml, materializeContext } from './context.js';
import { DeliveryApiError, registerDeliveryRoutes } from './delivery.js';
import { EngineeringApiError, registerEngineeringRoutes } from './engineering.js';
import { DelegationApiError, registerDelegationRoutes } from './delegation.js';
import { RequirementApiError, registerRequirementRoutes } from './requirements.js';
import { createExecutionBudgets, type ExecutionLimits } from './budgets.js';
import { registerDocumentStateRoutes } from './document-state.js';
import { DocumentProposalApiError, registerDocumentProposalRoutes } from './document-proposals.js';
import { DocumentSuggestionApiError, registerDocumentSuggestionRoutes } from './document-suggestions.js';
import { DependencyPlanApiError, registerDependencyPlanRoutes } from './dependency-plans.js';
import { createDispatcherStore, DispatcherError, registerDispatcherRoutes } from './dispatcher.js';
import { WorkspaceManagementError, registerWorkspaceManagementRoutes } from './workspace-management.js';
import { DisciplineCitationError, registerDisciplineCitations } from './discipline-citations.js';
import { registerAgentConfiguration } from './agent-configuration.js';
import { registerPlugins } from './plugins.js';
import { registerClientConfiguration } from './client-configuration.js';
import { agencyContextForActor, assertAgencyContextCurrent, assertAgencyContextReadable } from './agency-context.js';
import { ReviewApiError, registerReviewRoutes } from './reviews.js';
import { HarnessApiError, registerHarnessApi, type HarnessApiOptions } from './harness-api.js';
import { DocumentAnchorError } from '@coform/document-sync/anchors';
import { CanonicalDocumentError } from '@coform/document-sync/canonical';
import { DeliveryError, DeliveryJobSchema, type DeliveryJob, type DeliveryConfiguration } from '@coform/delivery';
import { AuthenticationError, registerAuthentication, publicAuthenticationPath, onboardingState, type OidcConfiguration, type OidcFetch } from './auth.js';
import { registerParticipation } from './participation.js';
import { createSubscriptionPolicy, registerSubscriptionRoutes } from './subscription.js';
import { createDocumentProviderPolicy, registerDocumentProviderSetup } from './document-provider.js';
import { registerReporting, ReportingError } from './reporting.js';
import { registerBudgetReconciliation, BudgetReconciliationError } from './budget-reconciliation.js';
import { ProviderReceiptInputSchema } from '@coform/contracts';
import { registerEngagementExport, EngagementExportError } from './engagement-export.js';
import { entitySnapshotReader } from './snapshot.js';
import { assertDisciplinePublication } from './discipline-artifacts.js';
import { clientWorkspaceProjection } from './client-visibility.js';
import { observeAuthorizedChannel, traceChannelAuthority } from './channel-access.js';
import { refreshSourcePublication, registerSourceIngestion, withSourceRequest } from './source-ingestion.js';
import { SourceIngestionError, type GitHubFetch } from './github-source.js';

type Environment = { Variables: { actor: Actor } };
type ApiContext = Context<Environment>;
type Engagement = { id: string; scope: Scope; name: string; clientName: string; description: string };
type Run = DocumentRun;
type Grant = { id: string; scope: Scope; actor: ActorRef; operations: string[]; targetIds: string[]; generation: number; expiresAt: string; revokedAt?: string };
type EventRow = Row & { sequence: string; body: { type: string; scope: Scope; aggregateId: string; payload: Record<string, unknown> }; created_at: Date | string };

export type AppOptions = {
  installation?: InstallationGuard;
  maintenance?: boolean;
  database: Database;
  sessionTokens: Record<string, string>;
  webOrigin: string;
  serviceToken?: string;
  deliveryServiceToken?: string;
  delivery?: DeliveryConfiguration;
  engineeringServiceToken?: string;
  engineering?: EngineeringConfiguration;
  secureCookies?: boolean;
  workflowConfigured?: boolean;
  runnerConfigured?: boolean;
  providersConfigured?: boolean;
  documentProvider?: DocumentProviderConfiguration;
  subscriptionObserver?: (connection: SubscriptionConnectionRef) => Promise<unknown>;
  seedSample?: boolean;
  webDistDir?: string;
  artifactStore?: FileBlobStore;
  executionLimits?: ExecutionLimits;
  dispatcherBindings?: DispatcherBinding[];
  harness?: HarnessApiOptions;
  oidc?: OidcConfiguration;
  oidcFetch?: OidcFetch;
  githubSources?: GitHubSourceConfiguration;
  githubCredentials?: (reference: string) => string | undefined;
  githubFetch?: GitHubFetch;
};

class HttpError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 503, readonly code: string, message: string) { super(message); }
}
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const now = () => new Date().toISOString();
const ref = (actor: Actor): ActorRef => ({ id: actor.id, kind: actor.kind });
const keySchema = z.string().min(8).max(200);
const idSchema = z.string().min(1).max(128);
const revisionSchema = z.number().int().positive();
const authors = (participants: ActorRef[]) => [...new Map(participants.map((actor) => [`${actor.kind}:${actor.id}`, actor])).values()];
function draftAttribution(document: SharedDocument, actor: ActorRef, content: string) {
  const changed = content !== document.content;
  return {
    updatedBy: changed ? actor : document.updatedBy,
    contributors: authors([...(document.contributors ?? []), document.updatedBy, ...(changed ? [actor] : [])]),
    attributionComplete: document.attributionComplete === true,
  };
}

function matchesSecret(value: string, expected: string): boolean {
  const left = Buffer.from(hash(value)); const right = Buffer.from(hash(expected));
  return timingSafeEqual(left, right);
}

async function parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes = 3_000_000): Promise<T> {
  const length = Number(context.req.header('content-length') ?? 0);
  if (length > maxBytes) throw new HttpError(413, 'BODY_TOO_LARGE', 'Request exceeds the size limit.');
  let value: unknown;
  try { const body = await context.req.text(); if (Buffer.byteLength(body) > maxBytes) throw new HttpError(413, 'BODY_TOO_LARGE', 'Request exceeds the size limit.'); value = JSON.parse(body); }
  catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, 'INVALID_JSON', 'A JSON request body is required.'); }
  return schema.parse(value);
}

export async function createApp(options: AppOptions) {
  if (options.maintenance !== undefined && typeof options.maintenance !== 'boolean') throw new Error('API maintenance mode must be an explicit boolean.');
  await options.installation?.assertStartupAllowed();
  if (options.deliveryServiceToken && options.serviceToken && matchesSecret(options.deliveryServiceToken, options.serviceToken)) throw new Error('Delivery and general service credentials must be distinct.');
  const credentials = [options.serviceToken, options.deliveryServiceToken, options.engineeringServiceToken, options.harness?.token].filter((value): value is string => Boolean(value));
  if (new Set(credentials.map(hash)).size !== credentials.length) throw new Error('All service credentials must be distinct.');
  const { database } = options;
  const allowedOrigins = new Set(options.webOrigin.split(',').map((value) => value.trim()).filter(Boolean));
  if (options.seedSample !== false && !options.oidc) await seed(database);
  if (options.serviceToken) await putEntity(database, 'actor', { id: 'service-worker', kind: 'service', name: 'Workflow service', role: 'Scoped workflow execution service', availability: 'active' });
  if (options.deliveryServiceToken) await putEntity(database, 'actor', { id: 'service-delivery', kind: 'service', name: 'Local delivery supervisor', role: 'Isolated build, verification, and staging service', availability: 'active' });
  if (options.engineeringServiceToken) await putEntity(database, 'actor', { id: 'service-engineering', kind: 'service', name: 'Engineering supervisor', role: 'Scoped fixture engineering and candidate publication', availability: 'active' });
  if (options.harness) await putEntity(database, 'actor', { id: 'service-harness', kind: 'service', name: 'Native agent bridge', role: 'Private subscription-backed agent sessions', availability: 'active' });
  if (options.documentProvider && options.providersConfigured) throw new Error('Scoped and legacy document provider declarations are mutually exclusive.');
  const documentProvider = createDocumentProviderPolicy(options.documentProvider);
  const subscription = createSubscriptionPolicy({ membership, observeConnection: options.subscriptionObserver });
  const budgets = createExecutionBudgets(database, { subscription, ...(options.executionLimits ? { limits: options.executionLimits } : {}), providersConfigured: options.providersConfigured ?? false, ...(options.documentProvider ? { documentProvider: options.documentProvider } : {}) });
  await budgets.initialize();
  const dispatchers = await createDispatcherStore(database, options.dispatcherBindings ?? []);
  const app = new Hono<Environment>();
  app.use('*', async (context, next) => {
    context.header('Cache-Control', 'no-store');
    if (options.maintenance && !(context.req.path === '/api/health' && context.req.method === 'GET')) return context.json({ error: { code: 'INSTALLATION_MAINTENANCE', message: 'Coform is temporarily unavailable during reviewed maintenance.' } }, 503);
    try {
      if (context.req.path === '/api/health' && context.req.method === 'GET') await options.installation?.assertStartupAllowed();
      else await options.installation?.assertActive();
    } catch (error) {
      if (!(error instanceof InstallationFencedError)) throw error;
      return context.json({ error: { code: error.code, message: error.message } }, 503);
    }
    await next();
  });
  // An SSE response can live indefinitely; each event must make a new source-access observation.
  app.use('*', async (context, next) => context.req.path === '/api/events' ? next() : withSourceRequest(next));

  async function actorForSession(token: string | undefined, sql: SqlConnection = database): Promise<Actor> {
    if (!token) throw new HttpError(401, 'AUTHENTICATION_REQUIRED', 'Sign in to this private workspace.');
    const sessions = await sql.query<{ actor_id: string }>('SELECT actor_id FROM sessions WHERE token_hash = $1 AND expires_at > clock_timestamp()', [hash(token)]);
    const actor = sessions[0] && await getEntity<Actor>(sql, 'actor', sessions[0].actor_id);
    if (!actor) throw new HttpError(401, 'SESSION_EXPIRED', 'Your session has expired. Please sign in again.');
    return actor;
  }

  async function assertPublicCommandSession(context: ApiContext, sql: SqlConnection): Promise<void> {
    const original = context.get('actor');
    const current = await actorForSession(getCookie(context, 'coform_session'), sql);
    if (current.id !== original.id || current.kind !== original.kind) throw new HttpError(403, 'SESSION_ACTOR_CHANGED', 'The authenticated command actor changed. Sign in again before changing this workspace.');
  }

  async function membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write = false, channelId?: string): Promise<Membership> {
    const candidates = await listEntities<Membership>(sql, 'membership', scope.engagementId);
    const found = assertMembership(actor, candidates, scope, channelId);
    if (write && found.role === 'guest') {
      throw new HttpError(403, 'ACCESS_DENIED', 'You do not have access to this resource.');
    }
    return found;
  }

  // Historical planned results retain their own source graph. Container access
  // does not grant access to that graph; callers must validate its immutable ref.
  async function workContainer(sql: SqlConnection, id: string, scope: Scope, actor: ActorRef, write = false): Promise<WorkItem> {
    const work = await getEntity<WorkItem>(sql, 'work', id);
    if (!work) throw new HttpError(404, 'NOT_FOUND', 'The original work container is unavailable.');
    assertScope(scope, work.scope);
    const permission = await membership(sql, actor, work.scope, write);
    if (permission.role === 'guest') throw new HttpError(403, 'ACCESS_DENIED', 'This work container is outside your authorized audience.');
    if (work.origin) await channel(sql, work.origin.channelId, actor, write);
    return work;
  }
  async function authorizeWorkSnapshot(sql: SqlConnection, sourceWork: WorkItem, actor: ActorRef, write = false, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<void> {
    const current = await entity<WorkItem>(sql, 'work', sourceWork.id, actor, write, false, ancestry, verified);
    assertScope(sourceWork.scope, current.scope);
    if (sourceWork.delegationBinding) await delegation.authorizeBinding(sql, sourceWork.scope, sourceWork.delegationBinding, sourceWork.id, actor, new Set([...ancestry, `work:${sourceWork.id}`]), verified);
    if (sourceWork.origin) await channel(sql, sourceWork.origin.channelId, actor, write);
    for (const artifactId of sourceWork.inputArtifactIds ?? []) await entity(sql, 'artifact', artifactId, actor, false, false, ancestry, verified);
    await prerequisites.workSources(sql, sourceWork, actor, ancestry, verified);
    if (sourceWork.businessBinding) await requirements.assertBusinessBinding(sql, sourceWork.scope, sourceWork.businessBinding, actor, ancestry, verified);
  }
  async function assertCapturedWork(sql: SqlConnection, work: WorkItem, actor: ActorRef): Promise<void> {
    if (!work.prerequisiteBinding) return;
    for (const participant of [...new Map([actor, work.accountableOwner, work.assignee].map((entry) => [`${entry.kind}:${entry.id}`, entry])).values()]) {
      await entity(sql, 'work', work.id, participant);
    }
  }

  async function entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write = false, lock = false, ancestry: ReadonlySet<string> = new Set(), verified: Set<string> = new Set()): Promise<T> {
    const address = `${kind}:${id}`;
    if (ancestry.has(address) || [...ancestry].filter((entry) => !entry.startsWith('proposal-source:')).length > 40) throw new HttpError(403, 'ACCESS_DENIED', 'The resource dependency chain cannot be authorized.');
    const trail = new Set([...ancestry, address]);
    const result = await getEntity<T>(sql, kind, id, lock);
    if (!result) throw new HttpError(404, 'NOT_FOUND', 'The requested resource was not found.');
    // A context DAG can share the same ancestor through many branches. Reuse only
    // checks completed in this authorization walk; never cache across requests.
    const check = `${address}:${actor.kind}:${actor.id}:${write ? 'write' : 'read'}`;
    if (verified.has(check)) return result;
    const permission = await membership(sql, actor, result.scope, write);
    if (permission.role === 'guest' && !['engagement', 'channel', 'message'].includes(kind)) throw new HttpError(403, 'ACCESS_DENIED', 'Client guests can only access their client review channels.');
    if (kind === 'effort') await reporting.authorizeEffort(sql, EffortEntrySchema.parse(result), actor, write);
    if (kind === 'effort-revision') await reporting.authorizeRevision(sql, EffortRevisionSchema.parse(result), actor);
    if (kind === 'work') {
      const work = result as unknown as WorkItem;
      if (work.delegationBinding) await delegation.authorizeBinding(sql, work.scope, work.delegationBinding, work.id, actor, trail, verified);
      if (work.origin) await channel(sql, work.origin.channelId, actor, write);
      for (const inputId of work.inputArtifactIds ?? []) await entity(sql, 'artifact', inputId, actor, false, false, trail, verified);
      await prerequisites.workSources(sql, work, actor, trail, verified);
    }
    if (kind === 'harness-work-update') {
      const update = result as unknown as HarnessWorkUpdate & { sourceWork: WorkItem };
      const source = WorkItemSchema.parse(update.sourceWork);
      assertScope(update.scope, source.scope);
      if (source.id !== update.workItemId) throw new HttpError(403, 'ACCESS_DENIED', 'The shared update no longer matches its original task.');
      await authorizeWorkSnapshot(sql, source, actor, write);
    }
    if (kind === 'artifact') {
      const artifact = result as unknown as ArtifactVersion;
      if (artifact.delegationBinding) {
        if (!artifact.workItemId) throw new HttpError(503, 'DELEGATION_INTEGRITY', 'Delegated output requires its original child work identity.');
        await delegation.authorizeBinding(sql, artifact.scope, artifact.delegationBinding, artifact.workItemId, actor, trail, verified);
      }
    }
    const retainedBinding = (result as unknown as { businessBinding?: BusinessBinding }).businessBinding;
    if (retainedBinding) for (const selected of BusinessBindingSchema.parse(retainedBinding).requirements) {
      const version = await entity<RequirementVersion>(sql, 'requirement-version', selected.versionId, actor, false, false, trail, verified);
      const acceptance = await entity<RequirementAcceptance>(sql, 'requirement-acceptance', selected.acceptanceId, actor, false, false, trail, verified);
      if (version.requirementId !== selected.requirementId || version.artifactVersionId !== selected.artifactVersionId || version.digest !== selected.digest || acceptance.outcome !== 'accepted' || acceptance.requirementVersionId !== version.id || acceptance.requirementDigest !== version.digest) throw new HttpError(403, 'ACCESS_DENIED', 'The retained business condition binding changed.');
    }
    if (kind === 'requirement-version') await authorizeRequirementVersion(sql, RequirementVersionSchema.parse(result), actor, trail, verified);
    if (kind === 'requirement-acceptance') {
      const acceptance = RequirementAcceptanceSchema.parse(result);
      const version = await entity<RequirementVersion>(sql, 'requirement-version', acceptance.requirementVersionId, actor, false, false, trail, verified);
      assertScope(acceptance.scope, version.scope);
      if (acceptance.requirementDigest !== version.digest) throw new HttpError(403, 'ACCESS_DENIED', 'The condition decision refers to a different immutable body.');
    }
    if (kind === 'artifact') {
      const artifact = result as unknown as ArtifactVersion;
      if (!artifact.audience.includes(actor.id)) throw new HttpError(403, 'AUDIENCE_MISMATCH', 'This artifact is outside your authorized audience.');
      if (artifact.sourceImportId) await sources.assertArtifactAccess(sql, artifact, actor, verified);
      if (artifact.appliedProposalIds?.length) {
        if (!artifact.documentId) throw new HttpError(503, 'PROPOSAL_INTEGRITY_FAILURE', 'Applied document proposal provenance requires its original document.');
        await proposals.assertAppliedSources(sql, artifact.documentId, artifact.scope, artifact.appliedProposalIds, actor, trail, verified);
      }
      if (artifact.prerequisiteBinding) {
        const binding = await prerequisites.rawBinding(sql, artifact.scope, artifact.prerequisiteBinding);
        if (artifact.workItemId && artifact.workItemId !== binding.selection.work.id) throw new HttpError(503, 'DEPENDENCY_INTEGRITY_FAILURE', 'The artifact belongs to a different prerequisite work container.');
        await workContainer(sql, binding.selection.work.id, artifact.scope, actor);
        await prerequisites.retained(sql, artifact.scope, artifact.prerequisiteBinding, actor, trail, verified);
      }
      if (artifact.workItemId && !artifact.prerequisiteBinding) await entity<WorkItem>(sql, 'work', artifact.workItemId, actor, false, false, trail, verified);
      if (artifact.documentId) {
        if (!artifact.prerequisiteBinding) await entity<SharedDocument>(sql, 'document', artifact.documentId, actor, false, false, trail, verified);
        else {
          const document = await getEntity<SharedDocument>(sql, 'document', artifact.documentId);
          if (!document) throw new HttpError(404, 'NOT_FOUND', 'The original document is unavailable.');
          assertScope(artifact.scope, document.scope);
          if (document.audience && !document.audience.includes(actor.id)) throw new HttpError(403, 'AUDIENCE_MISMATCH', 'This document is outside your authorized audience.');
        }
      }
      if (artifact.contextBundleId) await authorizeContextSources(sql, artifact.contextBundleId, artifact.scope, actor, trail, verified);
      for (const retained of ArtifactVersionSchema.shape.publicationSources.parse(artifact.publicationSources) ?? []) {
        const source = await entity<ArtifactVersion>(sql, 'artifact', retained.artifactVersionId, actor, false, false, trail, verified);
        assertScope(artifact.scope, source.scope);
        if (source.sourceRevision !== retained.revision || source.digest.replace(/^sha256:/, '') !== retained.digest.replace(/^sha256:/, '')) throw new HttpError(403, 'ACCESS_DENIED', 'The immutable publication source version changed.');
      }
      if (artifact.mediaType === requirementMediaType) {
        const rows = await sql.query<{ body: unknown }>("SELECT body FROM entities WHERE kind = 'requirement-version' AND engagement_id = $1 AND body->>'artifactVersionId' = $2", [artifact.scope.engagementId, artifact.id]);
        if (rows.length !== 1) throw new HttpError(403, 'ACCESS_DENIED', 'The immutable condition provenance is unavailable.');
        await authorizeRequirementVersion(sql, RequirementVersionSchema.parse(rows[0]!.body), actor, trail, verified);
      }
      if (artifact.mediaType === 'application/vnd.coform.build-manifest+json') {
        // Read retained provenance directly rather than authorizing the delivery
        // job: that job also authorizes this output artifact and would recurse.
        const sources = await sql.query<{ body: unknown }>("SELECT body FROM entities WHERE kind = 'delivery-job' AND engagement_id = $1 AND body->>'kind' = 'build' AND body->>'artifactVersionId' = $2", [artifact.scope.engagementId, artifact.id]);
        for (const source of sources) {
          const build = DeliveryJobSchema.parse(source.body);
          assertScope(artifact.scope, build.scope);
          if (build.businessBinding) for (const selected of build.businessBinding.requirements) {
            const version = await entity<RequirementVersion>(sql, 'requirement-version', selected.versionId, actor, false, false, trail, verified);
            const acceptance = await entity<RequirementAcceptance>(sql, 'requirement-acceptance', selected.acceptanceId, actor, false, false, trail, verified);
            if (version.digest !== selected.digest || version.artifactVersionId !== selected.artifactVersionId || acceptance.requirementVersionId !== version.id || acceptance.outcome !== 'accepted') throw new HttpError(403, 'ACCESS_DENIED', 'The original build business condition binding changed.');
          }
          if (!build.engineeringCandidate && !build.engineeringPatchArtifactId) continue;
          if (!build.engineeringCandidate || !build.engineeringPatchArtifactId || build.workItemId !== artifact.workItemId) throw new HttpError(403, 'ACCESS_DENIED', 'The retained engineering source binding is unavailable.');
          await entity(sql, 'engineering-candidate', build.engineeringCandidate.id, actor, false, false, trail, verified);
          await entity(sql, 'artifact', build.engineeringPatchArtifactId, actor, false, false, trail, verified);
        }
      }
    }
    if (kind === 'source-import') await entity(sql, 'artifact', (result as unknown as { artifactVersionId: string }).artifactVersionId, actor, false, false, trail, verified);
    if (kind === 'document') {
      const document = result as unknown as SharedDocument;
      if (document.audience && !document.audience.includes(actor.id)) throw new HttpError(403, 'AUDIENCE_MISMATCH', 'This document is outside your authorized audience.');
      if (document.appliedProposalIds?.length) await proposals.assertAppliedSources(sql, document.id, document.scope, document.appliedProposalIds, actor, trail, verified);
      if (document.prerequisiteBinding) {
        const binding = await prerequisites.rawBinding(sql, document.scope, document.prerequisiteBinding);
        if (document.workItemId && document.workItemId !== binding.selection.work.id) throw new HttpError(503, 'DEPENDENCY_INTEGRITY_FAILURE', 'The document belongs to a different prerequisite work container.');
        await workContainer(sql, binding.selection.work.id, document.scope, actor, write);
        await prerequisites.retained(sql, document.scope, document.prerequisiteBinding, actor, trail, verified);
      } else if (document.workItemId) await entity(sql, 'work', document.workItemId, actor, write, false, trail, verified);
      if (document.contextBundleId) await authorizeContextSources(sql, document.contextBundleId, document.scope, actor, trail, verified);
    }
    if (kind === 'document-proposal') await proposals.authorizeProposal(sql, result as unknown as LiveDocumentProposal, actor, write, trail, verified);
    if (kind === 'document-proposal-decision' || kind === 'document-proposal-application') await proposals.authorizeRecord(sql, kind, result, actor, trail, verified);
    if (kind === 'work') await suggestions.taskSources(sql, result as unknown as WorkItem, actor, trail, verified);
    if (kind === 'work') await reviews.taskSources(sql, result as unknown as WorkItem, actor, trail, verified);
    if (kind === 'document-suggestion-target') await suggestions.authorizeTarget(sql, result as unknown as DocumentSuggestionTarget, actor, write, trail, verified);
    if (['evidence', 'decision', 'run', 'handoff', 'amendment'].includes(kind)) {
      const related = result as unknown as { workItemId: string };
      let binding = (result as unknown as { prerequisiteBinding?: PrerequisiteAcceptanceBindingRef }).prerequisiteBinding;
      if (kind === 'evidence') binding = (await getEntity<ArtifactVersion>(sql, 'artifact', (result as unknown as Evidence).artifactVersionId))?.prerequisiteBinding;
      if (kind === 'decision') {
        const decision = result as unknown as Decision;
        const evidence = decision.evidenceIds[0] ? await getEntity<Evidence>(sql, 'evidence', decision.evidenceIds[0]) : undefined;
        if (evidence) binding = (await getEntity<ArtifactVersion>(sql, 'artifact', evidence.artifactVersionId))?.prerequisiteBinding;
      }
      if (binding) { await workContainer(sql, related.workItemId, result.scope, actor, write); await prerequisites.retained(sql, result.scope, binding, actor, trail, verified); }
      else await entity<WorkItem>(sql, 'work', related.workItemId, actor, write, false, trail, verified);
    }
    if (kind === 'run') {
      const run = result as unknown as Run;
      if (run.documentTask?.kind === 'suggest-document') {
        const target = await suggestions.rawTarget(sql, run.documentTask.targetId);
        if (target.digest !== run.documentTask.targetDigest) throw new HttpError(503, 'SUGGESTION_INTEGRITY_FAILURE', 'The recorded execution target changed.');
        await suggestions.authorizeTarget(sql, target, actor, write, trail, verified);
        if (run.contextBundleId) await authorizeContextSources(sql, run.contextBundleId, run.scope, actor, trail, verified);
        if (run.outputProposalId) await entity(sql, 'document-proposal', run.outputProposalId, actor, false, false, trail, verified);
      }
    }
    if (kind === 'evidence') {
      const evidence = result as unknown as Evidence;
      await reviews.authorizeEvidence(sql, evidence, actor, trail, verified);
      const artifact = await entity<ArtifactVersion>(sql, 'artifact', evidence.artifactVersionId, actor, false, false, trail, verified);
      assertScope(evidence.scope, artifact.scope);
      if (artifact.digest !== evidence.artifactDigest) throw new HttpError(403, 'ACCESS_DENIED', 'The evidence artifact binding changed.');
      if (evidence.purpose === 'business-acceptance') {
        const version = await entity<RequirementVersion>(sql, 'requirement-version', evidence.requirementVersion, actor, false, false, trail, verified);
        if (!evidence.acceptanceId) throw new HttpError(403, 'ACCESS_DENIED', 'The business review acceptance reference is unavailable.');
        const acceptance = await entity<RequirementAcceptance>(sql, 'requirement-acceptance', evidence.acceptanceId, actor, false, false, trail, verified);
        if (version.digest !== evidence.requirementDigest || acceptance.requirementVersionId !== version.id || acceptance.outcome !== 'accepted') throw new HttpError(403, 'ACCESS_DENIED', 'The business evidence condition binding changed.');
      }
    }
    if (kind === 'decision') {
      const decision = result as unknown as Decision;
      await reviews.authorizeDecision(sql, decision, actor, trail, verified);
      if (decision.artifactVersionId) {
        const candidate = await entity<ArtifactVersion>(sql, 'artifact', decision.artifactVersionId, actor, false, false, trail, verified);
        assertScope(decision.scope, candidate.scope);
        if (candidate.digest !== decision.artifactDigest) throw new HttpError(403, 'ACCESS_DENIED', 'The decision candidate differs from its immutable version.');
      } else if (decision.reviewPolicy && decision.evidenceIds.length === 0) throw new HttpError(503, 'REVIEW_INTEGRITY', 'The decision lost its original candidate authority.');
      for (const id of decision.requirementVersions) {
        // Legacy unstructured names stay readable. Actual retained condition
        // versions must always authorize their original immutable source.
        if (await getEntity(sql, 'requirement-version', id)) await entity(sql, 'requirement-version', id, actor, false, false, trail, verified);
      }
      for (const id of decision.evidenceIds) await entity(sql, 'evidence', id, actor, false, false, trail, verified);
    }
    if (kind === 'engineering-candidate') {
      const related = result as unknown as { jobId: string };
      await entity(sql, 'engineering-job', related.jobId, actor, write, false, trail, verified);
    }
    if (kind === 'delivery-job' || kind === 'engineering-job') {
      const related = result as unknown as { workItemId: string; requirementsArtifactId: string; artifactVersionId?: string; engineeringCandidate?: { id: string }; engineeringPatchArtifactId?: string };
      const binding = (result as unknown as { prerequisiteBinding?: PrerequisiteAcceptanceBindingRef }).prerequisiteBinding;
      if (binding) { await workContainer(sql, related.workItemId, result.scope, actor, write); await prerequisites.retained(sql, result.scope, binding, actor, trail, verified); }
      else await entity(sql, 'work', related.workItemId, actor, write, false, trail, verified);
      await entity(sql, 'artifact', related.requirementsArtifactId, actor, false, false, trail, verified);
      if (related.artifactVersionId) await entity(sql, 'artifact', related.artifactVersionId, actor, false, false, trail, verified);
      if (kind === 'delivery-job' && related.engineeringCandidate) {
        await entity(sql, 'engineering-candidate', related.engineeringCandidate.id, actor, false, false, trail, verified);
        if (!related.engineeringPatchArtifactId) throw new HttpError(403, 'ACCESS_DENIED', 'The engineering source patch binding is unavailable.');
        await entity(sql, 'artifact', related.engineeringPatchArtifactId, actor, false, false, trail, verified);
      }
    }
    if (kind === 'dependency-plan') await prerequisites.authorizePlan(sql, id, actor);
    if (kind === 'message') await channel(sql, (result as unknown as MessageRevision).channelId, actor, write);
    verified.add(check);
    return result;
  }

  async function authorizeRequirementVersion(sql: SqlConnection, version: RequirementVersion, actor: ActorRef, trail: ReadonlySet<string>, verified: Set<string>) {
    const raw = await getEntity<ArtifactVersion>(sql, 'artifact', version.artifactVersionId);
    if (!raw) throw new HttpError(403, 'ACCESS_DENIED', 'The condition body is unavailable.');
    const artifact = await readArtifact(ArtifactVersionSchema.parse(raw));
    assertScope(version.scope, artifact.scope);
    if (!artifact.audience.includes(actor.id) || artifact.mediaType !== requirementMediaType || artifact.workItemId || artifact.documentId || artifact.digest !== version.digest || artifact.body !== requirementPayload(version)) throw new HttpError(403, 'ACCESS_DENIED', 'The condition body differs from its immutable version.');
    const source = await entity<ArtifactVersion>(sql, 'artifact', version.source.artifactVersionId, actor, false, false, trail, verified);
    assertScope(version.scope, source.scope);
    if (!source.documentId || source.digest !== version.source.artifactDigest) throw new HttpError(403, 'ACCESS_DENIED', 'The condition source binding changed.');
    await readArtifact(source);
  }
  async function authorizeContextSources(sql: SqlConnection, id: string, scope: Scope, actor: ActorRef, trail: ReadonlySet<string>, verified: Set<string>) {
    const address = `context-bundle:${id}`;
    if (trail.has(address)) throw new HttpError(403, 'ACCESS_DENIED', 'The retained context dependency graph cannot be authorized.');
    const check = `${address}:${actor.kind}:${actor.id}:${JSON.stringify(scope)}`;
    if (verified.has(check)) return;
    const bundle = ContextBundleSchema.parse(await getEntity(sql, 'context-bundle', id));
    assertScope(scope, bundle.scope);
    if (!contextDigestMatches(bundle)) throw new HttpError(503, 'CONTEXT_INTEGRITY_FAILURE', 'The retained artifact context failed its digest check.');
    await assertAgencyContextReadable(sql, bundle.agencyContext, bundle.actor, bundle.scope, actor);
    if (bundle.delegationBinding) await delegation.authorizeBinding(sql, bundle.scope, bundle.delegationBinding, bundle.workItemId, actor, trail, verified);
    if (bundle.prerequisiteBinding) {
      const binding = await prerequisites.rawBinding(sql, scope, bundle.prerequisiteBinding);
      if (binding.selection.work.id !== bundle.workItemId) throw new HttpError(503, 'DEPENDENCY_INTEGRITY_FAILURE', 'The context belongs to another prerequisite work container.');
      await prerequisites.retained(sql, scope, bundle.prerequisiteBinding, actor, new Set([...trail, address]), verified);
    }
    for (const source of [...bundle.sources, ...bundle.omissions]) await entity(sql, source.kind, source.id, actor, false, false, new Set([...trail, address]), verified);
    verified.add(check);
  }

  async function channel(sql: SqlConnection, id: string, actor: ActorRef, write = false): Promise<Channel> {
    observeAuthorizedChannel(sql, id);
    const result = await entity<Channel>(sql, 'channel', id, actor, write);
    assertChannelAccess(actor, await listEntities<Membership>(sql, 'membership', result.scope.engagementId), result);
    return result;
  }

  async function authorizeResultScope(sql: SqlConnection, actor: Actor, scope: Scope, write: boolean): Promise<void> {
    if (actor.kind !== 'service') await membership(sql, actor, scope, write);
  }

  async function command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>, personal = false): Promise<T> {
    const actor = context.get('actor');
    const key = keySchema.parse(context.req.header('Idempotency-Key'));
    const fingerprint = hash(JSON.stringify({ method: context.req.method, path: context.req.path, payload }));
    return database.transaction(async (sql) => {
      // All writes in an engagement, including authorization changes, share this lock.
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [scope.engagementId]);
      // Public writes use browser sessions. Internal canonical writes separately
      // revalidate their body-carried editor token; service commands use grants.
      if (!context.req.path.startsWith('/api/internal/')) await assertPublicCommandSession(context, sql);
      await authorizeResultScope(sql, actor, scope, !personal);
      // Replaying a receipt must not restore access to a room or source that was revoked.
      if (actor.kind !== 'service') {
        const match = /^\/api\/(channels|messages|work-items|documents|memberships|runs)\/([^/]+)/.exec(context.req.path);
        const kinds: Record<string, string> = { channels: 'channel', messages: 'message', 'work-items': 'work', documents: 'document', memberships: 'membership', runs: 'run' };
        if (match) {
          if (match[1] === 'channels') await channel(sql, decodeURIComponent(match[2]!), actor, true);
          else await entity(sql, kinds[match[1]!]!, decodeURIComponent(match[2]!), actor, true);
        }
        const object = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
        if (typeof object['workItemId'] === 'string') await entity(sql, 'work', object['workItemId'], actor, true);
        if (typeof object['sourceMessageId'] === 'string') await entity(sql, 'message', object['sourceMessageId'], actor);
        if (Array.isArray(object['inputArtifactIds'])) for (const id of object['inputArtifactIds']) if (typeof id === 'string') await entity(sql, 'artifact', id, actor);
      }
      await precondition?.(sql);
      await sql.query('INSERT INTO command_receipts (actor_id,idempotency_key,request_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [actor.id, key, fingerprint]);
      const receipts = await sql.query<{ request_hash: string; result: T | null }>('SELECT request_hash,result FROM command_receipts WHERE actor_id = $1 AND idempotency_key = $2 FOR UPDATE', [actor.id, key]);
      const receipt = receipts[0]!;
      if (receipt.request_hash !== fingerprint) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used for a different command.');
      if (receipt.result !== null) {
        if (receipt.result && typeof receipt.result === 'object' && 'run' in receipt.result) {
          const run = receipt.result.run as Run;
          if (run.subscription) await authorizeDocumentRuntime(sql, run);
          if (run.prerequisiteBinding) await prerequisites.retained(sql, run.scope, run.prerequisiteBinding, run.actor);
          if (run.documentTask?.kind === 'suggest-document') {
            await suggestions.targetForRun(sql, run, true);
            if (run.outputProposalId) await entity(sql, 'document-proposal', run.outputProposalId, run.actor);
          }
        }
        if (receipt.result && typeof receipt.result === 'object' && 'job' in receipt.result && /^\/api\/work-items\/[^/]+\/engineering$/.test(context.req.path)) await engineering.authorizeSubscriptionReceipt(sql, receipt.result.job);
        if (actor.kind !== 'service' && receipt.result && typeof receipt.result === 'object') {
          const retained = receipt.result as Record<string, unknown>;
          if (context.req.path.includes('/effort') && retained['entry'] && typeof retained['entry'] === 'object' && 'id' in retained['entry'] && typeof retained['entry'].id === 'string') await entity(sql, 'effort', retained['entry'].id, actor);
          if (retained['channel'] && typeof retained['channel'] === 'object' && 'id' in retained['channel'] && typeof retained['channel'].id === 'string') await channel(sql, retained['channel'].id, actor);
          if (retained['proposal']) await proposals.authorizeReceipt(sql, retained, actor);
          if (retained['target']) {
            const target = DocumentSuggestionTargetSchema.parse(retained['target']);
            const original = await entity<DocumentSuggestionTarget>(sql, 'document-suggestion-target', target.id, actor);
            if (target.digest !== original.digest) throw new HttpError(503, 'SUGGESTION_INTEGRITY_FAILURE', 'The cached target differs from its immutable request.');
          }
          for (const [field, kind] of [['artifact', 'artifact'], ['evidence', 'evidence'], ['proposal', 'document-proposal'], ['decision', context.req.path.startsWith('/api/document-proposals/') ? 'document-proposal-decision' : 'decision'], ['application', 'document-proposal-application']]) {
            if (field === 'decision' && context.req.path.includes('/dependency-plans/')) continue;
            const record = retained[field!];
            if (record && typeof record === 'object' && 'id' in record && typeof record.id === 'string') await entity(sql, kind!, record.id, actor);
          }
          const work = retained['workItem'];
          if (work && typeof work === 'object' && 'businessBinding' in work && work.businessBinding) await requirements.assertBusinessBinding(sql, scope, BusinessBindingSchema.parse(work.businessBinding), actor);
          if (work && typeof work === 'object' && 'prerequisiteBinding' in work && work.prerequisiteBinding) await prerequisites.retained(sql, scope, PrerequisiteAcceptanceBindingRefSchema.parse(work.prerequisiteBinding), actor);
          const revision = retained['revision'];
          if (revision && typeof revision === 'object' && 'id' in revision && typeof revision.id === 'string' && context.req.path.includes('dependency-plans')) await prerequisites.authorizePlan(sql, revision.id, actor);
        }
        await refreshSourcePublication();
        return receipt.result;
      }
      const result = await action(sql, actor);
      await refreshSourcePublication();
      await sql.query('UPDATE command_receipts SET result = $3::jsonb WHERE actor_id = $1 AND idempotency_key = $2', [actor.id, key, JSON.stringify(result)]);
      return result;
    });
  }

  async function events(sql: SqlConnection, engagementId: string | undefined, after: string): Promise<Array<Record<string, unknown>>> {
    if (!/^\d+$/.test(after)) throw new HttpError(400, 'INVALID_CURSOR', 'An event cursor must be a nonnegative integer.');
    const rows = await sql.query<EventRow>(
      `SELECT o.sequence::text,o.body,o.created_at FROM outbox o WHERE o.sequence > $1::bigint${engagementId ? ' AND o.engagement_id = $2' : ''} ORDER BY o.sequence LIMIT 200`,
      engagementId ? [after, engagementId] : [after]);
    return rows.map((row) => ({ ...row.body, id: row.sequence, createdAt: new Date(row.created_at).toISOString() }));
  }

  async function recentEvents(sql: SqlConnection, engagementId: string): Promise<Array<Record<string, unknown>>> {
    // The activity display reads the latest page. Cursor consumers still use the
    // ascending events() query so their durable history is never skipped.
    const rows = await sql.query<EventRow>(
      'SELECT o.sequence::text,o.body,o.created_at FROM outbox o WHERE o.engagement_id = $1 ORDER BY o.sequence DESC LIMIT 200', [engagementId]);
    return rows.reverse().map((row) => ({ ...row.body, id: row.sequence, createdAt: new Date(row.created_at).toISOString() }));
  }

  async function visible(sql: SqlConnection, actor: ActorRef, kind: string, id: string): Promise<boolean> {
    try {
      if (kind === 'channel') await channel(sql, id, actor);
      else await entity(sql, kind, id, actor);
      return true;
    } catch (error) {
      if (error instanceof SourceIngestionError) return false;
      if (((error instanceof HttpError || error instanceof ReportingError) && [403, 404].includes(error.status)) || ((error instanceof DocumentProposalApiError || error instanceof DocumentSuggestionApiError || error instanceof DependencyPlanApiError) && [403, 404].includes(error.status)) || (error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH'].includes(error.code))) return false;
      throw error;
    }
  }
  async function eventVisible(sql: SqlConnection, actor: ActorRef, event: Record<string, unknown>): Promise<boolean> {
    // Client guests refresh their authorized room reads from anonymous change
    // signals. Domain payloads may contain internal actor/work/source identities.
    if ((await membership(sql, actor, ScopeSchema.parse(event['scope']))).role === 'guest') return false;
    const payload = event['payload'] as Record<string, unknown>;
    if (event['type'] === 'subscription.updated') return payload['ownerId'] === actor.id;
    if (event['type'] === 'work.native-progress') return typeof payload['updateId'] === 'string' && await visible(sql, actor, 'harness-work-update', payload['updateId']);
    if (event['type'] === 'attention.updated') return payload['recipientId'] === actor.id && ['message', 'work'].includes(String(payload['sourceKind'])) && typeof payload['sourceId'] === 'string' && await visible(sql, actor, String(payload['sourceKind']), payload['sourceId']);
    if (String(event['type']).startsWith('channel.') && typeof payload['channelId'] === 'string') return visible(sql, actor, 'channel', payload['channelId']);
    if (typeof payload['revisionId'] === 'string' && (String(event['type']).startsWith('dependency-plan.') || event['type'] === 'work.dependencies-reviewed') && !await visible(sql, actor, 'dependency-plan', payload['revisionId'])) return false;
    for (const value of Object.values(payload)) if (value && typeof value === 'object' && 'prerequisiteBinding' in value && value.prerequisiteBinding) {
      try { await prerequisites.retained(sql, ScopeSchema.parse(event['scope']), PrerequisiteAcceptanceBindingRefSchema.parse(value.prerequisiteBinding), actor); }
      catch (error) { if (error instanceof SourceIngestionError) return false; if ((error instanceof DependencyPlanApiError || error instanceof HttpError) && [403, 404].includes(error.status) || error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH'].includes(error.code)) return false; throw error; }
    }
    if (typeof payload['proposalId'] === 'string' && !await visible(sql, actor, 'document-proposal', payload['proposalId'])) return false;
    if (typeof payload['suggestionTargetId'] === 'string' && !await visible(sql, actor, 'document-suggestion-target', payload['suggestionTargetId'])) return false;
    for (const value of Object.values(payload)) if (value && typeof value === 'object' && 'documentTask' in value) {
      const task = (value as { documentTask?: WorkItem['documentTask'] }).documentTask;
      if (task?.kind === 'suggest-document' && !await visible(sql, actor, 'document-suggestion-target', task.targetId)) return false;
    }
    // Events retain earlier object versions. A current work row may have a new
    // condition set, so it cannot authorize the historical payload by itself.
    for (const value of Object.values(payload)) if (value && typeof value === 'object' && 'businessBinding' in value && value.businessBinding) {
      try {
        await requirements.assertBusinessBinding(sql, ScopeSchema.parse(event['scope']), BusinessBindingSchema.parse(value.businessBinding), actor);
      } catch (error) {
        if (error instanceof SourceIngestionError) return false;
        if (error instanceof HttpError && [403, 404].includes(error.status) || error instanceof RequirementApiError && [403, 404].includes(error.status) || error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH'].includes(error.code)) return false;
        throw error;
      }
    }
    for (const kind of ['decision', 'evidence', 'artifact']) {
      const value = payload[kind];
      if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && !await visible(sql, actor, kind, value.id)) return false;
    }
    const historicalDocument = payload['document'] as Partial<SharedDocument> | undefined;
    if (historicalDocument?.id && historicalDocument.appliedProposalIds?.length) {
      try { await proposals.assertAppliedSources(sql, historicalDocument.id, ScopeSchema.parse(event['scope']), historicalDocument.appliedProposalIds, actor, new Set(), new Set()); }
      catch (error) { if (error instanceof SourceIngestionError) return false; if ((error instanceof HttpError || error instanceof DocumentProposalApiError) && [403, 404].includes(error.status) || error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH'].includes(error.code)) return false; throw error; }
    }
    if (typeof payload['channelId'] === 'string') return visible(sql, actor, 'channel', payload['channelId']);
    const kind = String(event['type']).split('.')[0]!;
    if (kind === 'dependency-plan') return visible(sql, actor, 'dependency-plan', String(event['aggregateId']));
    if (kind === 'budget') return visible(sql, actor, 'execution-budget', String(event['aggregateId']));
    if (kind === 'effort') return visible(sql, actor, 'effort', String(event['aggregateId']));
    if (kind === 'engineering') return visible(sql, actor, 'engineering-job', String(event['aggregateId']));
    if (kind === 'delivery') return visible(sql, actor, 'delivery-job', String(event['aggregateId']));
    if (kind === 'requirement') return visible(sql, actor, 'requirement-version', String(event['aggregateId']));
    if (['work', 'artifact', 'evidence', 'run', 'document', 'message'].includes(kind)) return visible(sql, actor, kind, String(event['aggregateId']));
    return kind === 'membership';
  }
  async function filterVisible<T extends { id: string }>(sql: SqlConnection, actor: ActorRef, kind: string, records: T[]): Promise<T[]> {
    const result: T[] = [];
    for (const record of records) if (await visible(sql, actor, kind, record.id)) result.push(record);
    return result;
  }

  app.onError((error, context) => {
    if (error instanceof BudgetReconciliationError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof EngagementExportError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof ReportingError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof SourceIngestionError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof AuthenticationError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof HarnessApiError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof WorkspaceManagementError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof ReviewApiError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof DisciplineCitationError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof DispatcherError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof CanonicalDocumentError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof DocumentProposalApiError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof DocumentSuggestionApiError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof DependencyPlanApiError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof DocumentAnchorError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof HttpError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof RequirementApiError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof EngineeringApiError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof DelegationApiError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof DeliveryApiError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof DeliveryError) return context.json({ error: { code: error.code, message: error.message } }, 409);
    if (error instanceof z.ZodError) return context.json({ error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', issues: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })) } }, 400);
    if (error instanceof DomainError) {
      const status = ['ACCESS_DENIED', 'GRANT_DENIED', 'INDEPENDENCE_REQUIRED', 'AUDIENCE_MISMATCH'].includes(error.code) ? 403 : 409;
      return context.json({ error: { code: error.code, message: error.message } }, status);
    }
    console.error('API request failed', { name: error.name, path: context.req.path });
    return context.json({ error: { code: 'INTERNAL_ERROR', message: 'The request could not be completed.' } }, 500);
  });
  app.notFound((context) => context.json({ error: { code: 'NOT_FOUND', message: 'This endpoint does not exist.' } }, 404));
  app.use('*', async (context, next) => {
    context.header('X-Content-Type-Options', 'nosniff');
    context.header('Cache-Control', 'no-store');
    context.header('Referrer-Policy', 'same-origin');
    const origin = context.req.header('Origin');
    if (origin && !allowedOrigins.has(origin)) throw new HttpError(403, 'ORIGIN_DENIED', 'This origin is not authorized.');
    if (context.req.path.startsWith('/api/internal/')) {
      const token = context.req.header('Authorization')?.replace(/^Bearer /, '');
      const isDelivery = context.req.path.startsWith('/api/internal/delivery/');
      const isEngineering = context.req.path.startsWith('/api/internal/engineering/');
      const isHarness = context.req.path.startsWith('/api/internal/harness/');
      const requiredToken = isHarness ? options.harness?.token : isEngineering ? options.engineeringServiceToken : isDelivery ? options.deliveryServiceToken : options.serviceToken;
      if (!requiredToken || !token || !matchesSecret(token, requiredToken)) throw new HttpError(401, 'SERVICE_AUTH_REQUIRED', 'Service authentication is required.');
      const worker = await getEntity<Actor>(database, 'actor', isHarness ? 'service-harness' : isEngineering ? 'service-engineering' : isDelivery ? 'service-delivery' : 'service-worker');
      if (!worker) throw new HttpError(503, 'NOT_INITIALIZED', 'The installation has not been initialized.');
      context.set('actor', worker);
    } else if (context.req.path.startsWith('/api/') && !publicAuthenticationPath(context.req.path) && (!['/api/health', '/api/auth/session'].includes(context.req.path) || (context.req.path === '/api/auth/session' && context.req.method !== 'POST'))) {
      context.set('actor', await actorForSession(getCookie(context, 'coform_session')));
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(context.req.method) && !context.req.path.startsWith('/api/internal/') && (!origin || !allowedOrigins.has(origin))) {
      throw new HttpError(403, 'ORIGIN_REQUIRED', 'Workspace changes require a verified browser origin.');
    }
    await next();
  });

  registerAuthentication(app, { database, parse, assertSession: assertPublicCommandSession, command }, {
    ...(options.oidc ? { oidc: options.oidc } : {}), ...(options.oidcFetch ? { oidcFetch: options.oidcFetch } : {}),
    webOrigin: options.webOrigin, secureCookies: options.secureCookies ?? false, localTokensEnabled: Object.keys(options.sessionTokens).length > 0,
  });

  app.get('/api/health', (context) => context.json({ status: 'healthy', service: 'coform-api', ...(options.maintenance ? { maintenance: true, ready: false, maintenanceProtocol: 1 } : {}) }));
  app.get('/api/readiness', async (context) => {
    await database.query('SELECT 1');
    return context.json({ database: { status: 'ready', kind: database.kind }, workflow: { status: options.workflowConfigured ? 'configured' : 'unconfigured' }, runner: { status: options.runnerConfigured ? 'configured' : 'unconfigured' }, providers: { status: (options.documentProvider?.enabled ?? options.providersConfigured) ? 'configured' : 'unconfigured' } });
  });

  app.post('/api/auth/session', async (context) => {
    const { token } = await parse(context, z.strictObject({ token: z.string().min(16).max(1024) }));
    const actorId = Object.entries(options.sessionTokens).find(([secret]) => matchesSecret(token, secret))?.[1];
    const actor = actorId ? await getEntity<Actor>(database, 'actor', actorId) : undefined;
    if (!actor || actor.kind !== 'human') throw new HttpError(401, 'INVALID_TOKEN', 'That access token is not valid.');
    const sessionToken = randomBytes(32).toString('base64url');
    await database.query('INSERT INTO sessions (token_hash,actor_id,expires_at) VALUES ($1,$2,$3)', [hash(sessionToken), actor.id, new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString()]);
    setCookie(context, 'coform_session', sessionToken, { httpOnly: true, secure: options.secureCookies ?? false, sameSite: 'Strict', path: '/', maxAge: 43_200 });
    return context.json({ actor });
  });
  app.delete('/api/auth/session', async (context) => {
    await database.query('DELETE FROM sessions WHERE token_hash = $1', [hash(getCookie(context, 'coform_session') ?? '')]);
    deleteCookie(context, 'coform_session', { path: '/' });
    return context.json({ signedOut: true });
  });
  app.get('/api/session', async (context) => {
    const actor = context.get('actor');
    const memberships = (await listEntities<Membership>(database, 'membership')).filter((entry) => entry.actorId === actor.id && !entry.revokedAt);
    const engagements = (await listEntities<Engagement>(database, 'engagement')).filter((entry) => memberships.some((member) => member.scope.engagementId === entry.id));
    const workspaces = await listEntities<{ id: string; name: string }>(database, 'workspace');
    return context.json({ actor, memberships, onboarding: await onboardingState(database, actor), workspaces: [...new Set(engagements.map(entry => entry.scope.workspaceId))].map(id => ({ id, name: workspaces.find(workspace => workspace.id === id)?.name ?? 'Coform Studio', clientSpaces: engagements.filter(entry => entry.scope.workspaceId === id).map(entry => ({ id: entry.scope.clientSpaceId, name: entry.clientName, clientId: entry.scope.clientId, engagementId: entry.id, engagementName: entry.name })) })) });
  });
  app.get('/api/engagements/:id/budget', async (context) => {
    return context.json(await database.transaction(async (sql) => {
      const engagement = await entity<Engagement>(sql, 'engagement', context.req.param('id'), context.get('actor'), true);
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [engagement.scope.engagementId]);
      await membership(sql, context.get('actor'), engagement.scope, true);
      return budgets.projection(sql, engagement.scope);
    }));
  });
  async function budgetAdministrator(sql: SqlConnection, actor: Actor, scope: Scope) {
    if (actor.kind !== 'human' || (await membership(sql, actor, scope, true)).role !== 'admin') throw new HttpError(403, 'ADMIN_REQUIRED', 'An authorized human administrator must update execution policy or record a provider receipt.');
  }
  const budgetReconciliation = registerBudgetReconciliation(app, { database, entity, membership, channel, authorizeContextSources, assertSession: assertPublicCommandSession });
  app.put('/api/engagements/:id/budget/policy', async (context) => {
    const original = await entity<Engagement>(database, 'engagement', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revisionSchema, limitMinor: z.number().int().nonnegative(), runtimeLimitSeconds: z.number().int().nonnegative(), generationLimit: z.number().int().nonnegative(), concurrencyLimit: z.number().int().nonnegative() }));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const { expectedRevision, ...policy } = input;
      await budgets.updatePolicy(sql, original.scope, expectedRevision, policy);
      return budgets.projection(sql, original.scope);
    }, (sql) => budgetAdministrator(sql, context.get('actor'), original.scope)));
  });
  app.post('/api/engagements/:id/budget/provider-receipts', async (context) => {
    context.header('Cache-Control', 'private, no-store');
    const original = await entity<Engagement>(database, 'engagement', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, ProviderReceiptInputSchema);
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      await budgets.settle(sql, original.scope, input.reservationId, input.expectedRevision, input.observedMinor, input.receiptRef, actor.id);
      return budgets.projection(sql, original.scope);
    }, async (sql) => {
      await budgetAdministrator(sql, context.get('actor'), original.scope);
      // The precondition runs before idempotent command replay: a cached receipt
      // cannot restore access to revoked original inputs or a private session.
      await budgetReconciliation.authorize(sql, original.scope, input.reservationId, context.get('actor'));
    }));
  });

  app.get('/api/engagements/:id', async (context) => {
    return database.transaction(async (connection) => {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const sql = entitySnapshotReader(connection);
    const actor = context.get('actor');
    const engagement = await entity<Engagement>(sql, 'engagement', context.req.param('id'), actor);
    const permittedMembership = await membership(sql, actor, engagement.scope);
    const [allMembers, memberships, allChannels, workItems, documents, artifacts, evidence, runs, decisions] = await Promise.all([
      listEntities<Actor>(sql, 'actor'), listEntities<Membership>(sql, 'membership', engagement.id),
      listEntities<Channel>(sql, 'channel', engagement.id), listEntities<WorkItem>(sql, 'work', engagement.id),
      listEntities<SharedDocument>(sql, 'document', engagement.id), listEntities<ArtifactVersion>(sql, 'artifact', engagement.id),
      listEntities<Evidence>(sql, 'evidence', engagement.id), listEntities<Run>(sql, 'run', engagement.id),
      listEntities<Decision>(sql, 'decision', engagement.id),
    ]);
    const { members, channels } = clientWorkspaceProjection(allMembers, memberships, allChannels.filter((entry) => entry.memberIds.includes(actor.id) && permittedMembership.channelIds.includes(entry.id)), permittedMembership);
    const visibleEvents: Array<Record<string, unknown>> = [];
    for (const event of await recentEvents(sql, engagement.id)) if (await eventVisible(sql, actor, event)) visibleEvents.push(event);
    const watermark = (await sql.query<{ watermark: string }>('SELECT COALESCE(max(sequence),0)::text AS watermark FROM outbox WHERE engagement_id = $1', [engagement.id]))[0]!.watermark;
    return context.json({ scope: engagement.scope, engagement: permittedMembership.role === 'guest' ? { id: engagement.id, name: engagement.name, description: '' } : engagement, members, channels, workItems: await filterVisible(sql, actor, 'work', workItems), documents: await filterVisible(sql, actor, 'document', documents), artifacts: await filterVisible(sql, actor, 'artifact', artifacts), evidence: await filterVisible(sql, actor, 'evidence', evidence), runs: await filterVisible(sql, actor, 'run', runs), decisions: await filterVisible(sql, actor, 'decision', decisions), requirementVersions: await filterVisible(sql, actor, 'requirement-version', await listEntities<RequirementVersion>(sql, 'requirement-version', engagement.id)), requirementAcceptances: await filterVisible(sql, actor, 'requirement-acceptance', await listEntities<RequirementAcceptance>(sql, 'requirement-acceptance', engagement.id)), harnessWorkUpdates: (await filterVisible(sql, actor, 'harness-work-update', await listEntities<HarnessWorkUpdate>(sql, 'harness-work-update', engagement.id))).map(update => HarnessWorkUpdateSchema.parse(update)), events: visibleEvents, watermark });
    });
  });

  app.get('/api/channels/:id/messages', async (context) => {
    const room = await channel(database, context.req.param('id'), context.get('actor'));
    const messages = (await listEntities<MessageRevision>(database, 'message', room.scope.engagementId)).filter((message) => message.channelId === room.id);
    return context.json({ messages });
  });
  app.post('/api/channels/:id/messages', async (context) => {
    const room = await channel(database, context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ body: z.string().trim().min(1).max(20_000), mentions: z.array(idSchema).max(20).default([]), threadId: idSchema.optional() }));
    const result = await command(context, room.scope, input, async (sql, actor) => {
      const currentRoom = await channel(sql, room.id, actor, true);
      if (currentRoom.archivedAt) throw new HttpError(409, 'CHANNEL_ARCHIVED', 'This channel is archived. Its history is available, but new messages cannot be sent.');
      for (const mention of input.mentions) if (!currentRoom.memberIds.includes(mention)) throw new HttpError(422, 'INVALID_MENTION', 'Mentioned participants must belong to the channel.');
      if (input.threadId) {
        const root = await getEntity<MessageRevision>(sql, 'message', input.threadId);
        if (!root || root.channelId !== room.id || root.threadId !== root.id) throw new HttpError(422, 'INVALID_THREAD', 'The thread does not belong to this channel.');
      }
      const id = randomUUID();
      const message = MessageRevisionSchema.parse({ id, scope: room.scope, channelId: room.id, threadId: input.threadId ?? id, revision: 1, author: ref(actor), body: input.body, mentions: input.mentions, causalDepth: 0, createdAt: now() });
      await putEntity(sql, 'message', message);
      await putEntity(sql, 'message-revision', { ...message, id: `${id}:1`, messageId: id }, true);
      await participation.messageCreated(sql, message, actor);
      await appendEvent(sql, { type: 'message.created', scope: room.scope, aggregateId: id, payload: { message, channelId: room.id } });
      return { message };
    });
    return context.json(result, 201);
  });
  app.put('/api/messages/:id', async (context) => {
    const current = await entity<MessageRevision>(database, 'message', context.req.param('id'), context.get('actor'), true);
    await channel(database, current.channelId, context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revisionSchema, body: z.string().trim().min(1).max(20_000) }));
    return context.json(await command(context, current.scope, input, async (sql, actor) => {
      const currentRoom = await channel(sql, current.channelId, actor, true);
      if (currentRoom.archivedAt) throw new HttpError(409, 'CHANNEL_ARCHIVED', 'This channel is archived. Its message history is read-only.');
      const original = await entity<MessageRevision>(sql, 'message', current.id, actor, true, true);
      if (original.author.id !== actor.id) throw new HttpError(403, 'AUTHOR_REQUIRED', 'Only the author can edit this message.');
      assertRevision(original.revision, input.expectedRevision);
      const message = MessageRevisionSchema.parse({ ...original, revision: original.revision + 1, body: input.body, editedAt: now() });
      await putEntity(sql, 'message', message);
      await putEntity(sql, 'message-revision', { ...message, id: `${message.id}:${message.revision}`, messageId: message.id }, true);
      const linked = (await listEntities<WorkItem>(sql, 'work', current.scope.engagementId)).filter((work) => work.origin?.messageId === message.id);
      for (const work of linked) await putEntity(sql, 'amendment', { id: randomUUID(), scope: work.scope, workItemId: work.id, messageId: message.id, sourceRevision: work.origin!.messageRevision, proposedRevision: message.revision, status: 'proposed', createdAt: now(), createdBy: ref(actor) }, true);
      await appendEvent(sql, { type: 'message.edited', scope: message.scope, aggregateId: message.id, payload: { message, channelId: message.channelId, proposedAmendmentWorkIds: linked.map((work) => work.id) } });
      return { message, amendments: linked.length };
    }));
  });
  app.get('/api/messages/:id/revisions', async (context) => {
    const message = await entity<MessageRevision>(database, 'message', context.req.param('id'), context.get('actor'));
    await channel(database, message.channelId, context.get('actor'));
    const revisions = (await listEntities<MessageRevision & { messageId: string }>(database, 'message-revision', message.scope.engagementId)).filter((revision) => revision.messageId === message.id);
    return context.json({ revisions });
  });

  app.post('/api/engagements/:id/work-items', async (context) => {
    const engagement = await entity<Engagement>(database, 'engagement', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ title: z.string().trim().min(1).max(240), objective: z.string().max(20_000).optional(), assigneeId: idSchema.optional(), sourceMessageId: idSchema.optional(), sourceMessageRevision: revisionSchema.optional(), inputArtifactIds: WorkItemSchema.shape.inputArtifactIds, executionKind: WorkItemSchema.shape.executionKind, documentProfile: WorkItemSchema.shape.documentProfile }));
    return context.json(await command(context, engagement.scope, input, async (sql, actor) => {
      if (input.documentProfile && input.executionKind === 'engineering') throw new HttpError(422, 'INVALID_DISCIPLINE', 'Discipline profiles apply to document tasks.');
      const assignee = input.assigneeId ? await getEntity<Actor>(sql, 'actor', input.assigneeId) : actor;
      if (!assignee) throw new HttpError(422, 'INVALID_ASSIGNEE', 'This assignee does not exist.');
      await membership(sql, assignee, engagement.scope, true);
      let origin: WorkItem['origin'];
      if (input.sourceMessageId) {
        const message = await entity<MessageRevision>(sql, 'message', input.sourceMessageId, actor);
        await channel(sql, message.channelId, actor);
        if (message.scope.engagementId !== engagement.id) throw new HttpError(403, 'SCOPE_MISMATCH', 'The message belongs to another engagement.');
        if (!input.sourceMessageRevision) throw new HttpError(422, 'SOURCE_REVISION_REQUIRED', 'The accepted source message revision is required.');
        assertRevision(message.revision, input.sourceMessageRevision);
        await channel(sql, message.channelId, assignee);
        origin = { channelId: message.channelId, threadId: message.threadId, messageId: message.id, messageRevision: message.revision };
      }
      const reviewPolicy = actor.kind === 'human' ? await reviews.ensurePolicy(sql, engagement.scope, actor) : await reviews.policy(sql, engagement.scope);
      const workItem = WorkItemSchema.parse({ id: randomUUID(), scope: engagement.scope, revision: 1, title: input.title, objective: input.objective ?? input.title, status: 'proposed', executionKind: input.executionKind ?? 'document', ...(input.documentProfile ? { documentProfile: input.documentProfile } : {}), ...(reviewPolicy ? { reviewPolicy } : {}), customerAcceptance: 'pending', accountableOwner: ref(actor), assignee: ref(assignee), contributors: [], dependencyIds: [], acceptanceRequirementVersions: [], planRevision: 1, policyVersion: 'private-v1', inputArtifactIds: input.inputArtifactIds ?? [], ...(origin ? { origin } : {}), createdAt: now(), updatedAt: now() });
      await authorizedInputs(sql, workItem);
      await putEntity(sql, 'work', workItem);
      await participation.workAssigned(sql, workItem, actor);
      await appendEvent(sql, { type: 'work.created', scope: workItem.scope, aggregateId: workItem.id, payload: { workItem } });
      return { workItem };
    }), 201);
  });

  async function fenceRuns(sql: SqlConnection, work: WorkItem, reason: string): Promise<number> {
    await delivery.fenceWork(sql, work, reason);
    await engineering.fenceWork(sql, work, reason);
    let count = 0;
    for (const run of (await listEntities<Run>(sql, 'run', work.scope.engagementId)).filter((entry) => entry.workItemId === work.id && entry.status === 'running')) {
      await budgets.fence(sql, run);
      const changed = { ...run, status: 'cancelled' as const, fencingGeneration: run.fencingGeneration + 1, summary: reason, updatedAt: now() };
      await putEntity(sql, 'run', changed);
      const grant = await getEntity<Grant>(sql, 'grant', run.grantId);
      if (grant) await putEntity(sql, 'grant', { ...grant, generation: grant.generation + 1, revokedAt: now() });
      await appendEvent(sql, { type: 'run.fenced', scope: work.scope, aggregateId: run.id, payload: { run: changed } });
      count += 1;
    }
    return count;
  }
  async function channelMembersChanged(sql: SqlConnection, room: Channel, actor: Actor, added: Actor[]) {
    if (await participation.assertAddedReaders(sql, room, added) === false) throw new WorkspaceManagementError(409, 'CHANNEL_HISTORY_RESTRICTED', 'This channel contains assignment replies whose original sources cannot be shared with the selected members. Create a separate channel for the new audience.');
    const reason = 'Channel access or its source audience changed. Review the work before starting a new execution.';
    await participation.fenceChannel(sql, room, reason);
    const runs = (await listEntities<Run>(sql, 'run', room.scope.engagementId)).filter(run => run.status === 'running');
    const engineeringJobs = (await listEntities<EngineeringJob>(sql, 'engineering-job', room.scope.engagementId)).filter(job => ['queued', 'running'].includes(job.status));
    const deliveryJobs = (await listEntities<DeliveryJob>(sql, 'delivery-job', room.scope.engagementId)).filter(job => ['queued', 'running', 'dispatched'].includes(job.status));
    const assignmentWork = await participation.activeAssignmentWorkIds(sql, room.scope);
    const affected: WorkItem[] = [];
    // Reuse the same graph walkers as ordinary reads, including immutable input,
    // prerequisite, proposal, business-condition and delegation provenance.
    // A changed channel anywhere in a retained execution context freezes the
    // old audience, even if its current assignee still has access.
    for (const work of await listEntities<WorkItem>(sql, 'work', room.scope.engagementId)) {
      const workRuns = runs.filter(run => run.workItemId === work.id);
      const workEngineering = engineeringJobs.filter(job => job.workItemId === work.id);
      const workDelivery = deliveryJobs.filter(job => job.workItemId === work.id);
      if (!['proposed', 'ready', 'running', 'rework'].includes(work.status) && !workRuns.length && !workEngineering.length && !workDelivery.length && !assignmentWork.has(work.id)) continue;
      assertScope(room.scope, work.scope);
      let changed = work.origin?.channelId === room.id;
      const checks: Array<(reader: SqlConnection) => Promise<unknown>> = [work.accountableOwner, work.assignee].map(participant => reader => entity(reader, 'work', work.id, participant));
      for (const run of workRuns) {
        assertScope(room.scope, run.scope);
        checks.push(reader => entity(reader, 'run', run.id, run.actor));
        if (run.contextBundleId) checks.push(async reader => {
          const bundle = await recordedContext(reader, run);
          for (const participant of [run.actor, bundle.issuedBy, work.accountableOwner]) await authorizeContextSources(reader, bundle.id, run.scope, participant, new Set(), new Set());
        });
      }
      for (const job of workEngineering) {
        assertScope(room.scope, job.scope);
        for (const participant of [job.requestedBy, work.accountableOwner, work.assignee]) checks.push(async reader => {
          await entity(reader, 'engineering-job', job.id, participant);
          const spec = EngineeringSpecSchema.parse(await getEntity(reader, 'engineering-spec', job.specId));
          assertScope(job.scope, spec.scope);
          if (spec.work.id !== work.id || spec.work.revision !== job.workRevision) throw new HttpError(503, 'CONTEXT_INTEGRITY_FAILURE', 'The retained engineering work identity changed.');
          await authorizeContextSources(reader, spec.contextBundleId, job.scope, participant, new Set(), new Set());
        });
      }
      for (const job of workDelivery) {
        assertScope(room.scope, job.scope);
        for (const participant of [job.requestedBy, work.accountableOwner, work.assignee]) checks.push(reader => entity(reader, 'delivery-job', job.id, participant));
      }
      for (const check of checks) {
        if (changed) break;
        const observed = await traceChannelAuthority(sql, async reader => { await check(reader); });
        changed = !observed.authorized || observed.channels.has(room.id);
      }
      if (changed) affected.push(work);
    }
    // Finish discovery before mutating work. A parent's revocation may fence
    // several descendants, so reread each work after the existing fencers.
    for (const work of affected) {
      await delegation.fenceChannelWork(sql, work, actor, room.scope, reason);
      await participation.fenceWork(sql, work, reason);
      await fenceRuns(sql, work, reason);
      const latest = WorkItemSchema.parse(await getEntity(sql, 'work', work.id));
      if (['proposed', 'ready', 'running', 'rework'].includes(latest.status)) {
        const blocked = WorkItemSchema.parse({ ...latest, status: 'blocked', revision: latest.revision + 1, updatedAt: now() });
        await putEntity(sql, 'work', blocked);
        await appendEvent(sql, { type: 'work.updated', scope: blocked.scope, aggregateId: blocked.id, payload: { workItem: blocked } });
      }
    }
  }
  app.patch('/api/work-items/:id', async (context) => {
    const original = await entity<WorkItem>(database, 'work', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revisionSchema, status: WorkStatusSchema.optional(), assigneeId: idSchema.optional(), reason: z.string().max(2000).optional(), expectedPrerequisiteBindingDigest: DigestSchema.optional() }).refine((value) => Boolean(value.status) !== Boolean(value.assigneeId), 'Provide a status change or an assignee handoff.'));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      let current = await entity<WorkItem>(sql, 'work', original.id, actor, true, true);
      assertRevision(current.revision, input.expectedRevision);
      let workItem: WorkItem;
      await delegation.fenceParent(sql, current, actor, 'The human changed parent ownership or status; descendant execution authority was revoked.');
      if (input.assigneeId) {
        if (current.documentTask?.kind === 'review-deliverable') throw new HttpError(409, 'FRESH_REVIEW_REQUIRED', 'Withdraw this review and assign the new reviewer on the original task.');
        const assignee = await getEntity<Actor>(sql, 'actor', input.assigneeId);
        if (!assignee) throw new HttpError(422, 'INVALID_ASSIGNEE', 'This assignee does not exist.');
        await membership(sql, assignee, current.scope, true);
        if (current.origin) await channel(sql, current.origin.channelId, assignee);
        await authorizedInputs(sql, { ...current, assignee: ref(assignee) });
        const generations = (await listEntities<Run>(sql, 'run', current.scope.engagementId)).filter((entry) => entry.workItemId === current.id).map((entry) => entry.fencingGeneration);
        const fencedRuns = await fenceRuns(sql, current, 'Write authority revoked before ownership handoff.');
        const handoffResult = handoffWorkItem(current, { id: randomUUID(), to: ref(assignee), initiatedBy: ref(actor), reason: input.reason ?? 'Ownership changed in the workspace.', expectedRevision: input.expectedRevision, now: now(), currentFencingGeneration: Math.max(0, ...generations) });
        workItem = handoffResult.workItem;
        if ((current.dependencyPlanBinding || current.dependencyIds.length) && workItem.status === 'ready') workItem = { ...workItem, status: 'blocked' };
        const handoff = { ...handoffResult.handoff, fencedRuns };
        await putEntity(sql, 'handoff', handoff, true);
        await appendEvent(sql, { type: 'work.handed-off', scope: current.scope, aggregateId: current.id, payload: { handoff } });
      } else {
        if (input.status === 'ready' || input.status === 'running') {
          const prerequisiteBinding = await prerequisites.capture(sql, current, actor, input.expectedPrerequisiteBindingDigest);
          current = { ...current, ...(prerequisiteBinding ? { prerequisiteBinding } : {}) };
          await prerequisites.current(sql, current, prerequisiteBinding, actor);
        }
        if (input.status === 'ready') {
          await delegation.current(sql, current, actor);
          await reviews.admission(sql, current);
          if (current.documentTask?.kind === 'suggest-document') throw new HttpError(409, 'FRESH_SUGGESTION_REQUIRED', 'Select saved text and ask the assigned agent to create a fresh suggestion request. The previous selection cannot be restarted.');
          await authorizedInputs(sql, current);
          for (const dependencyId of current.dependencyIds) {
            const dependency = await getEntity<WorkItem>(sql, 'work', dependencyId);
            if (!dependency || dependency.status !== 'completed') throw new HttpError(409, 'DEPENDENCY_NOT_READY', 'Required work must be accepted before this task can start.');
          }
        }
        workItem = transitionWorkItem(current, input.status!, input.expectedRevision, now(), undefined, await listEntities<WorkItem>(sql, 'work', current.scope.engagementId));
        if (current.status === 'running' && input.status !== 'running') await fenceRuns(sql, current, 'Execution stopped by a human status change.');
      }
      await putEntity(sql, 'work', WorkItemSchema.parse(workItem));
      await assertCapturedWork(sql, workItem, actor);
      if (input.assigneeId) await participation.workAssigned(sql, workItem, actor);
      await appendEvent(sql, { type: workItem.status === 'ready' ? 'work.ready' : 'work.updated', scope: workItem.scope, aggregateId: workItem.id, payload: { workItem } });
      return { workItem };
    }));
  });

  app.post('/api/engagements/:id/documents', async (context) => {
    const engagement = await entity<Engagement>(database, 'engagement', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ title: z.string().trim().min(1).max(240), content: z.string().max(2_000_000).default('') }));
    return context.json(await command(context, engagement.scope, input, async (sql, actor) => {
      const document = SharedDocumentSchema.parse({ id: randomUUID(), scope: engagement.scope, title: input.title, revision: 1, durableRevision: 1, content: input.content, updatedAt: now(), updatedBy: ref(actor), contributors: [ref(actor)], attributionComplete: true });
      await putEntity(sql, 'document', document);
      await appendEvent(sql, { type: 'document.created', scope: document.scope, aggregateId: document.id, payload: { document } });
      return { document };
    }), 201);
  });
  app.get('/api/documents/:id', async (context) => {
    const document = await entity<SharedDocument>(database, 'document', context.req.param('id'), context.get('actor'));
    const versions = (await listEntities<ArtifactVersion>(database, 'artifact', document.scope.engagementId)).filter((version) => version.documentId === document.id && version.audience.includes(context.get('actor').id));
    return context.json({ document, versions });
  });
  app.put('/api/documents/:id', async (context) => {
    const original = await entity<SharedDocument>(database, 'document', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revisionSchema, content: z.string().max(2_000_000) }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      const current = await entity<SharedDocument>(sql, 'document', original.id, actor, true, true);
      assertRevision(current.revision, input.expectedRevision);
      const synchronized = await sql.query('SELECT revision FROM document_updates WHERE document_id = $1 LIMIT 1', [current.id]);
      if (synchronized.length) throw new HttpError(409, 'COLLABORATION_ACTIVE', 'This document uses shared editing. Save through the synchronized editor.');
      const document = SharedDocumentSchema.parse({ ...current, revision: current.revision + 1, durableRevision: current.revision + 1, content: input.content, updatedAt: now(), ...draftAttribution(current, ref(actor), input.content) });
      await putEntity(sql, 'document', document);
      await appendEvent(sql, { type: 'document.saved', scope: document.scope, aggregateId: document.id, payload: { document, durableRevision: document.durableRevision } });
      return { document, durable: true };
    }));
  });

  async function artifactAudience(sql: SqlConnection, scope: Scope, work?: WorkItem): Promise<string[]> {
    const members = (await listEntities<Membership>(sql, 'membership', scope.engagementId)).filter((member) => !member.revokedAt && member.role !== 'guest');
    if (!work?.origin) return members.map((member) => member.actorId);
    const room = await getEntity<Channel>(sql, 'channel', work.origin.channelId);
    return members.filter((member) => member.channelIds.includes(work.origin!.channelId) && room?.memberIds.includes(member.actorId)).map((member) => member.actorId);
  }
  async function authorizedInputs(sql: SqlConnection, work: WorkItem): Promise<ArtifactVersion[]> {
    await membership(sql, work.accountableOwner, work.scope);
    await membership(sql, work.assignee, work.scope);
    if (work.origin) {
      await channel(sql, work.origin.channelId, work.accountableOwner);
      await channel(sql, work.origin.channelId, work.assignee);
    }
    const audience = await artifactAudience(sql, work.scope, work);
    const inputs: ArtifactVersion[] = [];
    const reviewCandidate = await reviews.candidateInput(sql, work);
    if (reviewCandidate) { assertPublishAudience(work.scope, audience, [reviewCandidate]); inputs.push(reviewCandidate); }
    if (work.businessBinding) {
      for (const record of await requirements.currentRecords(sql, work)) for (const artifact of [record.artifact, record.sourceArtifact]) {
        assertPublishAudience(work.scope, audience, [artifact]);
        if (!inputs.some((input) => input.id === artifact.id)) inputs.push(artifact);
      }
    }
    for (const id of work.inputArtifactIds ?? []) {
      if (inputs.some((input) => input.id === id)) continue;
      const artifact = await entity<ArtifactVersion>(sql, 'artifact', id, work.accountableOwner);
      await entity(sql, 'artifact', id, work.assignee);
      assertScope(work.scope, artifact.scope);
      assertPublishAudience(work.scope, audience, [artifact]);
      const acceptedDocument = artifact.documentId && (await listEntities<{ artifactVersionId: string }>(sql, 'document-acceptance', work.scope.engagementId)).some((decision) => decision.artifactVersionId === id);
      const acceptedWork = artifact.workItemId && await getEntity<WorkItem>(sql, 'work', artifact.workItemId);
      let acceptedCondition = false;
      if (artifact.mediaType === requirementMediaType) {
        const versions = (await listEntities<RequirementVersion>(sql, 'requirement-version', work.scope.engagementId)).filter((version) => version.artifactVersionId === artifact.id);
        const version = versions.length === 1 ? versions[0] : undefined;
        const acceptance = version && (await listEntities<RequirementAcceptance>(sql, 'requirement-acceptance', work.scope.engagementId)).find((decision) => decision.requirementVersionId === version.id && decision.outcome === 'accepted');
        if (version && acceptance) {
          const selected = { requirementId: version.requirementId, versionId: version.id, artifactVersionId: version.artifactVersionId, digest: version.digest, acceptanceId: acceptance.id };
          await requirements.loadRecord(sql, work.scope, selected, work.accountableOwner); await requirements.loadRecord(sql, work.scope, selected, work.assignee); acceptedCondition = true;
        }
      }
      if (!acceptedDocument && !acceptedCondition && !artifact.sourceImportId && !(acceptedWork && acceptedWork.customerAcceptance === 'accepted' && acceptedWork.artifactVersionId === id)) throw new HttpError(409, 'SOURCE_NOT_ACCEPTED', 'Select an accepted document, condition, work output, or explicitly imported source.');
      inputs.push(await readArtifact(artifact));
    }
    return inputs;
  }
  async function contextForRun(sql: SqlConnection, run: Pick<Run, 'id' | 'actor'>, work: WorkItem, reservedCharacters = 0): Promise<ContextBundle> {
    const required = await requirements.currentRecords(sql, work);
    const artifacts = await authorizedInputs(sql, work);
    const sources: ContextSource[] = [];
    if (work.origin) {
      await channel(sql, work.origin.channelId, work.accountableOwner);
      await channel(sql, work.origin.channelId, run.actor);
      const message = await getEntity<MessageRevision>(sql, 'message-revision', `${work.origin.messageId}:${work.origin.messageRevision}`);
      if (!message || message.channelId !== work.origin.channelId || message.threadId !== work.origin.threadId) throw new HttpError(409, 'SOURCE_MISSING', 'The accepted conversation revision is unavailable.');
      assertScope(work.scope, message.scope);
      sources.push({ kind: 'message', id: work.origin.messageId, revision: message.revision, digest: hash(message.body), mediaType: 'text/plain', body: message.body, channelId: message.channelId, threadId: message.threadId });
    }
    for (const artifact of artifacts) sources.push({ kind: 'artifact', id: artifact.id, revision: artifact.sourceRevision, digest: artifact.digest, mediaType: artifact.mediaType, body: artifact.body });
    if (sources.length > 13) throw new HttpError(409, 'CONTEXT_LIMIT', 'The complete business conditions, their sources, and selected inputs exceed the supported context reference limit.');
    const bundle = materializeContext({ id: randomUUID(), scope: work.scope, runId: run.id, workItemId: work.id, workRevision: work.revision, actor: run.actor, issuedBy: work.accountableOwner, objective: work.objective, agencyContext: await agencyContextForActor(sql, run.actor, work.scope), ...(work.documentProfile ? { documentProfile: work.documentProfile } : {}), sources, ...(work.prerequisiteBinding ? { prerequisiteBinding: work.prerequisiteBinding } : {}), ...(work.delegationBinding ? { delegationBinding: work.delegationBinding } : {}), createdAt: now() }, reservedCharacters);
    assertRequirementContext(work, bundle, required);
    if (work.documentTask?.kind === 'review-deliverable') {
      const candidate = await reviews.candidateInput(sql, work);
      if (!candidate || !bundle.sources.some(source => source.kind === 'artifact' && source.id === candidate.id && source.body === candidate.body && source.digest === candidate.digest)) throw new HttpError(409, 'CONTEXT_LIMIT', 'The full review candidate must fit the captured context allowance.');
    }
    return bundle;
  }
  async function recordedContext(sql: SqlConnection, run: Run, reader: ActorRef = run.actor): Promise<ContextBundle> {
    if (!run.contextBundleId) throw new HttpError(404, 'CONTEXT_UNAVAILABLE', 'This older run has no recorded context bundle.');
    const bundle = ContextBundleSchema.parse(await getEntity(sql, 'context-bundle', run.contextBundleId));
    assertScope(run.scope, bundle.scope);
    if (!contextDigestMatches(bundle) || bundle.digest !== run.contextBundleDigest || bundle.id !== run.contextBundleId || bundle.runId !== run.id || bundle.workItemId !== run.workItemId || bundle.workRevision !== run.workRevision || bundle.actor.id !== run.actor.id || bundle.actor.kind !== run.actor.kind) throw new HttpError(503, 'CONTEXT_INTEGRITY_FAILURE', 'The recorded execution inputs did not pass their integrity check.');
    await assertAgencyContextReadable(sql, bundle.agencyContext, run.actor, run.scope, reader);
    if (!prerequisites.same(run.prerequisiteBinding, bundle.prerequisiteBinding)) throw new HttpError(503, 'DEPENDENCY_INTEGRITY_FAILURE', 'The run and its immutable context have different prerequisite receipts.');
    if (!sameDelegationBinding(run.delegationBinding, bundle.delegationBinding)) throw new HttpError(503, 'DELEGATION_INTEGRITY', 'The run and context have different delegation receipts.');
    if (bundle.delegationBinding) await delegation.authorizeBinding(sql, bundle.scope, bundle.delegationBinding, bundle.workItemId, reader);
    if (run.prerequisiteBinding) await prerequisites.retained(sql, run.scope, run.prerequisiteBinding, reader);
    if (run.businessBinding) {
      const records = await requirements.recordsFor(sql, run.scope, run.businessBinding, reader);
      assertRequirementContext({ id: run.workItemId, revision: run.workRevision, scope: run.scope, businessBinding: run.businessBinding, acceptanceRequirementVersions: run.businessBinding.requirements.map((entry) => entry.versionId), planRevision: run.businessBinding.planRevision, policyVersion: run.businessBinding.policyVersion }, bundle, records);
    }
    return bundle;
  }
  async function assertRunBusiness(sql: SqlConnection, run: Run, work: WorkItem) {
    await prerequisites.current(sql, work, run.prerequisiteBinding, run.actor);
    const current = await requirements.currentBusinessBinding(sql, work);
    if (!run.businessBinding || businessBindingPayload(run.businessBinding) !== businessBindingPayload(current)) throw new HttpError(409, 'BUSINESS_BINDING_REQUIRED', 'This execution does not bind the current accepted business conditions. Start a new explicitly selected execution.');
  }
  async function persistArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion> {
    if (!options.artifactStore) return artifact;
    const blob = await options.artifactStore.put(artifact.scope, artifact.body, artifact.mediaType);
    if (blob.digest !== artifact.digest) throw new Error('Artifact storage digest mismatch');
    return ArtifactVersionSchema.parse({ ...artifact, bodyRef: blob.bodyRef });
  }
  async function readArtifact(artifact: ArtifactVersion): Promise<ArtifactVersion> {
    const body = artifact.bodyRef && options.artifactStore ? await options.artifactStore.get(artifact.scope, artifact.bodyRef) : artifact.body;
    if (hash(body) !== artifact.digest.replace(/^sha256:/, '')) throw new HttpError(503, 'ARTIFACT_INTEGRITY_FAILURE', 'The immutable artifact body did not pass its digest check.');
    return { ...artifact, body };
  }
  app.get('/api/artifacts/:id', async (context) => {
    const metadata = await entity<ArtifactVersion>(database, 'artifact', context.req.param('id'), context.get('actor'));
    const body = metadata.bodyRef && options.artifactStore ? await options.artifactStore.get(metadata.scope, metadata.bodyRef) : metadata.body;
    if (hash(body) !== metadata.digest) throw new HttpError(503, 'ARTIFACT_INTEGRITY_FAILURE', 'The stored artifact did not pass its content integrity check.');
    return context.json({ artifact: { ...metadata, body } });
  });
  app.post('/api/documents/:id/accept', async (context) => {
    const original = await entity<SharedDocument>(database, 'document', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revisionSchema }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') throw new HttpError(403, 'HUMAN_DECISION_REQUIRED', 'A human must accept a document version.');
      const current = await entity<SharedDocument>(sql, 'document', original.id, actor, true, true);
      assertRevision(current.revision, input.expectedRevision);
      if (current.durableRevision !== current.revision) throw new HttpError(409, 'NOT_DURABLE', 'Wait for a durable document save before accepting.');
      const linkedWork = current.workItemId ? current.prerequisiteBinding ? await workContainer(sql, current.workItemId, current.scope, actor) : await entity<WorkItem>(sql, 'work', current.workItemId, actor) : undefined;
      const candidates = (await artifactAudience(sql, current.scope, linkedWork)).filter((id) => !current.audience || current.audience.includes(id));
      const audience = current.appliedProposalIds?.length ? await proposals.authorizedDocumentAudience(sql, current, candidates) : candidates;
      const artifact = await persistArtifact(ArtifactVersionSchema.parse({ id: randomUUID(), scope: current.scope, documentId: current.id, revision: current.revision, digest: hash(current.content), mediaType: 'text/html', body: current.content, createdBy: current.updatedBy, contributors: authors([...(current.contributors ?? []), current.updatedBy]), attributionComplete: current.attributionComplete === true, createdAt: now(), audience, sourceRevision: current.revision, durable: true, ...(current.contextBundleId ? { contextBundleId: current.contextBundleId } : {}), ...(current.appliedProposalIds ? { appliedProposalIds: [...current.appliedProposalIds] } : {}), ...(current.prerequisiteBinding ? { prerequisiteBinding: current.prerequisiteBinding } : {}) }));
      await putEntity(sql, 'artifact', artifact, true);
      const document = { ...current, acceptedArtifactId: artifact.id };
      await putEntity(sql, 'document', document);
      await putEntity(sql, 'document-acceptance', { id: randomUUID(), scope: current.scope, documentId: current.id, artifactVersionId: artifact.id, artifactDigest: artifact.digest, documentRevision: current.revision, actor: ref(actor), createdAt: now() }, true);
      await appendEvent(sql, { type: 'document.accepted', scope: current.scope, aggregateId: current.id, payload: { document, artifact } });
      return { document, artifact };
    }));
  });

  app.post('/api/engagements/:id/artifacts', async (context) => {
    const engagement = await entity<Engagement>(database, 'engagement', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ workItemId: idSchema, expectedRevision: revisionSchema, title: z.string().max(240).optional(), body: z.string().min(1).max(2_000_000), mediaType: z.string().min(1).max(120).default('text/plain'), expectedPrerequisiteBindingDigest: DigestSchema.optional() }));
    return context.json(await command(context, engagement.scope, input, async (sql, actor) => {
      let work = await entity<WorkItem>(sql, 'work', input.workItemId, actor, true, true);
      assertRevision(work.revision, input.expectedRevision);
      if (work.documentTask?.kind === 'review-deliverable') throw new HttpError(409, 'REVIEW_OPERATION_REQUIRED', 'An assigned review records observations through its authorized execution, not another deliverable.');
      if (['completed', 'cancelled'].includes(work.status)) throw new HttpError(409, 'INVALID_TRANSITION', 'Closed work cannot receive a replacement candidate.');
      if (work.scope.engagementId !== engagement.id) throw new HttpError(403, 'SCOPE_MISMATCH', 'This work belongs to another engagement.');
      const prerequisiteBinding = await prerequisites.capture(sql, work, actor, input.expectedPrerequisiteBindingDigest);
      work = { ...work, ...(prerequisiteBinding ? { prerequisiteBinding } : {}) };
      await prerequisites.current(sql, work, prerequisiteBinding, actor);
      const publicationInputs = await authorizedInputs(sql, work);
      assertDisciplinePublication(work, input, publicationInputs.map(artifact => ({ kind: 'artifact', id: artifact.id, revision: artifact.sourceRevision, digest: artifact.digest })));
      try { validateDesignArtifact(input.body, input.mediaType); }
      catch { throw new HttpError(400, 'INVALID_DESIGN_PROTOTYPE', 'The design prototype must match supported schema version 1 and its bounded local actions.'); }
      const artifact = await persistArtifact(ArtifactVersionSchema.parse({ id: randomUUID(), scope: work.scope, workItemId: work.id, revision: work.revision, digest: hash(input.body), body: input.body, mediaType: input.mediaType, publicationSources: publicationInputs.map(source => ({ artifactVersionId: source.id, revision: source.sourceRevision, digest: source.digest })), ...(work.delegationBinding ? { delegationBinding: work.delegationBinding } : {}), createdBy: ref(actor), contributors: [ref(actor)], attributionComplete: true, createdAt: now(), audience: await artifactAudience(sql, work.scope, work), sourceRevision: work.revision, durable: true, ...(work.prerequisiteBinding ? { prerequisiteBinding: work.prerequisiteBinding } : {}) }));
      await putEntity(sql, 'artifact', artifact, true);
      const workItem: WorkItem = { ...work, revision: work.revision + 1, artifactVersionId: artifact.id, customerAcceptance: 'pending', status: 'verifying', updatedAt: now() };
      await fenceRuns(sql, work, 'Candidate replaced by a human artifact.');
      await putEntity(sql, 'work', workItem);
      await assertCapturedWork(sql, workItem, actor);
      await appendEvent(sql, { type: 'artifact.created', scope: work.scope, aggregateId: artifact.id, payload: { artifact, workItem } });
      return { artifact, workItem };
    }), 201);
  });
  app.post('/api/work-items/:id/candidate', async (context) => {
    const original = await entity<WorkItem>(database, 'work', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revisionSchema, artifactVersionId: idSchema, expectedArtifactDigest: DigestSchema, reason: z.string().trim().min(1).max(20_000) }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') throw new HttpError(403, 'HUMAN_DECISION_REQUIRED', 'A human must choose the exact deliverable version for review.');
      const work = await entity<WorkItem>(sql, 'work', original.id, actor, true, true);
      assertRevision(work.revision, input.expectedRevision);
      if (['completed', 'cancelled'].includes(work.status)) throw new HttpError(409, 'INVALID_TRANSITION', 'Closed work cannot select another candidate.');
      const artifact = await readArtifact(await entity<ArtifactVersion>(sql, 'artifact', input.artifactVersionId, actor));
      assertScope(work.scope, artifact.scope);
      if (artifact.workItemId !== work.id) throw new HttpError(403, 'SCOPE_MISMATCH', 'Choose an immutable deliverable published for this task.');
      if (artifact.digest !== input.expectedArtifactDigest) throw new HttpError(409, 'STALE_ACCEPTANCE', 'The selected version differs from the one you reviewed.');
      if (artifact.id === work.artifactVersionId) throw new HttpError(409, 'CANDIDATE_ALREADY_SELECTED', 'This version is already selected for review.');
      await prerequisites.candidate(sql, work, artifact, actor);
      assertDisciplinePublication(work, artifact);
      const workItem = WorkItemSchema.parse({ ...work, revision: work.revision + 1, artifactVersionId: artifact.id, customerAcceptance: 'pending', status: 'verifying', updatedAt: now() });
      await fenceRuns(sql, work, 'A human selected a different immutable deliverable for review.');
      await putEntity(sql, 'work', workItem);
      await assertCapturedWork(sql, workItem, actor);
      // Preserve the original bytes, authorship, evidence, and decisions. This
      // choice begins a new review; it does not accept, integrate, or release.
      await appendEvent(sql, { type: 'work.candidate-selected', scope: work.scope, aggregateId: work.id, payload: { workItem, artifact: { id: artifact.id, digest: artifact.digest }, actor: ref(actor), reason: input.reason, previousArtifactVersionId: work.artifactVersionId ?? null } });
      return { workItem };
    }, async (sql) => {
      if (context.get('actor').kind !== 'human') throw new HttpError(403, 'HUMAN_DECISION_REQUIRED', 'A human must choose a deliverable version.');
      await entity(sql, 'work', original.id, context.get('actor'), true);
      await entity(sql, 'artifact', input.artifactVersionId, context.get('actor'));
    }));
  });
  app.post('/api/work-items/:id/evidence', async (context) => {
    const original = await entity<WorkItem>(database, 'work', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ artifactVersionId: idSchema, requirementVersion: z.string().min(1).max(200), environment: z.string().min(1).max(500), evaluatorVersion: z.string().min(1).max(200), result: z.enum(['passed', 'failed', 'inconclusive']), disciplineReview: EvidenceSchema.shape.disciplineReview, reviewAssignmentId: idSchema.optional(), summary: z.string().min(1).max(20_000) }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') throw new HttpError(403, 'REVIEW_EXECUTION_REQUIRED', 'Agents record review evidence only through their authorized review execution.');
      const work = await entity<WorkItem>(sql, 'work', original.id, actor, true, true);
      const artifact = await entity<ArtifactVersion>(sql, 'artifact', input.artifactVersionId, actor);
      await prerequisites.candidate(sql, work, artifact, actor);
      if (artifact.scope.engagementId !== work.scope.engagementId || !artifact.audience.includes(actor.id)) throw new HttpError(403, 'SCOPE_MISMATCH', 'This artifact is not available in the engagement.');
      const reviewAssignment = await reviews.humanEvidence(sql, work, artifact, actor, input.reviewAssignmentId);
      if (work.artifactVersionId && work.artifactVersionId !== artifact.id) throw new HttpError(409, 'STALE_ACCEPTANCE', 'Verification must target the current candidate.');
      if (!work.acceptanceRequirementVersions.includes(input.requirementVersion)) throw new HttpError(422, 'UNKNOWN_REQUIREMENT', 'Evidence must verify a required acceptance version.');
      const records = await requirements.currentRecords(sql, work);
      const record = records.find((entry) => entry.version.id === input.requirementVersion);
      if (!record) throw new HttpError(409, 'BUSINESS_BINDING_REQUIRED', 'Select this exact accepted business condition before reviewing the deliverable.');
      await requirements.loadRecord(sql, work.scope, work.businessBinding!.requirements.find((entry) => entry.versionId === input.requirementVersion)!, actor);
      const { reviewAssignmentId: _assignmentId, ...observations } = input;
      const evidence = EvidenceSchema.parse({ id: randomUUID(), scope: work.scope, workItemId: work.id, ...observations, purpose: 'business-acceptance', evaluatorVersion: 'human-review@1', requirementDigest: record.version.digest, acceptanceId: record.acceptance.id, artifactDigest: artifact.digest, createdBy: ref(actor), createdAt: now(), ...(work.reviewPolicy ? { reviewPolicy: work.reviewPolicy } : {}), ...(reviewAssignment ? { reviewAssignment } : {}) });
      assertBusinessEvidence(work, artifact, record, evidence);
      await putEntity(sql, 'evidence', evidence, true);
      await appendEvent(sql, { type: 'evidence.recorded', scope: work.scope, aggregateId: evidence.id, payload: { evidence } });
      return { evidence };
    }, async (sql) => {
      await entity(sql, 'artifact', input.artifactVersionId, context.get('actor'));
      await entity(sql, 'requirement-version', input.requirementVersion, context.get('actor'));
      const work = await entity<WorkItem>(sql, 'work', original.id, context.get('actor'));
      await requirements.currentRecords(sql, work);
      const artifact = await entity<ArtifactVersion>(sql, 'artifact', input.artifactVersionId, context.get('actor'));
      await reviews.humanEvidence(sql, work, artifact, context.get('actor'), input.reviewAssignmentId);
    }), 201);
  });
  app.post('/api/work-items/:id/decisions', async (context) => {
    const original = await entity<WorkItem>(database, 'work', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revisionSchema, artifactVersionId: idSchema, evidenceIds: z.array(idSchema).max(100), outcome: z.enum(['accepted', 'rejected']), reason: z.string().min(1).max(20_000) }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') throw new HttpError(403, 'HUMAN_DECISION_REQUIRED', 'This route records a person’s decision. Agents decide only through an explicitly authorized review execution.');
      const work = await entity<WorkItem>(sql, 'work', original.id, actor, true, true);
      assertRevision(work.revision, input.expectedRevision);
      const acceptedRequirements = await requirements.currentRecords(sql, work);
      const artifact = await entity<ArtifactVersion>(sql, 'artifact', input.artifactVersionId, actor);
      await prerequisites.candidate(sql, work, artifact, actor);
      if (artifact.scope.engagementId !== work.scope.engagementId || !artifact.audience.includes(actor.id)) throw new HttpError(403, 'SCOPE_MISMATCH', 'This artifact is unavailable.');
      if (work.artifactVersionId && work.artifactVersionId !== artifact.id) throw new HttpError(409, 'STALE_ACCEPTANCE', 'The decision refers to an obsolete candidate.');
      const evidence: Evidence[] = [];
      for (const id of input.evidenceIds) {
        const item = await entity<Evidence>(sql, 'evidence', id, actor);
        await reviews.evidenceCurrent(sql, item);
        if (item.workItemId !== work.id || item.artifactVersionId !== artifact.id || item.artifactDigest !== artifact.digest) throw new HttpError(409, 'STALE_ACCEPTANCE', 'Evidence must match this exact candidate and work item.');
        evidence.push(item);
      }
      if (work.reviewPolicy) await reviews.policyRecord(sql, work.reviewPolicy);
      const decision = DecisionSchema.parse({ id: randomUUID(), scope: work.scope, workItemId: work.id, workRevision: work.revision, artifactVersionId: artifact.id, artifactDigest: artifact.digest, requirementVersions: work.acceptanceRequirementVersions, planRevision: work.planRevision, policyVersion: work.policyVersion, evidenceIds: input.evidenceIds, actor: ref(actor), outcome: input.outcome, reason: input.reason, createdAt: now(), ...(work.reviewPolicy ? { reviewPolicy: work.reviewPolicy } : {}) });
      const workItem = input.outcome === 'accepted'
        ? transitionWorkItem(work, 'completed', work.revision, now(), { artifact, evidence, decision, requirements: acceptedRequirements })
        : { ...transitionWorkItem(work, 'rework', work.revision, now()), customerAcceptance: 'rejected' as const };
      await putEntity(sql, 'decision', decision, true);
      await putEntity(sql, 'work', WorkItemSchema.parse(workItem));
      await appendEvent(sql, { type: 'work.decision', scope: work.scope, aggregateId: work.id, payload: { workItem, decision } });
      return { workItem, decision };
    }, async (sql) => {
      await entity(sql, 'artifact', input.artifactVersionId, context.get('actor'));
      for (const id of input.evidenceIds) await entity(sql, 'evidence', id, context.get('actor'));
    }), 201);
  });

  app.delete('/api/memberships/:id', async (context) => {
    const original = await entity<Membership>(database, 'membership', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revisionSchema }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      const admin = await membership(sql, actor, original.scope, true);
      if (admin.role !== 'admin') throw new HttpError(403, 'ADMIN_REQUIRED', 'Only an administrator can revoke membership.');
      const current = await entity<Membership>(sql, 'membership', original.id, actor, true, true);
      assertRevision(current.revision, input.expectedRevision);
      if (options.oidc && current.role === 'admin' && !current.revokedAt && !(await listEntities<Membership>(sql, 'membership', current.scope.engagementId)).some(member => member.id !== current.id && member.role === 'admin' && !member.revokedAt)) throw new HttpError(409, 'LAST_ADMINISTRATOR', 'Invite another administrator before removing the last administrator.');
      const revoked = { ...current, revision: current.revision + 1, revokedAt: now() };
      await putEntity(sql, 'membership', revoked);
      const works = (await listEntities<WorkItem>(sql, 'work', current.scope.engagementId)).filter((work) => work.assignee.id === current.actorId);
      for (const work of works) await fenceRuns(sql, work, 'The assignee’s membership was revoked.');
      await appendEvent(sql, { type: 'membership.revoked', scope: current.scope, aggregateId: current.id, payload: { actorId: current.actorId } });
      return { membership: revoked };
    }));
  });

  app.get('/api/events', async (context) => {
    const engagementId = idSchema.parse(context.req.query('engagementId'));
    const engagement = await entity<Engagement>(database, 'engagement', engagementId, context.get('actor'));
    let cursor = context.req.header('Last-Event-ID') ?? context.req.query('cursor') ?? '0';
    if (!/^\d+$/.test(cursor)) throw new HttpError(400, 'INVALID_CURSOR', 'Invalid event cursor.');
    const sessionToken = getCookie(context, 'coform_session');
    async function authorizePublication(actor: ActorRef): Promise<void> {
      await membership(database, actor, engagement.scope);
      // A source walk can span many awaited reads. Do not reuse the session
      // check from the start of the batch after logout or elapsed expiry.
      const current = await actorForSession(sessionToken);
      if (current.id !== actor.id || current.kind !== actor.kind) throw new HttpError(403, 'SESSION_ACTOR_CHANGED', 'The authenticated stream actor changed.');
      await options.installation?.assertActive();
    }
    return streamSSE(context, async (stream) => {
      while (!stream.aborted) {
        try {
          const actor = await actorForSession(sessionToken);
          await membership(database, actor, engagement.scope);
          const pending = await events(database, engagementId, cursor);
          let filtered = false;
          for (const event of pending) {
            cursor = event['id'] as string;
            if (!await eventVisible(database, actor, event)) { filtered = true; continue; }
            await authorizePublication(actor);
            await stream.writeSSE({ id: cursor, data: JSON.stringify(event) });
          }
          if (filtered) {
            await authorizePublication(actor);
            // Source revocation can hide its own event. Signal a fresh
            // authorized snapshot without exposing any filtered payload.
            await stream.writeSSE({ event: 'change', id: cursor, data: '{}' });
          } else if (pending.length === 0) {
            await authorizePublication(actor);
            await stream.write(': keepalive\n\n');
          }
        } catch (error) {
          if (error instanceof InstallationFencedError || (error instanceof HttpError && [401, 403].includes(error.status)) || (error instanceof DomainError && error.code === 'ACCESS_DENIED')) break;
          throw error;
        }
        await stream.sleep(750);
      }
    });
  });

  async function authorizeDocumentRuntime(sql: SqlConnection, run: Run) {
    const reviewAssignment = await reviews.forRun(sql, run, run.status === 'running');
    if (reviewAssignment) {
      await reviews.assignmentSources(sql, reviewAssignment, run.actor);
      await reviews.assignmentSources(sql, reviewAssignment, reviewAssignment.requestedBy);
    }
    if (!run.subscription) return documentProvider.authorize(sql, run, run.actor, 'document');
    const owner = { kind: 'human', id: run.subscription.connection.ownerId } as const;
    await entity(sql, 'work', run.workItemId, owner);
    if (run.contextBundleId) { const bundle = await recordedContext(sql, run); for (const source of [...bundle.sources, ...bundle.omissions]) await entity(sql, source.kind, source.id, owner); }
    if (run.documentTask?.kind === 'suggest-document') { const target = await suggestions.targetForRun(sql, run, true); await entity(sql, 'document', target.documentId, owner); }
    await subscription.authorize(sql, run, run.actor, run.documentTask?.kind === 'suggest-document' ? 'suggestion' : 'document');
  }

  // Internal services call the same transaction boundary and retain human/agent attribution.
  app.get('/api/internal/events', async (context) => context.json({ events: await events(database, undefined, context.req.query('after') ?? '0') }));
  app.get('/api/internal/work-items/:id', async (context) => {
    const work = await getEntity<WorkItem>(database, 'work', context.req.param('id'));
    if (!work) throw new HttpError(404, 'NOT_FOUND', 'Work item not found.');
    return context.json({ work });
  });
  app.post('/api/internal/runs', async (context) => {
    const input = await parse(context, z.strictObject({ workItemId: idSchema, expectedRevision: revisionSchema }));
    const original = await getEntity<WorkItem>(database, 'work', input.workItemId);
    if (!original) throw new HttpError(404, 'NOT_FOUND', 'Work item not found.');
    return context.json(await command(context, original.scope, input, async (sql) => {
      const current = (await getEntity<WorkItem>(sql, 'work', original.id, true))!;
      assertRevision(current.revision, input.expectedRevision);
      if (current.executionKind === 'engineering' || current.assignee.kind !== 'agent' || current.status !== 'ready') throw new HttpError(409, 'NOT_EXECUTABLE', 'Only ready work assigned to an agent can start.');
      await delegation.current(sql, current, current.assignee);
      await reviews.admission(sql, current);
      await prerequisites.current(sql, current, current.prerequisiteBinding, current.assignee);
      const suggestionTarget = await suggestions.admission(sql, current);
      await membership(sql, current.assignee, current.scope, true);
      if (current.origin) await channel(sql, current.origin.channelId, current.assignee);
      const prior = (await listEntities<Run>(sql, 'run', current.scope.engagementId)).filter((run) => run.workItemId === current.id);
      if (prior.some((run) => run.status === 'running' && new Date(run.leaseExpiresAt).getTime() > Date.now())) throw new HttpError(409, 'RUN_ACTIVE', 'This work already has an active execution.');
      const generation = Math.max(0, ...prior.map((run) => run.fencingGeneration)) + 1;
      let grant: Grant = { id: randomUUID(), scope: current.scope, actor: current.assignee, operations: [suggestionTarget ? 'document.propose' : current.documentTask?.kind === 'review-deliverable' ? 'review-deliverable' : 'prepare-document'], targetIds: suggestionTarget ? [current.id, suggestionTarget.documentId, suggestionTarget.id] : [current.id], generation, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
      const run: Run = { id: randomUUID(), scope: current.scope, workItemId: current.id, workRevision: current.revision, actor: current.assignee, ...(current.documentTask ? { documentTask: current.documentTask } : {}), businessBinding: await requirements.currentBusinessBinding(sql, current), ...(current.prerequisiteBinding ? { prerequisiteBinding: current.prerequisiteBinding } : {}), fencingGeneration: generation, grantId: grant.id, status: 'running', summary: suggestionTarget ? 'Preparing a suggestion for the captured document selection.' : 'Preparing an attributed draft within the assigned work scope.', createdAt: now(), updatedAt: now(), leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() };
      const subscriptionBinding = await subscription.binding(sql, current.scope, current.assignee, suggestionTarget ? 'suggestion' : 'document');
      if (subscriptionBinding) { run.subscription = subscriptionBinding; await entity(sql, 'work', current.id, { kind: 'human', id: subscriptionBinding.connection.ownerId }); await subscription.admit(sql, run, current.assignee, subscriptionBinding.purpose); }
      else { const providerBinding = await documentProvider.binding(current.scope, current.assignee); if (providerBinding) run.documentProvider = providerBinding; await documentProvider.admit(sql, run, current.assignee, 'document'); }
      if (current.delegationBinding) run.delegationBinding = current.delegationBinding;
      const reservation = await budgets.admit(sql, { scope: current.scope, workItemId: current.id, executionId: run.id, executionKind: 'document', fencingGeneration: generation, ...(run.documentProvider ? { documentProvider: run.documentProvider } : {}), ...(run.subscription ? { subscription: run.subscription } : {}), ...(current.delegationBinding ? { parentAllocationId: current.delegationBinding.allocationId } : {}) });
      run.budgetReservationId = reservation.id; run.attemptId = reservation.attemptId;
      grant = await delegation.admit(sql, current, run, reservation, grant);
      const bundle = await contextForRun(sql, run, current, suggestionTarget ? suggestions.reservedCharacters(suggestionTarget) : 0);
      if (run.subscription) for (const source of [...bundle.sources, ...bundle.omissions]) await entity(sql, source.kind, source.id, { kind: 'human', id: run.subscription.connection.ownerId });
      run.contextBundleId = bundle.id;
      run.contextBundleDigest = bundle.digest;
      if (current.documentTask?.kind === 'review-deliverable') await reviews.runtimeInput(sql, run, bundle);
      const work = transitionWorkItem(current, 'running', current.revision, now(), undefined, await listEntities<WorkItem>(sql, 'work', current.scope.engagementId));
      await putEntity(sql, 'grant', grant);
      await putEntity(sql, 'context-bundle', bundle, true);
      if (suggestionTarget) await suggestions.persistExecution(sql, run, suggestionTarget, bundle);
      await putEntity(sql, 'run', run);
      await putEntity(sql, 'work', work);
      await appendEvent(sql, { type: 'run.started', scope: current.scope, aggregateId: run.id, payload: { run, workItem: work } });
      return { run, work, reservation };
    }, async sql => {
      const work = await getEntity<WorkItem>(sql, 'work', original.id);
      if (work?.delegationBinding) await delegation.current(sql, work, work.assignee);
    }), 201);
  });
  app.post('/api/internal/runs/:id/dispatch', async (context) => {
    const input = await parse(context, z.strictObject({ fencingGeneration: z.number().int().positive(), workerId: idSchema }));
    const original = await getEntity<Run>(database, 'run', context.req.param('id'));
    if (!original) throw new HttpError(404, 'NOT_FOUND', 'Execution not found.');
    const authorizeDispatch = async (sql: SqlConnection) => {
      const current = (await getEntity<Run>(sql, 'run', original.id, true))!;
      await authorizeDocumentRuntime(sql, current);
      const grant = await getEntity<Grant>(sql, 'grant', current.grantId);
      suggestions.assertGrant(current, grant);
      if (current.status !== 'running' || current.fencingGeneration !== input.fencingGeneration || !grant || grant.revokedAt || grant.generation !== input.fencingGeneration || Date.parse(grant.expiresAt) <= Date.now() || Date.parse(current.leaseExpiresAt) <= Date.now()) throw new HttpError(409, 'STALE_FENCE', 'This execution no longer has dispatch authority.');
      const work = await entity<WorkItem>(sql, 'work', current.workItemId, current.actor, true, true);
      if (work.assignee.id !== current.actor.id || work.status !== 'running') throw new HttpError(409, 'STALE_FENCE', 'This work no longer authorizes this execution.');
      await delegation.execution(sql, current, work, grant);
      await assertRunBusiness(sql, current, work);
      await authorizedInputs(sql, work);
      const bundle = await recordedContext(sql, current);
      await assertAgencyContextCurrent(sql, bundle.agencyContext, current.actor, current.scope);
      if (current.documentTask?.kind === 'suggest-document') await suggestions.live(sql, current, work, grant, bundle, true, input.workerId);
      await budgets.authorize(sql, current, input.workerId, true);
    };
    return context.json(await command(context, original.scope, input, async (sql) => {
      const current = (await getEntity<Run>(sql, 'run', original.id, true))!;
      const reservation = await budgets.dispatch(sql, current, input.workerId);
      const run: Run = { ...current, workerId: input.workerId, executionDeadlineAt: reservation.deadlineAt!, updatedAt: now() };
      await putEntity(sql, 'run', run);
      await appendEvent(sql, { type: 'run.dispatched', scope: run.scope, aggregateId: run.id, payload: { run } });
      return { run, reservation };
    }, authorizeDispatch));
  });

  app.post('/api/internal/runs/:id/checkpoint', async (context) => {
    const input = await parse(context, z.strictObject({ fencingGeneration: z.number().int().positive(), workerId: idSchema.optional(), status: z.enum(['running', 'verifying', 'blocked']), summary: z.string().min(1).max(20_000), artifact: z.strictObject({ title: z.string().max(240).optional(), body: z.string().min(1).max(2_000_000), mediaType: z.enum(['text/markdown', 'application/vnd.coform.discipline-deliverable+json']).optional() }).optional(), suggestion: DocumentSuggestionCheckpointSchema.optional(), review: DeliverableReviewCheckpointSchema.optional(), executionStopped: z.literal(true).optional(), usage: z.strictObject({ inputTokens: z.number().int().nonnegative().optional(), outputTokens: z.number().int().nonnegative().optional(), costMinor: z.number().int().nonnegative().nullable().optional() }).optional(), runtime: z.string().max(200).optional() }));
    if (input.executionStopped && input.status !== 'blocked') throw new HttpError(422, 'INVALID_STOP_REPORT', 'A stopped-local-execution report is only valid with a blocked checkpoint.');
    const original = await getEntity<Run>(database, 'run', context.req.param('id'));
    if (!original) throw new HttpError(404, 'NOT_FOUND', 'Execution not found.');
    const assertCurrentFence = async (sql: SqlConnection) => {
      const current = (await getEntity<Run>(sql, 'run', original.id, true))!;
      await authorizeDocumentRuntime(sql, current);
      if (current.subscription && ((input.status === 'verifying' || input.runtime) && input.runtime !== subscriptionRuntimeName(current.subscription.model) || input.usage?.costMinor != null)) throw new HttpError(409, 'STALE_PROVIDER', 'Subscription results require the admitted runtime and unmeasured monetary usage.');
      if (current.documentProvider && (input.status === 'verifying' || input.runtime) && input.runtime !== `${current.documentProvider.provider}:${current.documentProvider.model}`) throw new HttpError(409, 'STALE_PROVIDER', 'The result runtime differs from its admitted provider.');
      const grant = await getEntity<Grant>(sql, 'grant', current.grantId);
      const work = (await getEntity<WorkItem>(sql, 'work', current.workItemId, true))!;
      const suggestionMode = current.documentTask?.kind === 'suggest-document';
      const reviewMode = current.documentTask?.kind === 'review-deliverable';
      if (reviewMode && (input.artifact || input.suggestion) || !reviewMode && input.review || input.review && input.status !== 'verifying') throw new HttpError(422, 'INVALID_OUTPUT_OPERATION', 'This execution cannot publish that review output operation.');
      if (reviewMode && current.status !== 'running' && input.review) {
        if (current.fencingGeneration !== input.fencingGeneration || !input.workerId) throw new HttpError(409, 'STALE_FENCE', 'The retained review receipt belongs to another execution generation.');
        const receipt = await reviews.rawExecution(sql, current.id);
        if (receipt.execution.workerId !== input.workerId || receipt.execution.assignment.digest !== input.review.assignmentDigest || receipt.execution.contextBundleDigest !== input.review.contextBundleDigest || canonicalReviewPayload(receipt.result) !== canonicalReviewPayload(input.review.result)) throw new HttpError(409, 'STALE_REVIEW', 'The retained review result differs from this checkpoint.');
        await budgets.receipt(sql, current, input.workerId); return;
      }
      if (suggestionMode && input.artifact || !suggestionMode && input.suggestion || input.suggestion && input.status !== 'verifying') throw new HttpError(422, 'INVALID_OUTPUT_OPERATION', 'This execution cannot publish that output operation.');
      if (suggestionMode && current.status !== 'running') {
        if (current.fencingGeneration !== input.fencingGeneration || !input.workerId) throw new HttpError(409, 'STALE_FENCE', 'The retained suggestion receipt belongs to another execution generation.');
        await suggestions.targetForRun(sql, current, true);
        if (current.outputProposalId) await entity(sql, 'document-proposal', current.outputProposalId, current.actor);
        await budgets.receipt(sql, current, input.workerId);
        return;
      }
      suggestions.assertGrant(current, grant);
      if (current.fencingGeneration !== input.fencingGeneration || !grant || grant.revokedAt || grant.generation !== input.fencingGeneration || new Date(grant.expiresAt).getTime() <= Date.now() || work.assignee.id !== current.actor.id || current.status === 'cancelled') throw new HttpError(409, 'STALE_FENCE', 'This execution no longer has write authority.');
      await delegation.execution(sql, current, work, grant);
      if (input.status === 'running' && (current.status !== 'running' || new Date(current.leaseExpiresAt).getTime() <= Date.now())) throw new HttpError(409, 'STALE_FENCE', 'The execution lease has expired or stopped.');
      if (input.status !== 'blocked') await assertRunBusiness(sql, current, work);
      await membership(sql, current.actor, work.scope, true);
      if (work.origin) await channel(sql, work.origin.channelId, current.actor);
      await authorizedInputs(sql, work);
      if (input.status !== 'blocked' && current.contextBundleId) {
        const bundle = await recordedContext(sql, current);
        await assertAgencyContextCurrent(sql, bundle.agencyContext, current.actor, current.scope);
        if (suggestionMode) await suggestions.live(sql, current, work, grant, bundle, false, input.workerId);
      } else if (suggestionMode) await suggestions.targetForRun(sql, current, true);
      if (current.status !== 'running') await budgets.receipt(sql, current, input.workerId);
      else await budgets.authorize(sql, current, input.workerId, input.status === 'blocked');
    };
    return context.json(await command(context, original.scope, input, async (sql) => {
      const current = (await getEntity<Run>(sql, 'run', original.id, true))!;
      const grant = await getEntity<Grant>(sql, 'grant', current.grantId);
      const work = (await getEntity<WorkItem>(sql, 'work', current.workItemId, true))!;
      suggestions.assertGrant(current, grant);
      if (current.status !== 'running' || current.fencingGeneration !== input.fencingGeneration || !grant || grant.revokedAt || grant.generation !== input.fencingGeneration || new Date(grant.expiresAt).getTime() <= Date.now() || new Date(current.leaseExpiresAt).getTime() <= Date.now() || work.assignee.id !== current.actor.id) throw new HttpError(409, 'STALE_FENCE', 'This execution no longer has write authority.');
      await membership(sql, current.actor, work.scope, true);
      if (input.artifact && input.status !== 'verifying') throw new HttpError(422, 'INVALID_ARTIFACT_STATE', 'An execution artifact must be submitted for verification.');
      const suggestionMode = current.documentTask?.kind === 'suggest-document';
      const reviewMode = current.documentTask?.kind === 'review-deliverable';
      if (input.status === 'verifying' && !(reviewMode ? input.review : suggestionMode ? input.suggestion : input.artifact)) throw new HttpError(422, reviewMode ? 'REVIEW_REQUIRED' : suggestionMode ? 'SUGGESTION_REQUIRED' : 'ARTIFACT_REQUIRED', reviewMode ? 'Review completion requires exact per-condition observations.' : suggestionMode ? 'Suggestion completion requires the exact replacement and reason.' : 'Verification requires an actual produced artifact.');
      if (input.review) await reviews.publish(sql, current, await recordedContext(sql, current), input.review);
      let artifact: ArtifactVersion | undefined;
      let document: SharedDocument | undefined;
      let proposal: LiveDocumentProposal | undefined;
      if (input.suggestion) {
        const bundle = await recordedContext(sql, current);
        const target = await suggestions.live(sql, current, work, grant, bundle, false, input.workerId);
        proposal = await suggestions.publish(sql, current, target, bundle, input.suggestion);
      }
      if (input.artifact) {
        const bundle = work.documentProfile ? await recordedContext(sql, current) : undefined;
        if (bundle?.documentProfile !== work.documentProfile) throw new HttpError(409, 'STALE_DISCIPLINE', 'The execution profile differs from the recorded work specification.');
        assertDisciplinePublication(work, { body: input.artifact.body, mediaType: input.artifact.mediaType ?? 'text/markdown' }, bundle?.sources ?? []);
        const audience = await artifactAudience(sql, work.scope, work);
        const contextReference = { ...(current.contextBundleId ? { contextBundleId: current.contextBundleId } : {}), ...(current.prerequisiteBinding ? { prerequisiteBinding: current.prerequisiteBinding } : {}), ...(current.delegationBinding ? { delegationBinding: current.delegationBinding } : {}) };
        artifact = await persistArtifact(ArtifactVersionSchema.parse({ id: randomUUID(), scope: work.scope, workItemId: work.id, revision: work.revision, digest: hash(input.artifact.body), body: input.artifact.body, mediaType: input.artifact.mediaType ?? 'text/markdown', createdBy: current.actor, contributors: [current.actor], attributionComplete: true, createdAt: now(), audience, sourceRevision: work.revision, durable: true, ...contextReference }));
        await putEntity(sql, 'artifact', artifact, true);
        if (!work.documentProfile) {
          document = SharedDocumentSchema.parse({ id: randomUUID(), scope: work.scope, workItemId: work.id, runId: current.id, title: input.artifact.title?.trim() || work.title, revision: 1, durableRevision: 1, content: draftHtml(input.artifact.body), updatedAt: now(), updatedBy: current.actor, contributors: [current.actor], attributionComplete: true, audience, ...contextReference });
          await putEntity(sql, 'document', document);
          await appendEvent(sql, { type: 'document.created', scope: work.scope, aggregateId: document.id, payload: { document } });
        }
      }
      const run: Run = { ...current, status: input.status, summary: input.summary, updatedAt: now(), leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(), ...(document ? { outputDocumentId: document.id } : {}), ...(proposal ? { outputProposalId: proposal.id } : {}), ...(input.usage ? { usage: input.usage } : {}), ...(input.runtime ? { runtime: input.runtime } : {}) };
      const workItem = input.review ? WorkItemSchema.parse({ ...work, revision: work.revision + 1, status: 'completed', updatedAt: now() }) : proposal ? completeDocumentSuggestionWork(work, work.revision, now()) : input.status === 'running' ? work : { ...work, revision: work.revision + 1, status: input.status, ...(artifact ? { artifactVersionId: artifact.id } : {}), updatedAt: now() };
      if (input.status === 'blocked' && !input.executionStopped) await budgets.fence(sql, current);
      else if (input.status !== 'running') await budgets.stopped(sql, current, input.usage?.costMinor ?? null);
      await putEntity(sql, 'run', run);
      await putEntity(sql, 'work', workItem);
      await appendEvent(sql, { type: `run.${input.status}`, scope: work.scope, aggregateId: run.id, payload: { run, workItem, ...(artifact ? { artifact } : {}), ...(proposal ? { proposalId: proposal.id } : {}) } });
      if (current.subscription) await subscription.authorize(sql, current, current.actor, current.documentTask?.kind === 'suggest-document' ? 'suggestion' : 'document');
      return { run, workItem, ...(artifact ? { artifact } : {}), ...(document ? { document } : {}), ...(proposal ? { proposal } : {}) };
    }, assertCurrentFence));
  });

  app.get('/api/internal/runs/:id', async (context) => {
    const run = await getEntity<Run>(database, 'run', context.req.param('id'));
    if (!run) throw new HttpError(404, 'NOT_FOUND', 'Execution not found.');
    const work = await getEntity<WorkItem>(database, 'work', run.workItemId);
    const grant = await getEntity<Grant>(database, 'grant', run.grantId);
    let target: DocumentSuggestionTarget | undefined;
    if (run.documentTask?.kind === 'suggest-document') target = await suggestions.targetForRun(database, run, true);
    let bundle: ContextBundle | undefined;
    if (run.status === 'running' && work) {
      await authorizeDocumentRuntime(database, run);
      await delegation.execution(database, run, work, grant);
      await entity(database, 'work', work.id, run.actor);
      await prerequisites.current(database, work, run.prerequisiteBinding, run.actor);
      await authorizedInputs(database, work);
      if (run.contextBundleId) {
        bundle = await recordedContext(database, run);
        await assertAgencyContextCurrent(database, bundle.agencyContext, run.actor, run.scope);
      }
    }
    const reservation = run.budgetReservationId ? await budgets.get(database, run) : undefined;
    if (run.status === 'running') await budgets.authorize(database, run, run.workerId, true);
    const review = bundle && run.status === 'running' ? await reviews.runtimeInput(database, run, bundle) : undefined;
    return context.json({ run, work, grant, ...(reservation ? { reservation } : {}), ...(bundle ? { bundle } : {}), ...(target ? { target } : {}), ...(review ? { review } : {}) });
  });

  app.get('/api/runs/:id/context', async (context) => {
    const actor = context.get('actor');
    const run = await entity<Run>(database, 'run', context.req.param('id'), actor);
    const bundle = await recordedContext(database, run, actor);
    for (const source of [...bundle.sources, ...bundle.omissions]) {
      if (source.kind === 'artifact') await entity(database, 'artifact', source.id, actor);
      else await entity(database, 'message', source.id, actor);
    }
    return context.json({ bundle });
  });

  app.post('/api/documents/:id/submit', async (context) => {
    const original = await entity<SharedDocument>(database, 'document', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ expectedRevision: revisionSchema, expectedWorkRevision: revisionSchema, expectedPrerequisiteBindingDigest: DigestSchema.optional() }));
    return context.json(await command(context, original.scope, input, async (sql, actor) => {
      if (actor.kind !== 'human') throw new HttpError(403, 'HUMAN_DECISION_REQUIRED', 'A human must submit the agreed draft for review.');
      const document = await entity<SharedDocument>(sql, 'document', original.id, actor, true, true);
      assertRevision(document.revision, input.expectedRevision);
      if (!document.workItemId || !document.acceptedArtifactId) throw new HttpError(409, 'ACCEPTED_DRAFT_REQUIRED', 'Accept this linked draft before submitting it for review.');
      let work = await entity<WorkItem>(sql, 'work', document.workItemId, actor, true, true);
      assertRevision(work.revision, input.expectedWorkRevision);
      if (!['verifying', 'rework', 'blocked'].includes(work.status)) throw new HttpError(409, 'NOT_REVIEWABLE', 'Stop execution or explicitly reopen completed work before replacing its candidate.');
      const prerequisiteBinding = await prerequisites.capture(sql, work, actor, input.expectedPrerequisiteBindingDigest);
      work = { ...work, ...(prerequisiteBinding ? { prerequisiteBinding } : {}) };
      await prerequisites.current(sql, work, prerequisiteBinding, actor);
      const accepted = await entity<ArtifactVersion>(sql, 'artifact', document.acceptedArtifactId, actor);
      assertDisciplinePublication(work, accepted);
      if (accepted.sourceRevision !== document.revision || accepted.digest !== hash(document.content) || document.durableRevision !== document.revision) throw new HttpError(409, 'STALE_ACCEPTANCE', 'The current draft needs a new accepted version.');
      await authorizedInputs(sql, work);
      const audience = await artifactAudience(sql, work.scope, work);
      assertPublishAudience(work.scope, audience, [accepted]);
      const artifact = await persistArtifact(ArtifactVersionSchema.parse({ ...accepted, id: randomUUID(), workItemId: work.id, ...(prerequisiteBinding ? { prerequisiteBinding } : {}), ...(work.delegationBinding ? { delegationBinding: work.delegationBinding } : {}), audience, createdAt: now() }));
      const workItem = WorkItemSchema.parse({ ...work, revision: work.revision + 1, artifactVersionId: artifact.id, status: 'verifying', customerAcceptance: 'pending', updatedAt: now() });
      await putEntity(sql, 'artifact', artifact, true);
      await putEntity(sql, 'work', workItem);
      await assertCapturedWork(sql, workItem, actor);
      await appendEvent(sql, { type: 'work.candidate-submitted', scope: work.scope, aggregateId: work.id, payload: { workItem, artifact, documentId: document.id, submittedBy: ref(actor) } });
      return { workItem, artifact };
    }));
  });

  app.post('/api/internal/reconcile-runs', async (context) => {
    await engineering.reconcileExpired();
    await budgets.reapAll();
    const expired = (run: Run) => !run.budgetReservationId || new Date(run.leaseExpiresAt).getTime() <= Date.now() || Boolean(run.executionDeadlineAt && Date.parse(run.executionDeadlineAt) <= Date.now());
    const candidates = (await listEntities<Run>(database, 'run')).filter((run) => run.status === 'running' && expired(run));
    const reconciled: string[] = [];
    for (const candidate of candidates) {
      await database.transaction(async (sql) => {
        await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [candidate.scope.engagementId]);
        const current = await getEntity<Run>(sql, 'run', candidate.id, true);
        if (!current || current.status !== 'running' || !expired(current)) return;
        await budgets.fence(sql, current);
        const summary = 'Runner lease expired; execution outcome requires reconciliation before an explicit retry.';
        const run: Run = { ...current, status: 'blocked', fencingGeneration: current.fencingGeneration + 1, summary, updatedAt: now() };
        const grant = await getEntity<Grant>(sql, 'grant', current.grantId, true);
        if (grant) await putEntity(sql, 'grant', { ...grant, generation: grant.generation + 1, revokedAt: now() });
        const work = await getEntity<WorkItem>(sql, 'work', current.workItemId, true);
        const workItem = work && work.status === 'running' && work.assignee.id === current.actor.id
          ? transitionWorkItem(work, 'blocked', work.revision, now()) : work;
        if (workItem) await putEntity(sql, 'work', workItem);
        await putEntity(sql, 'run', run);
        await appendEvent(sql, { type: 'run.blocked', scope: run.scope, aggregateId: run.id, payload: { run, ...(workItem ? { workItem } : {}) } });
        reconciled.push(run.id);
      });
    }
    return context.json({ reconciled });
  });

  app.post('/api/internal/authorize', async (context) => {
    const input = await parse(context, z.strictObject({ sessionToken: z.string().min(1), documentId: idSchema, write: z.boolean() }));
    const actor = await actorForSession(input.sessionToken);
    const document = await entity<SharedDocument>(database, 'document', input.documentId, actor, input.write);
    return context.json({ actor, document });
  });
  const documentStates = registerDocumentStateRoutes(app, { database, entity, actorForSession, command, parse });

  const requirements = registerRequirementRoutes(app, { database, entity, command, parse, persistArtifact, readArtifact, fenceWork: fenceRuns });
  const reviews = registerReviewRoutes(app, { database, entity, membership, command, parse, readArtifact, requirements, fenceWork: fenceRuns, assertSession: assertPublicCommandSession });
  const sources = registerSourceIngestion(app, { database, entity, membership, command, parse, persistArtifact, readArtifact }, { ...(options.githubSources ? { configuration: options.githubSources } : {}), ...(options.githubCredentials ? { credentials: options.githubCredentials } : {}), ...(options.githubFetch ? { fetch: options.githubFetch } : {}) });
  const prerequisites = registerDependencyPlanRoutes(app, { database, entity, channel, workContainer, command, parse, readArtifact, currentRecords: requirements.currentRecords, recordsFor: requirements.recordsFor });
  const proposals = registerDocumentProposalRoutes(app, { database, actorForSession, entity, channel, command, parse, readArtifact, prerequisites, assertBusinessBinding: requirements.assertBusinessBinding, documents: documentStates });
  const suggestions = registerDocumentSuggestionRoutes(app, { database, actorForSession, entity, command, parse, documents: documentStates, proposals, budgets, prerequisites, currentRecords: requirements.currentRecords, recordsFor: requirements.recordsFor, currentBusinessBinding: requirements.currentBusinessBinding, assertBusinessBinding: requirements.assertBusinessBinding, contextForRun });
  const engineering = registerEngineeringRoutes(app, { database, entity, command, parse, authorizedInputs, artifactAudience, persistArtifact, budgets, subscription, prerequisites, contextForRun, acceptedRequirements: (sql, work) => requirements.currentRecords(sql, work), assertBusinessBinding: requirements.assertBusinessBinding }, options.engineering);
  const delegation = registerDelegationRoutes(app, { database, budgets, entity, membership, workContainer, authorizeWorkSnapshot, authorizedInputs, command, parse, fenceChild: fenceRuns });
  const delivery = registerDeliveryRoutes(app, { database, entity, command, parse, authorizedInputs, artifactAudience, persistArtifact, budgets, prerequisites, currentBusinessBinding: requirements.currentBusinessBinding, assertBusinessBinding: requirements.assertBusinessBinding }, options.delivery, allowedOrigins);
  registerDispatcherRoutes(app, { store: dispatchers, parse });
  const harnessApi = registerHarnessApi(app, { database, budgets, entity, membership, authorizeWorkSnapshot, assertSession: assertPublicCommandSession, command, parse }, options.harness);
  registerWorkspaceManagementRoutes(app, { database, entity, channel, membership, visible, command, parse, nativeAttention: harnessApi.attention, channelMembersChanged });
  registerAgentConfiguration(app, { database, entity, channel, membership, command, parse, channelMembersChanged }, options.engineering);
  registerPlugins(app, { database, entity, membership, command, parse, channelMembersChanged, assertSession: assertPublicCommandSession });
  registerClientConfiguration(app, { database, entity, membership, command, parse });
  const participation = registerParticipation(app, { database, budgets, documentProvider, subscription, channel, membership, entity, command, parse });
  registerSubscriptionRoutes(app, { database, policy: subscription, entity, membership, command, parse, session: (sql, context) => assertPublicCommandSession(context, sql) });
  registerDocumentProviderSetup(app, { database, budgets, entity, membership, configured: Boolean(options.documentProvider || options.providersConfigured), session: (sql, context) => assertPublicCommandSession(context, sql) });
  registerEngagementExport(app, { database, entity, channel, membership, readArtifact, assertSession: assertPublicCommandSession });
  registerDisciplineCitations(app, { database, entity, channel, readArtifact, assertSession: assertPublicCommandSession });
  const reporting = registerReporting(app, { database, entity, channel, membership, command, parse, authorizeWorkSnapshot, authorizeContextSources, readArtifact, recordsFor: requirements.recordsFor });

  if (options.webDistDir) {
    app.get('/api/*', (context) => context.json({ error: { code: 'NOT_FOUND', message: 'This API endpoint does not exist.' } }, 404));
    app.use('*', serveStatic({ root: options.webDistDir }));
    app.get('*', serveStatic({ path: `${options.webDistDir}/index.html` }));
  }
  return app;
}
