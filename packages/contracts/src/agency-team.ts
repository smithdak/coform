import { z } from 'zod';

export const AgencyDepartmentSchema = z.enum(['strategy', 'design', 'engineering']);
export type AgencyDepartment = z.infer<typeof AgencyDepartmentSchema>;
const KeySchema = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/);
const PlatformSchema = z.string().trim().min(1).max(80);

/** A scoped membership assignment, not an execution grant or a global actor role. */
export const AgencyTeamAssignmentSchema = z.strictObject({
  definitionId: KeySchema,
  definitionVersion: z.number().int().positive(),
  roleId: KeySchema,
  department: AgencyDepartmentSchema,
  level: z.enum(['lead', 'specialist']),
  leadActorId: z.string().min(1).max(128).optional(),
  platform: PlatformSchema.optional(),
}).superRefine((value, context) => {
  if ((value.level === 'specialist') !== Boolean(value.leadActorId)) context.addIssue({ code: 'custom', path: ['leadActorId'], message: 'Specialists report to a department lead; leads have no parent agent.' });
});
export type AgencyTeamAssignment = z.infer<typeof AgencyTeamAssignmentSchema>;

export const AgencyTeamRoleSchema = z.strictObject({
  id: KeySchema,
  name: z.string().trim().min(1).max(120),
  responsibility: z.string().trim().min(1).max(120),
  department: AgencyDepartmentSchema,
  level: z.enum(['lead', 'specialist']),
  leadRoleId: KeySchema.optional(),
  channelNames: z.array(z.string().trim().min(1).max(80)).min(1).max(20).refine(values => new Set(values.map(value => value.toLowerCase())).size === values.length, 'Choose distinct channels.'),
  platform: PlatformSchema.optional(),
});
export const AgencyTeamDefinitionSchema = z.strictObject({
  id: KeySchema,
  version: z.number().int().positive(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(2_000),
  roles: z.array(AgencyTeamRoleSchema).min(1).max(40),
}).superRefine((definition, context) => {
  const ids = new Set<string>(); const names = new Set<string>(); const leads = new Set<string>();
  for (const [index, role] of definition.roles.entries()) {
    if (ids.has(role.id) || names.has(role.name.toLowerCase())) context.addIssue({ code: 'custom', path: ['roles', index], message: 'Role IDs and agent names must be unique.' });
    ids.add(role.id); names.add(role.name.toLowerCase());
    if (role.level === 'lead') {
      if (role.leadRoleId || leads.has(role.department)) context.addIssue({ code: 'custom', path: ['roles', index], message: 'A department has one lead with no parent agent.' });
      leads.add(role.department);
    } else {
      const parent = definition.roles.find(candidate => candidate.id === role.leadRoleId);
      if (!parent || parent.level !== 'lead' || parent.department !== role.department) context.addIssue({ code: 'custom', path: ['roles', index, 'leadRoleId'], message: 'Select a lead in the same department.' });
    }
  }
  if (new Set(definition.roles.flatMap(role => role.channelNames.map(name => name.toLowerCase()))).size > 20) context.addIssue({ code: 'custom', path: ['roles'], message: 'A team definition may use at most 20 channels.' });
});
export type AgencyTeamDefinition = z.infer<typeof AgencyTeamDefinitionSchema>;

export const AgentTeamPlacementSchema = z.strictObject({
  department: AgencyDepartmentSchema,
  leadActorId: z.string().min(1).max(128),
  platform: PlatformSchema.optional(),
});
export const CreateClientSchema = z.strictObject({
  clientName: z.string().trim().min(1).max(120),
  engagementName: z.string().trim().min(1).max(120),
});

const AgencyContextMemberSchema = z.strictObject({
  id: z.string().min(1).max(128), name: z.string().min(1).max(200), responsibility: z.string().min(1).max(120), membershipRevision: z.number().int().positive(),
});
/** Descriptive, immutable context. It never grants delegation, tool or spending authority. */
export const AgencyContextSchema = z.strictObject({
  agent: AgencyContextMemberSchema,
  assignment: AgencyTeamAssignmentSchema.optional(),
  lead: AgencyContextMemberSchema.optional(),
  specialists: z.array(AgencyContextMemberSchema).max(40),
  omittedSpecialists: z.number().int().nonnegative(),
  coordination: z.literal('propose-reviewed-delegation-only'),
});
export type AgencyContext = z.infer<typeof AgencyContextSchema>;
