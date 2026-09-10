import { bigint, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

/** Typed relational mapping of the initial aggregate store. Immutable aggregate kinds
 * (artifact, evidence, decision, message-revision) are only inserted by repositories.
 * Scope columns support narrow repository queries and later per-module migrations. */
export const entities = pgTable('entities', {
  kind: text('kind').notNull(),
  id: text('id').notNull(),
  clientId: text('client_id').notNull(),
  engagementId: text('engagement_id').notNull(),
  revision: integer('revision').notNull(),
  body: jsonb('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [primaryKey({ columns: [table.kind, table.id] }), index('entities_scope').on(table.engagementId, table.kind)]);

export const outbox = pgTable('outbox', {
  sequence: bigint('sequence', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  clientId: text('client_id').notNull(),
  engagementId: text('engagement_id').notNull(),
  eventType: text('event_type').notNull(),
  aggregateId: text('aggregate_id').notNull(),
  body: jsonb('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});
