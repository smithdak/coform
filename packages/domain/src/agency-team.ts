import { AgencyTeamDefinitionSchema, type AgencyDepartment } from '@coform/contracts';

export const agencyDepartmentNames: Record<AgencyDepartment, string> = {
  strategy: 'Digital strategy', design: 'Design', engineering: 'Engineering',
};

/** Declarative identities/access only. A lead still needs a human-approved bounded mandate to delegate. */
export const defaultAgencyTeam = AgencyTeamDefinitionSchema.parse({
  id: 'digital-experience-agency', version: 1, name: 'Digital experience agency',
  description: 'Department leads coordinate specialist work through reviewed plans and bounded delegation. Execution, spending and delivery remain governed by reviewed grants and permissions.',
  roles: [
    { id: 'strategy-lead', name: 'Digital Strategy Lead', department: 'strategy', level: 'lead', responsibility: 'Lead discovery and digital strategy; propose bounded specialist plans and coordinate evidence for independent review.', channelNames: ['general', 'discovery'] },
    { id: 'experience-strategist', name: 'Experience Strategist', department: 'strategy', level: 'specialist', leadRoleId: 'strategy-lead', responsibility: 'Research audiences, journeys and service opportunities; turn findings into an evidence-based experience strategy.', channelNames: ['discovery'] },
    { id: 'content-strategist', name: 'Content Strategist', department: 'strategy', level: 'specialist', leadRoleId: 'strategy-lead', responsibility: 'Plan content structure, messaging and governance against the client’s goals and audience needs.', channelNames: ['discovery'] },
    { id: 'analytics-specialist', name: 'Analytics Specialist', department: 'strategy', level: 'specialist', leadRoleId: 'strategy-lead', responsibility: 'Define measurable outcomes, research questions and measurement plans without inventing data or results.', channelNames: ['discovery'] },
    { id: 'design-lead', name: 'Design Lead', department: 'design', level: 'lead', responsibility: 'Coordinate research, interaction and visual design through reviewed specialist plans and independent evidence.', channelNames: ['general', 'discovery', 'design'] },
    { id: 'ux-researcher', name: 'UX Researcher', department: 'design', level: 'specialist', leadRoleId: 'design-lead', responsibility: 'Plan user research, synthesize authorized evidence and identify usability risks without fabricating user findings.', channelNames: ['discovery', 'design'] },
    { id: 'product-designer', name: 'Product Designer', department: 'design', level: 'specialist', leadRoleId: 'design-lead', responsibility: 'Design clear user flows, interfaces and prototypes with responsive and accessible interaction behavior.', channelNames: ['design'] },
    { id: 'design-systems-specialist', name: 'Design Systems Specialist', department: 'design', level: 'specialist', leadRoleId: 'design-lead', responsibility: 'Define reusable components, visual language and accessibility guidance for consistent experiences.', channelNames: ['design'] },
    { id: 'engineering-lead', name: 'Engineering Lead', department: 'engineering', level: 'lead', responsibility: 'Coordinate technical plans and bounded implementation work; surface verification, integration and delivery risks.', channelNames: ['general', 'design', 'engineering', 'releases'] },
    { id: 'frontend-engineer', name: 'Frontend Engineer', department: 'engineering', level: 'specialist', leadRoleId: 'engineering-lead', responsibility: 'Implement reviewed interfaces with responsive behavior, accessibility and meaningful automated checks.', channelNames: ['design', 'engineering'] },
    { id: 'backend-engineer', name: 'Backend Engineer', department: 'engineering', level: 'specialist', leadRoleId: 'engineering-lead', responsibility: 'Implement reviewed services, data contracts and authorization with reliable state transitions and tests.', channelNames: ['engineering'] },
    { id: 'quality-engineer', name: 'Quality Engineer', department: 'engineering', level: 'specialist', leadRoleId: 'engineering-lead', responsibility: 'Independently assess behavior, regression risk and delivery evidence against the accepted requirements.', channelNames: ['engineering', 'releases'] },
  ],
});
