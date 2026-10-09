import { z } from 'zod';
import { IdSchema, ScopeSchema } from './core.js';

/** Projects are separately authorized engagements inside the existing client. */
export const CreateProjectSchema = z.strictObject({
  engagementName: z.string().trim().min(1).max(120),
});
export const ProjectCreatedSchema = z.strictObject({
  scope: ScopeSchema,
  clientName: z.string().min(1).max(200),
  engagementName: z.string().min(1).max(120),
  teamDefinitionId: IdSchema,
  createdAgentCount: z.number().int().nonnegative().max(100),
});
export type ProjectCreated = z.infer<typeof ProjectCreatedSchema>;
