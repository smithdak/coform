import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, ScopeSchema, TimestampSchema } from './core.js';
import { ChannelSchema, MessageRevisionSchema } from './collaboration.js';
import { ArtifactVersionSchema, DecisionSchema, EvidenceSchema, SharedDocumentSchema } from './artifacts.js';
import { DocumentAcceptanceSchema, RequirementAcceptanceSchema, RequirementVersionSchema } from './requirements.js';
import { WorkItemSchema } from './work.js';
import { EffortEntrySchema, EffortRevisionSchema } from './reporting.js';

export const EXPORT_RECORD_LIMIT = 3000;
export const EXPORT_BYTE_LIMIT = 20_000_000;
export const ExportMessageRevisionSchema = MessageRevisionSchema.extend({ messageId: z.string().min(1).max(128) });
export const PortableRecordSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('channel'), value: ChannelSchema.omit({ memberIds: true }) }),
  z.strictObject({ kind: z.literal('message'), value: MessageRevisionSchema }),
  z.strictObject({ kind: z.literal('message-revision'), value: ExportMessageRevisionSchema }),
  z.strictObject({ kind: z.literal('work'), value: WorkItemSchema }),
  z.strictObject({ kind: z.literal('document'), value: SharedDocumentSchema }),
  z.strictObject({ kind: z.literal('document-acceptance'), value: DocumentAcceptanceSchema }),
  z.strictObject({ kind: z.literal('artifact'), value: ArtifactVersionSchema.omit({ bodyRef: true }) }),
  z.strictObject({ kind: z.literal('evidence'), value: EvidenceSchema }),
  z.strictObject({ kind: z.literal('decision'), value: DecisionSchema }),
  z.strictObject({ kind: z.literal('requirement-version'), value: RequirementVersionSchema }),
  z.strictObject({ kind: z.literal('requirement-acceptance'), value: RequirementAcceptanceSchema }),
  z.strictObject({ kind: z.literal('effort'), value: EffortEntrySchema }),
  z.strictObject({ kind: z.literal('effort-revision'), value: EffortRevisionSchema }),
]);
export type PortableRecord = z.infer<typeof PortableRecordSchema>;
export const portableKinds = PortableRecordSchema.options.map(option => option.shape.kind.value);
export const EngagementExportPayloadSchema = z.strictObject({
  schemaVersion: z.literal(1), profile: z.literal('coform-readable-engagement@1'), generatedAt: TimestampSchema,
  requestedBy: ActorRefSchema.refine(actor => actor.kind === 'human'), scope: ScopeSchema,
  engagement: z.strictObject({ id: IdSchema, name: z.string().min(1).max(200), description: z.string().max(10_000) }),
  coverage: z.literal('currently-authorized-shared-records'),
  use: z.literal('readable-copy-not-restore-or-sharing-authority'),
  records: z.array(PortableRecordSchema).max(EXPORT_RECORD_LIMIT),
});
export const EngagementExportSchema = EngagementExportPayloadSchema.extend({ digest: DigestSchema });
export type EngagementExport = z.infer<typeof EngagementExportSchema>;
