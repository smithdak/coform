import { expect, test } from 'vitest';
import { AgencyTeamDefinitionSchema, MembershipSchema } from '@coform/contracts';
import { defaultAgencyTeam } from '../src/agency-team.js';

test('the agency definition has three leads and nine specialists with bounded explicit channels and responsibilities', () => {
  expect(defaultAgencyTeam.roles).toHaveLength(12);
  const leads = defaultAgencyTeam.roles.filter(role => role.level === 'lead');
  expect(leads.map(role => role.department).sort()).toEqual(['design', 'engineering', 'strategy']);
  for (const specialist of defaultAgencyTeam.roles.filter(role => role.level === 'specialist')) expect(leads.find(lead => lead.id === specialist.leadRoleId)?.department).toBe(specialist.department);
  expect(new Set(defaultAgencyTeam.roles.flatMap(role => role.channelNames))).toEqual(new Set(['general', 'discovery', 'design', 'engineering', 'releases']));
});
test('team definitions refuse duplicate roles, missing parents, cross-department parents and cycles', () => {
  const changed = (patch: Record<string, unknown>) => ({ ...defaultAgencyTeam, roles: defaultAgencyTeam.roles.map((role, index) => index === 1 ? { ...role, ...patch } : role) });
  for (const patch of [{ id: 'strategy-lead' }, { leadRoleId: 'missing' }, { leadRoleId: 'design-lead' }, { leadRoleId: 'experience-strategist' }]) expect(AgencyTeamDefinitionSchema.safeParse(changed(patch)).success).toBe(false);
  expect(AgencyTeamDefinitionSchema.safeParse({ ...defaultAgencyTeam, roles: defaultAgencyTeam.roles.map(role => role.id === 'strategy-lead' ? { ...role, leadRoleId: 'experience-strategist' } : role) }).success).toBe(false);
});
test('a platform extension keeps its parent department and cannot encode credentials or runtime authority', () => {
  const extension = { ...defaultAgencyTeam, id: 'agency-shopify', roles: [defaultAgencyTeam.roles.find(role => role.id === 'engineering-lead')!, { id: 'shopify-specialist', name: 'Shopify Specialist', responsibility: 'Implement reviewed Shopify storefront requirements', department: 'engineering', level: 'specialist', leadRoleId: 'engineering-lead', channelNames: ['engineering'], platform: 'Shopify' }] };
  expect(AgencyTeamDefinitionSchema.parse(extension).roles[1]?.platform).toBe('Shopify');
  expect(AgencyTeamDefinitionSchema.safeParse({ ...extension, apiKey: 'forbidden' }).success).toBe(false);
  const scope = { organizationId: 'o', workspaceId: 'w', clientId: 'c', clientSpaceId: 's', engagementId: 'e' };
  expect(MembershipSchema.safeParse({ id: 'm', actorId: 'a', scope, role: 'agent', channelIds: [], revision: 1, agencyTeam: { definitionId: 'custom', definitionVersion: 1, roleId: 'specialist', department: 'engineering', level: 'specialist' } }).success).toBe(false);
});
