export const settingsSections = [
  { id: 'project', label: 'Project setup', group: 'Project', scope: 'This client workspace', description: 'Create a project with its own team, channels and work.', keywords: 'engagement add new client workspace', administrator: true },
  { id: 'access', label: 'People & access', group: 'Project', scope: 'This project', description: 'Invite people and review who can access this project.', keywords: 'members invitations permissions users account', administrator: false },
  { id: 'sources', label: 'Sources', group: 'Project', scope: 'This project', description: 'Connect approved references and manage their audience.', keywords: 'github repository documents import knowledge', administrator: false },
  { id: 'plugins', label: 'Plugins', group: 'Project', scope: 'This project', description: 'Add workflow templates and permission-bound tools.', keywords: 'install extensions integrations workflows', administrator: false },
  { id: 'export', label: 'Data export', group: 'Project', scope: 'This project', description: 'Download a readable copy of shared project records.', keywords: 'download records archive history', administrator: false },
  { id: 'team', label: 'Agency team', group: 'Agents & work', scope: 'This project', description: 'Manage department leads, specialists and their responsibilities.', keywords: 'agents execution roles strategy design engineering platform', administrator: true },
  { id: 'models', label: 'Shared model accounts', group: 'Agents & work', scope: 'Your account · this project', description: 'Review model connections and choose which shared work your plan may support.', keywords: 'subscription consent provider openai models connection installation', administrator: false },
  { id: 'limits', label: 'Execution limits', group: 'Agents & work', scope: 'This project', description: 'Review shared allowance, attempts, concurrency and provider receipts.', keywords: 'budget spending usage runtime cost charges money', administrator: false },
  { id: 'review', label: 'Review policy', group: 'Agents & work', scope: 'This project', description: 'Choose who may review new deliverables.', keywords: 'acceptance independent human agent approval conditions', administrator: false },
  { id: 'participation', label: 'Channel participation', group: 'Agents & work', scope: 'This project', description: 'Choose which agents can reply to mentions and assignments.', keywords: 'shared replies mentions messages conversation automatic', administrator: true },
  { id: 'connections', label: 'Agent connections', group: 'Personal', scope: 'Your account', description: 'Connect Codex or Claude for private My work sessions.', keywords: 'login sign in personal coding harness native account', administrator: false },
  { id: 'layout', label: 'Layout', group: 'Personal', scope: 'This browser', description: 'Adjust navigation and the width of work panels.', keywords: 'appearance preferences resize sidebar display', administrator: false },
] as const;

export type SettingsSection = typeof settingsSections[number]['id'];
export const settingsGroups = ['Project', 'Agents & work', 'Personal'] as const;
export function matchingSettingsSections(search: string, administrator: boolean) {
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return settingsSections.filter(section => (!section.administrator || administrator) && terms.every(term => `${section.label} ${section.group} ${section.description} ${section.keywords}`.toLocaleLowerCase().includes(term)));
}
