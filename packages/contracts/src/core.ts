import { z } from 'zod';
import { AgencyTeamAssignmentSchema } from './agency-team.js';

export const IdSchema = z.string().min(1).max(128);
export const TimestampSchema = z.iso.datetime();
export const RevisionSchema = z.number().int().positive();
export const DigestSchema = z.string().regex(/^(?:sha256:)?[a-f0-9]{64}$/, 'Expected a SHA-256 digest');

export const ScopeSchema = z.strictObject({
  organizationId: IdSchema,
  workspaceId: IdSchema,
  clientId: IdSchema,
  clientSpaceId: IdSchema,
  engagementId: IdSchema,
});
export type Scope = z.infer<typeof ScopeSchema>;

export const ActorRefSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(['human', 'agent', 'service']),
});
export type ActorRef = z.infer<typeof ActorRefSchema>;

export const ActorSchema = ActorRefSchema.extend({
  name: z.string().min(1).max(200),
  role: z.string().min(1).max(120),
  availability: z.enum(['active', 'waiting', 'idle', 'offline']),
});
export type Actor = z.infer<typeof ActorSchema>;

export const MembershipSchema = z.strictObject({
  id: IdSchema,
  actorId: IdSchema,
  scope: ScopeSchema,
  role: z.enum(['admin', 'member', 'guest', 'agent', 'service']),
  channelIds: z.array(IdSchema),
  revision: RevisionSchema,
  revokedAt: TimestampSchema.optional(),
  agencyTeam: AgencyTeamAssignmentSchema.optional(),
}).refine(value => !value.agencyTeam || value.role === 'agent', { message: 'Agency team assignments require an agent membership', path: ['agencyTeam'] });
export type Membership = z.infer<typeof MembershipSchema>;

export const ClientSpaceSchema = z.strictObject({
  id: IdSchema,
  organizationId: IdSchema,
  workspaceId: IdSchema,
  clientId: IdSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(2_000),
});
export type ClientSpace = z.infer<typeof ClientSpaceSchema>;

export const EngagementSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  name: z.string().min(1).max(200),
  objective: z.string().max(10_000),
  status: z.enum(['discovery', 'delivery', 'review', 'completed', 'paused']),
  budgetMinor: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export type Engagement = z.infer<typeof EngagementSchema>;

export const CommandMetadataSchema = z.strictObject({
  idempotencyKey: z.string().min(1).max(200),
  expectedRevision: RevisionSchema,
});
export type CommandMetadata = z.infer<typeof CommandMetadataSchema>;

export const DomainErrorCodeSchema = z.enum([
  'ACCESS_DENIED', 'SCOPE_MISMATCH', 'REVISION_CONFLICT', 'INVALID_TRANSITION',
  'DEPENDENCY_CYCLE', 'DEPENDENCY_MISSING', 'DEPENDENCY_NOT_READY',
  'ACCEPTANCE_REQUIRED', 'STALE_ACCEPTANCE', 'INDEPENDENCE_REQUIRED',
  'NOT_DURABLE', 'STALE_FENCE', 'GRANT_DENIED', 'BUDGET_EXHAUSTED',
  'PARTICIPATION_DENIED', 'AUDIENCE_MISMATCH', 'IMMUTABLE_VERSION',
]);
export type DomainErrorCode = z.infer<typeof DomainErrorCodeSchema>;
