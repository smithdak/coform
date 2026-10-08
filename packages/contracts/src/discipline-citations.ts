import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, ScopeSchema, TimestampSchema } from './core.js';
import { DisciplineCitationSchema } from './disciplines.js';

/** Read-only projection of one exact citation; it grants no new authority. */
export const DisciplineCitationSourceSchema = z.strictObject({
  parentArtifactId: IdSchema,
  parentArtifactDigest: DigestSchema,
  citation: DisciplineCitationSchema,
  scope: ScopeSchema,
  label: z.string().min(1).max(500),
  body: z.string().max(2_000_000),
  mediaType: z.string().min(1).max(120),
  createdAt: TimestampSchema,
  author: ActorRefSchema,
});
export type DisciplineCitationSource = z.infer<typeof DisciplineCitationSourceSchema>;
export interface DisciplineCitationAddress { section: number; claim: number; citation: number }
