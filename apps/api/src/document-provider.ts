import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { DocumentProviderBindingSchema, DocumentProviderConfigurationSchema, type Actor, type ActorRef, type DocumentProviderBinding, type DocumentProviderConfiguration, type Membership, type Scope } from '@coform/contracts';
import { assertDocumentProviderBinding, assertHumanAdministrator, bindDocumentProvider, DomainError } from '@coform/domain';
import { getEntity, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import type { ExecutionBudgets } from './budgets.js';

type Execution = { id: string; scope: Scope; documentProvider?: DocumentProviderBinding | undefined };
const admission = z.strictObject({ id: z.string(), scope: DocumentProviderBindingSchema.shape.scope, kind: z.enum(['document', 'participation']), binding: DocumentProviderBindingSchema });
export function createDocumentProviderPolicy(configuration?: DocumentProviderConfiguration) {
  const selected = configuration ? DocumentProviderConfigurationSchema.parse(configuration) : undefined;
  return {
    async binding(scope: Scope, actor: ActorRef) { return selected ? bindDocumentProvider(selected, scope, actor) : undefined; },
    async admit(sql: SqlConnection, execution: Execution, actor: ActorRef, kind: 'document' | 'participation') {
      await assertDocumentProviderBinding(selected, execution.documentProvider, execution.scope, actor);
      if (execution.documentProvider) await putEntity(sql, 'document-provider-admission', admission.parse({ id: execution.id, scope: execution.scope, kind, binding: execution.documentProvider }), true);
    },
    async authorize(sql: SqlConnection, execution: Execution, actor: ActorRef, kind: 'document' | 'participation') {
      await assertDocumentProviderBinding(selected, execution.documentProvider, execution.scope, actor);
      const value = await getEntity(sql, 'document-provider-admission', execution.id);
      if (!execution.documentProvider && !value) return;
      const parsed = admission.safeParse(value);
      if (!parsed.success || JSON.stringify(parsed.data) !== JSON.stringify(admission.parse({ id: execution.id, scope: execution.scope, kind, binding: execution.documentProvider }))) throw new DomainError('GRANT_DENIED', 'The immutable document provider admission does not match this attempt.');
    },
  };
}
export type DocumentProviderPolicy = ReturnType<typeof createDocumentProviderPolicy>;

/** Aggregate first-registration guard. No hidden work or channel identifiers
 * leave this endpoint, and setup never mutates a budget or starts a job. */
export function registerDocumentProviderSetup(app: Hono<{ Variables: { actor: Actor } }>, services: {
  database: Database; budgets: ExecutionBudgets; configured: boolean;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean): Promise<T>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean): Promise<Membership>;
  session(sql: SqlConnection, context: Context<{ Variables: { actor: Actor } }>): Promise<void>;
}) {
  app.get('/api/engagements/:id/document-provider-setup', async context => {
    context.header('Cache-Control', 'private, no-store');
    return context.json(await services.database.transaction(async sql => {
    const actor = context.get('actor'), engagement = await services.entity(sql, 'engagement', context.req.param('id'), actor, true);
    await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [engagement.scope.engagementId]);
    await services.session(sql, context);
    assertHumanAdministrator(actor, await services.membership(sql, actor, engagement.scope, true));
    const { budget } = await services.budgets.projection(sql, engagement.scope);
    const [eligibility] = await sql.query<{ pending: boolean }>(`SELECT
      EXISTS (SELECT 1 FROM entities WHERE kind='work' AND engagement_id=$1 AND COALESCE(body->>'executionKind','') <> 'engineering' AND body->>'status' IN ('ready','running'))
      OR EXISTS (SELECT 1 FROM entities WHERE kind='run' AND engagement_id=$1 AND body->>'status'='running')
      OR EXISTS (SELECT 1 FROM entities WHERE kind='participation-job' AND engagement_id=$1 AND body->>'status' IN ('queued','running')) AS pending`, [engagement.scope.engagementId]);
    if (!eligibility) throw new Error('Document provider setup eligibility is unavailable');
    // Session expiry/logout does not acquire the engagement writer lock. This
    // direct transaction connection is uncached; check again after every read.
    await services.session(sql, context);
    const pending = eligibility.pending;
    return { scope: engagement.scope, configured: services.configured, eligibleForFirstRegistration: !services.configured && !pending && budget.limitMinor === 0 && budget.activeReservations === 0,
      budget: { revision: budget.revision, currency: budget.currency, limitMinor: budget.limitMinor, activeReservations: budget.activeReservations } };
    }));
  });
}
