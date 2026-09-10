import { z } from 'zod';
import { ScopeSchema } from '@coform/contracts';

export const HarnessConfigurationSchema = z.object({
  directory: z.string().min(1),
  projects: z.array(z.object({ id: z.string().min(1), name: z.string().min(1), rootPath: z.string().min(1), scope: ScopeSchema })).min(1),
  binaries: z.object({ codex: z.string().min(1).optional(), claude: z.string().min(1).optional() }).optional(),
  authority: z.object({ url: z.string().url(), token: z.string().min(32) }),
  host: z.string().default('127.0.0.1'), port: z.number().int().min(1024).max(65535).default(3104),
}).strict().superRefine((value, context) => {
  if (new Set(value.projects.map(project => project.id)).size !== value.projects.length) context.addIssue({ code: 'custom', path: ['projects'], message: 'Each project needs a unique identifier.' });
});
